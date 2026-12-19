import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type {
  DiffFileDetail,
  GitActionPayload,
  GitCommitFileInfo,
  GitCommitInfo,
  GitRepoEntry,
  GitRepoStatus
} from '../../../shared/types'
import { computeCommitGraphLayout, parseCommitRefs, samePath } from '../../../shared/git-graph'
import { activeMirrorDirOf, useAppStore } from '../store'
import { useI18n } from '../i18n'
import { escapeStackSize, pushEscape } from '../hooks/escape-stack'
import { DiffReview } from './DiffReview'
import { SidebarMenu } from './SidebarMenu'
import { focusActiveTerminal } from './TerminalPanel'

/**
 * v2.2.5 Git 工作台（用户需求 2026-11-23，IDEA Git 工具窗式；合并原代码审查窗口——
 * 用户指令：审查窗口移除，工作区变更为本面板的一个模式）。
 *
 * 结构：
 * - GitFrame：主区前台容器（TerminalPanel 挂载，三方互斥：任务/Git/SSH）——
 *   顶栏（模式切换 工作区|历史 + 当前分支↑↓ + Stash/远程/⟳/拉取/推送）+ 内容；
 *   工作区模式=嵌入 DiffReview（reviewState 机器原样复用）；历史模式=GitHistory。
 * - GitHistory：左分支栏（本地/远程 + 行右键动作）+ 中提交时间线（git --graph
 *   ASCII 前缀逐字符渲染，保留分叉/合并曲线）+ 右提交详情（变更文件 → diff 弹窗）。
 * - 动作弹窗：合并/拉取模式选择（--ff-only|--no-ff|--rebase）、推送（-f 确认）、
 *   新建分支、Stash 面板、远程 URL 管理。全走 gitAction IPC（git 自带命令）。
 */

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 相对时间（IDEA log 式）：今天=时:分，今年=月-日，往年=yyyy-mm-dd */
function relTime(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === now.toDateString()) return hm
  const md = `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`
  if (d.getFullYear() === now.getFullYear()) return md
  return `${d.getFullYear()}-${md}`
}

/** 多泳道 SVG Commit Graph 配色（按泳道循环，适配暗色/浅色主题） */
const GRAPH_LANE_COLORS = ['#4c8fd6', '#a78bfa', '#5cd186', '#e6b95c', '#ef6f6f']

/**
 * 彩色多泳道 SVG Commit Graph 单元格：
 * 底层拓扑解析已抽离到 src/shared/git-graph.ts（纯函数，零 React 依赖），
 * 区分上半段入边、下半段出边与分叉/合并贝塞尔曲线。
 */
function CommitGraphSvg({ graph, selected }: { graph: string; selected: boolean }): ReactElement {
  const layout = computeCommitGraphLayout(graph)
  const laneSpacing = 14
  const padX = 12
  const width = Math.max(44, padX * 2 + layout.maxLane * laneSpacing)
  const laneX = (lane: number): number => padX + Math.min(lane, layout.maxLane) * laneSpacing
  const starColor = GRAPH_LANE_COLORS[layout.starLane % GRAPH_LANE_COLORS.length]!

  return (
    <svg className="git-graph-svg" width={width} height={36} viewBox={`0 0 ${width} 36`} aria-hidden="true">
      {layout.topLanes.map((lane) => {
        const x = laneX(lane)
        const color = GRAPH_LANE_COLORS[lane % GRAPH_LANE_COLORS.length]!
        return (
          <line
            key={`t-${lane}`}
            x1={x}
            y1={0}
            x2={x}
            y2={18}
            stroke={color}
            strokeWidth={lane === layout.starLane ? 1.8 : 1.4}
            strokeOpacity={lane === layout.starLane ? 0.65 : 0.42}
          />
        )
      })}
      {layout.bottomLanes.map((lane) => {
        const x = laneX(lane)
        const color = GRAPH_LANE_COLORS[lane % GRAPH_LANE_COLORS.length]!
        return (
          <line
            key={`b-${lane}`}
            x1={x}
            y1={18}
            x2={x}
            y2={36}
            stroke={color}
            strokeWidth={lane === layout.starLane ? 1.8 : 1.4}
            strokeOpacity={lane === layout.starLane ? 0.65 : 0.42}
          />
        )
      })}
      {layout.curves.map((c, idx) => {
        const x1 = laneX(c.from)
        const x2 = laneX(c.to)
        const color = GRAPH_LANE_COLORS[Math.max(c.from, c.to) % GRAPH_LANE_COLORS.length]!
        const yStart = c.dir === 'up' ? 0 : 18
        const yEnd = c.dir === 'up' ? 18 : 36
        const midY = (yStart + yEnd) / 2
        return (
          <path
            key={`c-${idx}`}
            d={`M ${x1} ${yStart} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${yEnd}`}
            fill="none"
            stroke={color}
            strokeWidth={1.6}
            strokeOpacity={0.78}
          />
        )
      })}
      <circle
        cx={laneX(layout.starLane)}
        cy={18}
        r={selected ? 4.8 : 4}
        fill={selected ? starColor : 'var(--bg-panel)'}
        stroke={starColor}
        strokeWidth={2}
      />
    </svg>
  )
}

function splitFilePath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf('/')
  if (idx < 0) return { name: path, dir: '' }
  return { name: path.slice(idx + 1) || path, dir: path.slice(0, idx) }
}

// ══════════════════════════ GitFrame（前台容器）══════════════════════════

