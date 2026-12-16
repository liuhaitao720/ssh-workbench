/**
 * Git 工作台 v3 跨项目共享类型契约（零宿主/零 Node/零 React 依赖）。
 * 兼容 claude-workbench 与 LaiCode 双端复用。
 */

export type GitOperationKind = 'merge' | 'rebase' | 'cherry_pick' | 'revert' | 'bisect' | 'am'

export interface GitOperationState {
  kind: GitOperationKind
  branch: string | null
}

/** M=修改 A=新增 D=删除 R=重命名 U=未跟踪 C=合并冲突 */
export type WorkbenchFileStatus = 'M' | 'A' | 'D' | 'R' | 'U' | 'C'

export type DiffScope = 'staged' | 'unstaged' | 'untracked'

export interface WorkbenchFileEntry {
  path: string
  oldPath?: string
  status: WorkbenchFileStatus
  xy: string
  staged: boolean
  unstaged: boolean
  conflict: boolean
  add?: number
  del?: number
}

export interface WordSpan {
  text: string
  changed: boolean
}

export interface WorkbenchDiffLine {
  type: 'ctx' | 'add' | 'del'
  oldNo?: number
  newNo?: number
  text: string
  spans?: WordSpan[]
}

export interface WorkbenchDiffHunk {
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: WorkbenchDiffLine[]
}

export interface WorkbenchDiffDetail {
  path: string
  status: WorkbenchFileStatus
  scope: DiffScope | 'branch' | 'commit'
  binary: boolean
  truncated: boolean
  hunks: WorkbenchDiffHunk[]
  /** 冲突块（仅 status === 'C' 时填充） */
  conflicts?: ConflictBlock[]
}

export interface ConflictBlock {
  index: number
  startLine: number
  endLine: number
  oursLabel: string
  theirsLabel: string
  oursLines: string[]
  theirsLines: string[]
}

export type ConflictChoice = 'ours' | 'theirs' | 'both'

export interface WorkbenchStatusSummary {
  branch: string
  detached: boolean
  ahead: number
  behind: number
  operation: GitOperationState | null
  conflictCount: number
  files: WorkbenchFileEntry[]
}

export interface BranchDiffResult {
  baseRef: string
  headRef: string
  commits: number
  files: Array<{
    path: string
    oldPath?: string
    status: WorkbenchFileStatus
    add?: number
    del?: number
  }>
}

export interface CheckpointInfo {
  id: string
  ref: string
  commit: string
  createdAt: number
  label: string
}

export type WorkbenchPushForceMode = 'none' | 'with-lease' | 'force'
export type WorkbenchPushTagsMode = 'none' | 'follow' | 'all'
export type WorkbenchPullMode = 'default' | 'rebase' | 'ff-only'
export type WorkbenchMergeMode = 'default' | 'ff-only' | 'no-ff' | 'squash'

export interface WorkbenchRepoEntry {
  name: string
  relPath: string
  dir: string
}

export interface WorkbenchBranchInfo {
  name: string
  isRemote: boolean
  upstream?: string
  ahead?: number
  behind?: number
  short: string
}

export interface WorkbenchRemoteInfo {
  name: string
  fetchUrl: string
  pushUrl?: string
}

export interface WorkbenchRepoStatus {
  current: string
  branches: WorkbenchBranchInfo[]
  remotes: WorkbenchRemoteInfo[]
}

export interface WorkbenchPushPreviewCommit {
  hash: string
  short: string
  author: string
  date: string
  subject: string
}

export interface WorkbenchPushPreview {
  remote: string
  localBranch: string
  remoteBranch: string
  isNewBranch: boolean
  hasUpstream: boolean
  upstream?: string
  ahead: number
  behind: number
  commits: WorkbenchPushPreviewCommit[]
  truncated: boolean
}

export interface WorkbenchPushOptions {
  force?: boolean
  forceMode?: WorkbenchPushForceMode
  remote?: string
  branch?: string
  localBranch?: string
  remoteBranch?: string
  upToCommit?: string
  setUpstream?: boolean
  tags?: WorkbenchPushTagsMode
  noVerify?: boolean
}

export interface WorkbenchPullOptions {
  mode: WorkbenchPullMode
  remote?: string
  branch?: string
}

export interface WorkbenchMergeOptions {
  branch: string
  mode: WorkbenchMergeMode
}

export interface WorkbenchCommitFile {
  path: string
  oldPath?: string
  status: string
  add?: number
  del?: number
}

export interface WorkbenchCommitDetail {
  message: string
  author: string
  date: string
  files: WorkbenchCommitFile[]
}

export interface WorkbenchDiffFile {
  binary: boolean
  hunks: Array<{
    header: string
    lines: Array<{ type: 'add' | 'del' | 'ctx'; text: string }>
  }>
}

export type GitWorkbenchOp =
  | 'statusSummary'
  | 'readFileDiff'
  | 'stageFiles'
  | 'unstageFiles'
  | 'discardFile'
  | 'commit'
  | 'listBranches'
  | 'repoStatus'
  | 'fetch'
  | 'pushPreview'
  | 'push'
  | 'pull'
  | 'merge'
  | 'commitDetail'
  | 'commitFileDiff'
  | 'stageHunk'
  | 'revertHunk'
  | 'resolveConflict'
  | 'operationAbort'
  | 'operationContinue'
  | 'branchDiff'
  | 'branchFileDiff'
  | 'listCheckpoints'
  | 'createCheckpoint'
  | 'restoreCheckpoint'
  | 'checkpointDiff'
  | 'resetSoft'
  | 'stagedSummaryForAi'
  | 'generateCommitMessage'

export interface GitWorkbenchInvokeResult<T = unknown> {
  ok: boolean
  data?: T
  error?: string
}
