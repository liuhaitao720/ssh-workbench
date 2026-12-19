import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { redactMirrorOutput } from './git-mirror'
import type { DiffFileDetail, DiffFileEntry, DiffHunk, DiffListResult } from '../shared/types'

/**
 * v2.0.2 git diff 审查数据层（纯函数解析 + 命令执行分离，均导出供单测）。
 *
 * 命令面（本地=execFile git / 远程=connection.exec 同命令串）：
 * - 清单：`git status --porcelain`（状态+路径，含未跟踪）+ `git diff HEAD --numstat`
 *   （+/- 行数；合并键=路径）；
 * - 详情：`git diff HEAD --no-color -U3 -- <path>`（统一 diff 解析）。
 *
 * 防御：单文件 diff 输出 >2MB 或解析行 >4000 → truncated（渲染层提示）；
 * 二进制（"Binary files ... differ"）→ binary=true 无 hunks；解析失败不抛——
 * 返回空 hunks（审查是增值功能，脏数据不炸主流程）。
 */

const execFileAsync = promisify(execFile)

/** 单文件 diff 输出字节上限（超过即截断标记） */
const MAX_DIFF_BYTES = 2 * 1024 * 1024
/** 单文件解析行数上限 */
const MAX_DIFF_LINES = 4_000
/** 本地 git 命令默认超时（防认证/网络挂死锁死 UI） */
const DEFAULT_GIT_TIMEOUT_MS = 120_000

/** 远程命令构造（非交互 bash -lc 避免 .bashrc 欢迎语污染输出；关闭 quotepath 与终端提示） */
export function gitCommand(dir: string, args: string[]): string {
  const full = `GIT_TERMINAL_PROMPT=0 git -C ${posixQuote(dir)} -c core.quotepath=false --no-pager ${args.map(posixQuote).join(' ')}`
  return `bash -lc ${posixQuote(full)}`
}

