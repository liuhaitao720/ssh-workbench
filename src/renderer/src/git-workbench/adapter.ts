/**
 * Git 工作台 v3 宿主适配器契约（零宿主耦合，供 claude-workbench 与 LaiCode 各自实现）。
 */
import { createContext, createElement, useContext, type ReactNode } from 'react'
import type {
  BranchDiffResult,
  CheckpointInfo,
  ConflictChoice,
  DiffScope,
  GitOperationKind,
  WorkbenchDiffDetail,
  WorkbenchDiffHunk,
  WorkbenchFileStatus,
  WorkbenchStatusSummary
} from '../../../shared/git-workbench'

export interface AiContextPayload {
  intent: 'review-fix' | 'resolve-conflict' | 'pr-review'
  filePath?: string
  lineRange?: string
  snippet?: string
  instruction: string
}

export interface GitHostAdapter {
  /** 1. Git 数据与写操作通道 */
  api: {
    getStatusSummary(): Promise<WorkbenchStatusSummary>
    readFileDiff(
      path: string,
      scope: DiffScope,
      status: WorkbenchFileStatus,
      contextLines?: number
    ): Promise<WorkbenchDiffDetail>
    stageFiles(paths?: string[]): Promise<{ ok: boolean; error?: string }>
    unstageFiles(paths?: string[]): Promise<{ ok: boolean; error?: string }>
    discardFile(path: string, untracked: boolean): Promise<{ ok: boolean; error?: string }>
    commit(message: string, amend?: boolean): Promise<{ ok: boolean; error?: string }>
    push(): Promise<{ ok: boolean; error?: string }>
    stageHunk(path: string, hunk: WorkbenchDiffHunk, unstage?: boolean): Promise<{ ok: boolean; error?: string }>
    revertHunk(path: string, hunk: WorkbenchDiffHunk): Promise<{ ok: boolean; error?: string }>
    resolveConflict(
      path: string,
      blockIndex: number,
      choice: ConflictChoice
    ): Promise<{ ok: boolean; remainingConflicts?: number; error?: string }>
    operationAbort(kind?: GitOperationKind): Promise<{ ok: boolean; error?: string }>
    operationContinue(kind?: GitOperationKind): Promise<{ ok: boolean; error?: string }>
    getBranchDiff(baseRef: string, headRef?: string): Promise<BranchDiffResult>
    readBranchFileDiff(baseRef: string, path: string, headRef?: string): Promise<WorkbenchDiffDetail>
    listCheckpoints(): Promise<CheckpointInfo[]>
    createCheckpoint(label?: string): Promise<CheckpointInfo>
    restoreCheckpoint(ref: string): Promise<{ ok: boolean; error?: string }>
    resetSoft(target?: string): Promise<{ ok: boolean; error?: string }>
    generateCommitMessage(): Promise<{ message: string; staged: boolean; fallback: boolean }>
    listBranches?(): Promise<string[]>
  }

  /** 2. AI 协同桥（claude-workbench 走 PTY 终端，LaiCode 走 Lexical 输入框） */
  aiBridge: {
    isAiRunning: boolean
    canInteract: boolean
    sendContextToAi(payload: AiContextPayload): void
    subscribeWorkspaceMutated?(cb: () => void): () => void
  }

  /** 3. 宿主环境与布局扩展 */
  env: {
    copyText(text: string): Promise<void>
    confirm(message: string): boolean
    splitOpen?: boolean
    onToggleSplit?: () => void
    onRequestPush?: () => void
    renderHeaderExtra?: () => ReactNode
  }
}

const AdapterCtx = createContext<GitHostAdapter | null>(null)

export function GitWorkbenchProvider({
  adapter,
  children
}: {
  adapter: GitHostAdapter
  children: ReactNode
}) {
  return createElement(AdapterCtx.Provider, { value: adapter }, children)
}

export function useGitAdapter(): GitHostAdapter {
  const ctx = useContext(AdapterCtx)
  if (ctx === null) throw new Error('useGitAdapter must be used inside GitWorkbenchProvider')
  return ctx
}