export function GitFrame() {
  const t = useI18n()
  const projects = useAppStore((s) => s.projects)
  const connections = useAppStore((s) => s.connections)
  const reviewState = useAppStore((s) => s.reviewState)
  const reviewActive = useAppStore((s) => s.reviewActive)
  const gitPanel = useAppStore((s) => s.gitPanel)
  const openReview = useAppStore((s) => s.openReview)
  const openGitPanel = useAppStore((s) => s.openGitPanel)
  const activateReview = useAppStore((s) => s.activateReview)
  const activateGit = useAppStore((s) => s.activateGit)
  const refreshReview = useAppStore((s) => s.refreshReview)
  const mirrorStatusMap = useAppStore((s) => s.mirrorStatusMap)
  const checkMirrorStatusFlow = useAppStore((s) => s.checkMirrorStatusFlow)

  // 前台审查优先取 reviewState.projectId，防止顶栏项目 A + 内容区项目 B 错位
  const projectId = reviewActive
    ? (reviewState?.projectId ?? gitPanel?.projectId ?? null)
    : (gitPanel?.projectId ?? reviewState?.projectId ?? null)
  const project = projectId !== null ? projects.find((p) => p.id === projectId) : undefined
  const activeMirrorDir = activeMirrorDirOf(connections, project)
  const mode: 'worktree' | 'history' = reviewActive ? 'worktree' : 'history'

  /** 多仓库项目（如非 git 容器目录）下的子仓库清单与当前选中仓库 */
  const [repos, setRepos] = useState<GitRepoEntry[]>([])
  const [reposLoading, setReposLoading] = useState(false)
  const [reposError, setReposError] = useState('')
  const [selectedRepoDir, setSelectedRepoDir] = useState<string | null>(null)
  const lastRepoByProject = useRef<Map<string, string>>(new Map())

  /** 仓库状态（当前分支/徽记/stash 数/冲突态——顶栏展示；两模式共用） */
  const [status, setStatus] = useState<GitRepoStatus | null>(null)
  const [statusError, setStatusError] = useState('')
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<DialogState>(null)
  /** 拉取/合并等动作后的轻提示（成功 4s / 错误 8s；错误标红） */
  const [notice, setNotice] = useState<{ text: string; isErr: boolean } | null>(null)
  const noticeTimer = useRef<number | null>(null)
  const statusSeqRef = useRef(0)

  // 模式 L 镜像项目直接进 Git 工作台时懒检一次镜像状态（确保拓扑横幅有远端分支预警）
  useEffect(() => {
    if (project === undefined || activeMirrorDir === undefined) return
    if (mirrorStatusMap[project.id] === undefined) {
      void checkMirrorStatusFlow(project.id)
    }
  }, [project, activeMirrorDir, mirrorStatusMap, checkMirrorStatusFlow])

  // 历史模式下按 Esc 收起回终端（无浮层占栈时，与底栏提示一致）
  useEffect(() => {
    if (mode !== 'history') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (escapeStackSize() > 0) return
      const s = useAppStore.getState()
      if (!s.gitActive) return
      if (s.activeTaskId !== null) s.setActive(s.activeTaskId)
      else useAppStore.setState({ gitActive: false })
      focusActiveTerminal()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode])

  useEffect(() => {
    if (projectId === null || project === undefined) {
      setRepos([])
      setSelectedRepoDir(null)
      setReposLoading(false)
      setReposError('')
      return
    }
    if (project.isGit) {
      // v2.8 模式 L：仅在连接开启模式 L 且已建镜像时走本地镜像仓
      const repoDir = activeMirrorDir ?? project.dir
      setRepos([{ name: project.name, relPath: '.', dir: repoDir }])
      setSelectedRepoDir(repoDir)
      setReposLoading(false)
      setReposError('')
      return
    }
    let cancelled = false
    setRepos([])
    setSelectedRepoDir(null)
    setStatus(null)
    setStatusError('')
    setReposLoading(true)
    setReposError('')
    void window.cwb
      .gitListRepos(projectId)
      .then((r) => {
        if (cancelled) return
        if (r.ok) {
          setRepos(r.repos)
          const remembered = lastRepoByProject.current.get(projectId)
          const picked =
            remembered !== undefined && r.repos.some((x) => x.dir === remembered)
              ? remembered
              : (r.repos[0]?.dir ?? null)
          setSelectedRepoDir(picked)
        } else {
          setReposError(r.error)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setReposError(errMsg(err))
      })
      .finally(() => {
        if (!cancelled) setReposLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, project?.isGit, project?.dir, project?.name, activeMirrorDir])

  const repoArg =
    project !== undefined && selectedRepoDir !== null && !samePath(selectedRepoDir, project.dir)
      ? selectedRepoDir
      : undefined
  const hasRepo = selectedRepoDir !== null

  const loadStatus = useCallback(
    (pid: string, rArg?: string) => {
      const seq = ++statusSeqRef.current
      const p = rArg !== undefined ? window.cwb.gitStatus(pid, rArg) : window.cwb.gitStatus(pid)
      void p
        .then((r) => {
          if (seq !== statusSeqRef.current) return
          if (r.ok) {
            setStatus(r.status)
            setStatusError('')
          } else {
            setStatus(null)
            setStatusError(r.error)
          }
        })
        .catch((err: unknown) => {
          if (seq !== statusSeqRef.current) return
          setStatusError(errMsg(err))
        })
    },
    []
  )
  useEffect(() => {
    if (projectId !== null && selectedRepoDir !== null) loadStatus(projectId, repoArg)
  }, [projectId, selectedRepoDir, repoArg, loadStatus])

  /** 统一动作入口：执行 → 提示（含完整错误回传）→ 状态/审查/日志/镜像全刷新 */
  const runAction = useCallback(
    async (action: GitActionPayload): Promise<{ ok: boolean; error?: string }> => {
      if (projectId === null || selectedRepoDir === null) return { ok: false, error: 'no repo selected' }
      setBusy(true)
      try {
        const r =
          repoArg !== undefined
            ? await window.cwb.gitAction(projectId, action, repoArg)
            : await window.cwb.gitAction(projectId, action)
        if (!r.ok) {
          const msg = r.error ?? 'git action failed'
          setNotice({ text: msg, isErr: true })
          loadStatus(projectId, repoArg) // 失败后也重读状态（如 merge/rebase 冲突进入 inProgress）
          return { ok: false, error: msg }
        }
        setNotice({ text: t('git.actionOk'), isErr: false })
        loadStatus(projectId, repoArg)
        if (mode === 'worktree') void refreshReview()
        if (activeMirrorDir !== undefined) void checkMirrorStatusFlow(projectId)
        window.dispatchEvent(new CustomEvent('cwb-git-refresh'))
        return { ok: true }
      } catch (err) {
        const msg = errMsg(err)
        setNotice({ text: msg, isErr: true })
        return { ok: false, error: msg }
      } finally {
        setBusy(false)
      }
    },
    [projectId, selectedRepoDir, repoArg, loadStatus, mode, refreshReview, activeMirrorDir, checkMirrorStatusFlow, t]
  )

  useEffect(() => {
    if (notice === null) return
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(null), notice.isErr ? 8000 : 4000)
    return () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    }
  }, [notice])

  const cur = status?.current ?? ''
  const curBranch = status?.branches.find((b) => b.name === cur)
  /** 远程分支名 → 本地同名（检出远程=建跟踪分支） */
  const localOf = (name: string): string => name.split('/').slice(1).join('/') || name

  if (projectId === null || project === undefined) return null

  const switchMode = (m: 'worktree' | 'history'): void => {
    if (selectedRepoDir === null) return
    if (m === 'worktree') {
      if (reviewState !== null && reviewState.projectId === projectId && samePath(reviewState.cwd, selectedRepoDir)) {
        activateReview()
      } else {
        void openReview(projectId, selectedRepoDir)
      }
      return
    }
    if (gitPanel !== null && gitPanel.projectId === projectId) activateGit()
    else openGitPanel(projectId)
  }

  const onSelectRepo = (nextDir: string): void => {
    lastRepoByProject.current.set(projectId, nextDir)
    setSelectedRepoDir(nextDir)
    if (mode === 'worktree') {
      void openReview(projectId, nextDir)
    }
  }

  const showRepoSelect = repos.length > 1 || (!project.isGit && repos.length >= 1)
  const hasMirror = activeMirrorDir !== undefined
  const isRemoteProj = project.connectionId !== undefined && project.connectionId !== ''
  const modeTag = hasMirror
    ? { text: t('git.v2.modeTagMirror'), cls: 'mirror' }
    : isRemoteProj
      ? { text: t('git.v2.modeTagRemote'), cls: 'remote' }
      : { text: t('git.v2.modeTagLocal'), cls: 'local' }
  const mirrorInfo = mirrorStatusMap[project.id]
  const mirrorRemoteBranch = mirrorInfo?.remoteBranch
  const mirrorBranchDiff =
    mirrorRemoteBranch !== undefined && cur !== '' && cur !== mirrorRemoteBranch

  return (
    <div className="git-frame" data-testid="git-frame">
      <div className="git-head">
        <b>⑂ Git</b>
        <span className="git-proj" title={selectedRepoDir ?? project.dir}>
          {project.name}
        </span>
        <span className={`git-mode-pill ${modeTag.cls}`}>{modeTag.text}</span>
        {showRepoSelect && (
          <select
            className="git-repo-select"
            aria-label={t('git.repoSelect')}
            data-testid="git-repo-select"
            value={selectedRepoDir ?? ''}
            onChange={(e) => onSelectRepo(e.target.value)}
          >
            {repos.map((r) => (
              <option key={r.dir} value={r.dir} title={r.dir}>
                {r.name}
              </option>
            ))}
          </select>
        )}
        <div className="git-mode" role="tablist" aria-label={t('git.modeAria')}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'worktree'}
            className={mode === 'worktree' ? 'git-mode-btn on' : 'git-mode-btn'}
            data-testid="git-mode-worktree"
            disabled={!hasRepo}
            onClick={() => switchMode('worktree')}
          >
            {t('git.mode.worktree')}
            {reviewState?.projectId === projectId && samePath(reviewState.cwd, selectedRepoDir) && reviewState.files.length > 0
              ? ` (${reviewState.files.length})`
              : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'history'}
            className={mode === 'history' ? 'git-mode-btn on' : 'git-mode-btn'}
            data-testid="git-mode-history"
            disabled={!hasRepo}
            onClick={() => switchMode('history')}
          >
            {t('git.mode.history')}
          </button>
        </div>
        <span className="git-branch-cur" title={cur}>
          {cur !== '' && `⑂ ${cur}`}
          {curBranch?.ahead !== undefined && curBranch.ahead > 0 && <span className="badge ahead">↑{curBranch.ahead}</span>}
          {curBranch?.behind !== undefined && curBranch.behind > 0 && <span className="badge behind">↓{curBranch.behind}</span>}
        </span>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="btn small"
          title={t('git.stashTitle')}
          disabled={busy || !hasRepo}
          onClick={() => setDialog({ kind: 'stash' })}
        >
          ◫ {t('git.stashBtn')}{status !== null && status.stashes.length > 0 ? ` (${status.stashes.length})` : ''}
        </button>
        <button type="button" className="btn small" disabled={busy || !hasRepo} title={t('git.remoteTitle')} onClick={() => setDialog({ kind: 'remotes' })}>
          ⚙ {t('git.remoteBtn')}
        </button>
        <button
          type="button"
          className="btn small"
          title={t('git.refresh')}
          disabled={busy || !hasRepo}
          onClick={() => {
            if (selectedRepoDir === null) return
            loadStatus(projectId, repoArg)
            if (mode === 'worktree') void refreshReview()
            window.dispatchEvent(new CustomEvent('cwb-git-refresh'))
          }}
        >
          ⟳
        </button>
        <button
          type="button"
          className="btn small"
          disabled={busy || !hasRepo}
          title={t('git.v2.fetchDesc')}
          data-testid="git-fetch-btn"
          onClick={() => void runAction({ op: 'fetch', prune: true })}
        >
          ⟳ {t('git.v2.fetch')}
        </button>
        <button
          type="button"
          className="btn small"
          disabled={busy || !hasRepo}
          title={t('git.pullTitle')}
          onClick={() => setDialog({ kind: 'pull' })}
        >
          ⇩ {t('git.pullBtn')}
        </button>
        <button
          type="button"
          className="btn small primary"
          disabled={busy || !hasRepo}
          title={t('git.pushTitle')}
          onClick={() => setDialog({ kind: 'push' })}
        >
          ⇪ {t('git.pushBtn')}
        </button>
      </div>
      {/* 模式 L 镜像拓扑横幅：直显本地镜像 ↔ 远端检出分支与异分支预警 */}
      {hasMirror && (
        <div className="git-topo-banner" data-testid="git-topo-banner">
          <span className="git-topo-chip">
            <span className="git-topo-dot" />
            {t('git.v2.topoMidMirror')} <b className="mono">{cur || '…'}</b>
          </span>
          <span className="mono git-topo-arrow">⇄</span>
          <span className="git-topo-chip">
            {t('git.v2.topoEndHome')}
            {mirrorRemoteBranch !== undefined && (
              <> · <b className="mono">{mirrorRemoteBranch}</b></>
            )}
          </span>
          {mirrorBranchDiff && (
            <span className="git-topo-warn">⚠ {t('mirror.capRemoteDiff')}</span>
          )}
          <span style={{ flex: 1 }} />
          <span className="mono git-topo-meta">autocrlf=false · updateInstead</span>
        </div>
      )}
      {status?.inProgress !== undefined && (
        <div className="git-conflict-banner" role="status" data-testid="git-conflict-banner">
          <span>
            ⚠ {t('git.inProgressBanner', { op: status.inProgress, n: String(status.conflictCount ?? 0) })}
          </span>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="btn small primary"
            disabled={busy}
            onClick={() => void runAction({ op: 'continueOp', kind: status.inProgress! })}
          >
            {t('git.continueOp', { op: status.inProgress })}
          </button>
          <button
            type="button"
            className="btn small danger"
            disabled={busy}
            onClick={() => {
              const kind = status.inProgress!
              setDialog({
                kind: 'confirm',
                title: t('git.abortOp', { op: kind }),
                message: t('git.inProgressBanner', { op: kind, n: String(status.conflictCount ?? 0) }),
                confirmLabel: t('git.abortOp', { op: kind }),
                danger: true,
                action: { op: 'abortOp', kind }
              })
            }}
          >
            {t('git.abortOp', { op: status.inProgress })}
          </button>
        </div>
      )}
      {statusError !== '' && <p className="inline-error git-status-err" role="alert">{statusError}</p>}
      <div className="git-body">
        {reposLoading ? (
          <p className="git-hint" role="status">{t('git.scanningRepos')}</p>
        ) : reposError !== '' ? (
          <p className="inline-error git-status-err" role="alert">{reposError}</p>
        ) : !hasRepo ? (
          <p className="git-hint" data-testid="git-no-repos">{t('git.noReposInDir')}</p>
        ) : (
          <>
            {mode === 'worktree' && (
              <DiffReview
                status={status}
                onActionDone={() => {
                  if (selectedRepoDir !== null) loadStatus(projectId, repoArg)
                  if (activeMirrorDir !== undefined) void checkMirrorStatusFlow(projectId)
                }}
              />
            )}
            <div style={{ display: mode === 'history' ? 'flex' : 'none', flex: 1, minHeight: 0, minWidth: 0 }}>
              <GitHistory
                projectId={projectId}
                repoArg={repoArg}
                status={status}
                statusError={statusError}
                busy={busy}
                runAction={runAction}
                openDialog={setDialog}
                localOf={localOf}
                onOpenWorktree={() => switchMode('worktree')}
              />
            </div>
          </>
        )}
      </div>
      {/* 底栏状态与实时反馈条（design/git-workbench-v2.html） */}
      <div className="git-status-bar">
        <span className={`git-status-dot${statusError !== '' || notice?.isErr === true ? ' err' : busy ? ' busy' : ''}`} />
        {notice !== null ? (
          <span
            className={`git-notice-inline mono${notice.isErr ? ' err' : ''}`}
            role="status"
            data-testid="git-notice"
            title={notice.text}
          >
            {notice.text}
          </span>
        ) : (
          <span className="mono">
            {busy ? t('common.loading') : `${cur || 'Git'} · ${status?.wcCount ?? 0} ${t('git.v2.topoWork')}`}
          </span>
        )}
        <span style={{ flex: 1 }} />
        <span className="mono git-status-keys">Ctrl+Enter {t('git.v2.commit')} · Esc</span>
      </div>
      {dialog !== null && (
        <GitDialog
          state={dialog}
          projectId={projectId}
          status={status}
          close={() => setDialog(null)}
          runAction={runAction}
        />
      )}
    </div>
  )
}

