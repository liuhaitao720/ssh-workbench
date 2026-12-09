/**
 * Claude CLI 订阅/套餐配额探测（2026-12-09 所有者指令）：
 * 探测到套餐剩余用量与重置时间时，右上角用它替代 token 消耗展示；
 * 探测不到一律返回 unavailable，渲染层静默回退原有 token 消耗展示。
 *
 * 两条探测链（与 claude CLI 实际生效的接入方式一致，settings.json env 优先）：
 * - 中转网关（cc-switch「使用 cc-switch 配置」模式）：读 ~/.claude/settings.json env，
 *   ANTHROPIC_BASE_URL 命中智谱 BigModel（open.bigmodel.cn）→ 用 ANTHROPIC_AUTH_TOKEN
 *   GET {origin}/api/monitor/usage/quota/limit（2026-12-09 实测响应：data.limits[]，
 *   TOKENS_LIMIT unit=3 即 5h 窗 / unit=6 即周窗，percentage=已用百分比，nextResetTime=ms）；
 *   其他中转 host 暂无公开配额接口 → unavailable。
 * - 官方订阅（OAuth）：env CLAUDE_CODE_OAUTH_TOKEN 优先；macOS 先读钥匙串、再读
 *   ~/.claude/.credentials.json 的 accessToken → GET api.anthropic.com/api/oauth/usage。
 *
 * 凭据红线与 codebuddy-credits 相同：token/key 只在本模块内用于一次 HTTPS 请求，
 * 不写入日志、不落盘、不进 IPC 返回值；错误文案也不携带 token 或完整响应体。
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { AgyUsageBucket, ClaudePlanUsageResult } from '../shared/types'
import { parseExpiryMs } from './codebuddy-credits'

const execFileAsync = promisify(execFile)

const ANTHROPIC_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
/** OAuth 访问官方 usage 接口所需的 beta 头（claude /usage 同款） */
const OAUTH_BETA = 'oauth-2025-04-20'
/** 智谱 BigModel 配额接口（相对 origin；cc-switch zhipu 模板同款） */
const BIGMODEL_QUOTA_PATH = '/api/monitor/usage/quota/limit'
const BIGMODEL_HOST = 'open.bigmodel.cn'
const CACHE_TTL_MS = 60_000
const REQUEST_TIMEOUT_MS = 12_000

/** macOS 凭据存钥匙串（ccusage 同款服务名）；Windows/Linux 落 .credentials.json */
const MAC_KEYCHAIN_SERVICE = 'Claude Code-credentials'

export function claudeCredentialsFilePath(): string {
  return join(homedir(), '.claude', '.credentials.json')
}

export function claudeSettingsFilePath(): string {
  return join(homedir(), '.claude', 'settings.json')
}

/** 读取 ~/.claude/settings.json 的 env 帧；缺文件/坏 JSON 返回 null */
export function readClaudeSettingsEnv(settingsPath = claudeSettingsFilePath()): unknown {
  if (!existsSync(settingsPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as { env?: unknown }
    return typeof parsed?.env === 'object' && parsed.env !== null ? parsed.env : null
  } catch {
    return null
  }
}

/** settings.json env 决定的探测源：官方 OAuth / 智谱网关 / 不支持的中转 */
export type ClaudePlanSource =
  | { kind: 'official' }
  | { kind: 'unsupported'; base: string }
  | { kind: 'bigmodel'; origin: string; token: string }

/**
 * 按 settings env 解析探测源（纯函数可测）。BASE_URL 未设 → 官方；
 * 命中智谱 host 且带 AUTH_TOKEN → bigmodel；其他 host → unsupported（无公开配额接口）。
 */
export function parseClaudePlanSource(env: unknown): ClaudePlanSource {
  if (typeof env !== 'object' || env === null) return { kind: 'official' }
  const e = env as Record<string, unknown>
  const base = e['ANTHROPIC_BASE_URL']
  if (typeof base !== 'string' || base === '') return { kind: 'official' }
  const token = e['ANTHROPIC_AUTH_TOKEN']
  if (typeof token !== 'string' || token === '') return { kind: 'unsupported', base }
  try {
    const u = new URL(base)
    if (u.hostname === BIGMODEL_HOST || u.hostname.endsWith(`.${BIGMODEL_HOST}`)) {
      return { kind: 'bigmodel', origin: u.origin, token }
    }
  } catch {
    /* 非法 URL 视为不支持的中转 */
  }
  return { kind: 'unsupported', base }
}

/** 从凭据 JSON 提取 OAuth accessToken（只取内存，不外传原始对象） */
export function parseClaudeOAuthAccessToken(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null) return null
  const oauth = (parsed as Record<string, unknown>)['claudeAiOauth']
  if (typeof oauth !== 'object' || oauth === null) return null
  const token = (oauth as Record<string, unknown>)['accessToken']
  return typeof token === 'string' && token !== '' ? token : null
}

