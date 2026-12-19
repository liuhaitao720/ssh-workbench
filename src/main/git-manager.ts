/**
 * v2.2.5 Git 分支与修改记录管理（用户需求 2026-11-23，IDEA Git 工具窗式）。
 *
 * 纯逻辑层：命令构造（args 数组——本地/远程 GitRunner 同构，引号安全由
 * gitCommand/参数数组保证）+ 输出解析 + 白名单校验。执行编排函数接收
 * GitRunner（main 侧 ipc 组合根按项目 connectionId 分派本地/远程）。
 *
 * 全部功能用 git 自带命令：
 * - 状态：for-each-ref（分支+upstream+track）/ branch --show-current /
 *   remote -v / stash list / status --porcelain
 * - 日志：log --graph --all --pretty（\x1f 字段分隔；graph 前缀原样保留——
 *   渲染层按字符画竖线/点/斜线，保留 git 真实拓扑含分叉合并曲线）
 * - 详情：show --name-status + --numstat（合并出 ±行数与改名）
 * - 动作：switch / switch -c / merge（--ff-only|--no-ff）/ pull（--rebase|
 *   --ff-only）/ push（-f 弹窗确认在 renderer）/ branch -d / cherry-pick /
 *   stash push|pop|apply|drop / remote add|set-url|remove
 *
 * 安全口径：ref/名称/hash/URL 白名单校验后才进 args（防选项注入/路径穿越）；
 * 危险动作（-D/-f/push/drop/remove）的确认弹窗在 renderer。
 */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isConflictXY, parseNumstatPath, posixQuote, unquoteGitPath, type GitRunner } from './git-diff'
import type {
  DiffFileEntry,
  GitBranchInfo,
  GitFileStatus,
  GitCommitFileInfo,
  GitCommitInfo,
  GitInProgressOp,
  GitMergeMode,
  GitPullMode,
  GitRemoteInfo,
  GitRepoEntry,
  GitRepoStatus,
  GitStashInfo
} from '../shared/types'

// ── 白名单校验 ────────────────────────────────────────────────────────

/** ref 名（分支/tag，含 origin/x、a/b-c）：字母数字._/- 且不穿透 */
export function isSafeRef(ref: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(ref) &&
    !ref.includes('..') &&
    !ref.includes(' ') &&
    !ref.startsWith('-')
  )
}

/** 提交 hash（7-40 位 hex） */
export function isSafeHash(h: string): boolean {
  return /^[0-9a-f]{7,40}$/i.test(h)
}

/** 远程名（origin 等） */
export function isSafeRemoteName(n: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(n)
}

/** 远程 URL：http(s)/ssh 协议头或任意安全用户名的 scp 形式（如 git@/ubuntu@host:repo.git） */
export function isSafeRemoteUrl(u: string): boolean {
  return (
    /^https?:\/\/\S{3,500}$/.test(u) ||
    /^ssh:\/\/\S{3,500}$/.test(u) ||
    /^[A-Za-z0-9._-]+@[A-Za-z0-9._:[\]-]+:\S{1,400}$/.test(u)
  )
}

// ── 命令构造（args 数组）──────────────────────────────────────────────

/** 分支清单（本地+远程，含 upstream、track 与首行主题；refname 全名判归属——本地分支名可含 /） */
export function branchesArgs(): string[] {
  return [
    'for-each-ref',
    '--format=%(refname)%09%(refname:short)%09%(upstream:short)%09%(upstream:track)%09%(objectname:short)%09%(contents:subject)',
    'refs/heads',
    'refs/remotes'
  ]
}

/** 当前分支（detached HEAD → 空串；调用方回落 rev-parse --short HEAD） */
export function currentBranchArgs(): string[] {
  return ['branch', '--show-current']
}

export function detachedHeadArgs(): string[] {
  return ['rev-parse', '--short', 'HEAD']
}

/**
 * graph 日志（\x1f 字段分隔；graph ASCII 前缀原样保留）。
 * v2.2.7（用户需求）：branch 给定=只看该分支可达提交（`git log <branch>`，
 * 本地/远程 ref 均可）；缺省=--all 全分支混排。
 */
export function logArgs(limit: number, branch?: string): string[] {
  return [
    'log',
    '--graph',
    ...(branch !== undefined && branch !== '' ? [branch] : ['--all']),
    `--date=iso8601-strict`,
    `--pretty=format:%x1f%H%x1f%h%x1f%an%x1f%ad%x1f%s%x1f%D`,
    '-n',
    String(limit)
  ]
}

