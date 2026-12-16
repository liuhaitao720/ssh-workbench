/**
 * 宿主无关的远端同步与分支/提交查询服务（Push/Pull/Merge/Fetch/Preview/CommitDetail）。
 */
import {
  buildMergeArgs,
  buildPullArgs,
  buildPushArgs,
  isSafeWorkbenchHash,
  isSafeWorkbenchPath,
  isSafeWorkbenchRef,
  parseWorkbenchUnifiedDiff,
  withSafeGitArgs,
  type WorkbenchBranchInfo,
  type WorkbenchCommitDetail,
  type WorkbenchCommitFile,
  type WorkbenchDiffFile,
  type WorkbenchMergeOptions,
  type WorkbenchPullOptions,
  type WorkbenchPushOptions,
  type WorkbenchPushPreview,
  type WorkbenchPushPreviewCommit,
  type WorkbenchRemoteInfo,
  type WorkbenchRepoStatus
} from '../../shared/git-workbench'
import type { WorkbenchGitRunner } from './runner'

function parseTrack(track: string): { ahead?: number; behind?: number } {
  const ahead = /ahead (\d+)/.exec(track)
  const behind = /behind (\d+)/.exec(track)
  return {
    ...(ahead !== null ? { ahead: Number(ahead[1]) } : {}),
    ...(behind !== null ? { behind: Number(behind[1]) } : {})
  }
}

export function parsePushPreviewCommits(out: string): WorkbenchPushPreviewCommit[] {
  const list: WorkbenchPushPreviewCommit[] = []
  for (const line of out.split('\n')) {
    if (line.trim() === '') continue
    const [hash, short, author, date, ...rest] = line.split('\x1f')
    if (hash === undefined || hash === '') continue
    list.push({
      hash,
      short: short ?? hash.slice(0, 7),
      author: author ?? '',
      date: date ?? '',
      subject: rest.join('\x1f')
    })
  }
  return list
}

export async function getRepoStatus(runner: Pick<WorkbenchGitRunner, 'run'>): Promise<WorkbenchRepoStatus> {
  const [curRaw, branchOut, remoteOut] = await Promise.all([
    runner.run(withSafeGitArgs(['branch', '--show-current'])).then((s) => s.trim()).catch(() => ''),
    runner.run(
      withSafeGitArgs([
        'for-each-ref',
        '--format=%(refname)%09%(refname:short)%09%(upstream:short)%09%(upstream:track)%09%(objectname:short)',
        'refs/heads',
        'refs/remotes'
      ])
    ),
    runner.run(withSafeGitArgs(['remote', '-v'])).catch(() => '')
  ])
  let current = curRaw
  if (current === '') {
    const short = (await runner.run(withSafeGitArgs(['rev-parse', '--short', 'HEAD'])).catch(() => '')).trim()
    current = short !== '' ? `HEAD (${short})` : 'HEAD'
  }
  const branches: WorkbenchBranchInfo[] = []
  for (const line of branchOut.split('\n')) {
    if (line.trim() === '') continue
    const [refname, name, upstream, track, short] = line.split('\t')
    if (refname === undefined || name === undefined || name === '') continue
    branches.push({
      name,
      isRemote: refname.startsWith('refs/remotes/'),
      ...(upstream !== undefined && upstream !== '' ? { upstream } : {}),
      ...(track !== undefined && track !== '' ? parseTrack(track) : {}),
      short: short ?? ''
    })
  }
  branches.sort((a, b) => (a.name === current ? -1 : b.name === current ? 1 : a.name.localeCompare(b.name)))

  const remoteMap = new Map<string, WorkbenchRemoteInfo>()
  for (const line of remoteOut.split('\n')) {
    const m = /^(\S+)\t(\S+) \((fetch|push)\)$/.exec(line.trim())
    if (m === null) continue
    const name = m[1]!
    const url = m[2]!
    const kind = m[3]!
    const cur = remoteMap.get(name) ?? { name, fetchUrl: url }
    if (kind === 'push' && url !== cur.fetchUrl) cur.pushUrl = url
    remoteMap.set(name, cur)
  }
  const remotes = [...remoteMap.values()].sort((a, b) => a.name.localeCompare(b.name))
  return { current, branches, remotes }
}

