/**
 * claude-workbench 宿主适配器：将独立可移植的 GitWorkbenchView 接入 CWB IPC、PTY 终端与 Zustand Store。
 */
import { useEffect, useMemo, useRef } from 'react'
import type {
  BranchDiffResult,
  CheckpointInfo,
  WorkbenchDiffDetail,
  WorkbenchStatusSummary
} from '../../../shared/git-workbench'
import {
  GitWorkbenchProvider,
  GitWorkbenchView,
  type AiContextPayload,
  type GitHostAdapter
} from '../git-workbench'
import { useAppStore } from '../store'
import { focusActiveTerminal } from './TerminalPanel'

interface CwbGitWorkbenchProps {
  projectId: string
  repoArg?: string
  onRequestPush?: () => void
}

function formatAiTerminalPrompt(payload: AiContextPayload): string {
  const parts: string[] = [payload.instruction]
  if (payload.filePath !== undefined) {
    parts.push(`文件: ${payload.filePath}${payload.lineRange !== undefined ? ` (${payload.lineRange})` : ''}`)
  }
  if (payload.snippet !== undefined && payload.snippet.trim() !== '') {
    parts.push('```diff', payload.snippet.trim(), '```')
  }
  return parts.join('\n')
}

export function CwbGitWorkbench({ projectId, repoArg, onRequestPush }: CwbGitWorkbenchProps) {
  const tasks = useAppStore((s) => s.tasks)
  const activeTaskId = useAppStore((s) => s.activeTaskId)
  const gitSplit = useAppStore((s) => s.gitSplit)
  const toggleGitSplit = useAppStore((s) => s.toggleGitSplit)
  const setGitSplit = useAppStore((s) => s.setGitSplit)
  const lastSentRef = useRef<{ text: string; at: number }>({ text: '', at: 0 })

  const isAiRunning = tasks.some(
    (t) => t.projectId === projectId && t.status === 'running'
  )

  const targetTask =
    tasks.find((t) => t.id === activeTaskId && t.status !== 'exited') ??
    tasks.find((t) => t.projectId === projectId && t.status !== 'exited') ??
    tasks.find((t) => t.id === activeTaskId)

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('cwb-git-refresh'))
  }, [isAiRunning])

  const adapter = useMemo<GitHostAdapter>(() => {
    const invoke = async <T,>(op: string, params?: unknown): Promise<T> => {
      const r = await window.cwb.gitWorkbenchInvoke(projectId, op, params, repoArg)
      if (!r.ok) throw new Error(r.error ?? `git-workbench ${op} failed`)
      return r.data as T
    }
    const invokeRes = async (op: string, params?: unknown): Promise<{ ok: boolean; error?: string }> => {
      const r = await window.cwb.gitWorkbenchInvoke(projectId, op, params, repoArg)
      return { ok: r.ok, ...(r.error !== undefined ? { error: r.error } : {}) }
    }

    return {
      api: {
        getStatusSummary: () => invoke<WorkbenchStatusSummary>('statusSummary'),
        readFileDiff: (path, scope, status, contextLines) =>
          invoke<WorkbenchDiffDetail>('readFileDiff', { path, scope, status, contextLines }),
        stageFiles: (paths) => invokeRes('stageFiles', paths !== undefined ? { paths } : undefined),
        unstageFiles: (paths) => invokeRes('unstageFiles', paths !== undefined ? { paths } : undefined),
        discardFile: (path, untracked) => invokeRes('discardFile', { path, untracked }),
        commit: (message, amend) => invokeRes('commit', { message, amend }),
        push: () => invokeRes('push'),
        listBranches: () => invoke<string[]>('listBranches'),
        stageHunk: (path, hunk, unstage) => invokeRes('stageHunk', { path, hunk, unstage }),
        revertHunk: (path, hunk) => invokeRes('revertHunk', { path, hunk }),
        resolveConflict: async (path, blockIndex, choice) => {
          const r = await window.cwb.gitWorkbenchInvoke(
            projectId,
            'resolveConflict',
            { path, blockIndex, choice },
            repoArg
          )
          const data = r.data as { remainingConflicts?: number } | undefined
          return {
            ok: r.ok,
            ...(data?.remainingConflicts !== undefined ? { remainingConflicts: data.remainingConflicts } : {}),
            ...(r.error !== undefined ? { error: r.error } : {})
          }
        },
        operationAbort: (kind) => invokeRes('operationAbort', { kind }),
        operationContinue: (kind) => invokeRes('operationContinue', { kind }),
        getBranchDiff: (baseRef, headRef) => invoke<BranchDiffResult>('branchDiff', { baseRef, headRef }),
        readBranchFileDiff: (baseRef, path, headRef) =>
          invoke<WorkbenchDiffDetail>('branchFileDiff', { baseRef, path, headRef }),
        listCheckpoints: () => invoke<CheckpointInfo[]>('listCheckpoints'),
        createCheckpoint: (label) => invoke<CheckpointInfo>('createCheckpoint', { label }),
        restoreCheckpoint: (ref) => invokeRes('restoreCheckpoint', { ref }),
        resetSoft: (target) => invokeRes('resetSoft', { target }),
        generateCommitMessage: () =>
          invoke<{ message: string; staged: boolean; fallback: boolean }>('generateCommitMessage')
      },
      aiBridge: {
        isAiRunning,
        canInteract: targetTask !== undefined,
        sendContextToAi: (payload) => {
          if (targetTask === undefined) return
          const text = formatAiTerminalPrompt(payload)
          const now = Date.now()
          if (lastSentRef.current.text === text && now - lastSentRef.current.at < 800) return
          lastSentRef.current = { text, at: now }
          // 先解除当前触发按钮的焦点，避免用户随后按 Enter 时再次触发按钮 onClick 导致重复发送
          const activeEl = document.activeElement as HTMLElement | null
          activeEl?.blur?.()
          if (!gitSplit) setGitSplit(true)
          window.cwb.ptyWrite(targetTask.id, text)
          // 等分屏终端渲染可见后将焦点移入终端，用户直接按 Enter 即可发送给 AI
          window.requestAnimationFrame(() => {
            window.setTimeout(() => focusActiveTerminal(), 50)
          })
        },
        subscribeWorkspaceMutated: (cb) => {
          const h = (): void => cb()
          window.addEventListener('cwb-git-refresh', h)
          return () => window.removeEventListener('cwb-git-refresh', h)
        }
      },
      env: {
        copyText: (text) => window.cwb.clipboardWriteText(text),
        confirm: (msg) => window.confirm(msg),
        ...(onRequestPush !== undefined ? { onRequestPush } : {})
      }
    }
  }, [projectId, repoArg, isAiRunning, targetTask, gitSplit, toggleGitSplit, setGitSplit, onRequestPush])

  return (
    <GitWorkbenchProvider adapter={adapter}>
      <GitWorkbenchView />
    </GitWorkbenchProvider>
  )
}
