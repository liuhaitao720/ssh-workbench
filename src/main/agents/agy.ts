/**
 * Antigravity CLI（agy）适配器（v2.4.6）：
 * agy 没有 --session-id / -n；会话按 --project <taskId> 隔离，恢复用 --project <taskId> -c。
 * 真机 spike 已验证 -c 在该 project 范围内续接（非全局最近），且新项目名自动创建。
 * 不写 Claude hooks/settings、不注入 provider env；状态灯走既有字节兜底（无待答复红）。
 */
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type {
  AgentAdapter,
  AgentLoginState,
  AgentSpawnArgsCtx,
  AgentUsageSnapshot
} from '../../shared/types'
import { IS_WIN, mergeAugmentedPath } from '../platform'

const execFileAsync = promisify(execFile)

let binCache: string | null = null

/** 解析 agy 可执行：where/which 命中优先，裸名交 PATH 语义兜底（官方安装器落 agy.exe） */
export async function resolveAgyCommand(): Promise<string> {
  if (binCache !== null) return binCache
  let resolved = 'agy'
  try {
    const { stdout } = IS_WIN
      ? await execFileAsync('where', ['agy'], { timeout: 5000 })
      : await execFileAsync('which', ['-a', 'agy'], { timeout: 5000 })
    resolved =
      stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s !== '')[0] ?? 'agy'
  } catch {
    /* 无命中/超时——保留裸名 */
  }
  binCache = resolved
  return resolved
}

/** 仅测试用：复位可执行缓存 */
export function resetAgyCommandCache(): void {
  binCache = null
}

/** agy 子进程环境：TERM/COLORTERM + 增强 PATH；平台 Auth 在 CLI 自己的 TUI 完成 */
export function buildAgyEnv(): Record<string, string> {
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<
    string,
    string
  >
  mergeAugmentedPath(env)
  return env
}

/** 受控 CLI 命令白名单首 token（agy / agy.exe，裸名或路径形态） */
export function isAgyCliToken(token: string): boolean {
  if (token === 'agy') return true
  const base = token.split(/[\\/]/).pop() ?? token
  return base === 'agy' || base === 'agy.exe'
}

const AGY_SUBCOMMANDS = new Set([
  'acp',
  'agent',
  'agents',
  'changelog',
  'conversations',
  'help',
  'install',
  'mcp',
  'mic-serve',
  'models',
  'plugin',
  'plugins',
  'remote-control',
  'update',
  'usage'
])

/** agy 无工作台可用的 jsonl usage 格式：返回固定不存在的路径，用量读取落空快照 */
export function sessionFileForAgy(sessionId: string): string {
  return join(
    homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    sessionId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  )
}

export const agyAdapter: AgentAdapter = {
  id: 'agy',
  displayName: 'Antigravity CLI (agy)',

  async resolveBin(): Promise<string> {
    return resolveAgyCommand()
  },

  buildArgs(ctx: AgentSpawnArgsCtx): string[] {
    return [
      '--project',
      ctx.sessionId,
      ...(ctx.resume === true ? ['-c'] : []),
      ...(ctx.model !== undefined && ctx.model !== '' ? ['--model', ctx.model] : []),
      ...(ctx.skipPermissions === true ? ['--dangerously-skip-permissions'] : [])
    ]
  },

  buildEnv(): Record<string, string> {
    return buildAgyEnv()
  },

  envDenylist(): readonly string[] {
    return [] // agy 不读取 ANTHROPIC_*，无需剥离
  },

  sessionIdFlag(): string {
    return '--project'
  },

  remoteBin(): string {
    return 'agy' // VM 需自备 agy 且已登录；CWB_REMOTE_AGY_BIN 由运维缝覆盖
  },

  sessionFile(_cwd: string, sessionId: string): string {
    return sessionFileForAgy(sessionId)
  },

  parseUsageLine(_line: string): AgentUsageSnapshot | null {
    return null
  },

  modelSwitchCommand(model: string): string {
    return `/model ${model}\r`
  },

  autoCompact(): boolean {
    return true
  },

  compactCommand(instruction: string): string {
    return `/compact ${instruction}\r`
  },

  selfCheckId(): string {
    return 'agy'
  },

  validateCliCommand(tokens: readonly string[]): boolean {
    return (
      tokens.length > 1 &&
      isAgyCliToken(tokens[0] ?? '') &&
      AGY_SUBCOMMANDS.has(tokens[1] ?? '')
    )
  },

  async detectLogin(): Promise<AgentLoginState> {
    // 登录在 agy 自己的 TUI 完成；不主动探测，保持 unknown
    return 'unknown'
  }
}
