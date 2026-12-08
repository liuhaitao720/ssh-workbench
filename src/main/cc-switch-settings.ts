import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ClaudeCcSwitchView } from '../shared/types'
import type { ConnectionManager } from './ssh/connection-manager'

/**
 * v2.6「使用 cc-switch 配置」只读视图（设计 design/multi-agent-orchestration-v1.html v4）：
 * 读 ~/.claude/settings.json 的 env 段（ANTHROPIC_*——cc-switch 落盘同款结构），
 * 展示生效端点/鉴权形态/主模型/四档映射。**只读、不回传密钥明文**（凭据红线）：
 * authType 仅报配置了哪种鉴权头。
 *
 * 本机走 fs；远程走 SFTP（与 remote-providers 同链）。缺失/损坏 → ok:false。
 */

const SETTINGS_REL = '.claude/settings.json'

/** env 段内我们关心的键（cc-switch 与手动配置共用） */
const KEY_BASE_URL = 'ANTHROPIC_BASE_URL'
const KEY_AUTH_TOKEN = 'ANTHROPIC_AUTH_TOKEN'
const KEY_API_KEY = 'ANTHROPIC_API_KEY'
const KEY_MODEL = 'ANTHROPIC_MODEL'
const KEY_SLOT_OPUS = 'ANTHROPIC_DEFAULT_OPUS_MODEL'
const KEY_SLOT_SONNET = 'ANTHROPIC_DEFAULT_SONNET_MODEL'
const KEY_SLOT_HAIKU = 'ANTHROPIC_DEFAULT_HAIKU_MODEL'
const KEY_SLOT_FABLE = 'ANTHROPIC_DEFAULT_FABLE_MODEL'

/** 解析 settings.json 文本 → 只读视图（本地/远程共用；纯函数可测） */
export function parseCcSwitchSettings(text: string): ClaudeCcSwitchView {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: 'settings.json is not valid JSON' }
  }
  if (typeof parsed !== 'object' || parsed === null) return { ok: false, error: 'settings.json has no env object' }
  const env = (parsed as Record<string, unknown>)['env']
  if (typeof env !== 'object' || env === null) return { ok: false, error: 'settings.json has no env object' }
  const e = env as Record<string, unknown>
  const str = (k: string): string | undefined => {
    const v = e[k]
    return typeof v === 'string' && v !== '' ? v : undefined
  }
  const authToken = str(KEY_AUTH_TOKEN)
  const apiKey = str(KEY_API_KEY)
  return {
    ok: true,
    ...(str(KEY_BASE_URL) !== undefined ? { baseUrl: str(KEY_BASE_URL) } : {}),
    ...(authToken !== undefined || apiKey !== undefined
      ? { authType: authToken !== undefined ? ('auth_token' as const) : ('api_key' as const) }
      : {}),
    ...(str(KEY_MODEL) !== undefined ? { model: str(KEY_MODEL) } : {}),
    ...(str(KEY_SLOT_OPUS) !== undefined ||
    str(KEY_SLOT_SONNET) !== undefined ||
    str(KEY_SLOT_HAIKU) !== undefined ||
    str(KEY_SLOT_FABLE) !== undefined
      ? {
          slots: {
            ...(str(KEY_SLOT_OPUS) !== undefined ? { opus: str(KEY_SLOT_OPUS) } : {}),
            ...(str(KEY_SLOT_SONNET) !== undefined ? { sonnet: str(KEY_SLOT_SONNET) } : {}),
            ...(str(KEY_SLOT_HAIKU) !== undefined ? { haiku: str(KEY_SLOT_HAIKU) } : {}),
            ...(str(KEY_SLOT_FABLE) !== undefined ? { fable: str(KEY_SLOT_FABLE) } : {})
          }
        }
      : {})
  }
}

/** 本机读取：~/.claude/settings.json 缺失/不可读 → ok:false */
export function readLocalCcSwitchSettings(): ClaudeCcSwitchView {
  let text: string
  try {
    text = readFileSync(join(homedir(), SETTINGS_REL), 'utf8')
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  return parseCcSwitchSettings(text)
}

/** 远程读取：VM 侧 ~/.claude/settings.json（SFTP；连接失败/缺失 → ok:false） */
export async function readRemoteCcSwitchSettings(
  mgr: ConnectionManager,
  cid: string
): Promise<ClaudeCcSwitchView> {
  try {
    const r = await mgr.exec(cid, `h=$(printf %s "$HOME"); printf %s "$h"`)
    const home = r.stdout.trim()
    if (r.code !== 0 || home === '') return { ok: false, error: 'remote HOME unavailable' }
    const sftp = await mgr.sftp(cid)
    const buf = await sftp.readFile(`${home}/${SETTINGS_REL}`)
    return parseCcSwitchSettings(buf.toString('utf8'))
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
