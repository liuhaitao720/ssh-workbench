import { readFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'
import type { CodeBuddyCreditsResult } from '../shared/types'

/**
 * CodeBuddy 账号积分余额与到期时间查询（cc-switch / workbuddy-switch 同款方式）：
 * 读取 CodeBuddy CLI 自己的登录态文件，用其中的 accessToken 调官方 billing 接口，
 * 只把脱敏后的积分摘要交给渲染层。
 *
 * 凭据红线：token 只在本模块内用于一次 HTTPS 请求，不写入日志、不落盘、不进 IPC
 * 返回值；错误文案也不携带 token 或完整响应体。渲染层永远拿不到凭据。
 *
 * 取数两条链（与官方「个人主页 → 套餐与用量」同源）：
 * - summary：聚合剩余积分（CycleRemainCapacity），响应为 data.Packages[]
 * - legacy：逐包明细与到期时间（DeductionEndTime / CycleEndTime），响应为
 *   data.Response.Data.Accounts[] 或 data.Accounts[]；summary 取不到时也能单独兜底
 */

const AUTH_FILE = 'Tencent-Cloud.coding-copilot.info'
const AUTH_FILE_AI = 'Tencent-Cloud.coding-copilot-ai.info'
const API_BASE = 'https://www.codebuddy.cn'
const SUMMARY_PATH = '/billing/meter/get-user-resource-summary'
const LEGACY_PATH = '/v2/billing/meter/get-user-resource'
const PRODUCT_CODE = 'p_tcaca'
const CACHE_TTL_MS = 60_000

/** 与官方用户中心 Axios 拦截器一致的请求头；WAF 会校验该组合，缺一返回 10085 */
const HEADERS = {
  Accept: 'application/json, text/plain, */*',
  'Content-Type': 'application/json',
  'X-Client-Platform': 'web',
  Origin: API_BASE,
  Referer: `${API_BASE}/profile/plans-usage`,
  'User-Agent': 'Mozilla/5.0'
} as const

/** CodeBuddy CLI 登录态目录：与官方扩展一致（Linux/macOS/Windows 各自落点） */
export function codeBuddyAuthFilePaths(): string[] {
  const os = platform()
  const dir =
    os === 'win32'
      ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'CodeBuddyExtension', 'Data', 'Public', 'auth')
      : os === 'darwin'
        ? join(homedir(), 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
        : join(homedir(), '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
  return [join(dir, AUTH_FILE), join(dir, AUTH_FILE_AI)]
}

interface Credentials {
  token: string
  uid: string
  domain: string
}

/** 读取当前登录账号凭据；只取内存，不外传原始对象 */
export function readCodeBuddyCredentials(paths = codeBuddyAuthFilePaths()): Credentials | null {
  for (const path of paths) {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      continue
    }
    if (typeof parsed !== 'object' || parsed === null) continue
    const root = parsed as Record<string, unknown>
    const auth = root['auth']
    const account = root['account']
    if (typeof auth !== 'object' || auth === null || typeof account !== 'object' || account === null) continue
    const a = auth as Record<string, unknown>
    const u = account as Record<string, unknown>
    const token = typeof a['accessToken'] === 'string' ? a['accessToken'] : ''
    if (token === '' || token.includes('$wbEncrypted')) continue
    const uid = typeof u['uid'] === 'string' ? u['uid'] : typeof a['userId'] === 'string' ? a['userId'] : ''
    const domain = typeof a['domain'] === 'string' && a['domain'] !== '' ? a['domain'] : 'www.codebuddy.cn'
    return { token, uid, domain }
  }
  return null
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    if (Number.isFinite(n)) return n
  }
  return null
}

function atPath(root: unknown, path: string[]): unknown {
  let cur = root
  for (const k of path) {
    if (typeof cur !== 'object' || cur === null) return undefined
    cur = (cur as Record<string, unknown>)[k]
  }
  return cur
}

