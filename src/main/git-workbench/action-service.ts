/**
 * Hunk 级暂存/回退、冲突块解决、合并/变基中止与继续、Reset --soft 服务。
 */
import {
  applyConflictResolution,
  applyPatchArgs,
  buildHunkPatch,
  isSafeWorkbenchPath,
  isSafeWorkbenchRef,
  resetSoftArgs,
  withSafeGitArgs,
  WORKBENCH_MAX_UNTRACKED_BYTES,
  type ConflictChoice,
  type GitOperationKind,
  type WorkbenchDiffHunk
} from '../../shared/git-workbench'
import type { WorkbenchGitRunner } from './runner'

export async function stageOrUnstageHunk(
  runner: WorkbenchGitRunner,
  path: string,
  hunk: WorkbenchDiffHunk,
  unstage = false
): Promise<void> {
  if (!isSafeWorkbenchPath(path)) throw new Error('git-workbench: invalid path')
  const patch = buildHunkPatch(path, hunk)
  await runner.run(applyPatchArgs({ cached: true, reverse: unstage }), { stdin: patch })
}

export async function revertWorktreeHunk(
  runner: WorkbenchGitRunner,
  path: string,
  hunk: WorkbenchDiffHunk
): Promise<void> {
  if (!isSafeWorkbenchPath(path)) throw new Error('git-workbench: invalid path')
  const patch = buildHunkPatch(path, hunk)
  await runner.run(applyPatchArgs({ cached: false, reverse: true }), { stdin: patch })
}

/** 解决单个冲突块；若文件中已无剩余冲突标记，自动 `git add` 标记该文件已解决 */
export async function resolveConflictBlock(
  runner: WorkbenchGitRunner,
  path: string,
  blockIndex: number,
  choice: ConflictChoice
): Promise<{ remainingConflicts: number; autoStaged: boolean }> {
  if (!isSafeWorkbenchPath(path)) throw new Error('git-workbench: invalid path')
  const file = await runner.readFile(path, WORKBENCH_MAX_UNTRACKED_BYTES * 2)
  if (file.binary) throw new Error('git-workbench: cannot resolve binary conflict')

  const resolved = applyConflictResolution(file.content, blockIndex, choice)
  if (resolved === null) throw new Error(`git-workbench: conflict block #${blockIndex} not found`)

  await runner.writeFile(path, resolved.nextContent)
  let autoStaged = false
  if (resolved.remainingConflicts === 0) {
    await runner.run(withSafeGitArgs(['add', '--', path]))
    autoStaged = true
  }
  return { remainingConflicts: resolved.remainingConflicts, autoStaged }
}

export async function abortGitOperation(
  runner: WorkbenchGitRunner,
  kind?: GitOperationKind
): Promise<void> {
  const op = kind ?? (await runner.detectOperation())?.kind
  if (op === undefined) throw new Error('git-workbench: no operation in progress')
  const cmdMap: Record<GitOperationKind, string[]> = {
    merge: ['merge', '--abort'],
    rebase: ['rebase', '--abort'],
    cherry_pick: ['cherry-pick', '--abort'],
    revert: ['revert', '--abort'],
    bisect: ['bisect', 'reset'],
    am: ['am', '--abort']
  }
  await runner.run(withSafeGitArgs(cmdMap[op]))
}

export async function continueGitOperation(
  runner: WorkbenchGitRunner,
  kind?: GitOperationKind
): Promise<void> {
  const op = kind ?? (await runner.detectOperation())?.kind
  if (op === undefined) throw new Error('git-workbench: no operation in progress')
  const cmdMap: Record<GitOperationKind, string[]> = {
    merge: ['commit', '--no-edit'],
    rebase: ['rebase', '--continue'],
    cherry_pick: ['cherry-pick', '--continue'],
    revert: ['revert', '--continue'],
    bisect: ['bisect', 'next'],
    am: ['am', '--continue']
  }
  await runner.run(withSafeGitArgs(cmdMap[op]))
}

export async function stageFiles(runner: WorkbenchGitRunner, paths?: string[]): Promise<void> {
  if (paths === undefined) {
    await runner.run(withSafeGitArgs(['add', '-A']))
    return
  }
  if (paths.length === 0 || paths.length > 500 || !paths.every(isSafeWorkbenchPath)) {
    throw new Error('git-workbench: invalid stage paths')
  }
  await runner.run(withSafeGitArgs(['add', '--', ...paths.map((p) => p.trim())]))
}

export async function unstageFiles(runner: WorkbenchGitRunner, paths?: string[]): Promise<void> {
  if (paths === undefined) {
    await runner.run(withSafeGitArgs(['reset', 'HEAD']))
    return
  }
  if (paths.length === 0 || paths.length > 500 || !paths.every(isSafeWorkbenchPath)) {
    throw new Error('git-workbench: invalid unstage paths')
  }
  await runner.run(withSafeGitArgs(['reset', 'HEAD', '--', ...paths.map((p) => p.trim())]))
}

export async function discardFile(runner: WorkbenchGitRunner, path: string, untracked: boolean): Promise<void> {
  if (!isSafeWorkbenchPath(path)) throw new Error('git-workbench: invalid discard path')
  const trimmed = path.trim()
  await runner.run(withSafeGitArgs(untracked ? ['clean', '-f', '--', trimmed] : ['checkout', '--', trimmed]))
}

export async function commitChanges(runner: WorkbenchGitRunner, message: string, amend = false): Promise<void> {
  if (message.trim() === '' || message.length > 16_384 || message.includes('\0')) {
    throw new Error('git-workbench: invalid commit message')
  }
  await runner.run(withSafeGitArgs(['commit', ...(amend ? ['--amend'] : []), '-m', message]))
}

export async function resetSoft(runner: WorkbenchGitRunner, target = 'HEAD~1'): Promise<void> {
  if (!isSafeWorkbenchRef(target)) throw new Error('git-workbench: invalid reset target')
  await runner.run(resetSoftArgs(target))
}