/** 提交详情（消息全文 + 变更文件状态行） */
export function commitDetailArgs(hash: string): string[] {
  // v2.2.5 修复（用户实测 merge 提交无文件清单）：-m --first-parent——合并提交显示
  // 相对第一父的变更（git show 默认对 merge 不输出 name-status）；普通提交无影响
  return ['show', '-m', '--first-parent', '--pretty=format:%H%x1f%an%x1f%ad%x1f%B', '--name-status', '--no-color', hash]
}

/** 提交详情（±行数——numstat 与 name-status 按路径对齐） */
export function commitNumstatArgs(hash: string): string[] {
  return ['show', '-m', '--first-parent', '--pretty=format:', '--numstat', '--no-color', hash]
}

/** 单文件在指定提交的 diff 文本（复用 parseUnifiedDiff 渲染） */
export function commitFileDiffArgs(hash: string, path: string): string[] {
  return ['show', '-m', '--first-parent', '--no-color', '-U3', '--pretty=format:', hash, '--', path]
}

export function stashListArgs(): string[] {
  return ['stash', 'list', '--pretty=format:%gd%x1f%h%x1f%s']
}

// ── 解析 ──────────────────────────────────────────────────────────────

/** `ahead 2, behind 3` / `ahead 1` / `behind 4` → 数值 */
export function parseTrack(track: string): { ahead?: number; behind?: number } {
  const ahead = /ahead (\d+)/.exec(track)
  const behind = /behind (\d+)/.exec(track)
  return {
    ...(ahead !== null ? { ahead: Number(ahead[1]) } : {}),
    ...(behind !== null ? { behind: Number(behind[1]) } : {})
  }
}

export function parseBranches(out: string, current: string): GitBranchInfo[] {
  const list: GitBranchInfo[] = []
  for (const line of out.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const [refname, name, upstream, track, short] = line.split('\t')
    if (refname === undefined || name === undefined || name === '') continue
    list.push({
      name,
      isRemote: refname.startsWith('refs/remotes/'),
      ...(upstream !== undefined && upstream !== '' ? { upstream } : {}),
      ...(track !== undefined && track !== '' ? parseTrack(track) : {}),
      short: short ?? ''
    })
  }
  // 当前分支置顶（本地组内）
  list.sort((a, b) => {
    if (a.name === current) return -1
    if (b.name === current) return 1
    return a.name.localeCompare(b.name)
  })
  return list
}

/** 从 branchesArgs 输出中提取当前分支最新提交首行（Amend 回填用，零额外往返） */
export function parseHeadSubject(branchOut: string, current: string): string | undefined {
  if (current === '' || current.startsWith('HEAD')) return undefined
  for (const line of branchOut.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const [refname, name, , , , ...subjectParts] = line.split('\t')
    if (refname?.startsWith('refs/heads/') && name === current) {
      const s = subjectParts.join('\t').trim()
      return s !== '' ? s : undefined
    }
  }
  return undefined
}

/**
 * log --graph 输出 → 提交行（graph ASCII 前缀原样保留，\x1f 后为字段）。
 * 纯曲线行（无 \x1f，如 `|\`）折入上一提交的 graph 后缀——渲染连续不断线。
 */
export function parseLog(out: string): GitCommitInfo[] {
  const list: GitCommitInfo[] = []
  for (const line of out.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const sep = line.indexOf('\x1f')
    if (sep < 0) {
      // 纯 graph 行：并进上一条（尾部追加，含换行符保持字符画对齐）
      const prev = list[list.length - 1]
      if (prev !== undefined) prev.graph += `\n${line}`
      continue
    }
    const [hash, short, author, date, subject, refs] = line.slice(sep + 1).split('\x1f')
    if (hash === undefined) continue
    list.push({
      graph: line.slice(0, sep),
      hash,
      short: short ?? hash.slice(0, 7),
      author: author ?? '',
      date: date ?? '',
      subject: subject ?? '',
      ...(refs !== undefined && refs !== '' ? { refs } : {})
    })
  }
  return list
}