function firstArray(root: unknown, paths: string[][]): unknown[] {
  for (const p of paths) {
    const v = atPath(root, p)
    if (Array.isArray(v)) return v
  }
  return []
}

/** 解析时间：Epoch 毫秒/秒、RFC3339、`YYYY-MM-DD HH:mm:ss`（按本地时区，与官方一致） */
export function parseExpiryMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 10_000_000_000 ? value * 1000 : value
  }
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  const asNum = Number(text)
  if (Number.isFinite(asNum)) return asNum < 10_000_000_000 ? asNum * 1000 : asNum
  const iso = Date.parse(text)
  if (!Number.isNaN(iso)) return iso
  const local = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text)
  if (local !== null) {
    const [, y, m, d, hh, mm, ss] = local
    return new Date(
      Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss ?? '0')
    ).getTime()
  }
  return null
}

/**
 * 汇总两份官方响应 → 脱敏积分结果（纯函数可测）。
 * 远未来（>730 天）的占位到期时间一律视为长期有效，不展示误导性日期。
 */
export function mergeCodeBuddyCredits(
  summary: unknown,
  legacy: unknown,
  fetchedAt = Date.now(),
  now = Date.now()
): CodeBuddyCreditsResult {
  const summaryPackages = firstArray(summary, [
    ['data', 'Packages'],
    ['data', 'data', 'Packages'],
    ['data', 'packages'],
    ['Packages']
  ])
  let remaining = 0
  let total: number | null = 0
  let sawSummary = false
  for (const raw of summaryPackages) {
    if (typeof raw !== 'object' || raw === null) continue
    const p = raw as Record<string, unknown>
    const remain = num(p['CycleRemainCapacityPrecise'] ?? p['CycleRemainCapacity'] ?? p['CapacityRemain'])
    if (remain === null) continue
    sawSummary = true
    remaining += remain
    const cap = num(
      p['CycleCapacitySizePrecise'] ?? p['CycleCapacitySize'] ?? p['CycleTotalCapacity'] ?? p['CapacitySize']
    )
    if (cap !== null) total = (total ?? 0) + cap
  }

  const accounts = firstArray(legacy, [
    ['data', 'Response', 'Data', 'Accounts'],
    ['data', 'data', 'Response', 'Data', 'Accounts'],
    ['data', 'Accounts'],
    ['data', 'accounts'],
    ['Accounts']
  ])
  const packages: CodeBuddyCreditsResult['packages'] = []
  let legacyRemaining = 0
  for (const raw of accounts) {
    if (typeof raw !== 'object' || raw === null) continue
    const a = raw as Record<string, unknown>
    const remain =
      num(a['CycleCapacityRemainPrecise'] ?? a['CycleCapacityRemain'] ?? a['CapacityRemainPrecise'] ?? a['CapacityRemain']) ?? 0
    const cap = num(a['CycleCapacitySizePrecise'] ?? a['CycleCapacitySize'] ?? a['CapacitySizePrecise'] ?? a['CapacitySize'])
    if (remain <= 0) continue
    legacyRemaining += remain
    const deduction = parseExpiryMs(a['DeductionEndTime'] ?? a['deductionEndTime'])
    const cycle = parseExpiryMs(a['CycleEndTime'] ?? a['cycleEndTime'])
    const expired = parseExpiryMs(a['ExpiredTime'] ?? a['expiredTime'])
    let expireAt = deduction ?? cycle ?? expired
    // DeductionEndTime 是长期占位（如 2049）时退回周期结束时间
    if (expireAt !== null && cycle !== null && expireAt - cycle > 365 * 24 * 3600 * 1000) expireAt = cycle
    // 距现在超过 730 天视作长期有效，不显示占位日期
    if (expireAt !== null && expireAt - now > 730 * 24 * 3600 * 1000) expireAt = null
    packages.push({
      ...(typeof a['PackageName'] === 'string' && a['PackageName'] !== '' ? { name: a['PackageName'] } : {}),
      remaining: remain,
      ...(cap !== null ? { total: cap } : {}),
      ...(expireAt !== null ? { expireAt } : {})
    })
  }

  if (!sawSummary && legacyRemaining === 0 && packages.length === 0) {
    return { status: 'unavailable', remaining: null, total: null, packages: [], fetchedAt }
  }
  const credits = sawSummary ? remaining : legacyRemaining
  const soonest = packages
    .map((p) => p.expireAt)
    .filter((v): v is number => typeof v === 'number')
    .sort((x, y) => x - y)[0]
  return {
    status: 'ok',
    remaining: credits,
    total: sawSummary ? (total === 0 ? null : total) : null,
    ...(soonest !== undefined ? { expireAt: soonest } : {}),
    packages,
    fetchedAt
  }
}