function readTokenFromFile(): string | null {
  const file = claudeCredentialsFilePath()
  if (!existsSync(file)) return null
  try {
    return parseClaudeOAuthAccessToken(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return null
  }
}

async function readTokenFromMacKeychain(): Promise<string | null> {
  if (platform() !== 'darwin') return null
  try {
    const { stdout } = await execFileAsync(
      'security',
      ['find-generic-password', '-s', MAC_KEYCHAIN_SERVICE, '-w'],
      { timeout: 3000 }
    )
    return parseClaudeOAuthAccessToken(JSON.parse(stdout.trim()))
  } catch {
    return null
  }
}

/** 读取本机 Claude OAuth 令牌：env 优先 → macOS 钥匙串 → ~/.claude/.credentials.json */
export async function readClaudeOAuthToken(env = process.env): Promise<string | null> {
  const envToken = env['CLAUDE_CODE_OAUTH_TOKEN']
  if (typeof envToken === 'string' && envToken !== '') return envToken
  return (await readTokenFromMacKeychain()) ?? readTokenFromFile()
}

/** usage/配额接口单个窗口的脱敏形态（仅保留展示所需字段） */
export interface ClaudeUsageWindow {
  utilization?: unknown
  resets_at?: unknown
}

/** 剩余比例 = 1 - utilization，截断到 [0,1] 并消除浮点尾差；utilization 非法返回 null */
export function remainingFractionOf(utilization: unknown): number | null {
  if (typeof utilization !== 'number' || !Number.isFinite(utilization)) return null
  const clamped = Math.min(1, Math.max(0, 1 - utilization))
  return Math.round(clamped * 10_000) / 10_000
}

/** 已用百分比（0..100）→ 剩余比例；非法返回 null */
function remainingFromUsedPercentage(percentage: unknown): number | null {
  if (typeof percentage !== 'number' || !Number.isFinite(percentage)) return null
  return remainingFractionOf(percentage / 100)
}

function toBucket(
  id: string,
  window: '5h' | 'weekly',
  remainingFraction: number | null,
  resetMs: number | null
): AgyUsageBucket | null {
  // 所有者指令：剩余用量与重置时间都要能探测到才替代 token 展示——缺一不入桶
  if (remainingFraction === null || resetMs === null) return null
  return {
    id,
    window,
    remainingFraction,
    resetTime: new Date(resetMs).toISOString()
  }
}

function toBucketOfficial(
  id: string,
  window: '5h' | 'weekly',
  raw: ClaudeUsageWindow | undefined
): AgyUsageBucket | null {
  if (typeof raw !== 'object' || raw === null) return null
  return toBucket(
    id,
    window,
    remainingFractionOf(raw.utilization),
    parseExpiryMs(raw.resets_at)
  )
}

/** BigModel limits[] 单条：TOKENS_LIMIT unit=3 → 5h 窗、unit=6 → 周窗（2026-12-09 实测） */
function toBucketBigModel(id: string, window: '5h' | 'weekly', raw: unknown): AgyUsageBucket | null {
  if (typeof raw !== 'object' || raw === null) return null
  const l = raw as Record<string, unknown>
  if (l['type'] !== 'TOKENS_LIMIT') return null
  return toBucket(
    id,
    window,
    remainingFromUsedPercentage(l['percentage']),
    parseExpiryMs(l['nextResetTime'])
  )
}

/** 官方 usage 响应 → 配额结果：5h 取 five_hour；周优先 seven_day_oauth_apps，缺省兜底 seven_day */
function parseOfficialUsage(root: Record<string, unknown>, fetchedAt: number): ClaudePlanUsageResult {
  const buckets: AgyUsageBucket[] = []
  const b5h = toBucketOfficial('claude-5h', '5h', root['five_hour'] as ClaudeUsageWindow | undefined)
  if (b5h !== null) buckets.push(b5h)
  const apps = root['seven_day_oauth_apps'] as ClaudeUsageWindow | undefined
  const week =
    toBucketOfficial('claude-weekly', 'weekly', apps) ??
    toBucketOfficial('claude-weekly', 'weekly', root['seven_day'] as ClaudeUsageWindow | undefined)
  if (week !== null) buckets.push(week)
  if (buckets.length === 0) {
    return { status: 'unavailable', groups: [], fetchedAt, error: 'no quota windows' }
  }
  return { status: 'ok', groups: [{ name: 'Claude Plan', buckets }], fetchedAt }
}

/** 智谱 BigModel 配额响应 → 配额结果：data.limits[] 挑 5h/周两个 TOKENS_LIMIT；data.level 为套餐档位 */
function parseBigModelUsage(root: Record<string, unknown>, fetchedAt: number): ClaudePlanUsageResult {
  const data = root['data']
  const limits =
    typeof data === 'object' && data !== null && Array.isArray((data as Record<string, unknown>)['limits'])
      ? ((data as Record<string, unknown>)['limits'] as unknown[])
      : []
  const buckets: AgyUsageBucket[] = []
  for (const raw of limits) {
    if (typeof raw !== 'object' || raw === null) continue
    const unit = (raw as Record<string, unknown>)['unit']
    if (unit === 3 && buckets.every((b) => b.window !== '5h')) {
      const b = toBucketBigModel('claude-5h', '5h', raw)
      if (b !== null) buckets.push(b)
    } else if (unit === 6 && buckets.every((b) => b.window !== 'weekly')) {
      const b = toBucketBigModel('claude-weekly', 'weekly', raw)
      if (b !== null) buckets.push(b)
    }
  }
  if (buckets.length === 0) {
    return { status: 'unavailable', groups: [], fetchedAt, error: 'no quota windows' }
  }
  const level = typeof data === 'object' && data !== null ? (data as Record<string, unknown>)['level'] : undefined
  const plan = typeof level === 'string' && level !== '' ? level : undefined
  return {
    status: 'ok',
    groups: [{ name: 'Claude Plan', buckets }],
    fetchedAt,
    ...(plan !== undefined ? { plan } : {})
  }
}

/**
 * 配额响应 → 脱敏结果（纯函数可测）。按响应形态自动分流：
 * data.limits[] → 智谱 BigModel；five_hour/seven_day* → 官方 usage。
 * 无任何有效窗口 → unavailable（UI 回退 token 展示）。
 */
export function parseClaudePlanUsage(json: unknown, fetchedAt = Date.now()): ClaudePlanUsageResult {
  if (typeof json !== 'object' || json === null) {
    return { status: 'unavailable', groups: [], fetchedAt, error: 'bad response' }
  }
  const root = json as Record<string, unknown>
  const data = root['data']
  if (
    typeof data === 'object' &&
    data !== null &&
    Array.isArray((data as Record<string, unknown>)['limits'])
  ) {
    return parseBigModelUsage(root, fetchedAt)
  }
  return parseOfficialUsage(root, fetchedAt)
}

/** 我方主动抛出的、可安全展示给前端的错误（绝不带 token / 响应体） */
class PlanUsageError extends Error {
  constructor(readonly safeMessage: string) {
    super(safeMessage)
  }
}

function errorText(err: unknown): string {
  if (err instanceof PlanUsageError) return err.safeMessage
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' || typeof code === 'number' ? `request ${code}` : 'request failed'
  }
  return 'request failed'
}