/** show --name-status 输出：首组 \x1f 行=提交元数据，其后 X[\told\t]new 行 */
export function parseCommitDetail(out: string): { message: string; author: string; date: string } {
  const lines = out.split(/\r?\n/)
  let author = ''
  let date = ''
  const msgLines: string[] = []
  let inBody = false
  for (const line of lines) {
    const sep = line.indexOf('\x1f')
    if (!inBody && sep >= 0) {
      const [, a, d, ...rest] = line.split('\x1f')
      author = a ?? ''
      date = d ?? ''
      msgLines.push(rest.join('\x1f'))
      inBody = true
      continue
    }
    // name-status 行不属消息正文（merge -m 输出每段都会带清单——全部剔除）
    if (/^[ACDMRTUX]\d*\t/.test(line)) continue
    if (inBody) msgLines.push(line)
  }
  return { author, date, message: msgLines.join('\n').trim() }
}

/** name-status 行（R100\told\tnew）→ 文件信息；支持引号与八进制转义路径 */
export function parseNameStatus(out: string): GitCommitFileInfo[] {
  const files: GitCommitFileInfo[] = []
  for (const line of out.split(/\r?\n/)) {
    if (!/^[ACDMRTUX]\d*\t/.test(line)) continue
    const parts = line.split('\t')
    const st = parts[0]!
    const status = st[0] as GitFileStatus
    if (status === 'R' || status === 'C') {
      files.push({
        oldPath: unquoteGitPath(parts[1] ?? ''),
        path: unquoteGitPath(parts[2] ?? ''),
        status
      })
    } else {
      files.push({ path: unquoteGitPath(parts[1] ?? ''), status })
    }
  }
  return files
}

/** numstat 行（±\t±\tpath）→ path → {add,del}（支持二进制 `-` 与改名路径 `{a => b}`） */
export function parseNumstatMap(out: string): Map<string, { add?: number; del?: number }> {
  const map = new Map<string, { add?: number; del?: number }>()
  for (const line of out.split(/\r?\n/)) {
    if (line.trim() === '' || line.includes('\x1f')) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const add = parts[0] === '-' ? undefined : Number(parts[0])
    const del = parts[1] === '-' ? undefined : Number(parts[1])
    const path = parseNumstatPath(parts.slice(2).join('\t'))
    map.set(path, { ...(add !== undefined ? { add } : {}), ...(del !== undefined ? { del } : {}) })
  }
  return map
}

/** numstat 并入 name-status（改名对齐 new path） */
export function mergeStat(
  files: GitCommitFileInfo[],
  numstat: Map<string, { add?: number; del?: number }>
): GitCommitFileInfo[] {
  return files.map((f) => {
    const n = numstat.get(f.path)
    return n === undefined ? f : { ...f, ...n }
  })
}

export function parseStashList(out: string): GitStashInfo[] {
  const list: GitStashInfo[] = []
  for (const line of out.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const [gd, short, ...rest] = line.split('\x1f')
    const idx = /stash@\{(\d+)\}/.exec(gd ?? '')
    if (idx === null) continue
    list.push({ index: Number(idx[1]), short: short ?? '', message: rest.join('\x1f') })
  }
  return list
}

