/**
 * 同机多 OS 用户隔离（情形 A）：运行期描述文件（runtime.json）与鉴权原语。
 *
 * - runtime.json 落在当前用户的 CWB_SERVER_HOME（默认 ~/.cwb-server/runtime.json），
 *   目录权限 0700，文件临时写入即指定 0600 并原子 rename（消除 TOCTOU 窗口）。
 * - 鉴权 token 为 256-bit 随机 base64url，使用 timingSafeEqual 校验；
 *   优先从 HTTP Authorization: Bearer <token> 读取（兼容 query ?k= 供 hook URL 使用）。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface RuntimeInfo {
  port: number
  token: string
  uid: number
  pid: number
  version: string
  instanceId: string
  startedAt: string
}

export const RUNTIME_FILENAME = 'runtime.json'

/** 解析 CWB_SERVER_HOME（缺省 ~/.cwb-server） */
export function defaultServerHome(): string {
  const env = process.env['CWB_SERVER_HOME']
  return env !== undefined && env !== '' ? env : join(homedir(), '.cwb-server')
}

/** 生成 256-bit 随机 base64url 鉴权 token */
export function generateAuthToken(): string {
  return randomBytes(32).toString('base64url')
}

/** 确保目录存在且为 0700（显式 chmod 抵消 umask 影响） */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {
    /* 非 POSIX 环境忽略 chmod 错误 */
  }
}

/** 原子写 runtime.json（临时文件创建即 0600 + chmod + rename，无 0644 窗口） */
export function writeRuntimeFile(serverHome: string, info: RuntimeInfo): string {
  ensurePrivateDir(serverHome)
  const target = join(serverHome, RUNTIME_FILENAME)
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, `${JSON.stringify(info, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(tmp, 0o600)
  } catch {
    /* 非 POSIX 环境忽略 chmod 错误 */
  }
  renameSync(tmp, target)
  return target
}

/** 仅当 runtime.json 的 instanceId 与 pid 均匹配当前实例时才删除（防误删新实例文件） */
export function removeRuntimeFileIfOwned(serverHome: string, instanceId: string, pid: number): boolean {
  const target = join(serverHome, RUNTIME_FILENAME)
  try {
    const raw = JSON.parse(readFileSync(target, 'utf8')) as Partial<RuntimeInfo>
    if (raw.instanceId !== instanceId || raw.pid !== pid) return false
    unlinkSync(target)
    return true
  } catch {
    return false
  }
}

/** 恒定时间比较 token */
export function timingSafeTokenEqual(provided: string | null | undefined, expected: string): boolean {
  if (typeof provided !== 'string' || provided.length === 0 || expected.length === 0) return false
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/** 从 HTTP 请求提取 token：优先 Authorization: Bearer <token>，回退 query ?k= */
export function extractAuthToken(req: IncomingMessage): string | null {
  const auth = req.headers['authorization']
  if (typeof auth === 'string') {
    const m = /^Bearer\s+([^\s]+)$/i.exec(auth.trim())
    if (m?.[1]) return m[1]
  }
  const rawUrl = req.url
  if (typeof rawUrl === 'string' && rawUrl.includes('?')) {
    try {
      const k = new URL(rawUrl, 'http://127.0.0.1').searchParams.get('k')
      if (k !== null && k.length > 0) return k
    } catch {
      /* 非法 URL 视为无 token */
    }
  }
  return null
}