async function getJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!res.ok) throw new PlanUsageError(`HTTP ${res.status}`)
  return res.json()
}

const cache = new Map<string, ClaudePlanUsageResult>()
const inFlight = new Map<string, Promise<ClaudePlanUsageResult>>()

/** 测试用：清空缓存 */
export function resetClaudePlanUsageCache(): void {
  cache.clear()
  inFlight.clear()
}

/**
 * 查询套餐配额。本机：settings.json env 定探测源（智谱网关 / 官方 OAuth）；
 * 远程经 execRemote 在 VM 内跑同一段 Node 脚本（脚本内读凭据，凭据不进命令行/日志，
 * 输出仅脱敏后的窗口字段）。forceRefresh 跳过短期缓存。
 */
export async function fetchClaudePlanUsage(opts?: {
  connectionId?: string
  execRemote?: (cid: string, cmd: string) => Promise<{ stdout: string; stderr?: string; code?: number }>
  forceRefresh?: boolean
  /** 测试注入：settings.json env（缺省读本机文件） */
  settingsEnv?: unknown
  /** 测试注入：本机 OAuth 令牌读取（缺省 readClaudeOAuthToken） */
  readToken?: () => Promise<string | null>
}): Promise<ClaudePlanUsageResult> {
  const cid = typeof opts?.connectionId === 'string' && opts.connectionId !== '' ? opts.connectionId : undefined
  const key = cid ?? '__local__'
  const now = Date.now()
  if (opts?.forceRefresh !== true) {
    const hit = cache.get(key)
    if (hit !== undefined && now - hit.fetchedAt < CACHE_TTL_MS) return hit
  }
  const running = inFlight.get(key)
  if (running !== undefined) return running

  const task = (async (): Promise<ClaudePlanUsageResult> => {
    try {
      let usageJson: unknown
      if (cid !== undefined) {
        if (opts?.execRemote === undefined) throw new PlanUsageError('no remote exec')
        const r = await opts.execRemote(cid, REMOTE_SCRIPT)
        const out = r.stdout ?? ''
        const jsonStart = out.indexOf('{')
        if (jsonStart < 0) throw new PlanUsageError('bad remote output')
        const parsed = JSON.parse(out.slice(jsonStart)) as {
          usage?: unknown
          needLogin?: boolean
          error?: string
        }
        if (parsed.needLogin === true) {
          return { status: 'need-login', groups: [], fetchedAt: Date.now() }
        }
        if (typeof parsed.error === 'string' && parsed.error !== '') throw new PlanUsageError(parsed.error)
        usageJson = parsed.usage
      } else {
        const source = parseClaudePlanSource(opts?.settingsEnv !== undefined ? opts.settingsEnv : readClaudeSettingsEnv())
        if (source.kind === 'bigmodel') {
          usageJson = await getJson(`${source.origin}${BIGMODEL_QUOTA_PATH}`, {
            Authorization: `Bearer ${source.token}`
          })
        } else if (source.kind === 'unsupported') {
          return { status: 'unavailable', groups: [], fetchedAt: Date.now(), error: 'unsupported gateway' }
        } else {
          const token = await (opts?.readToken ?? readClaudeOAuthToken)()
          if (token === null) return { status: 'need-login', groups: [], fetchedAt: Date.now() }
          usageJson = await getJson(ANTHROPIC_USAGE_URL, {
            Authorization: `Bearer ${token}`,
            'anthropic-beta': OAUTH_BETA,
            'User-Agent': 'claude-cli'
          })
        }
      }
      const result = parseClaudePlanUsage(usageJson)
      if (result.status === 'ok') cache.set(key, result)
      return result
    } catch (err) {
      return { status: 'unavailable', groups: [], fetchedAt: Date.now(), error: errorText(err) }
    } finally {
      inFlight.delete(key)
    }
  })()
  inFlight.set(key, task)
  return task
}