export function parseRemotes(out: string): GitRemoteInfo[] {
  const map = new Map<string, GitRemoteInfo>()
  for (const line of out.split(/\r?\n/)) {
    const m = /^(\S+)\t(\S+) \((fetch|push)\)$/.exec(line.trim())
    if (m === null) continue
    const name = m[1]!
    const url = m[2]!
    const kind = m[3]!
    const cur = map.get(name) ?? { name, fetchUrl: url }
    if (kind === 'push' && url !== cur.fetchUrl) cur.pushUrl = url
    map.set(name, cur)
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** 检测仓库进行中的冲突操作（仅存在冲突文件时触发，常态零额外往返） */
async function detectInProgressOp(runner: GitRunner): Promise<GitInProgressOp | undefined> {
  const checks: Array<[string, GitInProgressOp]> = [
    ['MERGE_HEAD', 'merge'],
    ['REBASE_HEAD', 'rebase'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert']
  ]
  for (const [ref, op] of checks) {
    try {
      await runner.run(['rev-parse', '-q', '--verify', ref])
      return op
    } catch {
      // 未处于该状态
    }
  }
  return undefined
}

// ── 执行编排（GitRunner 注入；ipc 组合根按项目分派本地/远程）──────────

/** 当前分支名（detached → `HEAD (<short>)` 占位；sort/高亮用） */
export async function gitCurrentBranch(runner: GitRunner): Promise<string> {
  const cur = (await runner.run(currentBranchArgs())).trim()
  if (cur !== '') return cur
  const short = (await runner.run(detachedHeadArgs()).catch(() => '')).trim()
  return short !== '' ? `HEAD (${short})` : 'HEAD'
}

export async function gitRepoStatus(runner: GitRunner, current: string): Promise<GitRepoStatus> {
  const [branchOut, remoteOut, stashOut, wcOut] = await Promise.all([
    runner.run(branchesArgs()),
    runner.run(['remote', '-v']).catch(() => ''),
    runner.run(stashListArgs()).catch(() => ''),
    runner.run(['status', '--porcelain'])
  ])
  const wcLines = wcOut.split(/\r?\n/).filter((l) => l.trim() !== '')
  const conflictCount = wcLines.filter((l) => l.length >= 2 && isConflictXY(l.slice(0, 2))).length
  const inProgress = conflictCount > 0 ? await detectInProgressOp(runner) : undefined
  const headSubject = parseHeadSubject(branchOut, current)
  return {
    current,
    branches: parseBranches(branchOut, current),
    remotes: parseRemotes(remoteOut),
    stashes: parseStashList(stashOut),
    wcCount: wcLines.length,
    ...(conflictCount > 0 ? { conflictCount } : {}),
    ...(inProgress !== undefined ? { inProgress } : {}),
    ...(headSubject !== undefined ? { headSubject } : {})
  }
}

export async function gitLog(runner: GitRunner, limit = 200, branch?: string): Promise<GitCommitInfo[]> {
  return parseLog(await runner.run(logArgs(limit, branch)))
}

export async function gitCommitDetail(
  runner: GitRunner,
  hash: string
): Promise<{ message: string; author: string; date: string; files: GitCommitFileInfo[] }> {
  const [detailOut, numstatOut] = await Promise.all([
    runner.run(commitDetailArgs(hash)),
    runner.run(commitNumstatArgs(hash))
  ])
  const meta = parseCommitDetail(detailOut)
  const files = mergeStat(parseNameStatus(detailOut), parseNumstatMap(numstatOut))
  return { ...meta, files }
}

/** 单文件提交 diff 文本（renderer 经 parseUnifiedDiff 渲染——审查视图同款） */
export async function gitCommitFileDiff(runner: GitRunner, hash: string, path: string): Promise<string> {
  return runner.run(commitFileDiffArgs(hash, path))
}

// ── 动作（args 构造；执行/错误上抛由 ipc 统一）────────────────────────

export function switchArgs(branch: string): string[] {
  return ['switch', branch]
}

/** 检出远程分支（IDEA 语义）：建同名本地分支并跟踪 */
export function switchTrackArgs(local: string, remoteRef: string): string[] {
  return ['switch', '-c', local, '--track', remoteRef]
}

export function createBranchArgs(name: string, base?: string): string[] {
  return base === undefined || base === '' ? ['switch', '-c', name] : ['switch', '-c', name, base]
}

export function mergeArgs(branch: string, mode: GitMergeMode): string[] {
  const flag = mode === 'ff-only' ? ['--ff-only'] : mode === 'no-ff' ? ['--no-ff'] : []
  return ['merge', ...flag, branch]
}

export function pullArgs(mode: GitPullMode): string[] {
  const flag = mode === 'rebase' ? ['--rebase'] : mode === 'ff-only' ? ['--ff-only'] : []
  return ['pull', ...flag]
}

/** push：无 force；分支无 upstream 时 -u <remote> <branch> 建立跟踪 */
export function pushArgs(opts: { force?: boolean; remote?: string; branch?: string; setUpstream?: boolean }): string[] {
  const f = opts.force === true ? ['-f'] : []
  const tail =
    opts.setUpstream === true && opts.remote !== undefined && opts.branch !== undefined
      ? ['-u', opts.remote, opts.branch]
      : opts.remote !== undefined && opts.branch !== undefined
        ? [opts.remote, opts.branch]
        : []
  return ['push', ...f, ...tail]
}

export function deleteBranchArgs(branch: string, force?: boolean): string[] {
  return ['branch', force === true ? '-D' : '-d', branch]
}

export function cherryPickArgs(hash: string): string[] {
  return ['cherry-pick', hash]
}

export function stashPushArgs(message?: string): string[] {
  return message === undefined || message.trim() === '' ? ['stash', 'push'] : ['stash', 'push', '-m', message.trim()]
}

export function stashRef(n: number): string {
  return `stash@{${n}}`
}

export function stashPopArgs(n: number, apply?: boolean): string[] {
  const cmd = apply === true ? 'apply' : 'pop'
  return ['stash', cmd, stashRef(n)]
}

export function stashDropArgs(n: number): string[] {
  return ['stash', 'drop', stashRef(n)]
}

export function remoteAddArgs(name: string, url: string): string[] {
  return ['remote', 'add', name, url]
}

export function remoteSetUrlArgs(name: string, url: string): string[] {
  return ['remote', 'set-url', name, url]
}

export function remoteRemoveArgs(name: string): string[] {
  return ['remote', 'remove', name]
}

// ── v2.8 Git 工作台 v2：变更暂存 / 取消暂存 / 放弃修改 / 提交 / fetch / revert ──

/**
 * 仓库相对路径校验：非空、无控制字符/通配符(* ?)/Git pathspec magic(: 开头)、禁止 `.`/`..` 与绝对路径。
 * 放行 `[` `]` 以兼容 Next.js / SvelteKit 等动态路由文件名（如 `pages/[id].tsx`）。
 */
export function isSafeGitPath(p: unknown): p is string {
  if (typeof p !== 'string') return false
  const s = p.trim()
  if (s === '' || s.length > 1024 || /[\x00-\x1f\x7f]/.test(s)) return false
  if (s === '.' || s.startsWith(':') || /[*?]/.test(s)) return false
  if (s.startsWith('/') || s.startsWith('\\') || /^[a-zA-Z]:/.test(s)) return false
  const segs = s.split(/[\\/]/).filter((seg) => seg !== '')
  if (segs.length === 0) return false
  return !segs.some((seg) => seg === '..' || seg === '.')
}

export function stageArgs(paths?: string[]): string[] {
  return paths !== undefined && paths.length > 0 ? ['add', '--', ...paths] : ['add', '-A']
}

export function unstageArgs(paths?: string[]): string[] {
  return paths !== undefined && paths.length > 0 ? ['reset', 'HEAD', '--', ...paths] : ['reset', 'HEAD', '--']
}

/** 取消暂存执行编排：兼容无 HEAD 的空仓库（自动回退 git rm --cached） */
export async function gitUnstage(runner: GitRunner, paths?: string[]): Promise<void> {
  try {
    await runner.run(unstageArgs(paths))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!/HEAD|unborn|bad revision|ambiguous argument/i.test(msg)) throw err
    if (paths !== undefined && paths.length > 0) {
      await runner.run(['rm', '--cached', '-r', '--', ...paths])
    } else {
      await runner.run(['rm', '--cached', '-r', '.'])
    }
  }
}

export function discardArgs(path: string, untracked?: boolean, staged?: boolean): string[] {
  if (untracked === true) return ['clean', '-fd', '--', path]
  if (staged === true) return ['checkout', 'HEAD', '--', path]
  return ['checkout', '--', path]
}

/**
 * 放弃文件修改执行编排：
 * - 未跟踪 → clean -fd
 * - 已暂存新增（A）→ 先 rm --cached 再 clean -fd（彻底撤销新文件）
 * - 已暂存修改/删除 → checkout HEAD --（同时回退 index 与 worktree）
 * - 未暂存修改/删除 → checkout --
 */
export async function gitDiscard(
  runner: GitRunner,
  path: string,
  opts: { untracked?: boolean; staged?: boolean; status?: DiffFileEntry['status'] } = {}
): Promise<void> {
  if (opts.untracked === true || opts.status === 'U') {
    await runner.run(['clean', '-fd', '--', path])
    return
  }
  if (opts.status === 'A') {
    await runner.run(['rm', '--cached', '-f', '--', path])
    await runner.run(['clean', '-fd', '--', path]).catch(() => {})
    return
  }
  if (opts.staged === true) {
    try {
      await runner.run(['checkout', 'HEAD', '--', path])
      return
    } catch {
      // 空仓库无 HEAD 等回退
      await runner.run(['rm', '--cached', '-f', '--', path])
      await runner.run(['clean', '-fd', '--', path]).catch(() => {})
      return
    }
  }
  await runner.run(['checkout', '--', path])
}

export function commitArgs(message: string, amend?: boolean): string[] {
  const trimmed = message.trim()
  return amend === true ? ['commit', '--amend', '-m', trimmed] : ['commit', '-m', trimmed]
}

export function fetchArgs(prune?: boolean, remote?: string): string[] {
  const target = remote !== undefined && remote !== '' ? remote : '--all'
  return prune === true ? ['fetch', target, '--prune'] : ['fetch', target]
}

export function revertArgs(hash: string): string[] {
  return ['revert', '--no-edit', hash]
}

export function continueOpArgs(kind: GitInProgressOp): string[] {
  return kind === 'merge' ? ['merge', '--continue'] : [kind, '--continue']
}

export function abortOpArgs(kind: GitInProgressOp): string[] {
  return [kind, '--abort']
}

// ── 子目录多仓库发现与路径校验（multi-repo 非 git 容器项目支持）──────────

const SKIP_SCAN_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.venv',
  '__pycache__',
  '.cache'
])