/** POSIX 单引号转义（内嵌单引号→ '\''） */
export function posixQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`
}

/** 脱敏 URL 内嵌凭据（scheme://user:pass@host → scheme://***@host）与显式密码 */
export function redactGitOutput(text: string, secrets: readonly string[] = []): string {
  const urlRedacted = text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, '$1***@')
  return redactMirrorOutput(urlRedacted, secrets)
}

/** 解码 git 引号与八进制转义路径（兜底 core.quotepath=true 场景下的中文路径） */
export function unquoteGitPath(raw: string): string {
  const trimmed = raw.trimEnd()
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return trimmed
  }
  const inner = trimmed.slice(1, -1)
  const bytes: number[] = []
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (ch !== '\\' || i + 1 >= inner.length) {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const next = inner[i + 1]!
    if (next >= '0' && next <= '7' && i + 3 < inner.length && /^[0-7]{3}$/.test(inner.slice(i + 1, i + 4))) {
      bytes.push(parseInt(inner.slice(i + 1, i + 4), 8))
      i += 3
      continue
    }
    i += 1
    if (next === 'n') bytes.push(0x0a)
    else if (next === 'r') bytes.push(0x0d)
    else if (next === 't') bytes.push(0x09)
    else if (next === '"' || next === '\\') bytes.push(next.charCodeAt(0))
    else bytes.push(...Buffer.from(next, 'utf8'))
  }
  return Buffer.from(bytes).toString('utf8')
}

/**
 * 解析 numstat 路径（兼容改名格式：`src/{old.ts => new.ts}`、`old.ts => new.ts` 与引号路径）
 */
export function parseNumstatPath(raw: string): string {
  const p = unquoteGitPath(raw)
  const brace = /^(.*)\{[^}]* => ([^}]*)\}(.*)$/.exec(p)
  if (brace !== null) {
    return `${brace[1]!}${brace[2]!}${brace[3]!}`.replace(/\/+/g, '/').replace(/^\//, '')
  }
  const arrow = p.indexOf(' => ')
  if (arrow >= 0) {
    return unquoteGitPath(p.slice(arrow + 4))
  }
  return p
}

/** 判定 porcelain XY 是否为未解决合并冲突状态 */
export function isConflictXY(xy: string): boolean {
  return (
    xy === 'UU' ||
    xy === 'AA' ||
    xy === 'DD' ||
    xy === 'AU' ||
    xy === 'UA' ||
    xy === 'DU' ||
    xy === 'UD'
  )
}

/** git status --porcelain 行 → 状态字母（XY → 展示口径） */
function statusOf(xy: string): DiffFileEntry['status'] {
  if (isConflictXY(xy)) return 'C'
  if (xy.includes('R')) return 'R'
  if (xy.includes('A')) return 'A'
  if (xy.includes('D')) return 'D'
  if (xy === '??') return 'U'
  return 'M'
}

/**
 * 解析 `git status --porcelain` 输出（行模式，兼容 CRLF、引号和八进制转义路径）。
 * 重命名行 `R  old -> new`。
 */
export function parsePorcelainStatus(out: string): DiffFileEntry[] {
  const entries: DiffFileEntry[] = []
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trimEnd()
    if (line === '') continue
    if (line.length < 4) continue
    const xy = line.slice(0, 2)
    const rest = line.slice(3)
    const arrow = rest.indexOf(' -> ')
    if (arrow >= 0) {
      entries.push({
        path: unquoteGitPath(rest.slice(arrow + 4)),
        status: statusOf(xy),
        oldPath: unquoteGitPath(rest.slice(0, arrow))
      })
    } else {
      entries.push({ path: unquoteGitPath(rest), status: statusOf(xy) })
    }
  }
  return entries
}

/** 解析 `git diff HEAD --numstat` 输出（add\tdel\tpath；二进制= `-\t-\t`；支持改名路径） */
export function parseNumstat(out: string): Map<string, { add?: number; del?: number }> {
  const m = new Map<string, { add?: number; del?: number }>()
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trimEnd()
    if (line === '') continue
    const [a, d, ...pathParts] = line.split('\t')
    const rawPath = pathParts.join('\t')
    if (rawPath === '') continue
    const path = parseNumstatPath(rawPath)
    m.set(path, {
      ...(a !== '-' && /^\d+$/.test(a) ? { add: Number(a) } : {}),
      ...(d !== '-' && /^\d+$/.test(d) ? { del: Number(d) } : {})
    })
  }
  return m
}

/** 清单合成：porcelain 状态 + numstat 行数（未跟踪无数值） */
export function buildDiffList(porcelain: string, numstat: string): DiffListResult {
  const counts = parseNumstat(numstat)
  const files = parsePorcelainStatus(porcelain).map((e) => ({
    ...e,
    ...(counts.get(e.path) ?? {})
  }))
  return { base: 'HEAD', files }
}

/** 单个统一 diff 文件段（自 `diff --git` 起至下一个或文末）→ hunks */
export function parseUnifiedDiff(out: string): { hunks: DiffHunk[]; binary: boolean; truncated: boolean } {
  if (/^Binary files .* differ$/m.test(out) || out.includes('\nBinary files ')) {
    return { hunks: [], binary: true, truncated: false }
  }
  const hunks: DiffHunk[] = []
  let current: DiffHunk | null = null
  let oldNo = 0
  let newNo = 0
  let lineCount = 0
  let truncated = false
  for (const raw of out.split('\n')) {
    if (truncated) break
    if (raw.startsWith('@@')) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      if (m !== null) {
        oldNo = Number(m[1])
        newNo = Number(m[2])
        current = { header: raw, lines: [] }
        hunks.push(current)
        continue
      }
    }
    if (current === null) continue // diff --git / index / --- / +++ 头部行
    if (raw.startsWith('+')) {
      current.lines.push({ type: 'add', newNo, text: raw.slice(1) })
      newNo += 1
    } else if (raw.startsWith('-')) {
      current.lines.push({ type: 'del', oldNo, text: raw.slice(1) })
      oldNo += 1
    } else if (raw.startsWith('\\')) {
      continue // "\ No newline at end of file" 注释行
    } else {
      current.lines.push({ type: 'ctx', oldNo, newNo, text: raw.slice(1) })
      oldNo += 1
      newNo += 1
    }
    lineCount += 1
    if (lineCount >= MAX_DIFF_LINES) truncated = true
  }
  return { hunks, binary: false, truncated }
}

/** git 输出 → 单文件详情（字节上限先行截断） */
export function diffDetailOf(path: string, status: DiffFileEntry['status'], out: string): DiffFileDetail {
  const clipped = out.length > MAX_DIFF_BYTES
  const { hunks, binary, truncated } = parseUnifiedDiff(clipped ? out.slice(0, MAX_DIFF_BYTES) : out)
  return { path, status, binary, truncated: truncated || clipped, hunks }
}

/** 命令执行端口：本地 execFile / 远程 connection.exec（stdout 字符串出参） */
export interface GitRunner {
  run(args: string[]): Promise<string>
}

export interface LocalGitRunnerOptions {
  env?: Record<string, string>
  prefixArgs?: readonly string[]
  secrets?: readonly string[]
  timeoutMs?: number
}

function isRunnerOptions(v: Record<string, string> | LocalGitRunnerOptions | undefined): v is LocalGitRunnerOptions {
  if (v === undefined) return false
  return 'env' in v || 'prefixArgs' in v || 'secrets' in v || 'timeoutMs' in v
}

/**
 * 本地 runner（execFile git，无 shell——路径含空格安全由参数数组保证）。
 * 默认注入 `-c core.quotepath=false`、非交互防挂死 env、超时保护与凭据脱敏。
 */
export function localGitRunner(
  dir: string,
  envOrOpts?: Record<string, string> | LocalGitRunnerOptions
): GitRunner {
  const opts: LocalGitRunnerOptions = isRunnerOptions(envOrOpts)
    ? envOrOpts
    : envOrOpts !== undefined
      ? { env: envOrOpts }
      : {}
  const baseEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...(opts.env ?? {}),
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never'
  }
  const prefix = opts.prefixArgs ?? []
  const secrets = opts.secrets ?? []
  const timeout = opts.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS
  return {
    async run(args) {
      try {
        const { stdout } = await execFileAsync(
          'git',
          [...prefix, '-C', dir, '-c', 'core.quotepath=false', '--no-pager', ...args],
          {
            maxBuffer: MAX_DIFF_BYTES * 4,
            timeout,
            windowsHide: true,
            env: baseEnv
          }
        )
        return stdout
      } catch (err) {
        throw new Error(redactGitOutput(stderrMessage(err), secrets))
      }
    }
  }
}

/** 远程 runner（连接 exec——ipc 注入；命令串经 gitCommand 包装；非零退出码转抛并脱敏） */
export function remoteGitRunner(
  dir: string,
  exec: (cmd: string) => Promise<{ code: number; stdout: string; stderr: string }>
): GitRunner {
  return {
    async run(args) {
      const r = await exec(gitCommand(dir, args))
      if (r.code !== 0) {
        const msg = r.stderr.trim() !== '' ? r.stderr.trim() : `git exit ${r.code}`
        throw new Error(redactGitOutput(msg))
      }
      return r.stdout
    }
  }
}

function stderrMessage(err: unknown): string {
  const e = err as { stderr?: string; message?: string; killed?: boolean; signal?: string }
  if (e.killed === true && (e.stderr === undefined || e.stderr.trim() === '')) {
    return 'git command timed out'
  }
  return (typeof e.stderr === 'string' && e.stderr.trim() !== '' ? e.stderr.trim() : undefined) ??
    (e.message ?? String(err))
}

/** 解析 `git status --porcelain` 的暂存/未暂存双态（X 列=index，Y 列=worktree） */
export function parsePorcelainStagedMap(out: string): Map<string, { staged: boolean; unstaged: boolean }> {
  const m = new Map<string, { staged: boolean; unstaged: boolean }>()
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trimEnd()
    if (line.length < 4) continue
    const x = line[0]!
    const y = line[1]!
    const rest = line.slice(3)
    const arrow = rest.indexOf(' -> ')
    const path = unquoteGitPath(arrow >= 0 ? rest.slice(arrow + 4) : rest)
    const isUntracked = x === '?' && y === '?'
    m.set(path, {
      staged: !isUntracked && x !== ' ',
      unstaged: isUntracked || y !== ' '
    })
  }
  return m
}

/** 清单（状态 + 行数两次往返合成，附暂存/未暂存标记） */
export async function getDiffList(runner: GitRunner): Promise<DiffListResult> {
  const porcelain = await runner.run(['status', '--porcelain'])
  let numstat = ''
  try {
    numstat = await runner.run(['diff', 'HEAD', '--numstat'])
  } catch {
    // 空仓库（无 HEAD）：回退读取暂存区 numstat
    numstat = await runner.run(['diff', '--cached', '--numstat']).catch(() => '')
  }
  const stagedMap = parsePorcelainStagedMap(porcelain)
  const res = buildDiffList(porcelain, numstat)
  return {
    ...res,
    files: res.files.map((f) => {
      const st = stagedMap.get(f.path)
      return st !== undefined ? { ...f, staged: st.staged, unstaged: st.unstaged } : f
    })
  }
}

/**
 * 单文件详情：
 * - staged === true → `diff --cached`（仅看暂存区，解决 MM 混淆且原生支持无 HEAD 空仓库）
 * - staged === false → `diff`（仅看工作区未暂存改动）
 * - staged === undefined → `diff HEAD`（旧调用兼容；空仓库无 HEAD 自动回退 `--cached`）
 */
export async function getDiffFile(
  runner: GitRunner,
  path: string,
  status: DiffFileEntry['status'],
  staged?: boolean
): Promise<DiffFileDetail> {
  let out: string
  if (staged === true) {
    out = await runner.run(['diff', '--cached', '--no-color', '-U3', '--', path])
  } else if (staged === false) {
    out = await runner.run(['diff', '--no-color', '-U3', '--', path])
  } else {
    try {
      out = await runner.run(['diff', 'HEAD', '--no-color', '-U3', '--', path])
    } catch {
      out = await runner.run(['diff', '--cached', '--no-color', '-U3', '--', path])
    }
  }
  return diffDetailOf(path, status, out)
}