/** 我方主动抛出的、可安全展示给前端的错误（绝不带 token / 响应体） */
class CreditsError extends Error {
  constructor(readonly safeMessage: string) {
    super(safeMessage)
  }
}

/** 仅做 safe error 字符串：绝不把 token / 响应体带出去 */
function errorText(err: unknown): string {
  if (err instanceof CreditsError) return err.safeMessage
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' || typeof code === 'number' ? `request ${code}` : 'request failed'
  }
  return 'request failed'
}

async function postJson(url: string, body: unknown, credential: Credentials): Promise<unknown> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...HEADERS,
      Authorization: `Bearer ${credential.token}`,
      'X-User-Id': credential.uid,
      'X-Domain': credential.domain
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12_000)
  })
  if (!res.ok) throw new CreditsError(`HTTP ${res.status}`)
  const json = (await res.json()) as Record<string, unknown>
  if (json?.code !== 0 && json?.code !== '0') throw new CreditsError('api error')
  return json
}

function legacyBody(): Record<string, unknown> {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const fmt = (d: Date): string =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  return {
    PageNumber: 1,
    PageSize: 100,
    ProductCode: PRODUCT_CODE,
    Status: [0, 3],
    PackageEndTimeRangeBegin: fmt(new Date(new Date().getFullYear(), 0, 1)),
    PackageEndTimeRangeEnd: fmt(new Date(new Date().getFullYear() + 100, 0, 1))
  }
}

const cache = new Map<string, CodeBuddyCreditsResult>()
const inFlight = new Map<string, Promise<CodeBuddyCreditsResult>>()

/** 测试用：清空缓存 */
export function resetCodeBuddyCreditsCache(): void {
  cache.clear()
  inFlight.clear()
}

/**
 * 查询积分。本机直接读登录态；远程经 execRemote 在 VM 内跑同一段 Node 脚本
 * （脚本内读凭据，凭据不进命令行/日志）。forceRefresh 跳过短期缓存。
 */