export async function listBranchNames(runner: Pick<WorkbenchGitRunner, 'run'>): Promise<string[]> {
  const out = await runner.run(withSafeGitArgs(['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']))
  return out
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s !== '' && !s.endsWith('/HEAD'))
}

export async function fetchRemote(runner: Pick<WorkbenchGitRunner, 'run'>, prune = false): Promise<void> {
  await runner.run(withSafeGitArgs(prune ? ['fetch', '--all', '--prune'] : ['fetch', '--all']))
}

export async function getPushPreview(
  runner: Pick<WorkbenchGitRunner, 'run'>,
  opts: { localBranch: string; remote: string; remoteBranch: string; limit?: number }
): Promise<WorkbenchPushPreview> {
  const { localBranch, remote, remoteBranch } = opts
  if (!isSafeWorkbenchRef(localBranch) || !isSafeWorkbenchRef(remote) || !isSafeWorkbenchRef(remoteBranch)) {
    throw new Error('git-workbench: invalid push-preview refs')
  }
  const limit = opts.limit ?? 100
  const remoteRef = `refs/remotes/${remote}/${remoteBranch}`
  const shortRemoteRef = `${remote}/${remoteBranch}`

  const [upstreamRaw, remoteExists] = await Promise.all([
    runner
      .run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${localBranch}@{u}`])
      .then((s) => s.trim())
      .catch(() => ''),
    runner
      .run(['rev-parse', '--verify', '--quiet', remoteRef])
      .then((s) => s.trim() !== '')
      .catch(() => false)
  ])

  const hasUpstream = upstreamRaw !== '' && !upstreamRaw.includes('@{u}')
  const logFmt = '--pretty=format:%H%x1f%h%x1f%an%x1f%ad%x1f%s'

  if (remoteExists) {
    const [countOut, logOut] = await Promise.all([
      runner
        .run(['rev-list', '--left-right', '--count', `${shortRemoteRef}...${localBranch}`])
        .then((s) => s.trim())
        .catch(() => '0\t0'),
      runner
        .run(['log', '--date=iso8601-strict', logFmt, '-n', String(limit + 1), `${shortRemoteRef}..${localBranch}`])
        .catch(() => '')
    ])
    const [behindStr, aheadStr] = countOut.split(/\s+/)
    const behind = Number(behindStr) || 0
    const parsed = parsePushPreviewCommits(logOut)
    const truncated = parsed.length > limit
    const commits = truncated ? parsed.slice(0, limit) : parsed
    const ahead = Number(aheadStr) || commits.length
    return {
      remote,
      localBranch,
      remoteBranch,
      isNewBranch: false,
      hasUpstream,
      ...(hasUpstream ? { upstream: upstreamRaw } : {}),
      ahead,
      behind,
      commits,
      truncated
    }
  }

  const logOut = await runner
    .run(['log', '--date=iso8601-strict', logFmt, '-n', String(limit + 1), localBranch, '--not', `--remotes=${remote}`])
    .catch(() => '')
  const parsed = parsePushPreviewCommits(logOut)
  const truncated = parsed.length > limit
  const commits = truncated ? parsed.slice(0, limit) : parsed
  const ahead = truncated
    ? await runner
        .run(['rev-list', '--count', localBranch, '--not', `--remotes=${remote}`])
        .then((s) => Number(s.trim()) || commits.length)
        .catch(() => commits.length)
    : commits.length
  return {
    remote,
    localBranch,
    remoteBranch,
    isNewBranch: true,
    hasUpstream,
    ...(hasUpstream ? { upstream: upstreamRaw } : {}),
    ahead,
    behind: 0,
    commits,
    truncated
  }
}

export async function pushBranch(runner: Pick<WorkbenchGitRunner, 'run'>, opts: WorkbenchPushOptions): Promise<void> {
  if (
    (opts.remote !== undefined && !isSafeWorkbenchRef(opts.remote)) ||
    (opts.branch !== undefined && !isSafeWorkbenchRef(opts.branch)) ||
    (opts.localBranch !== undefined && !isSafeWorkbenchRef(opts.localBranch)) ||
    (opts.remoteBranch !== undefined && !isSafeWorkbenchRef(opts.remoteBranch)) ||
    (opts.upToCommit !== undefined && !isSafeWorkbenchHash(opts.upToCommit))
  ) {
    throw new Error('git-workbench: invalid push args')
  }
  await runner.run(withSafeGitArgs(buildPushArgs(opts)))
}

export async function pullBranch(runner: Pick<WorkbenchGitRunner, 'run'>, opts: WorkbenchPullOptions): Promise<void> {
  if (
    (opts.remote !== undefined && !isSafeWorkbenchRef(opts.remote)) ||
    (opts.branch !== undefined && !isSafeWorkbenchRef(opts.branch))
  ) {
    throw new Error('git-workbench: invalid pull args')
  }
  await runner.run(withSafeGitArgs(buildPullArgs(opts.mode, opts.remote, opts.branch)))
}

export async function mergeBranch(runner: Pick<WorkbenchGitRunner, 'run'>, opts: WorkbenchMergeOptions): Promise<void> {
  if (!isSafeWorkbenchRef(opts.branch)) throw new Error('git-workbench: invalid merge branch')
  await runner.run(withSafeGitArgs(buildMergeArgs(opts.branch, opts.mode)))
}

export async function getCommitDetail(
  runner: Pick<WorkbenchGitRunner, 'run'>,
  hash: string
): Promise<WorkbenchCommitDetail> {
  if (!isSafeWorkbenchHash(hash)) throw new Error('git-workbench: invalid commit hash')
  const [detailOut, numstatOut] = await Promise.all([
    runner.run(
      withSafeGitArgs(['show', '-m', '--first-parent', '--pretty=format:%H%x1f%an%x1f%ad%x1f%B', '--name-status', '--no-color', hash])
    ),
    runner.run(withSafeGitArgs(['show', '-m', '--first-parent', '--pretty=format:', '--numstat', '--no-color', hash]))
  ])
  let author = ''
  let date = ''
  const msgLines: string[] = []
  let inBody = false
  const files: WorkbenchCommitFile[] = []
  for (const line of detailOut.split('\n')) {
    const sep = line.indexOf('\x1f')
    if (!inBody && sep >= 0) {
      const [, a, d, ...rest] = line.split('\x1f')
      author = a ?? ''
      date = d ?? ''
      msgLines.push(rest.join('\x1f'))
      inBody = true
      continue
    }
    if (/^[ACDMRTUX]\d*\t/.test(line)) {
      const parts = line.split('\t')
      const status = parts[0]![0]!
      if (status === 'R' || status === 'C') {
        files.push({ oldPath: parts[1]!, path: parts[2] ?? '', status })
      } else {
        files.push({ path: parts[1] ?? '', status })
      }
      continue
    }
    if (inBody) msgLines.push(line)
  }
  const numMap = new Map<string, { add?: number; del?: number }>()
  for (const line of numstatOut.split('\n')) {
    if (line.trim() === '' || line.includes('\x1f')) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const add = parts[0] === '-' ? undefined : Number(parts[0])
    const del = parts[1] === '-' ? undefined : Number(parts[1])
    numMap.set(parts[2]!, { ...(add !== undefined ? { add } : {}), ...(del !== undefined ? { del } : {}) })
  }
  return {
    author,
    date,
    message: msgLines.join('\n').trim(),
    files: files.map((f) => ({ ...f, ...(numMap.get(f.path) ?? {}) }))
  }
}

export async function getCommitFileDiff(
  runner: Pick<WorkbenchGitRunner, 'run'>,
  hash: string,
  path: string
): Promise<WorkbenchDiffFile> {
  if (!isSafeWorkbenchHash(hash) || !isSafeWorkbenchPath(path)) {
    throw new Error('git-workbench: invalid commit-file-diff args')
  }
  const out = await runner.run(
    withSafeGitArgs(['show', '-m', '--first-parent', '--no-color', '-U3', '--pretty=format:', hash, '--', path])
  )
  const parsed = parseWorkbenchUnifiedDiff(out)
  return { binary: parsed.binary, hunks: parsed.hunks }
}
