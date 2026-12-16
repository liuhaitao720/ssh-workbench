/**
 * Git 工作台命令构造与路径/Ref 安全校验（纯 TS，无 Node 依赖）。
 * 所有命令统一前置 `-c core.quotepath=false`，确保中文及非 ASCII 路径不转义。
 */

import type {
  WorkbenchMergeMode,
  WorkbenchPullMode,
  WorkbenchPushForceMode,
  WorkbenchPushOptions
} from './types'

export function withSafeGitArgs(args: string[]): string[] {
  return ['-c', 'core.quotepath=false', ...args]
}

export function isSafeWorkbenchPath(p: unknown): p is string {
  if (typeof p !== 'string') return false
  const s = p.trim()
  if (s === '' || s.length > 1024 || /[\x00-\x1f\x7f]/.test(s)) return false
  if (s === '.' || s.startsWith(':') || /[*?[\]]/.test(s)) return false
  if (s.startsWith('/') || s.startsWith('\\') || /^[a-zA-Z]:/.test(s)) return false
  const segs = s.split(/[\\/]/).filter((seg) => seg !== '')
  return segs.length > 0 && !segs.some((seg) => seg === '..' || seg === '.')
}

export function isSafeWorkbenchRef(ref: unknown): ref is string {
  if (typeof ref !== 'string') return false
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/@~^-]{0,120}$/.test(ref) &&
    !ref.includes('..') &&
    !ref.includes(' ') &&
    !ref.startsWith('-')
  )
}

export function statusPorcelainZArgs(): string[] {
  return withSafeGitArgs(['status', '--porcelain=v1', '-z', '--untracked-files=all'])
}

export function numstatArgs(staged: boolean): string[] {
  return withSafeGitArgs(['diff', '--numstat', '-z', ...(staged ? ['--cached'] : [])])
}

export function fileDiffArgs(path: string, staged: boolean, contextLines = 3): string[] {
  const ctx = Math.max(0, Math.min(50, Math.floor(contextLines)))
  return withSafeGitArgs([
    'diff',
    ...(staged ? ['--cached'] : []),
    '--no-color',
    `-U${ctx}`,
    '--',
    path
  ])
}

export function branchDiffNameStatusArgs(baseRef: string, headRef = 'HEAD'): string[] {
  return withSafeGitArgs(['diff', '--name-status', '-z', `${baseRef}...${headRef}`])
}

export function branchDiffNumstatArgs(baseRef: string, headRef = 'HEAD'): string[] {
  return withSafeGitArgs(['diff', '--numstat', '-z', `${baseRef}...${headRef}`])
}

export function branchFileDiffArgs(baseRef: string, path: string, headRef = 'HEAD'): string[] {
  return withSafeGitArgs(['diff', '--no-color', '-U3', `${baseRef}...${headRef}`, '--', path])
}

export function applyPatchArgs(opts: { cached?: boolean; reverse?: boolean }): string[] {
  return withSafeGitArgs([
    'apply',
    '--unidiff-zero',
    '--whitespace=nowarn',
    ...(opts.cached === true ? ['--cached'] : []),
    ...(opts.reverse === true ? ['-R'] : [])
  ])
}

export function isSafeWorkbenchHash(hash: unknown): hash is string {
  return typeof hash === 'string' && /^[0-9a-f]{7,40}$/i.test(hash)
}

export function resetSoftArgs(target = 'HEAD~1'): string[] {
  return withSafeGitArgs(['reset', '--soft', target])
}

export function buildPushArgs(opts: WorkbenchPushOptions): string[] {
  const mode: WorkbenchPushForceMode = opts.forceMode ?? (opts.force === true ? 'force' : 'none')
  const f = mode === 'with-lease' ? ['--force-with-lease'] : mode === 'force' ? ['-f'] : []
  const tagFlag = opts.tags === 'follow' ? ['--follow-tags'] : opts.tags === 'all' ? ['--tags'] : []
  const nv = opts.noVerify === true ? ['--no-verify'] : []
  let refspec: string | undefined
  let allowUpstream = true
  if (opts.upToCommit !== undefined && opts.remoteBranch !== undefined) {
    refspec = `${opts.upToCommit}:refs/heads/${opts.remoteBranch}`
    allowUpstream = false
  } else if (opts.localBranch !== undefined && opts.remoteBranch !== undefined) {
    refspec = opts.localBranch === opts.remoteBranch ? opts.localBranch : `${opts.localBranch}:${opts.remoteBranch}`
  } else if (opts.branch !== undefined) {
    refspec = opts.branch
  }
  const tail =
    opts.remote !== undefined && refspec !== undefined
      ? opts.setUpstream === true && allowUpstream
        ? ['-u', opts.remote, refspec]
        : [opts.remote, refspec]
      : []
  return ['push', ...f, ...tagFlag, ...nv, ...tail]
}

export function buildPullArgs(mode: WorkbenchPullMode, remote?: string, branch?: string): string[] {
  const flag = mode === 'rebase' ? ['--rebase'] : mode === 'ff-only' ? ['--ff-only'] : []
  const tail =
    remote !== undefined && remote !== '' && branch !== undefined && branch !== ''
      ? [remote, branch]
      : remote !== undefined && remote !== ''
        ? [remote]
        : []
  return ['pull', ...flag, ...tail]
}

export function buildMergeArgs(branch: string, mode: WorkbenchMergeMode): string[] {
  const flag =
    mode === 'ff-only'
      ? ['--ff-only']
      : mode === 'no-ff'
        ? ['--no-ff']
        : mode === 'squash'
          ? ['--squash']
          : []
  return ['merge', ...flag, branch]
}