// ══════════════════════════ GitHistory（历史模式）══════════════════════════

interface GitHistoryProps {
  projectId: string
  repoArg?: string
  status: GitRepoStatus | null
  statusError: string
  busy: boolean
  runAction: (a: GitActionPayload) => Promise<{ ok: boolean; error?: string }>
  openDialog: (d: DialogState) => void
  localOf: (remoteName: string) => string
  /** v2.2.6（用户实测：历史模式缺未提交变更入口）：点击工作区卡片 → 切工作区模式 */
  onOpenWorktree: () => void
}

function GitHistory(props: GitHistoryProps) {
  const t = useI18n()
  const { projectId, repoArg, status, statusError, busy, runAction, openDialog, localOf, onOpenWorktree } = props
  const [commits, setCommits] = useState<GitCommitInfo[]>([])
  const [logError, setLogError] = useState('')
  const [loading, setLoading] = useState(true)
  const [logLimit, setLogLimit] = useState(200)
  const [filter, setFilter] = useState('')
  const [branchFilter, setBranchFilter] = useState('')
  /** v2.2.7（用户需求）：分支过滤——null=--all 全分支；分支右键「查看提交记录」设置 */
  const [logBranch, setLogBranch] = useState<string | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [detail, setDetail] = useState<{ hash: string; message: string; author: string; date: string; files: GitCommitFileInfo[] } | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  /** v2.2.5：详情加载失败显性化（此前静默空面板——用户无从得知原因） */
  const [detailError, setDetailError] = useState('')
  const [fileDiff, setFileDiff] = useState<{
    hash: string
    path: string
    loading: boolean
    error?: string
    detail?: DiffFileDetail
  } | null>(null)
  const [ctxBranch, setCtxBranch] = useState<{ x: number; y: number; name: string; isRemote: boolean } | null>(null)
  const [ctxCommit, setCtxCommit] = useState<{ x: number; y: number; hash: string } | null>(null)
  const nullBtnRef = useRef<HTMLButtonElement>(null)
  const logSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const diffSeqRef = useRef(0)

  const localBranchSet = useMemo(
    () => new Set((status?.branches ?? []).filter((b) => !b.isRemote).map((b) => b.name)),
    [status?.branches]
  )
  const remoteNameSet = useMemo(
    () => new Set((status?.remotes ?? []).map((r) => r.name)),
    [status?.remotes]
  )

  useEffect(() => {
    setSel(null)
    setLogBranch(null)
    setLogLimit(200)
    setDetail(null)
    setDetailError('')
    setFileDiff(null)
  }, [projectId, repoArg])

  const loadLog = useCallback((): void => {
    const seq = ++logSeqRef.current
    setLoading(true)
    const limitArg = logLimit === 200 ? undefined : logLimit
    const p =
      repoArg !== undefined
        ? window.cwb.gitLog(projectId, limitArg, logBranch ?? undefined, repoArg)
        : window.cwb.gitLog(projectId, limitArg, logBranch ?? undefined)
    void p
      .then((r) => {
        if (seq !== logSeqRef.current) return
        if (r.ok) {
          setCommits(r.commits)
          setLogError('')
          setSel((prev) =>
            prev !== null && r.commits.some((c) => c.hash === prev) ? prev : (r.commits[0]?.hash ?? null)
          )
        } else setLogError(r.error)
      })
      .catch((err: unknown) => {
        if (seq !== logSeqRef.current) return
        setLogError(errMsg(err))
      })
      .finally(() => {
        if (seq === logSeqRef.current) setLoading(false)
      })
  }, [projectId, repoArg, logBranch, logLimit])

  useEffect(loadLog, [loadLog])
  useEffect(() => {
    const h = (): void => loadLog()
    window.addEventListener('cwb-git-refresh', h)
    return () => window.removeEventListener('cwb-git-refresh', h)
  }, [loadLog])

  useEffect(() => {
    if (sel === null) {
      setDetail(null)
      return
    }
    const seq = ++detailSeqRef.current
    setDetailLoading(true)
    const p =
      repoArg !== undefined
        ? window.cwb.gitCommitDetail(projectId, sel, repoArg)
        : window.cwb.gitCommitDetail(projectId, sel)
    void p
      .then((r) => {
        if (seq !== detailSeqRef.current) return
        if (r.ok) {
          setDetailError('')
          setDetail({ hash: sel, message: r.message, author: r.author, date: r.date, files: r.files })
        } else {
          setDetailError(r.error)
          setDetail({ hash: sel, message: '', author: '', date: '', files: [] })
        }
      })
      .catch((e: unknown) => {
        if (seq !== detailSeqRef.current) return
        setDetailError(errMsg(e))
        setDetail({ hash: sel, message: '', author: '', date: '', files: [] })
      })
      .finally(() => {
        if (seq === detailSeqRef.current) setDetailLoading(false)
      })
  }, [sel, projectId, repoArg])

  const openFileDiff = (hash: string, path: string): void => {
    const seq = ++diffSeqRef.current
    setFileDiff({ hash, path, loading: true })
    const p =
      repoArg !== undefined
        ? window.cwb.gitCommitFileDiff(projectId, hash, path, repoArg)
        : window.cwb.gitCommitFileDiff(projectId, hash, path)
    void p
      .then((r) => {
        if (seq !== diffSeqRef.current) return
        if (r.ok) setFileDiff({ hash, path, loading: false, detail: r.detail })
        else setFileDiff({ hash, path, loading: false, error: r.error })
      })
      .catch((err: unknown) => {
        if (seq !== diffSeqRef.current) return
        setFileDiff({ hash, path, loading: false, error: errMsg(err) })
      })
  }

  const bkw = branchFilter.trim().toLowerCase()
  const localBranches = (status?.branches.filter((b) => !b.isRemote) ?? []).filter(
    (b) => bkw === '' || b.name.toLowerCase().includes(bkw)
  )
  const remoteBranches = (status?.branches.filter((b) => b.isRemote) ?? []).filter(
    (b) => bkw === '' || b.name.toLowerCase().includes(bkw)
  )
  const stashes = (status?.stashes ?? []).filter(
    (s) => bkw === '' || s.message.toLowerCase().includes(bkw)
  )
  const kw = filter.trim().toLowerCase()
  const shown = commits.filter(
    (c) => kw === '' || c.subject.toLowerCase().includes(kw) || c.author.toLowerCase().includes(kw) || c.short.includes(kw)
  )

  /** 分支行菜单（IDEA branches popup 项集 + v2.2.7 查看提交记录） */
  const branchItems = (name: string, isRemote: boolean): Array<{ label: string; danger?: boolean; onClick: () => void }> => {
    const current = status?.current === name
    const out: Array<{ label: string; danger?: boolean; onClick: () => void }> = [
      {
        // v2.2.7（用户需求）：中间时间线切换为该分支的提交（git log <branch>）
        label: t('git.viewBranchLog'),
        onClick: () => {
          setSel(null) // 清旧选中——新日志加载后自动选首条
          setLogBranch(name)
        }
      }
    ]
    if (!current) {
      out.push({
        label: t('git.checkout'),
        onClick: () => {
          if (isRemote) {
            void runAction({ op: 'switchTrack', local: localOf(name), remoteRef: name })
          } else {
            void runAction({ op: 'switch', branch: name })
          }
        }
      })
    }
    out.push({
      label: t('git.newBranchFrom'),
      onClick: () => openDialog({ kind: 'newBranch', base: isRemote ? name : name })
    })
    if (!isRemote && !current) {
      out.push({
        label: t('git.mergeInto'),
        onClick: () => openDialog({ kind: 'merge', branch: name })
      })
    }
    if (current) {
      out.push({ label: t('git.pull'), onClick: () => openDialog({ kind: 'pull' }) })
      out.push({ label: t('git.pushBtn'), onClick: () => openDialog({ kind: 'push' }) })
    }
    if (!isRemote && !current) {
      out.push({
        label: t('git.deleteBranch'),
        danger: true,
        onClick: () => openDialog({ kind: 'deleteBranch', branch: name })
      })
    }
    return out
  }

  return (
    <div className="git-history" data-testid="git-history">
      {/* 左：统一分支 + 远端 + Stash 导航栏 */}
      <div className="git-branches">
        <div className="git-side-search">
          <input
            className="git-side-input"
            placeholder={`${t('git.branches')} / Stash…`}
            aria-label={`${t('git.branches')} / Stash`}
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
          />
          <button
            type="button"
            className="btn small primary"
            title={t('git.newBranch')}
            onClick={() => openDialog({ kind: 'newBranch' })}
          >
            ＋
          </button>
        </div>
        <div className="git-branch-list">
          {statusError !== '' && <p className="inline-error">{statusError}</p>}
          <div className="git-branch-group">
            <span>{t('git.groupLocal')}</span>
            <span className="git-group-num mono">{localBranches.length}</span>
          </div>
          {localBranches.map((b) => {
            const isCur = status?.current === b.name
            return (
              <div
                key={b.name}
                className={isCur ? 'git-branch-row current' : 'git-branch-row'}
                data-testid="git-branch"
                data-branch={b.name}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setCtxBranch({ x: e.clientX, y: e.clientY, name: b.name, isRemote: b.isRemote })
                }}
              >
                <span className={isCur ? 'git-cur-dot' : 'git-idle-dot'} aria-label={isCur ? t('git.currentAria') : undefined}>
                  {isCur ? '●' : '○'}
                </span>
                <span className="git-branch-name mono" title={`${b.name}${b.short !== '' ? ` · ${b.short}` : ''}`}>
                  {b.name}
                </span>
                {b.ahead !== undefined && b.ahead > 0 && <span className="badge ahead">↑{b.ahead}</span>}
                {b.behind !== undefined && b.behind > 0 && <span className="badge behind">↓{b.behind}</span>}
                {!isCur && (
                  <button
                    type="button"
                    className="git-branch-quick"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation()
                      void runAction({ op: 'switch', branch: b.name })
                    }}
                  >
                    {t('git.v2.switchTo').replace(/\s*→$/, '')}
                  </button>
                )}
              </div>
            )
          })}
          <div className="git-branch-group">
            <span>{t('git.groupRemote')}</span>
            <span className="git-group-num mono">{remoteBranches.length}</span>
          </div>
          {remoteBranches.map((b) => (
            <div
              key={b.name}
              className="git-branch-row"
              data-testid="git-branch"
              data-branch={b.name}
              onContextMenu={(e) => {
                e.preventDefault()
                setCtxBranch({ x: e.clientX, y: e.clientY, name: b.name, isRemote: b.isRemote })
              }}
            >
              <span className="git-remote-ico" aria-hidden="true">☁</span>
              <span className="git-branch-name mono" title={b.name}>
                {b.name}
              </span>
            </div>
          ))}
          {stashes.length > 0 && (
            <>
              <div className="git-branch-group">
                <span>Stash</span>
                <span className="git-group-num mono">{stashes.length}</span>
              </div>
              {stashes.map((s) => (
                <div
                  key={s.index}
                  className="git-branch-row git-stash-side-row"
                  data-testid="git-side-stash"
                  title={`stash@{${s.index}}: ${s.message}`}
                >
                  <span className="git-stash-ico" aria-hidden="true">◫</span>
                  <span className="git-branch-name">{s.message || `stash@{${s.index}}`}</span>
                  <button
                    type="button"
                    className="git-branch-quick"
                    disabled={busy}
                    onClick={() => void runAction({ op: 'stashPop', index: s.index, apply: true })}
                  >
                    {t('git.stashApply')}
                  </button>
                </div>
              ))}
            </>
          )}
        </div>
      </div>

      {/* 中：彩色多泳道 SVG 图谱时间线 */}
      <div className="git-log">
        <div className="git-pane-head">
          <input
            className="git-log-filter"
            placeholder={t('git.filterPh')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label={t('git.filterPh')}
          />
          {logBranch !== null ? (
            <span className="git-log-chip" data-testid="git-log-branch-chip" title={logBranch}>
              ⑂ {logBranch}
              <button
                type="button"
                className="git-log-chip-x"
                title={t('git.clearBranchFilter')}
                aria-label={t('git.clearBranchFilter')}
                onClick={() => {
                  setSel(null)
                  setLogBranch(null)
                }}
              >
                ×
              </button>
            </span>
          ) : (
            <span className="git-log-count-pill mono">
              {status?.current ?? ''} · {commits.length}
            </span>
          )}
        </div>
        <div className="git-log-list">
          {/* v2.2.6 原型还原：工作区未提交变更卡——点击直达工作区模式（文件修改点+diff） */}
          {status !== null && status.wcCount > 0 && (
            <button type="button" className="git-wc-card" data-testid="git-wc-card" onClick={onOpenWorktree}>
              <span className="git-wc-icon" aria-hidden="true">⚙</span>
              <span className="git-wc-text">{t('git.wcCard')}</span>
              <span className="git-wc-count">{t('git.wcCount', { n: String(status.wcCount) })}</span>
              <span className="muted git-wc-hint">{t('git.wcOpen')}</span>
            </button>
          )}
          {loading && <p className="muted git-hint">{t('common.loading')}</p>}
          {!loading && logError !== '' && <p className="inline-error">{logError}</p>}
          {!loading && logError === '' && shown.length === 0 && <p className="muted git-hint">{t('git.emptyLog')}</p>}
          {shown.map((c) => {
            const allRefs = parseCommitRefs(c.refs, localBranchSet, remoteNameSet)
            const visibleRefs = allRefs.slice(0, 3)
            const hiddenRefCount = allRefs.length - visibleRefs.length
            return (
              <div
                key={c.hash}
                className={sel === c.hash ? 'git-commit-row sel' : 'git-commit-row'}
                data-testid="git-commit"
                data-hash={c.short}
                onClick={() => setSel(c.hash)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setCtxCommit({ x: e.clientX, y: e.clientY, hash: c.hash })
                }}
              >
                <CommitGraphSvg graph={c.graph} selected={sel === c.hash} />
                <span className="git-commit-hash mono">{c.short}</span>
                {visibleRefs.length > 0 && (
                  <span className="git-ref-pills">
                    {visibleRefs.map((rp) => (
                      <span key={`${rp.kind}-${rp.label}`} className={`git-ref-pill ${rp.kind}`} title={rp.label}>
                        {rp.label}
                      </span>
                    ))}
                    {hiddenRefCount > 0 && (
                      <span
                        className="git-ref-pill more"
                        title={allRefs.slice(3).map((r) => r.label).join(', ')}
                      >
                        +{hiddenRefCount}
                      </span>
                    )}
                  </span>
                )}
                <span className="git-commit-msg" title={c.subject}>
                  {c.subject}
                </span>
                <span className="git-commit-author">{c.author}</span>
                <span className="git-commit-time mono">{relTime(c.date)}</span>
              </div>
            )
          })}
          {!loading && logError === '' && commits.length >= logLimit && logLimit < 1000 && (
            <button
              type="button"
              className="btn small git-load-more"
              onClick={() => setLogLimit((n) => Math.min(1000, n + 200))}
            >
              {t('git.loadMore')}
            </button>
          )}
        </div>
      </div>

      {/* 右：卡片式提交详情 + 彩色文件徽章 */}
      <div className="git-detail">
        {detail === null ? (
          <p className="muted git-hint">{t('git.detailHint')}</p>
        ) : (
          <>
            <div className="git-detail-head">
              <p className="git-detail-msg">{detail.message || t('git.noMessage')}</p>
              <div className="git-detail-meta">
                <code className="mono">{detail.hash.slice(0, 12)}</code>
                <span>{detail.author}</span>
                <span>·</span>
                <span className="mono">{relTime(detail.date)}</span>
              </div>
              <div className="git-detail-acts">
                <button
                  type="button"
                  className="git-act-btn"
                  title={t('git.cherryPick')}
                  disabled={busy}
                  onClick={() =>
                    openDialog({
                      kind: 'confirm',
                      title: t('git.cherryPick'),
                      message: t('git.cherryPickConfirm', { hash: detail.hash.slice(0, 8) }),
                      confirmLabel: t('git.cherryPick'),
                      action: { op: 'cherryPick', hash: detail.hash }
                    })
                  }
                >
                  {t('git.cherryPick')}
                </button>
                <button
                  type="button"
                  className="git-act-btn"
                  title={t('git.v2.revert')}
                  disabled={busy}
                  onClick={() =>
                    openDialog({
                      kind: 'confirm',
                      title: t('git.v2.revert'),
                      message: `${t('git.v2.revert')} ${detail.hash.slice(0, 8)}?`,
                      confirmLabel: t('git.v2.revert'),
                      action: { op: 'revert', hash: detail.hash }
                    })
                  }
                >
                  ↩ {t('git.v2.revert')}
                </button>
                <button
                  type="button"
                  className="git-act-btn"
                  title={t('git.copyHash')}
                  onClick={() => void window.cwb.clipboardWriteText(detail.hash).catch(() => {})}
                >
                  {t('git.copyHash')}
                </button>
              </div>
            </div>
            <div className="git-detail-files">
              {detailError !== '' && (
                <p className="inline-error" role="alert" data-testid="git-detail-error">
                  {detailError}
                </p>
              )}
              {detailLoading && <p className="muted git-hint">{t('common.loading')}</p>}
              {!detailLoading && detail.files.length === 0 && <p className="muted git-hint">{t('git.noFiles')}</p>}
              {detail.files.map((f) => {
                const { name, dir } = splitFilePath(f.path)
                return (
                  <button
                    type="button"
                    key={`${f.status}-${f.path}`}
                    className="git-file-row"
                    title={f.oldPath !== undefined ? `${f.oldPath} → ${f.path}` : f.path}
                    onClick={() => openFileDiff(detail.hash, f.path)}
                  >
                    <span className={`git-st-badge ${f.status}`}>{f.status}</span>
                    <span className="git-file-name mono">{name}</span>
                    {dir !== '' && <span className="git-file-dir mono">{dir}</span>}
                    <span className="git-file-num mono">
                      {f.add !== undefined && <span className="add">+{f.add}</span>}{' '}
                      {f.del !== undefined && <span className="del">-{f.del}</span>}
                    </span>
                  </button>
                )
              })}
            </div>
          </>
        )}
      </div>

      {/* 分支/提交右键菜单 */}
      {ctxBranch !== null && (
        <SidebarMenu
          triggerRef={nullBtnRef}
          anchor={{ x: ctxBranch.x, y: ctxBranch.y }}
          onClose={() => setCtxBranch(null)}
          items={branchItems(ctxBranch.name, ctxBranch.isRemote)}
        />
      )}
      {ctxCommit !== null && (
        <SidebarMenu
          triggerRef={nullBtnRef}
          anchor={{ x: ctxCommit.x, y: ctxCommit.y }}
          onClose={() => setCtxCommit(null)}
          items={[
            {
              label: t('git.cherryPick'),
              onClick: () =>
                openDialog({
                  kind: 'confirm',
                  title: t('git.cherryPick'),
                  message: t('git.cherryPickConfirm', { hash: ctxCommit.hash.slice(0, 8) }),
                  confirmLabel: t('git.cherryPick'),
                  action: { op: 'cherryPick', hash: ctxCommit.hash }
                })
            },
            {
              label: t('git.v2.revert'),
              onClick: () =>
                openDialog({
                  kind: 'confirm',
                  title: t('git.v2.revert'),
                  message: `${t('git.v2.revert')} ${ctxCommit.hash.slice(0, 8)}?`,
                  confirmLabel: t('git.v2.revert'),
                  action: { op: 'revert', hash: ctxCommit.hash }
                })
            },
            { label: t('git.copyShortHash'), onClick: () => void window.cwb.clipboardWriteText(ctxCommit.hash.slice(0, 8)).catch(() => {}) },
            { label: t('git.copyHash'), onClick: () => void window.cwb.clipboardWriteText(ctxCommit.hash).catch(() => {}) }
          ]}
        />
      )}

      {/* 提交文件 diff 弹窗（复用 GitOverlay：支持 Esc/遮罩/× 关闭 + 行号/符号/截断提示） */}
      {fileDiff !== null && (
        <GitOverlay
          onClose={() => setFileDiff(null)}
          label={fileDiff.path}
          cardClassName="git-filediff-card"
        >
          <p className="git-dialog-title">
            <code>{fileDiff.hash.slice(0, 8)}</code> · {fileDiff.path}
            {fileDiff.detail?.truncated === true && (
              <span className="diff-truncated">{t('review.truncated')}</span>
            )}
          </p>
          <div className="git-filediff-body">
            {fileDiff.loading ? (
              <p className="muted git-hint">{t('common.loading')}</p>
            ) : fileDiff.error !== undefined ? (
              <p className="git-dialog-err mono" role="alert">{fileDiff.error}</p>
            ) : fileDiff.detail === undefined || fileDiff.detail.binary ? (
              <p className="muted git-hint">{t('review.binary')}</p>
            ) : fileDiff.detail.hunks.length === 0 ? (
              <p className="muted git-hint">{t('git.noDiff')}</p>
            ) : (
              fileDiff.detail.hunks.map((h, i) => (
                <div key={i} className="git-hunk">
                  <div className="dl-hunk">{h.header}</div>
                  {h.lines.map((l, j) => (
                    <div
                      key={j}
                      className={`git-hunk-line ${l.type === 'add' ? 'dl-add' : l.type === 'del' ? 'dl-del' : 'dl-ctx'}`}
                    >
                      <span className="git-hunk-no">{l.oldNo ?? ''}</span>
                      <span className="git-hunk-no">{l.newNo ?? ''}</span>
                      <span className="git-hunk-sign" aria-hidden="true">
                        {l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}
                      </span>
                      <span>{l.text}</span>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
          <div className="git-dialog-actions">
            <button type="button" className="btn" onClick={() => setFileDiff(null)}>
              {t('common.close')}
            </button>
          </div>
        </GitOverlay>
      )}
      {busy && <p className="git-busy" role="status">{t('git.busy')}</p>}
    </div>
  )
}

// ══════════════════════════ 操作弹窗 ═══════════════════════════

type DialogState =
  | null
  | { kind: 'pull' }
  | { kind: 'push' }
  | { kind: 'merge'; branch: string }
  | { kind: 'newBranch'; base?: string }
  | { kind: 'deleteBranch'; branch: string }
  | { kind: 'stash' }
  | { kind: 'remotes' }
  | {
      kind: 'confirm'
      title: string
      message: string
      confirmLabel: string
      danger?: boolean
      action: GitActionPayload
    }

interface GitDialogProps {
  state: Exclude<DialogState, null>
  projectId: string
  status: GitRepoStatus | null
  close: () => void
  runAction: (a: GitActionPayload) => Promise<{ ok: boolean; error?: string }>
}

function GitDialog(props: GitDialogProps) {
  const t = useI18n()
  const { state, close, runAction, status } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** 模式单选（合并/拉取） */
  const [mergeMode, setMergeMode] = useState<'default' | 'ff-only' | 'no-ff'>('default')
  const [pullMode, setPullMode] = useState<'default' | 'rebase' | 'ff-only'>('default')
  const [pushForce, setPushForce] = useState(false)
  const [pushForceArmed, setPushForceArmed] = useState(false)
  const [deleteForce, setDeleteForce] = useState(false)
  const [branchName, setBranchName] = useState('')
  const [branchBase, setBranchBase] = useState('')
  const [stashMsg, setStashMsg] = useState('')
  const [remoteName, setRemoteName] = useState('')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [remoteEdit, setRemoteEdit] = useState<{ name: string; url: string } | null>(null)
  const [inlineConfirm, setInlineConfirm] = useState<{
    message: string
    action: GitActionPayload
  } | null>(null)

  const act = async (a: GitActionPayload, after?: () => void): Promise<void> => {
    setBusy(true)
    setError('')
    const res = await runAction(a)
    setBusy(false)
    if (res.ok) {
      after?.()
      close()
    } else {
      setError(res.error ?? t('git.actionFailed'))
    }
  }

  const title = (s: string): ReactElement => <p className="git-dialog-title">{s}</p>
  const actions = (confirmLabel: string, onConfirm: () => void, danger?: boolean): ReactElement => (
    <div className="git-dialog-actions">
      <button type="button" className="btn" disabled={busy} onClick={close}>
        {t('common.cancel')}
      </button>
      <button type="button" className={danger === true ? 'btn danger' : 'btn primary'} disabled={busy} onClick={onConfirm}>
        {busy ? t('git.busy') : confirmLabel}
      </button>
    </div>
  )
  const errBar = error !== '' ? <pre className="git-dialog-err mono" role="alert">{error}</pre> : null

  switch (state.kind) {
    case 'pull':
      return (
        <GitOverlay onClose={close} busy={busy} label={t('git.pullTitle')}>
          {title(t('git.pullTitle'))}
          <div className="git-radio" role="radiogroup" aria-label={t('git.pullModeLabel')}>
            {(['default', 'rebase', 'ff-only'] as const).map((m) => (
              <label key={m}>
                <input type="radio" name="pull-mode" checked={pullMode === m} onChange={() => setPullMode(m)} />
                {t(`git.pullMode.${m}`)}
              </label>
            ))}
          </div>
          {errBar}
          {actions(t('git.pullConfirm'), () => void act({ op: 'pull', mode: pullMode }))}
        </GitOverlay>
      )
    case 'push':
      return (
        <GitOverlay onClose={close} busy={busy} label={t('git.pushTitle')}>
          {title(t('git.pushTitle'))}
          <p className="muted git-dialog-hint">{t('git.pushHint')}</p>
          <label className="git-check">
            <input
              type="checkbox"
              checked={pushForce}
              onChange={(e) => {
                setPushForce(e.target.checked)
                setPushForceArmed(false)
              }}
              data-testid="git-push-force"
            />
            {t('git.pushForce')}
          </label>
          {pushForce && <p className="inline-error" role="alert">{t('git.pushForceWarn')}</p>}
          {pushForceArmed && (
            <p className="inline-error" role="alert" data-testid="git-push-force-confirm">
              {t('git.pushForceConfirm')}
            </p>
          )}
          {errBar}
          {actions(
            pushForceArmed ? t('git.confirmBtn') : t('git.pushConfirm'),
            () => {
              if (pushForce && !pushForceArmed) {
                setPushForceArmed(true)
                return
              }
              const cur = status?.current ?? ''
              const curInfo = status?.branches.find((b) => b.name === cur)
              const firstRemote = status?.remotes[0]?.name
              void act({
                op: 'push',
                force: pushForce,
                remote: curInfo?.upstream !== undefined || firstRemote === undefined ? undefined : firstRemote,
                branch: curInfo?.upstream !== undefined ? undefined : cur,
                setUpstream: curInfo?.upstream === undefined && firstRemote !== undefined && cur !== ''
              })
            },
            pushForce
          )}
        </GitOverlay>
      )
    case 'merge':
      return (
        <GitOverlay onClose={close} busy={busy} label={t('git.mergeTitle', { name: state.branch })}>
          {title(t('git.mergeTitle', { name: state.branch }))}
          <div className="git-radio" role="radiogroup" aria-label={t('git.mergeModeLabel')}>
            {(['default', 'ff-only', 'no-ff'] as const).map((m) => (
              <label key={m}>
                <input type="radio" name="merge-mode" checked={mergeMode === m} onChange={() => setMergeMode(m)} data-testid={`git-merge-${m}`} />
                {t(`git.mergeMode.${m}`)}
              </label>
            ))}
          </div>
          {errBar}
          {actions(t('git.mergeConfirm'), () => void act({ op: 'merge', branch: state.branch, mode: mergeMode }))}
        </GitOverlay>
      )
    case 'newBranch': {
      const submitNewBranch = (): void => {
        if (branchName.trim() === '') return
        const resolvedBase = branchBase.trim() === '' ? (state.base ?? undefined) : branchBase.trim()
        void act({ op: 'createBranch', name: branchName.trim(), base: resolvedBase })
      }
      return (
        <GitOverlay onClose={close} busy={busy} label={t('git.newBranchTitle')}>
          {title(t('git.newBranchTitle'))}
          <label className="git-field-label" htmlFor="git-new-branch-name">{t('git.branchNameLabel')}</label>
          <input
            id="git-new-branch-name"
            className="git-dialog-input"
            autoFocus
            value={branchName}
            onChange={(e) => setBranchName(e.target.value)}
            data-testid="git-new-branch-name"
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitNewBranch()
            }}
          />
          <label className="git-field-label" htmlFor="git-new-branch-base">{t('git.branchBaseLabel')}</label>
          <input
            id="git-new-branch-base"
            className="git-dialog-input"
            placeholder={state.base ?? status?.current ?? ''}
            value={branchBase}
            onChange={(e) => setBranchBase(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitNewBranch()
            }}
          />
          {errBar}
          {actions(t('git.newBranchConfirm'), submitNewBranch)}
        </GitOverlay>
      )
    }
    case 'deleteBranch':
      return (
        <GitOverlay onClose={close} busy={busy} label={t('git.deleteBranchTitle', { name: state.branch })}>
          {title(t('git.deleteBranchTitle', { name: state.branch }))}
          <label className="git-check">
            <input
              type="checkbox"
              checked={deleteForce}
              onChange={(e) => setDeleteForce(e.target.checked)}
              data-testid="git-delete-force"
            />
            {t('git.deleteForceCheck')}
          </label>
          {deleteForce && <p className="inline-error" role="alert">{t('git.deleteForceWarn')}</p>}
          {errBar}
          {actions(
            t('git.deleteBranch'),
            () => void act({ op: 'deleteBranch', branch: state.branch, force: deleteForce }),
            true
          )}
        </GitOverlay>
      )
    case 'confirm':
      return (
        <GitOverlay onClose={close} busy={busy} label={state.title}>
          {title(state.title)}
          <p className="git-dialog-hint">{state.message}</p>
          {errBar}
          {actions(state.confirmLabel, () => void act(state.action), state.danger)}
        </GitOverlay>
      )
    case 'stash':
      return (
        <GitOverlay onClose={close} busy={busy} label={t('git.stashTitle')}>
          {title(t('git.stashTitle'))}
          <div className="git-stash-list">
            {(status?.stashes ?? []).map((st) => (
              <div key={st.index} className="git-stash-row" data-testid="git-stash-row">
                <span className="git-commit-hash">{`stash@{${st.index}}`}</span>
                <span className="git-commit-msg" title={st.message}>
                  {st.message}
                </span>
                <button type="button" className="btn small" disabled={busy} onClick={() => void act({ op: 'stashPop', index: st.index })}>
                  {t('git.stashPop')}
                </button>
                <button type="button" className="btn small" disabled={busy} onClick={() => void act({ op: 'stashPop', index: st.index, apply: true })}>
                  {t('git.stashApply')}
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  disabled={busy}
                  onClick={() =>
                    setInlineConfirm({
                      message: t('git.stashDropConfirm', { n: String(st.index) }),
                      action: { op: 'stashDrop', index: st.index }
                    })
                  }
                >
                  {t('common.remove')}
                </button>
              </div>
            ))}
            {(status?.stashes ?? []).length === 0 && <p className="muted git-hint">{t('git.stashEmpty')}</p>}
          </div>
          {inlineConfirm !== null && (
            <div className="git-dialog-err" role="alert">
              <div>{inlineConfirm.message}</div>
              <div className="git-dialog-actions" style={{ marginTop: 6 }}>
                <button type="button" className="btn small" disabled={busy} onClick={() => setInlineConfirm(null)}>
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  disabled={busy}
                  onClick={() => {
                    const target = inlineConfirm.action
                    setInlineConfirm(null)
                    void act(target)
                  }}
                >
                  {t('common.remove')}
                </button>
              </div>
            </div>
          )}
          <label className="git-field-label" htmlFor="git-stash-msg">{t('git.stashMsgLabel')}</label>
          <div className="git-stash-push">
            <input id="git-stash-msg" className="git-dialog-input" value={stashMsg} onChange={(e) => setStashMsg(e.target.value)} data-testid="git-stash-msg" />
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void act({ op: 'stashPush', message: stashMsg.trim() === '' ? undefined : stashMsg.trim() })}
            >
              {t('git.stashPush')}
            </button>
          </div>
          {errBar}
        </GitOverlay>
      )
    case 'remotes':
      return (
        <GitOverlay onClose={close} busy={busy} label={t('git.remoteTitle')}>
          {title(t('git.remoteTitle'))}
          <div className="git-remote-list">
            {(status?.remotes ?? []).map((r) => (
              <div key={r.name} className="git-remote-row" data-testid="git-remote-row">
                <b className="git-remote-name">{r.name}</b>
                <code className="git-remote-url" title={`${r.fetchUrl}${r.pushUrl !== undefined ? ` · push: ${r.pushUrl}` : ''}`}>
                  {r.fetchUrl}
                </code>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    setRemoteEdit({ name: r.name, url: r.fetchUrl })
                    setRemoteName(r.name)
                    setRemoteUrl(r.fetchUrl)
                  }}
                >
                  {t('common.edit')}
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  disabled={busy}
                  onClick={() =>
                    setInlineConfirm({
                      message: t('git.remoteRemoveConfirm', { name: r.name }),
                      action: { op: 'remoteRemove', name: r.name }
                    })
                  }
                >
                  {t('common.remove')}
                </button>
              </div>
            ))}
            {(status?.remotes ?? []).length === 0 && <p className="muted git-hint">{t('git.remoteEmpty')}</p>}
          </div>
          {inlineConfirm !== null && (
            <div className="git-dialog-err" role="alert">
              <div>{inlineConfirm.message}</div>
              <div className="git-dialog-actions" style={{ marginTop: 6 }}>
                <button type="button" className="btn small" disabled={busy} onClick={() => setInlineConfirm(null)}>
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  disabled={busy}
                  onClick={() => {
                    const target = inlineConfirm.action
                    setInlineConfirm(null)
                    void act(target)
                  }}
                >
                  {t('common.remove')}
                </button>
              </div>
            </div>
          )}
          <div className="git-remote-form">
            <input
              className="git-dialog-input"
              placeholder={t('git.remoteNamePh')}
              value={remoteName}
              onChange={(e) => setRemoteName(e.target.value)}
              aria-label={t('git.remoteNamePh')}
            />
            <input
              className="git-dialog-input"
              placeholder="https://github.com/user/repo.git"
              value={remoteUrl}
              onChange={(e) => setRemoteUrl(e.target.value)}
              aria-label={t('git.remoteUrlPh')}
            />
            <button
              type="button"
              className="btn primary"
              disabled={busy || remoteName.trim() === '' || remoteUrl.trim() === ''}
              onClick={() => {
                const isEdit = remoteEdit !== null && remoteEdit.name === remoteName.trim()
                void act(
                  isEdit
                    ? { op: 'remoteSetUrl', name: remoteName.trim(), url: remoteUrl.trim() }
                    : { op: 'remoteAdd', name: remoteName.trim(), url: remoteUrl.trim() }
                )
              }}
            >
              {remoteEdit !== null && remoteEdit.name === remoteName.trim() ? t('common.save') : t('git.remoteAdd')}
            </button>
          </div>
          {errBar}
        </GitOverlay>
      )
  }
}

