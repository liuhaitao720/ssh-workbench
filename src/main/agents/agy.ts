/**
 * Antigravity CLI（agy）适配器（v2.4.6）：
 * agy 没有 --session-id / -n；会话按 --project <taskId> 隔离，恢复用 --project <taskId> -c。
 * 真机 spike 已验证 -c 在该 project 范围内续接（非全局最近），且新项目名自动创建。
 * 不写 Claude hooks/settings、不注入 provider env；状态灯走既有字节兜底（无待答复红）。
 */
import { execFile } from 'node:child_process'
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type {
  AgentAdapter,
  AgentLoginState,
  AgentSpawnArgsCtx,
  AgentUsageSnapshot
} from '../../shared/types'
import { usageSampleKey } from '../../shared/usage-sample-key'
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

/** agy 会话 transcript.jsonl 路径（目录名为 CLI 生成的 conversationId） */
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

export function agyHistoryFile(): string {
  return join(homedir(), '.gemini', 'antigravity-cli', 'history.jsonl')
}

function normalizeAgyWorkspace(p: string, caseInsensitive = IS_WIN): string {
  const norm = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return caseInsensitive ? norm.toLowerCase() : norm
}

/**
 * 解析 agy transcript.jsonl 单行用量（type='PLANNER_RESPONSE'）：
 * - 上下文真实占用 = input_tokens + cache_read_tokens
 * - requestTokens = input_tokens（非缓存增量输入，用于基线与新增量成本观测）
 * - sampleKey = step_index 去重，避免 2s 轮询重复采样
 */
export function parseAgyUsageLine(line: string): AgentUsageSnapshot | null {
  if (line === '' || !line.includes('PLANNER_RESPONSE')) return null
  try {
    const o = JSON.parse(line) as {
      type?: string
      step_index?: number
      created_at?: string
      model?: string
      input_tokens?: number
      cache_read_tokens?: number
      output_tokens?: number
    }
    if (o.type !== 'PLANNER_RESPONSE') return null
    const hasInput = typeof o.input_tokens === 'number' && Number.isFinite(o.input_tokens)
    const hasCache = typeof o.cache_read_tokens === 'number' && Number.isFinite(o.cache_read_tokens)
    if (!hasInput && !hasCache) return null
    const input = hasInput ? Math.max(0, o.input_tokens!) : 0
    const cacheRead = hasCache ? Math.max(0, o.cache_read_tokens!) : 0
    const output =
      typeof o.output_tokens === 'number' && Number.isFinite(o.output_tokens)
        ? Math.max(0, o.output_tokens)
        : undefined
    return {
      tokens: input + cacheRead,
      model: typeof o.model === 'string' && o.model !== '' ? o.model : null,
      sampleKey:
        typeof o.step_index === 'number' && Number.isFinite(o.step_index)
          ? `agy-step-${o.step_index}`
          : usageSampleKey(line, undefined, undefined, o.created_at),
      requestTokens: input,
      ...(output !== undefined ? { outputTokens: output } : {}),
      cacheReadTokens: cacheRead
    }
  } catch {
    return null
  }
}

const HISTORY_TAIL_BYTES = 256 * 1024

/**
 * 从 agy history.jsonl 反查当前工作区（cwd）在任务创建后生成的 conversationId。
 * 排除已被其它任务认领的 conversationId，并校验对应 transcript.jsonl 存在。
 */
export function resolveAgyConversationId(opts: {
  cwd: string
  createdAtMs: number
  excludeIds?: ReadonlySet<string>
  historyFile?: string
  hasTranscript?: (conversationId: string) => boolean
  caseInsensitive?: boolean
}): string | null {
  const file = opts.historyFile ?? agyHistoryFile()
  if (!existsSync(file)) return null
  let text = ''
  try {
    const size = statSync(file).size
    if (size <= 0) return null
    const len = Math.min(size, HISTORY_TAIL_BYTES)
    const buf = Buffer.alloc(len)
    const fd = openSync(file, 'r')
    try {
      readSync(fd, buf, 0, len, size - len)
    } finally {
      closeSync(fd)
    }
    text = buf.toString('utf8')
  } catch {
    return null
  }
  const ci = opts.caseInsensitive ?? IS_WIN
  const target = normalizeAgyWorkspace(opts.cwd, ci)
  if (target === '') return null
  const checkTranscript = opts.hasTranscript ?? ((id: string) => existsSync(sessionFileForAgy(id)))
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? ''
    if (line === '' || !line.includes('"conversationId"')) continue
    try {
      const o = JSON.parse(line) as {
        timestamp?: number
        workspace?: string
        conversationId?: string
      }
      if (typeof o.conversationId !== 'string' || o.conversationId === '') continue
      if (opts.excludeIds?.has(o.conversationId) === true) continue
      if (typeof o.workspace !== 'string') continue
      if (normalizeAgyWorkspace(o.workspace, ci) !== target) continue
      if (
        opts.createdAtMs > 0 &&
        typeof o.timestamp === 'number' &&
        o.timestamp < opts.createdAtMs - 10_000
      ) {
        continue
      }
      if (!checkTranscript(o.conversationId)) continue
      return o.conversationId
    } catch {
      continue
    }
  }
  return null
}

export const agyAdapter: AgentAdapter = {
  id: 'agy',
  displayName: 'Antigravity CLI (agy)',

  async resolveBin(): Promise<string> {
    return resolveAgyCommand()
  },

  buildArgs(ctx: AgentSpawnArgsCtx): string[] {
    // v2.6：permissionMode 仅 default/bypass 两档（UI 过滤）——bypass 等价旧 skip
    return [
      '--project',
      ctx.sessionId,
      ...(ctx.resume === true ? ['-c'] : []),
      ...(ctx.model !== undefined && ctx.model !== '' ? ['--model', ctx.model] : []),
      ...(ctx.skipPermissions === true || ctx.permissionMode === 'bypass'
        ? ['--dangerously-skip-permissions']
        : [])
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

  parseUsageLine(line: string): AgentUsageSnapshot | null {
    return parseAgyUsageLine(line)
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
