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
import { posixQuote, type GitRunner } from './git-diff'
import { buildMergeArgs, buildPullArgs, buildPushArgs } from '../shared/git-workbench'
import { getPushPreview, parsePushPreviewCommits } from './git-workbench/remote-service'
import type {
  GitBranchInfo,
  GitFileStatus,
  GitCommitFileInfo,
  GitCommitInfo,
  GitMergeMode,
  GitPullMode,
  GitPushForceMode,
  GitPushPreviewResult,
  GitPushTagsMode,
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

/** 远程 URL：http(s)/ssh/git 协议头（无 shell 元字符注入面——args 数组直传） */
export function isSafeRemoteUrl(u: string): boolean {
  return (
    /^https?:\/\/\S{3,500}$/.test(u) || /^git@\S{3,500}$/.test(u) || /^ssh:\/\/\S{3,500}$/.test(u)
  )
}

// ── 命令构造（args 数组）──────────────────────────────────────────────

/** 分支清单（本地+远程，含 upstream 与 ahead/behind 原文；refname 全名判归属——本地分支名可含 /） */
export function branchesArgs(): string[] {
  return [
    'for-each-ref',
    '--format=%(refname)%09%(refname:short)%09%(upstream:short)%09%(upstream:track)%09%(objectname:short)',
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
  for (const line of out.split('\n')) {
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

/**
 * log --graph 输出 → 提交行（graph ASCII 前缀原样保留，\x1f 后为字段）。
 * 纯曲线行（无 \x1f，如 `|\`）折入上一提交的 graph 后缀——渲染连续不断线。
 */
export function parseLog(out: string): GitCommitInfo[] {
  const list: GitCommitInfo[] = []
  for (const line of out.split('\n')) {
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
  const lines = out.split('\n')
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

/** name-status 行（R100\told\tnew）→ 文件信息；非「状态字母+tab」行一律忽略 */
export function parseNameStatus(out: string): GitCommitFileInfo[] {
  const files: GitCommitFileInfo[] = []
  for (const line of out.split('\n')) {
    if (!/^[ACDMRTUX]\d*\t/.test(line)) continue
    const parts = line.split('\t')
    const st = parts[0]!
    const status = st[0] as GitFileStatus
    if (status === 'R' || status === 'C') {
      files.push({ oldPath: parts[1], path: parts[2] ?? '', status })
    } else {
      files.push({ path: parts[1] ?? '', status })
    }
  }
  return files
}

/** numstat 行（±\t±\tpath）→ path → {add,del}（二进制 `-` 无值） */
export function parseNumstatMap(out: string): Map<string, { add?: number; del?: number }> {
  const map = new Map<string, { add?: number; del?: number }>()
  for (const line of out.split('\n')) {
    if (line.trim() === '' || line.includes('\x1f')) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const add = parts[0] === '-' ? undefined : Number(parts[0])
    const del = parts[1] === '-' ? undefined : Number(parts[1])
    map.set(parts[2]!, { ...(add !== undefined ? { add } : {}), ...(del !== undefined ? { del } : {}) })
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
  for (const line of out.split('\n')) {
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
  for (const line of out.split('\n')) {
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

// ── 执行编排（GitRunner 注入；ipc 组合根按项目分派本地/远程）──────────

/** 当前分支名（detached → `HEAD-detached: <short>` 占位；sort/高亮用） */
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
  return {
    current,
    branches: parseBranches(branchOut, current),
    remotes: parseRemotes(remoteOut),
    stashes: parseStashList(stashOut),
    wcCount: wcOut.split('\n').filter((l) => l.trim() !== '').length
  }
}

export async function gitLog(runner: GitRunner, limit = 200, branch?: string): Promise<GitCommitInfo[]> {
  return parseLog(await runner.run(logArgs(limit, branch)))
}

/** 包含指定提交的本地与远程分支清单 */
export function commitBranchesArgs(hash: string): string[] {
  return ['branch', '-a', '--contains', hash, '--format=%(refname:short)']
}

export function parseCommitBranches(out: string): string[] {
  const seen = new Set<string>()
  const list: string[] = []
  for (const raw of out.split('\n')) {
    const name = raw.trim()
    if (name === '' || name.startsWith('(') || name.endsWith('/HEAD') || seen.has(name)) continue
    seen.add(name)
    list.push(name)
  }
  return list
}

export async function gitCommitDetail(
  runner: GitRunner,
  hash: string
): Promise<{ message: string; author: string; date: string; files: GitCommitFileInfo[]; branches: string[] }> {
  const [detailOut, numstatOut, branchesOut] = await Promise.all([
    runner.run(commitDetailArgs(hash)),
    runner.run(commitNumstatArgs(hash)),
    runner.run(commitBranchesArgs(hash)).catch(() => '')
  ])
  const meta = parseCommitDetail(detailOut)
  const files = mergeStat(parseNameStatus(detailOut), parseNumstatMap(numstatOut))
  const branches = parseCommitBranches(branchesOut)
  return { ...meta, files, branches }
}

/** 单文件提交 diff 文本（renderer 经 parseUnifiedDiff 渲染——审查视图同款） */
export async function gitCommitFileDiff(runner: GitRunner, hash: string, path: string): Promise<string> {
  return runner.run(commitFileDiffArgs(hash, path))
}

export { parsePushPreviewCommits }

/** 推送前预览（委托可移植 git-workbench/remote-service） */
export async function gitPushPreview(
  runner: GitRunner,
  opts: { localBranch: string; remote: string; remoteBranch: string; limit?: number }
): Promise<GitPushPreviewResult> {
  return getPushPreview(runner, opts)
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
  return buildMergeArgs(branch, mode)
}

export function pullArgs(mode: GitPullMode, remote?: string, branch?: string): string[] {
  return buildPullArgs(mode, remote, branch)
}

/** push：委托可移植 buildPushArgs */
export function pushArgs(opts: {
  force?: boolean
  forceMode?: GitPushForceMode
  remote?: string
  branch?: string
  localBranch?: string
  remoteBranch?: string
  upToCommit?: string
  setUpstream?: boolean
  tags?: GitPushTagsMode
  noVerify?: boolean
}): string[] {
  return buildPushArgs(opts)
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

/** 仓库相对路径校验：非空、无控制字符/通配符/Git pathspec magic、禁止 `.`/`..` 与绝对路径 */
export function isSafeGitPath(p: unknown): p is string {
  if (typeof p !== 'string') return false
  const s = p.trim()
  if (s === '' || s.length > 1024 || /[\x00-\x1f\x7f]/.test(s)) return false
  if (s === '.' || s.startsWith(':') || /[*?[\]]/.test(s)) return false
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

export function discardArgs(path: string, untracked?: boolean): string[] {
  return untracked === true ? ['clean', '-fd', '--', path] : ['checkout', '--', path]
}

export function commitArgs(message: string, amend?: boolean): string[] {
  const trimmed = message.trim()
  return amend === true ? ['commit', '--amend', '-m', trimmed] : ['commit', '-m', trimmed]
}

export function fetchArgs(prune?: boolean): string[] {
  return prune === true ? ['fetch', 'origin', '--prune'] : ['fetch', 'origin']
}

export function revertArgs(hash: string): string[] {
  return ['revert', '--no-edit', hash]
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