/**
 * 校验 candidate 是否为 projectDir 本身或其子孙目录（兼容 Windows 与 POSIX 远端路径，
 * 不依赖当前进程 platform）。拒绝含 `..` 段或空字节的路径穿越。
 */
export function isWithinProjectDir(projectDir: string, candidate: string): boolean {
  if (candidate.includes('\0') || projectDir.includes('\0')) return false
  const isPosix = projectDir.startsWith('/')
  const sep = isPosix ? '/' : '\\'
  const norm = (p: string): string => {
    const unified = isPosix ? p.replaceAll('\\', '/') : p.replaceAll('/', '\\')
    return unified.length > 1 ? unified.replace(/[\\/]+$/, '') : unified
  }
  const base = norm(projectDir)
  const target = norm(candidate)
  const segs = target.split(sep)
  if (segs.some((s) => s === '..' || s === '.')) return false
  if (isPosix) {
    if (base === '/') return target.startsWith('/')
    return target === base || target.startsWith(`${base}/`)
  }
  const baseLow = base.toLowerCase()
  const targetLow = target.toLowerCase()
  return targetLow === baseLow || targetLow.startsWith(`${baseLow}\\`)
}

/** 本地目录递归发现 git 仓库（根有 .git 直接返回；否则扫描最多 maxDepth 层子目录） */
export function discoverLocalGitRepos(
  projectDir: string,
  projectName: string,
  maxDepth = 3
): GitRepoEntry[] {
  if (existsSync(join(projectDir, '.git'))) {
    return [{ name: projectName, relPath: '.', dir: projectDir }]
  }
  const found: GitRepoEntry[] = []
  const walk = (dir: string, relPrefix: string, depth: number): void => {
    if (depth > maxDepth) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      if (SKIP_SCAN_DIRS.has(ent.name) || ent.name.startsWith('.')) continue
      const subDir = join(dir, ent.name)
      const relPath = relPrefix === '' ? ent.name : `${relPrefix}/${ent.name}`
      if (existsSync(join(subDir, '.git'))) {
        found.push({ name: relPath, relPath, dir: subDir })
        continue
      }
      walk(subDir, relPath, depth + 1)
    }
  }
  walk(projectDir, '', 1)
  found.sort((a, b) => a.relPath.localeCompare(b.relPath))
  return found
}