/** 弹窗外壳：接入全局 Esc 栈（防穿透关 DiffReview）+ busy 锁定 + 遮罩点击与 × 关闭 */
function GitOverlay({
  children,
  onClose,
  label,
  busy = false,
  cardClassName = ''
}: {
  children: ReactNode
  onClose: () => void
  label: string
  busy?: boolean
  cardClassName?: string
}): ReactElement {
  const t = useI18n()
  const cardRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  const busyRef = useRef(busy)
  closeRef.current = onClose
  busyRef.current = busy

  useEffect(() => {
    const card = cardRef.current
    if (card !== null && !card.contains(document.activeElement)) card.focus()
    return pushEscape(() => {
      if (!busyRef.current) closeRef.current()
    })
  }, [])

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (!busy) onClose()
    }
  }
  return (
    <div
      className="git-dialog-overlay"
      role="dialog"
      aria-label={label}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div className={`git-dialog-card${cardClassName !== '' ? ` ${cardClassName}` : ''}`} ref={cardRef} tabIndex={-1}>
        <button
          type="button"
          className="git-dialog-close"
          aria-label={t('common.close')}
          title={t('common.close')}
          disabled={busy}
          onClick={() => {
            if (!busy) onClose()
          }}
        >
          ×
        </button>
        {children}
      </div>
    </div>
  )
}
