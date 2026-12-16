/**
 * 单通道统一分发器（claude-workbench IPC 与 LaiCode git_workbench_invoke 共用）。
 */
import type {
  ConflictChoice,
  DiffScope,
  GitOperationKind,
  GitWorkbenchInvokeResult,
  GitWorkbenchOp,
  WorkbenchDiffHunk,
  WorkbenchFileStatus,
  WorkbenchMergeOptions,
  WorkbenchPullOptions,
  WorkbenchPushOptions
} from '../../shared/git-workbench'
import {
  abortGitOperation,
  commitChanges,
  continueGitOperation,
  discardFile,
  resetSoft,
  resolveConflictBlock,
  revertWorktreeHunk,
  stageFiles,
  stageOrUnstageHunk,
  unstageFiles
} from './action-service'
import {
  createCheckpoint,
  diffFromCheckpoint,
  listCheckpoints,
  restoreCheckpoint
} from './checkpoint-service'
import { generateCommitMessage, type AiTextCompleter } from './commit-ai-service'
import {
  getBranchDiff,
  getStagedSummaryForAi,
  getStatusSummary,
  readBranchFileDiff,
  readFileDiff
} from './diff-service'
import {
  fetchRemote,
  getCommitDetail,
  getCommitFileDiff,
  getPushPreview,
  getRepoStatus,
  listBranchNames,
  mergeBranch,
  pullBranch,
  pushBranch
} from './remote-service'
import type { WorkbenchGitRunner } from './runner'

function asObj(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
}

export async function invokeGitWorkbench(
  runner: WorkbenchGitRunner,
  op: GitWorkbenchOp,
  params?: unknown,
  deps?: { completePrompt?: AiTextCompleter; checkpointRefPrefix?: string }
): Promise<GitWorkbenchInvokeResult> {
  const p = asObj(params)
  const cpPrefix = deps?.checkpointRefPrefix
  try {
    switch (op) {
      case 'statusSummary':
        return { ok: true, data: await getStatusSummary(runner) }
      case 'stageFiles':
        await stageFiles(runner, Array.isArray(p.paths) ? (p.paths as string[]) : undefined)
        return { ok: true }
      case 'unstageFiles':
        await unstageFiles(runner, Array.isArray(p.paths) ? (p.paths as string[]) : undefined)
        return { ok: true }
      case 'discardFile':
        await discardFile(runner, String(p.path ?? ''), p.untracked === true)
        return { ok: true }
      case 'commit':
        await commitChanges(runner, String(p.message ?? ''), p.amend === true)
        return { ok: true }
      case 'listBranches':
        return { ok: true, data: await listBranchNames(runner) }
      case 'repoStatus':
        return { ok: true, data: await getRepoStatus(runner) }
      case 'fetch':
        await fetchRemote(runner, p.prune === true)
        return { ok: true }
      case 'pushPreview':
        return {
          ok: true,
          data: await getPushPreview(runner, {
            localBranch: String(p.localBranch ?? ''),
            remote: String(p.remote ?? ''),
            remoteBranch: String(p.remoteBranch ?? ''),
            ...(typeof p.limit === 'number' ? { limit: p.limit } : {})
          })
        }
      case 'push':
        await pushBranch(runner, p as unknown as WorkbenchPushOptions)
        return { ok: true }
      case 'pull':
        await pullBranch(runner, {
          mode: (p.mode as WorkbenchPullOptions['mode']) ?? 'default',
          ...(typeof p.remote === 'string' ? { remote: p.remote } : {}),
          ...(typeof p.branch === 'string' ? { branch: p.branch } : {})
        })
        return { ok: true }
      case 'merge':
        await mergeBranch(runner, {
          branch: String(p.branch ?? ''),
          mode: (p.mode as WorkbenchMergeOptions['mode']) ?? 'default'
        })
        return { ok: true }
      case 'commitDetail':
        return { ok: true, data: await getCommitDetail(runner, String(p.hash ?? '')) }
      case 'commitFileDiff':
        return { ok: true, data: await getCommitFileDiff(runner, String(p.hash ?? ''), String(p.path ?? '')) }
      case 'readFileDiff':
        return {
          ok: true,
          data: await readFileDiff(
            runner,
            String(p.path ?? ''),
            (p.scope as DiffScope) ?? 'unstaged',
            (p.status as WorkbenchFileStatus) ?? 'M',
            typeof p.contextLines === 'number' ? p.contextLines : 3
          )
        }
      case 'stageHunk':
        await stageOrUnstageHunk(
          runner,
          String(p.path ?? ''),
          p.hunk as WorkbenchDiffHunk,
          p.unstage === true
        )
        return { ok: true }
      case 'revertHunk':
        await revertWorktreeHunk(runner, String(p.path ?? ''), p.hunk as WorkbenchDiffHunk)
        return { ok: true }
      case 'resolveConflict':
        return {
          ok: true,
          data: await resolveConflictBlock(
            runner,
            String(p.path ?? ''),
            Number(p.blockIndex),
            p.choice as ConflictChoice
          )
        }
      case 'operationAbort':
        await abortGitOperation(runner, p.kind as GitOperationKind | undefined)
        return { ok: true }
      case 'operationContinue':
        await continueGitOperation(runner, p.kind as GitOperationKind | undefined)
        return { ok: true }
      case 'branchDiff':
        return {
          ok: true,
          data: await getBranchDiff(
            runner,
            String(p.baseRef ?? 'main'),
            typeof p.headRef === 'string' && p.headRef !== '' ? p.headRef : 'HEAD'
          )
        }
      case 'branchFileDiff':
        return {
          ok: true,
          data: await readBranchFileDiff(
            runner,
            String(p.baseRef ?? 'main'),
            String(p.path ?? ''),
            typeof p.headRef === 'string' && p.headRef !== '' ? p.headRef : 'HEAD'
          )
        }
      case 'listCheckpoints':
        return { ok: true, data: await listCheckpoints(runner, cpPrefix) }
      case 'createCheckpoint':
        return {
          ok: true,
          data: await createCheckpoint(
            runner,
            typeof p.label === 'string' ? p.label : undefined,
            cpPrefix
          )
        }
      case 'restoreCheckpoint':
        return { ok: true, data: await restoreCheckpoint(runner, String(p.ref ?? ''), cpPrefix) }
      case 'checkpointDiff':
        return { ok: true, data: await diffFromCheckpoint(runner, String(p.ref ?? ''), cpPrefix) }
      case 'resetSoft':
        await resetSoft(runner, typeof p.target === 'string' ? p.target : 'HEAD~1')
        return { ok: true }
      case 'stagedSummaryForAi':
        return {
          ok: true,
          data: await getStagedSummaryForAi(
            runner,
            typeof p.maxChars === 'number' ? p.maxChars : 6000
          )
        }
      case 'generateCommitMessage':
        return {
          ok: true,
          data: await generateCommitMessage(runner, deps?.completePrompt)
        }
      default:
        return { ok: false, error: `git-workbench: unknown op (${String(op)})` }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