/** 远端（Linux/macOS）子目录 git 仓库探测命令 */
export function discoverRemoteGitReposCommand(projectDir: string, maxDepth = 4): string {
  const q = posixQuote(projectDir)
  return `find ${q} -maxdepth ${maxDepth} \\( -name .git -print -prune \\) -o \\( -name node_modules -o -name dist -o -name build -o -name out -o -name target -o -name .venv -o -name __pycache__ -o -name .cache \\) -prune 2>/dev/null || true`
}

/** 解析远端 find 输出的 .git 路径列表为 GitRepoEntry[] */
export function parseDiscoveredGitRepos(
  projectDir: string,
  projectName: string,
  stdout: string
): GitRepoEntry[] {
  const normRoot = projectDir.length > 1 ? projectDir.replace(/\/+$/, '') : projectDir
  const seen = new Set<string>()
  const entries: GitRepoEntry[] = []
  for (const raw of stdout.split('\n')) {
    const line = raw.trim()
    if (!line.endsWith('/.git')) continue
    const dir = line.slice(0, -'/.git'.length) || '/'
    if (seen.has(dir)) continue
    seen.add(dir)
    const relPath =
      dir === normRoot
        ? '.'
        : dir.startsWith(`${normRoot}/`)
          ? dir.slice(normRoot.length + 1)
          : dir
    entries.push({
      name: relPath === '.' ? projectName : relPath,
      relPath,
      dir
    })
  }
  entries.sort((a, b) => a.relPath.localeCompare(b.relPath))
  return entries
}