/**
 * 远程 VM 内执行的 node -e 载荷（导出供集成测试真实执行）：settings.json env 命中智谱
 * 网关（hostname 精确匹配，与本机 parseClaudePlanSource 口径一致）→ 查配额接口；否则走
 * 官方 OAuth 链。脚本内读凭据，凭据不进命令行/日志；输出仅脱敏窗口字段供本机解析。
 * 红线：fetch 分支禁止同步 process.exit——fetch 尚未完成就退出会导致进程无输出、远程
 * 探测永远失败（2026-12-09 评审发现并修复的历史缺陷）；仅 needLogin 分支在同步输出后
 * 立即退出，fetch 分支由事件循环在请求结束后自然退出。
 */
export const REMOTE_NODE_SCRIPT = `const fs=require("fs"),p=require("path"),h=require("os").homedir();const done=o=>console.log(JSON.stringify(o));let gw=null,tk=null;try{const s=JSON.parse(fs.readFileSync(p.join(h,".claude","settings.json"),"utf8"));const e=s&&s.env||{};const b=e.ANTHROPIC_BASE_URL,t=e.ANTHROPIC_AUTH_TOKEN;if(typeof b==="string"&&typeof t==="string"&&t!==""){const u=new URL(b);if(u.hostname==="open.bigmodel.cn"||u.hostname.endsWith(".open.bigmodel.cn")){gw=u.origin;tk=t}}}catch(e){}if(gw!==null){fetch(gw+"/api/monitor/usage/quota/limit",{headers:{Accept:"application/json",Authorization:"Bearer "+tk}}).then(r=>{if(!r.ok){done({error:"HTTP "+r.status});return null}return r.json()}).then(j=>{if(j)done({usage:j})}).catch(()=>done({error:"fetch-failed"}))}let t=null;try{const c=JSON.parse(fs.readFileSync(p.join(h,".claude",".credentials.json"),"utf8"));t=c&&c.claudeAiOauth&&c.claudeAiOauth.accessToken}catch(e){}if(!t){done({needLogin:true});process.exit(0)}fetch("https://api.anthropic.com/api/oauth/usage",{headers:{Accept:"application/json",Authorization:"Bearer "+t,"anthropic-beta":"oauth-2025-04-20"}}).then(r=>{if(!r.ok){done({error:"HTTP "+r.status});return null}return r.json()}).then(j=>{if(j)done({usage:j})}).catch(()=>done({error:"fetch-failed"}))`

/** 远程 VM 内定位 node（含 nvm 安装路径）后以 -e 执行 REMOTE_NODE_SCRIPT 的 shell 包装 */
const REMOTE_SCRIPT = `NODE_BIN=$(command -v node 2>/dev/null || true); if [ -z "$NODE_BIN" ]; then for n in "$HOME"/.nvm/versions/node/*/bin/node /usr/local/bin/node /usr/bin/node; do [ -x "$n" ] && NODE_BIN="$n" && break; done; fi; if [ -z "$NODE_BIN" ]; then echo '{"error":"node-not-found"}'; else "$NODE_BIN" -e '${REMOTE_NODE_SCRIPT}'; fi`
