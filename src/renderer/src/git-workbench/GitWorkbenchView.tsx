/**
 * Git 工作台 v3 独立组合根组件（宿主无关，claude-workbench 与 LaiCode 共用）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ConflictBlock,
  ConflictChoice,
  WorkbenchDiffDetail,
  WorkbenchDiffHunk,
  WorkbenchFileEntry,
  WorkbenchStatusSummary
} from '../../../shared/git-workbench'
import { useGitAdapter } from './adapter'
import { CommitComposer } from './CommitComposer'
import { DiffPane } from './DiffPane'
import { FileTreePane, type SelectedFileRef } from './FileTreePane'
import { PrCheckpointPane } from './PrCheckpointPane'
import './styles.css'

export function GitWorkbenchView() {
  const adapter = useGitAdapter()
  const [tab, setTab] = useState<'changes' | 'pr'>('changes')
  const [summary, setSummary] = useState<WorkbenchStatusSummary | null>(null)
  const [selected, setSelected] = useState<SelectedFileRef | null>(null)
  const [detail, setDetail] = useState<WorkbenchDiffDetail | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [reviewed, setReviewed] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [leftWidth, setLeftWidth] = useState(280)
  const refreshTimer = useRef<number | null>(null)

  const startResizeLeft = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = leftWidth
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(200, Math.min(460, startW + (ev.clientX - startX)))
      setLeftWidth(next)
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const refresh = useCallback(async () => {
    try {
      const next = await adapter.api.getStatusSummary()
      setSummary(next)
      setSelected((cur) => {
        if (cur !== null && next.files.some((f) => f.path === cur.path)) return cur
        const first = next.files[0]
        if (first === undefined) return null
        const scope = first.conflict
          ? 'unstaged'
          : first.status === 'U'
            ? 'untracked'
            : first.unstaged
              ? 'unstaged'
              : 'staged'
        return { path: first.path, scope }
      })
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    }
  }, [adapter])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // 自动防抖刷新（AI 任务变更 / 外部 git 操作触发）
  useEffect(() => {
    const unsub = adapter.aiBridge.subscribeWorkspaceMutated?.(() => {
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current)
      refreshTimer.current = window.setTimeout(() => void refresh(), 450)
    })
    return () => {
      unsub?.()
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current)
    }
  }, [adapter, refresh])

  useEffect(() => {
    if (selected === null || summary === null) {
      setDetail(null)
      return
    }
    const entry = summary.files.find((f) => f.path === selected.path)
    if (entry === undefined) {
      setDetail(null)
      return
    }
    let cancelled = false
    setLoadingDetail(true)
    void adapter.api
      .readFileDiff(selected.path, selected.scope, entry.status)
      .then((d) => {
        if (!cancelled) setDetail(d)
      })
      .catch((err: unknown) => {
        if (!cancelled) setNotice(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false)
      })
    return () => {
      cancelled = true
    }
  }, [adapter, selected, summary])

  const guardAiRunning = (opName: string): boolean => {
    if (!adapter.aiBridge.isAiRunning) return true
    return adapter.env.confirm(`当前项目有 AI 任务正在运行，仍要执行「${opName}」吗？`)
  }

  const runOp = async (fn: () => Promise<{ ok: boolean; error?: string }>, okMsg?: string): Promise<boolean> => {
    setBusy(true)
    try {
      const r = await fn()
      if (!r.ok) {
        setNotice(r.error ?? '操作失败')
        return false
      }
      if (okMsg !== undefined) setNotice(okMsg)
      await refresh()
      return true
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const handleStageRecommendedSources = (paths: string[]) => {
    if (paths.length === 0) return
    const preview = paths.slice(0, 10).map((p) => `  • ${p}`).join('\n')
    const more = paths.length > 10 ? `\n  … 以及其余 ${paths.length - 10} 个文件` : ''
    const ok = adapter.env.confirm(
      `确认将以下 ${paths.length} 个推荐源码/文档文件暂存（git add）？\n\n${preview}${more}`
    )
    if (!ok) return
    void runOp(() => adapter.api.stageFiles(paths), `已暂存 ${paths.length} 个推荐源码文件`)
  }

  const handleDiscard = (file: WorkbenchFileEntry) => {
    if (!guardAiRunning(`放弃修改 ${file.path}`)) return
    if (!adapter.env.confirm(`确定放弃 ${file.path} 的所有未暂存修改？此操作不可撤销。`)) return
    void runOp(() => adapter.api.discardFile(file.path, file.status === 'U'), `已放弃 ${file.path}`)
  }

  const handleStageHunk = (path: string, hunk: WorkbenchDiffHunk, unstage: boolean) => {
    void runOp(
      () => adapter.api.stageHunk(path, hunk, unstage),
      unstage ? '已取消暂存该 Hunk' : '已暂存该 Hunk'
    )
  }

  const handleRevertHunk = (path: string, hunk: WorkbenchDiffHunk) => {
    if (!guardAiRunning('回退 Hunk')) return
    if (!adapter.env.confirm(`确定回退 ${path} 中的此 Hunk？`)) return
    void runOp(() => adapter.api.revertHunk(path, hunk), '已回退该 Hunk')
  }

  const handleResolveConflict = (path: string, blockIndex: number, choice: ConflictChoice) => {
    void runOp(async () => {
      const r = await adapter.api.resolveConflict(path, blockIndex, choice)
      return { ok: r.ok, error: r.error }
    }, '已更新冲突块')
  }

  const handleSendHunkToAi = (path: string, hunk: WorkbenchDiffHunk, note: string) => {
    const snippet = hunk.lines
      .map((l) => `${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}${l.text}`)
      .join('\n')
    adapter.aiBridge.sendContextToAi({
      intent: 'review-fix',
      filePath: path,
      lineRange: hunk.header,
      snippet,
      instruction: note
    })
    setNotice(`已发送 ${path} 上下文到 AI 会话`)
  }

  const handleAskAiConflict = (path: string, block: ConflictBlock) => {
    const snippet = [
      `<<<<<<< ${block.oursLabel}`,
      ...block.oursLines,
      '=======',
      ...block.theirsLines,
      `>>>>>>> ${block.theirsLabel}`
    ].join('\n')
    adapter.aiBridge.sendContextToAi({
      intent: 'resolve-conflict',
      filePath: path,
      lineRange: `L${block.startLine}-L${block.endLine}`,
      snippet,
      instruction: `请结合两侧语义帮我解决 ${path} (L${block.startLine}-L${block.endLine}) 的合并冲突并验证。`
    })
    setNotice(`已请求 AI 协助解决 ${path} 冲突`)
  }

  const handleGenerateCommit = async (): Promise<{ message: string; fallback: boolean } | null> => {
    const res = await adapter.api.generateCommitMessage()
    setNotice(
      res.fallback
        ? '未检测到可用 AI 模型或请求超时，已按变更摘要自动填充提交信息'
        : '✦ 已由 AI 生成并填入 Commit Message'
    )
    return res
  }

  const files = summary?.files ?? []
  const stagedCount = files.filter((f) => f.staged).length

  return (
    <div className="gw-root" data-testid="gw-root">
      <div className="gw-bar">
        <button
          type="button"
          className={`gw-btn${tab === 'changes' ? ' active' : ''}`}
          data-testid="gw-tab-changes"
          onClick={() => setTab('changes')}
        >
          工作区变更 ({files.length})
        </button>
        <button
          type="button"
          className={`gw-btn${tab === 'pr' ? ' active' : ''}`}
          data-testid="gw-tab-pr"
          onClick={() => setTab('pr')}
        >
          PR 对比 &amp; 安全点
        </button>
        {summary !== null && (
          <button
            type="button"
            className="gw-btn mono"
            data-testid="gw-copy-branch"
            title={`点击复制分支名：${summary.branch}`}
            onClick={() => {
              void adapter.env.copyText(summary.branch).catch(() => {})
              setNotice(`已复制分支名：${summary.branch}`)
            }}
          >
            ⑂ {summary.branch}
            {summary.ahead > 0 ? ` ↑${summary.ahead}` : ''}
            {summary.behind > 0 ? ` ↓${summary.behind}` : ''} ⧉
          </button>
        )}
        <span className="gw-spacer" />
        {adapter.env.onRequestPush !== undefined && (
          <button
            type="button"
            className="gw-btn"
            disabled={busy}
            data-testid="gw-push-btn"
            title="推送到远程仓库（Ctrl+Shift+K）"
            onClick={adapter.env.onRequestPush}
          >
            ⇪ 推送{(summary?.ahead ?? 0) > 0 ? ` ↑${summary!.ahead}` : ''}
          </button>
        )}
        {adapter.env.renderHeaderExtra?.()}
        {adapter.env.onToggleSplit !== undefined && (
          <button
            type="button"
            className={`gw-btn${adapter.env.splitOpen === true ? ' active' : ''}`}
            data-testid="gw-toggle-split"
            onClick={adapter.env.onToggleSplit}
          >
            ◧ {adapter.env.splitOpen === true ? '退出分屏' : '分屏协同'}
          </button>
        )}
        <button type="button" className="gw-btn" disabled={busy} onClick={() => void refresh()}>
          ⟳ 刷新
        </button>
      </div>

      {adapter.aiBridge.isAiRunning && (
        <div className="gw-banner warn" data-testid="gw-ai-running-banner" role="status">
          <span>⚡ AI 正在当前项目运行中 — 变更将自动防抖同步；危险 Git 操作会先二次确认。</span>
        </div>
      )}

      {(summary?.operation !== null && summary?.operation !== undefined) || (summary?.conflictCount ?? 0) > 0 ? (
        <div className="gw-banner danger" data-testid="gw-conflict-banner" role="alert">
          <span>
            ⚠ 进行中操作：<b>{summary?.operation?.kind.toUpperCase() ?? 'CONFLICT'}</b>
            {(summary?.conflictCount ?? 0) > 0 ? ` · ${summary!.conflictCount} 个冲突文件` : ''}
          </span>
          <span className="gw-spacer" />
          <button
            type="button"
            className="gw-btn ai"
            disabled={!adapter.aiBridge.canInteract}
            onClick={() =>
              adapter.aiBridge.sendContextToAi({
                intent: 'resolve-conflict',
                instruction: '当前仓库存在合并冲突，请检查冲突文件并协助安全解决。'
              })
            }
          >
            ✦ 让 AI 解冲突
          </button>
          <button
            type="button"
            className="gw-btn"
            disabled={busy}
            onClick={() => void runOp(() => adapter.api.operationContinue(summary?.operation?.kind), '已继续完成操作')}
          >
            ✓ Continue
          </button>
          <button
            type="button"
            className="gw-btn danger"
            disabled={busy}
            onClick={() => void runOp(() => adapter.api.operationAbort(summary?.operation?.kind), '已中止当前操作')}
          >
            ✕ Abort
          </button>
        </div>
      ) : null}

      {notice !== '' && (
        <div className="gw-banner info" data-testid="gw-notice" role="status">
          <span>{notice}</span>
          <span className="gw-spacer" />
          <button type="button" className="gw-btn" onClick={() => setNotice('')}>
            ×
          </button>
        </div>
      )}

      {tab === 'pr' ? (
        <PrCheckpointPane onMutated={() => void refresh()} onNotice={setNotice} />
      ) : (
        <div className="gw-body">
          <div className="gw-left" style={{ width: leftWidth, maxWidth: 460 }}>
            <FileTreePane
              files={files}
              selected={selected}
              reviewedPaths={reviewed}
              busy={busy}
              onSelect={setSelected}
              onToggleReviewed={(p) =>
                setReviewed((prev) => {
                  const next = new Set(prev)
                  if (next.has(p)) next.delete(p)
                  else next.add(p)
                  return next
                })
              }
              onStage={(paths) => void runOp(() => adapter.api.stageFiles(paths))}
              onStageRecommendedSources={handleStageRecommendedSources}
              onUnstage={(paths) => void runOp(() => adapter.api.unstageFiles(paths))}
              onDiscard={handleDiscard}
            />
            <CommitComposer
              stagedCount={stagedCount}
              totalCount={files.length}
              busy={busy}
              onCommit={async (message, amend, andPush) => {
                if (!guardAiRunning('提交代码')) return false
                const ok = await runOp(() => adapter.api.commit(message, amend), '提交成功')
                if (ok && andPush) {
                  if (adapter.env.onRequestPush !== undefined) {
                    adapter.env.onRequestPush()
                  } else {
                    await runOp(() => adapter.api.push(), '推送成功')
                  }
                }
                return ok
              }}
              onGenerateCommit={handleGenerateCommit}
            />
          </div>
          <div
            className="gw-resizer"
            role="separator"
            aria-orientation="vertical"
            title="拖拽调整文件列表宽度"
            onMouseDown={startResizeLeft}
          />

          <DiffPane
            detail={detail}
            loading={loadingDetail}
            busy={busy}
            canAiInteract={adapter.aiBridge.canInteract}
            onStageHunk={handleStageHunk}
            onRevertHunk={handleRevertHunk}
            onResolveConflict={handleResolveConflict}
            onSendHunkToAi={handleSendHunkToAi}
            onAskAiResolveConflict={handleAskAiConflict}
          />
        </div>
      )}
    </div>
  )
}