export async function fetchCodeBuddyCredits(opts?: {
  connectionId?: string
  execRemote?: (cid: string, cmd: string) => Promise<{ stdout: string; stderr?: string; code?: number }>
  forceRefresh?: boolean
}): Promise<CodeBuddyCreditsResult> {
  const cid = typeof opts?.connectionId === 'string' && opts.connectionId !== '' ? opts.connectionId : undefined
  const key = cid ?? '__local__'
  const now = Date.now()
  if (opts?.forceRefresh !== true) {
    const hit = cache.get(key)
    if (hit !== undefined && now - hit.fetchedAt < CACHE_TTL_MS) return hit
  }
  const running = inFlight.get(key)
  if (running !== undefined) return running

  const task = (async (): Promise<CodeBuddyCreditsResult> => {
    try {
      let summary: unknown
      let legacy: unknown
      if (cid !== undefined) {
        if (opts?.execRemote === undefined) throw new CreditsError('no remote exec')
        const r = await opts.execRemote(cid, REMOTE_SCRIPT)
        const out = r.stdout ?? ''
        const jsonStart = out.indexOf('{')
        if (jsonStart < 0) throw new CreditsError('bad remote output')
        const parsed = JSON.parse(out.slice(jsonStart)) as {
          summary?: unknown
          legacy?: unknown
          error?: string
          needLogin?: boolean
        }
        if (parsed.needLogin === true) {
          return { status: 'need-login', remaining: null, total: null, packages: [], fetchedAt: Date.now() }
        }
        if (typeof parsed.error === 'string' && parsed.error !== '') throw new CreditsError(parsed.error)
        summary = parsed.summary
        legacy = parsed.legacy
      } else {
        const credential = readCodeBuddyCredentials()
        if (credential === null) return { status: 'need-login', remaining: null, total: null, packages: [], fetchedAt: Date.now() }
        const [s, l] = await Promise.all([
          postJson(`${API_BASE}${SUMMARY_PATH}`, {}, credential),
          postJson(`${API_BASE}${LEGACY_PATH}`, legacyBody(), credential)
        ])
        summary = s
        legacy = l
      }
      const result = mergeCodeBuddyCredits(summary, legacy)
      if (result.status === 'ok') cache.set(key, result)
      return result
    } catch (err) {
      return {
        status: 'unavailable',
        remaining: null,
        total: null,
        packages: [],
        fetchedAt: Date.now(),
        error: errorText(err)
      }
    } finally {
      inFlight.delete(key)
    }
  })()
  inFlight.set(key, task)
  return task
}

/** 远程 VM 内执行：读本机登录态 → 调官方接口 → 仅输出脱敏前的 JSON 供本机解析 */
const REMOTE_SCRIPT = `NODE_BIN=$(command -v node 2>/dev/null || true); if [ -z "$NODE_BIN" ]; then for n in "$HOME"/.nvm/versions/node/*/bin/node /usr/local/bin/node /usr/bin/node; do [ -x "$n" ] && NODE_BIN="$n" && break; done; fi; if [ -z "$NODE_BIN" ]; then echo '{"error":"node-not-found"}'; else "$NODE_BIN" -e 'const fs=require("fs"),os=require("os"),p=require("path"),h=os.homedir();const d=p.join(h,".local","share","CodeBuddyExtension","Data","Public","auth");let c=null;for(const f of ["Tencent-Cloud.coding-copilot.info","Tencent-Cloud.coding-copilot-ai.info"]){try{c=JSON.parse(fs.readFileSync(p.join(d,f),"utf8"));break}catch(e){}}if(!c){console.log(JSON.stringify({needLogin:true}));process.exit(0)}const t=c.auth.accessToken,u=c.account.uid,dom=c.auth.domain||"www.codebuddy.cn";const H={Accept:"application/json, text/plain, */*","Content-Type":"application/json","X-Client-Platform":"web",Origin:"https://www.codebuddy.cn",Referer:"https://www.codebuddy.cn/profile/plans-usage","User-Agent":"Mozilla/5.0",Authorization:"Bearer "+t,"X-User-Id":u,"X-Domain":dom};const pad=n=>String(n).padStart(2,"0"),fmt=x=>x.getFullYear()+"-"+pad(x.getMonth()+1)+"-"+pad(x.getDate())+" "+pad(x.getHours())+":"+pad(x.getMinutes())+":"+pad(x.getSeconds()),n=new Date();const B={PageNumber:1,PageSize:100,ProductCode:"p_tcaca",Status:[0,3],PackageEndTimeRangeBegin:fmt(new Date(n.getFullYear(),0,1)),PackageEndTimeRangeEnd:fmt(new Date(n.getFullYear()+100,0,1))};Promise.all([fetch("https://www.codebuddy.cn/billing/meter/get-user-resource-summary",{method:"POST",headers:H,body:"{}"}).then(r=>r.json()),fetch("https://www.codebuddy.cn/v2/billing/meter/get-user-resource",{method:"POST",headers:H,body:JSON.stringify(B)}).then(r=>r.json())]).then(([s,l])=>console.log(JSON.stringify({summary:s,legacy:l}))).catch(()=>console.log(JSON.stringify({error:"fetch-failed"})))'; fi`
