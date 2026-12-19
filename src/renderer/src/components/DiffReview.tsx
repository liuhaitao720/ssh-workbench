import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { DiffFileEntry, DiffHunk, GitRepoStatus } from '../../../shared/types'
import { samePath } from '../../../shared/git-graph'
import { activeMirrorDirOf, useAppStore } from '../store'
import { useI18n } from '../i18n'
import { escapeStackSize, pushEscape } from '../hooks/escape-stack'
import { focusActiveTerminal } from './TerminalPanel'

/**
 * v2.0.2 主区审查模式（git diff）：文件列表 + 统一 diff 双栏，覆盖终端区渲染
 * （终端 DOM 常驻仅 display 隐藏——xterm 实例与滚动位置不丢）。
 *
 * 键盘模型（焦点决定 ↑/↓ 语义）：
 * - 文件列表聚焦：↑/↓ 换文件（选中即预览），Home/End 首末文件；
 * - diff 视图聚焦：↑/↓ 上/下一个修改点（hunk），滚到视口中央；越过文件尾
 *   自动进入下一文件首个 hunk（连续审查流）；Home/End 首/末 hunk；
 * - Tab 两栏与工具栏轮转；Esc 关闭审查（回上一个任务终端）。
 * hunk 游标为组件本地态（切文件重置为 0）。
 */
export function DiffReview({
  status,
  onActionDone
}: {
  status?: GitRepoStatus | null
  onActionDone?: () => void
} = {}) {
  const t = useI18n()
  const reviewState = useAppStore((s) => s.reviewState)
  const projects = useAppStore((s) => s.projects)
  const connections = useAppStore((s) => s.connections)
  const selectReviewFile = useAppStore((s) => s.selectReviewFile)
  const refreshReview = useAppStore((s) => s.refreshReview)
  const closeReview = useAppStore((s) => s.closeReview)
  const openTaskAutoResume = useAppStore((s) => s.openTaskAutoResume)
  const [hunkIndex, setHunkIndex] = useState(0)
  const [focusPane, setFocusPane] = useState<'list' | 'diff'>('list')
  const [commitMsg, setCommitMsg] = useState('')
  const [amend, setAmend] = useState(false)
  const [actBusy, setActBusy] = useState(false)
  const [actNotice, setActNotice] = useState<{ text: string; isErr: boolean } | null>(null)
  const [pendingDiscard, setPendingDiscard] = useState<{
    path: string
    untracked: boolean
    staged: boolean
    status: DiffFileEntry['status']
  } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const diffRef = useRef<HTMLDivElement>(null)
  const hunkRefs = useRef<Array<HTMLDivElement | null>>([])

  const project = projects.find((p) => p.id === reviewState?.projectId)
  const files = reviewState?.files ?? []
  const detail = reviewState?.detail ?? null
  const selected = files.find((f) => f.path === reviewState?.selectedPath) ?? null
  const selectedSection = reviewState?.selectedSection

  const stagedFiles = useMemo(() => files.filter((f) => f.staged === true), [files])
  // MM（同时含已暂存与未暂存）文件同时出现在两组，避免未暂存修改被吞掉无法再暂存
  const unstagedFiles = useMemo(
    () => files.filter((f) => f.unstaged === true || f.staged !== true),
    [files]
  )
  // 视觉分组顺序（用于键盘上下导航与 UI 一致）
  const visualRows = useMemo(
    () => [
      ...stagedFiles.map((f) => ({ f, section: 'staged' as const })),
      ...unstagedFiles.map((f) => ({ f, section: 'unstaged' as const }))
    ],
    [stagedFiles, unstagedFiles]
  )

  useEffect(() => {
    if (pendingDiscard === null) return
    return pushEscape(() => {
      if (!actBusy) setPendingDiscard(null)
    })
  }, [pendingDiscard, actBusy])

  // 首个带详情的文件自动选中（打开/刷新后免一次点击）
  useEffect(() => {
    if (reviewState === null) return
    if (reviewState.selectedPath === null && visualRows.length > 0) {
      const first = visualRows.find((r) => r.f.status !== 'U') ?? visualRows[0]!
      void selectReviewFile(first.f.path, first.section)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅清单到位时补选首文件
  }, [reviewState?.projectId, reviewState?.cwd, visualRows])

  // 切文件或切分组重置 hunk 游标
  useEffect(() => {
    setHunkIndex(0)
  }, [reviewState?.selectedPath, reviewState?.selectedSection])

  // hunk 跳转：滚到视口中央 + 播报（aria-live 在计数器节点上）。
  // scrollIntoView 可选调用（jsdom 无此 API——测试环境不因缺实现炸树）
  useEffect(() => {
    hunkRefs.current[hunkIndex]?.scrollIntoView?.({ block: 'center' })
  }, [hunkIndex, reviewState?.selectedPath])

  const hunks = detail?.hunks ?? []
  const hunkCount = hunks.length

  /** 连续审查：dir=±1 hunk；越界则换文件（下一/上一文件的首/末 hunk） */
  const navHunk = (dir: 1 | -1): void => {
    const next = hunkIndex + dir
    if (next >= 0 && next < hunkCount) {
      setHunkIndex(next)
      return
    }
    const idx = files.findIndex((f) => f.path === reviewState?.selectedPath)
    if (idx < 0) return
    // 跳过未跟踪文件（无 hunk 可看）
    for (let i = idx + dir; i >= 0 && i < files.length; i += dir) {
      if (files[i]!.status !== 'U') {
        void selectReviewFile(files[i]!.path)
        setHunkIndex(dir === 1 ? 0 : -1) // -1=待详情到位后取末 hunk
        return
      }
    }
  }
  // 详情到位后取末 hunk（-1 哨兵）
  useEffect(() => {
    if (hunkIndex === -1 && hunkCount > 0) setHunkIndex(hunkCount - 1)
  }, [hunkIndex, hunkCount])

  /** 文件列表键盘：按 UI 视觉分组顺序 ↑/↓ 换文件（跳过未跟踪）、Home/End 首末 */
  const onListKeyDown = (e: ReactKeyboardEvent): void => {
    const cur = visualRows.findIndex(
      (r) => r.f.path === reviewState?.selectedPath && (selectedSection === undefined || r.section === selectedSection)
    )
    const step = (dir: 1 | -1, from?: number): void => {
      for (let i = (from ?? cur) + dir; i >= 0 && i < visualRows.length; i += dir) {
        const row = visualRows[i]!
        if (row.f.status !== 'U') {
          void selectReviewFile(row.f.path, row.section)
          return
        }
      }
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      step(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      step(-1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      step(1, -1)
    } else if (e.key === 'End') {
      e.preventDefault()
      step(-1, visualRows.length)
    }
  }

  const onDiffKeyDown = (e: ReactKeyboardEvent): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      navHunk(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      navHunk(-1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      setHunkIndex(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      if (hunkCount > 0) setHunkIndex(hunkCount - 1)
    }
  }

  // Esc 关审查（焦点在两栏内时）；关闭后焦点还终端
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || useAppStore.getState().reviewState === null) return
      // 弹窗类场景不抢（对话框自身处理 Esc）——简单起见仅审查前台时响应
      if (!useAppStore.getState().reviewActive) return
      // v2.3.0（2.12）：Esc 栈非空（对话框 / 命令面板等浮层打开）时让位，只关最上层
      if (escapeStackSize() > 0) return
      closeReview()
      focusActiveTerminal()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeReview])

  // 自动选中后列表滚动跟随（可选调用——jsdom 兼容）
  useEffect(() => {
    const idx = files.findIndex((f) => f.path === reviewState?.selectedPath)
    if (idx >= 0) {
      listRef.current
        ?.querySelector(`[data-diff-file="${idx}"]`)
        ?.scrollIntoView?.({ block: 'nearest' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 选中文件变化时跟随
  }, [reviewState?.selectedPath])

  const total = useMemo(
    () => ({
      add: files.reduce((n, f) => n + (f.add ?? 0), 0),
      del: files.reduce((n, f) => n + (f.del ?? 0), 0)
    }),
    [files]
  )

  if (reviewState === null) return null
  const activeMirrorDir = activeMirrorDirOf(connections, project)
  const defaultDir = activeMirrorDir ?? project?.dir
  const isWorktree = defaultDir !== undefined && !samePath(reviewState.cwd, defaultDir)
  const title = `${project?.name ?? ''}${isWorktree ? ' · worktree' : ''}`
  // 模式 L 下若审查的是远端 project.dir（cwd ≠ mirrorDir），必须显式带 repoArg，防止 gitAction 错落本地镜像仓
  const repoArg =
    defaultDir !== undefined && !samePath(reviewState.cwd, defaultDir) ? reviewState.cwd : undefined

  const runDiffGit = async (
    action: Parameters<typeof window.cwb.gitAction>[1],
    okText?: string
  ): Promise<boolean> => {
    setActBusy(true)
    setActNotice(null)
    try {
      const r =
        repoArg !== undefined
          ? await window.cwb.gitAction(reviewState.projectId, action, repoArg)
          : await window.cwb.gitAction(reviewState.projectId, action)
      if (!r.ok) {
        setActNotice({ text: r.error ?? 'git action failed', isErr: true })
        return false
      }
      if (okText !== undefined) setActNotice({ text: okText, isErr: false })
      await refreshReview()
      onActionDone?.()
      window.dispatchEvent(new CustomEvent('cwb-git-refresh'))
      return true
    } catch (err) {
      setActNotice({ text: err instanceof Error ? err.message : String(err), isErr: true })
      return false
    } finally {
      setActBusy(false)
    }
  }

  const handleCommit = async (andPush: boolean): Promise<void> => {
    const msg = commitMsg.trim()
    if (msg === '') {
      setActNotice({ text: t('git.v2.commitEmpty'), isErr: true })
      return
    }
    if (!amend && stagedFiles.length === 0) {
      setActNotice({ text: t('git.v2.needStaged'), isErr: true })
      return
    }
    const ok = await runDiffGit({ op: 'commit', message: msg, amend }, t('git.actionOk'))
    if (!ok) return
    setCommitMsg('')
    setAmend(false)
    if (andPush) {
      const cur = status?.current ?? ''
      const curInfo = status?.branches.find((b) => b.name === cur)
      const firstRemote = status?.remotes[0]?.name
      const needUpstream = curInfo !== undefined && curInfo.upstream === undefined && firstRemote !== undefined && cur !== ''
      await runDiffGit(
        needUpstream
          ? { op: 'push', remote: firstRemote, branch: cur, setUpstream: true }
          : { op: 'push' },
        t('git.actionOk')
      )
    }
  }

  const isRowSelected = (path: string, section: 'staged' | 'unstaged'): boolean =>
    path === reviewState.selectedPath && (selectedSection === undefined || selectedSection === section)

  const renderFileRow = (f: (typeof files)[number], i: number, section: 'staged' | 'unstaged') => {
    const rowSel = isRowSelected(f.path, section)
    return (
      <div
        key={`${section}:${f.path}`}
        className={`diff-file-wrap${rowSel ? ' selected' : ''}`}
      >
        <button
          type="button"
          role="option"
          aria-selected={rowSel}
          className={`diff-file-row${rowSel ? ' selected' : ''}`}
          data-diff-file={i}
          data-status={f.status}
          title={f.oldPath !== undefined ? `${f.oldPath} → ${f.path}` : f.path}
          onClick={() => void selectReviewFile(f.path, section)}
        >
          <span className="diff-status-chip" data-status={f.status} aria-hidden="true">
            {f.status === 'U' ? '?' : f.status}
          </span>
          <span className="diff-file-path">
            {basePath(f.path)}
            <span className="diff-file-dir">{dirPath(f.path)}</span>
          </span>
          {(f.add !== undefined || f.del !== undefined) && (
            <span className="diff-file-counts">
              <span className="diff-add">{f.add !== undefined ? `+${f.add}` : ''}</span>{' '}
              <span className="diff-del">{f.del !== undefined ? `−${f.del}` : ''}</span>
            </span>
          )}
        </button>
        <button
          type="button"
          className="diff-stage-btn"
          disabled={actBusy}
          title={section === 'staged' ? t('git.v2.unstageOne') : t('git.v2.stageOne')}
          aria-label={section === 'staged' ? t('git.v2.unstageOne') : t('git.v2.stageOne')}
          onClick={(e) => {
            e.stopPropagation()
            void runDiffGit(
              section === 'staged' ? { op: 'unstage', paths: [f.path] } : { op: 'stage', paths: [f.path] }
            )
          }}
        >
          {section === 'staged' ? '−' : '+'}
        </button>
      </div>
    )
  }

  const selectedIsStagedView =
    selected !== null &&
    (selectedSection === 'staged' || (selectedSection === undefined && selected.staged === true && selected.unstaged !== true))

  return (
    <div className="diff-review" data-testid="diff-review" role="region" aria-label={t('review.title')}>
      {/* 工具栏：标题 + 汇总 + 刷新/关闭 */}
      <div className="diff-toolbar">
        <span className="diff-title mono" title={`${reviewState.cwd} (${t('review.base')})`}>
          {t('review.title')} · {title}
        </span>
        {files.length > 0 && (
          <span className="diff-summary">
            {t('review.summary', { files: files.length })}
            <span className="diff-add"> +{total.add}</span>
            <span className="diff-del"> −{total.del}</span>
          </span>
        )}
        <span className="diff-toolbar-acts">
          <button
            type="button"
            className="btn small"
            disabled={reviewState.loading}
            onClick={() => void refreshReview()}
          >
            {reviewState.loading ? t('common.detecting') : t('review.refresh')}
          </button>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              const back = useAppStore.getState().activeTaskId
              closeReview()
              if (back !== null) openTaskAutoResume(back)
            }}
            title={t('review.closeHint')}
          >
            × {t('common.close')}
          </button>
        </span>
      </div>

      <div className="diff-body">
        {/* 左栏：Staged / Unstaged 文件列表 + 底部常驻提交构造器 */}
        <div className="diff-left-col">
          <div
            ref={listRef}
            className={`diff-files${focusPane === 'list' ? ' focused' : ''}`}
            role="listbox"
            aria-label={t('review.filesAria')}
            tabIndex={0}
            onFocus={() => setFocusPane('list')}
            onKeyDown={onListKeyDown}
          >
            {reviewState.loading && files.length === 0 && (
              <div className="diff-empty">{t('common.detecting')}</div>
            )}
            {!reviewState.loading && reviewState.error !== '' && (
              <div className="diff-error">
                <p>{reviewState.error}</p>
                <button type="button" className="btn small" onClick={() => void refreshReview()}>
                  {t('review.refresh')}
                </button>
              </div>
            )}
            {!reviewState.loading && reviewState.error === '' && files.length === 0 && (
              <div className="diff-empty">{t('review.clean')}</div>
            )}
            {stagedFiles.length > 0 && (
              <div className="diff-group">
                <div className="diff-group-head">
                  <span>{t('git.v2.stagedGroup')}</span>
                  <span className="diff-group-cnt">{stagedFiles.length}</span>
                  <span style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="btn-link"
                    disabled={actBusy}
                    data-testid="diff-unstage-all"
                    onClick={() => void runDiffGit({ op: 'unstage' })}
                  >
                    {t('git.v2.unstageAll')}
                  </button>
                </div>
                {stagedFiles.map((f) => renderFileRow(f, files.indexOf(f), 'staged'))}
              </div>
            )}
            {unstagedFiles.length > 0 && (
              <div className="diff-group">
                <div className="diff-group-head">
                  <span>{t('git.v2.unstagedGroup')}</span>
                  <span className="diff-group-cnt">{unstagedFiles.length}</span>
                  <span style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="btn-link"
                    disabled={actBusy}
                    data-testid="diff-stage-all"
                    onClick={() => void runDiffGit({ op: 'stage' })}
                  >
                    {t('git.v2.stageAll')}
                  </button>
                </div>
                {unstagedFiles.map((f) => renderFileRow(f, files.indexOf(f), 'unstaged'))}
              </div>
            )}
          </div>

          {/* 底部常驻提交构造器（Git 工作台 v2 一体化变更提交） */}
          <div className="git-commit-composer" data-testid="git-commit-composer">
            {actNotice !== null && (
              <div className={`git-composer-notice${actNotice.isErr ? ' err' : ''}`} role="status">
                {actNotice.text}
              </div>
            )}
            <textarea
              className="git-commit-input"
              data-testid="git-commit-input"
              placeholder={t('git.v2.commitPlaceholder')}
              value={commitMsg}
              onChange={(e) => setCommitMsg(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void handleCommit(false)
                }
              }}
            />
            <div className="git-commit-opts">
              <label>
                <input
                  type="checkbox"
                  checked={amend}
                  onChange={(e) => {
                    const checked = e.target.checked
                    setAmend(checked)
                    if (checked && commitMsg.trim() === '' && status?.headSubject !== undefined) {
                      setCommitMsg(status.headSubject)
                    }
                  }}
                />
                {t('git.v2.amend')}
              </label>
              <span className="mono">{t('git.v2.stagedCount', { staged: stagedFiles.length, total: files.length })}</span>
            </div>
            <div className="git-commit-btns">
              <button
                type="button"
                className="btn small primary"
                data-testid="git-commit-btn"
                disabled={actBusy}
                onClick={() => void handleCommit(false)}
              >
                ✓ {t('git.v2.commit')}
              </button>
              <button
                type="button"
                className="btn small"
                data-testid="git-commit-push-btn"
                disabled={actBusy}
                onClick={() => void handleCommit(true)}
              >
                ⇪ {t('git.v2.commitPush')}
              </button>
            </div>
          </div>
        </div>

        {/* diff 视图栏 */}
        <div
          ref={diffRef}
          className={`diff-view${focusPane === 'diff' ? ' focused' : ''}`}
          role="region"
          aria-label={selected !== null ? selected.path : t('review.viewAria')}
          tabIndex={0}
          onFocus={() => setFocusPane('diff')}
          onKeyDown={onDiffKeyDown}
        >
          {selected === null ? (
            <div className="diff-empty">{t('review.pickFile')}</div>
          ) : selected.status === 'U' ? (
            <div className="diff-empty">
              <p className="mono">{selected.path}</p>
              <p>{t('review.untracked')}</p>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 8 }}>
                <button
                  type="button"
                  className="btn small"
                  disabled={actBusy}
                  onClick={() => void runDiffGit({ op: 'stage', paths: [selected.path] })}
                >
                  {t('git.v2.stageOne')}
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  disabled={actBusy}
                  onClick={() =>
                    setPendingDiscard({
                      path: selected.path,
                      untracked: true,
                      staged: false,
                      status: selected.status
                    })
                  }
                >
                  {t('git.v2.discard')}
                </button>
              </div>
            </div>
          ) : reviewState.detailLoading ? (
            <div className="diff-empty">{t('common.detecting')}</div>
          ) : (
            <>
              <div className="diff-file-header mono" title={selected.path}>
                <span>{selected.path}</span>
                <span className="diff-file-counts">
                  <span className="diff-add">+{selected.add ?? 0}</span>{' '}
                  <span className="diff-del">−{selected.del ?? 0}</span>
                </span>
                {detail?.truncated === true && <span className="diff-truncated">{t('review.truncated')}</span>}
                <span style={{ flex: 1 }} />
                <button
                  type="button"
                  className="btn btn-mini"
                  disabled={actBusy}
                  onClick={() =>
                    void runDiffGit(
                      selectedIsStagedView
                        ? { op: 'unstage', paths: [selected.path] }
                        : { op: 'stage', paths: [selected.path] }
                    )
                  }
                >
                  {selectedIsStagedView ? t('git.v2.unstageOne') : t('git.v2.stageOne')}
                </button>
                <button
                  type="button"
                  className="btn btn-mini danger"
                  disabled={actBusy}
                  onClick={() =>
                    setPendingDiscard({
                      path: selected.path,
                      untracked: selected.status === 'U',
                      staged: selectedIsStagedView,
                      status: selected.status
                    })
                  }
                >
                  {t('git.v2.discard')}
                </button>
              </div>
              {detail === null || detail.hunks.length === 0 ? (
                <div className="diff-empty">
                  <p>{detail?.binary === true ? t('review.binary') : t('review.noChanges')}</p>
                </div>
              ) : (
                <div className="diff-lines mono">
                  {detail.hunks.map((h, hi) => (
                    <HunkBlock
                      key={hi}
                      hunk={h}
                      active={hi === hunkIndex}
                      refEl={(el) => {
                        hunkRefs.current[hi] = el
                      }}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* 受控放弃修改确认弹窗（替代 window.confirm，不阻塞渲染进程且适配可移植宿主） */}
      {pendingDiscard !== null && (
        <div
          className="git-dialog-overlay"
          role="dialog"
          aria-label={t('git.v2.discard')}
          onClick={(e) => {
            if (e.target === e.currentTarget && !actBusy) setPendingDiscard(null)
          }}
        >
          <div className="git-dialog-card">
            <p className="git-dialog-title">{t('git.v2.discard')}</p>
            <p className="git-dialog-hint">{t('git.v2.discardConfirm', { path: pendingDiscard.path })}</p>
            <div className="git-dialog-actions">
              <button
                type="button"
                className="btn"
                disabled={actBusy}
                onClick={() => setPendingDiscard(null)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={actBusy}
                data-testid="diff-discard-confirm"
                onClick={() => {
                  const target = pendingDiscard
                  setPendingDiscard(null)
                  void runDiffGit({
                    op: 'discard',
                    path: target.path,
                    untracked: target.untracked,
                    staged: target.staged,
                    status: target.status
                  })
                }}
              >
                {t('git.v2.discard')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* hunk 计数器（可点 ‹ ›；aria-live 播报跳转） */}
      {selected !== null && selected.status !== 'U' && hunkCount > 0 && (
        <div className="diff-hunk-nav">
          <button type="button" className="btn btn-mini" onClick={() => navHunk(-1)} aria-label={t('review.prevHunk')}>
            ‹
          </button>
          <span className="diff-hunk-count" role="status" aria-live="polite">
            {t('review.hunkOf', { current: Math.max(hunkIndex, 0) + 1, total: hunkCount })}
          </span>
          <button type="button" className="btn btn-mini" onClick={() => navHunk(1)} aria-label={t('review.nextHunk')}>
            ›
          </button>
          <span className="diff-hunk-hint">{t('review.hunkHint')}</span>
        </div>
      )}
    </div>
  )
}

/** 单个 hunk 块：@@ 头 + 行序列；active=当前修改点（左缘 accent 竖条） */
function HunkBlock({
  hunk,
  active,
  refEl
}: {
  hunk: DiffHunk
  active: boolean
  refEl: (el: HTMLDivElement | null) => void
}) {
  return (
    <div ref={refEl} className={`diff-hunk${active ? ' active' : ''}`} data-hunk-active={active}>
      <div className="diff-hunk-header">{hunk.header}</div>
      {hunk.lines.map((l, i) => (
        <div key={i} className="diff-line" data-type={l.type}>
          <span className="diff-no diff-no-old">{l.oldNo ?? ''}</span>
          <span className="diff-no diff-no-new">{l.newNo ?? ''}</span>
          <span className="diff-sign" aria-hidden="true">
            {l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}
          </span>
          <span className="diff-text">{l.text}</span>
        </div>
      ))}
    </div>
  )
}

/** 任务结束审查提示 toast（ReviewHint 事件驱动；10s 自动收起） */
export function ReviewHintToast() {
  const t = useI18n()
  const hint = useAppStore((s) => s.reviewHint)
  const dismiss = useAppStore((s) => s.dismissReviewHint)
  const openReview = useAppStore((s) => s.openReview)
  const projects = useAppStore((s) => s.projects)

  useEffect(() => {
    if (hint === null) return
    const timer = window.setTimeout(() => dismiss(), 10_000)
    return () => window.clearTimeout(timer)
  }, [hint, dismiss])

  if (hint === null) return null
  const project = projects.find((p) => p.id === hint.projectId)
  if (project === undefined) return null
  return (
    <div className="review-hint-toast" role="status" data-testid="review-hint-toast">
      <span>
        {t('review.hintBody', {
          project: project.name,
          files: hint.files,
          add: hint.add ?? 0,
          del: hint.del ?? 0
        })}
      </span>
      <span className="diff-toolbar-acts">
        <button
          type="button"
          className="btn small primary"
          onClick={() => {
            void openReview(hint.projectId, hint.cwd)
            dismiss()
          }}
        >
          {t('review.hintOpen')}
        </button>
        <button type="button" className="btn small" onClick={dismiss}>
          {t('common.close')}
        </button>
      </span>
    </div>
  )
}

function basePath(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx >= 0 ? (path.slice(idx + 1) || path) : path
}

function dirPath(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx > 0 ? path.slice(0, idx) : ''
}
