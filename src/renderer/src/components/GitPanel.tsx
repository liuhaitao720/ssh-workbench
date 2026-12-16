import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type {
  DiffFileDetail,
  GitActionPayload,
  GitCommitFileInfo,
  GitCommitInfo,
  GitRepoEntry,
  GitRepoStatus
} from '../../../shared/types'
import { activeMirrorDirOf, useAppStore } from '../store'
import { useI18n } from '../i18n'
import { CwbGitWorkbench } from './CwbGitWorkbench'
import { DiffReview } from './DiffReview'
import { GitMergeDialog, GitPullDialog, GitPushDialog, type GitSyncBridge } from '../git-workbench'
import { SidebarMenu } from './SidebarMenu'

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

/** 解析 git --decorate refs 串为语义胶囊（HEAD / 远端 / tag / 本地分支） */
function parseCommitRefs(refs?: string): Array<{ label: string; kind: 'head' | 'remote' | 'tag' | 'local' }> {
  if (refs === undefined || refs.trim() === '') return []
  const out: Array<{ label: string; kind: 'head' | 'remote' | 'tag' | 'local' }> = []
  for (const raw of refs.split(',')) {
    const part = raw.trim()
    if (part === '') continue
    if (part.startsWith('HEAD -> ')) {
      out.push({ label: 'HEAD', kind: 'head' })
      out.push({ label: part.slice('HEAD -> '.length).trim(), kind: 'local' })
    } else if (part === 'HEAD') {
      out.push({ label: 'HEAD', kind: 'head' })
    } else if (part.startsWith('tag: ')) {
      out.push({ label: part.slice('tag: '.length).trim(), kind: 'tag' })
    } else if (part.includes('/')) {
      out.push({ label: part, kind: 'remote' })
    } else {
      out.push({ label: part, kind: 'local' })
    }
  }
  return out.slice(0, 3)
}

/**
 * 彩色多泳道 SVG Commit Graph 单元格（按 design/git-workbench-v2.html）：
 * 将 `git log --graph` ASCII 前缀解析为 SVG 竖线、贝塞尔分叉/合并弧线与节点圆点。
 */
function CommitGraphSvg({ graph, selected }: { graph: string; selected: boolean }): ReactElement {
  const lines = graph.split('\n').filter((l) => l.length > 0)
  const commitLine = lines.find((l) => l.includes('*')) ?? lines[lines.length - 1] ?? '* '
  const starIdx = commitLine.indexOf('*')
  const starLane = starIdx >= 0 ? Math.floor(starIdx / 2) : 0
  const laneSpacing = 14
  const padX = 12

  const activeLanes = new Set<number>([starLane])
  const curves: Array<{ from: number; to: number; dir: 'up' | 'down' }> = []
  for (let li = 0; li < lines.length; li++) {
    const ln = lines[li]!
    const isBefore = li < lines.indexOf(commitLine)
    for (let ci = 0; ci < ln.length; ci++) {
      const ch = ln[ci]!
      if (ch === '|' || ch === '*') {
        activeLanes.add(Math.floor(ci / 2))
      } else if (ch === '\\') {
        const from = Math.floor(Math.max(0, ci - 1) / 2)
        const to = Math.floor((ci + 1) / 2)
        activeLanes.add(from)
        activeLanes.add(to)
        curves.push({ from, to, dir: isBefore ? 'up' : 'down' })
      } else if (ch === '/') {
        const from = Math.floor((ci + 1) / 2)
        const to = Math.floor(Math.max(0, ci - 1) / 2)
        activeLanes.add(from)
        activeLanes.add(to)
        curves.push({ from, to, dir: isBefore ? 'up' : 'down' })
      }
    }
  }

  const maxLane = Math.min(4, Math.max(1, ...activeLanes))
  const width = Math.max(44, padX * 2 + maxLane * laneSpacing)
  const laneX = (lane: number): number => padX + Math.min(lane, 4) * laneSpacing
  const starColor = GRAPH_LANE_COLORS[starLane % GRAPH_LANE_COLORS.length]!

  return (
    <svg className="git-graph-svg" width={width} height={36} viewBox={`0 0 ${width} 36`} aria-hidden="true">
      {[...activeLanes].map((lane) => {
        const x = laneX(lane)
        const color = GRAPH_LANE_COLORS[lane % GRAPH_LANE_COLORS.length]!
        return (
          <line
            key={`l-${lane}`}
            x1={x}
            y1={0}
            x2={x}
            y2={36}
            stroke={color}
            strokeWidth={lane === starLane ? 1.8 : 1.4}
            strokeOpacity={lane === starLane ? 0.65 : 0.42}
          />
        )
      })}
      {curves.map((c, idx) => {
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
        cx={laneX(starLane)}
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
  const closeGitPanel = useAppStore((s) => s.closeGitPanel)
  const activateReview = useAppStore((s) => s.activateReview)
  const activateGit = useAppStore((s) => s.activateGit)
  const refreshReview = useAppStore((s) => s.refreshReview)
  const gitSplit = useAppStore((s) => s.gitSplit)
  const toggleGitSplit = useAppStore((s) => s.toggleGitSplit)
  const activeTaskId = useAppStore((s) => s.activeTaskId)
  const mirrorStatusMap = useAppStore((s) => s.mirrorStatusMap)

  const projectId = gitPanel?.projectId ?? reviewState?.projectId ?? null
  const project = projectId !== null ? projects.find((p) => p.id === projectId) : undefined
  const activeMirrorDir = activeMirrorDirOf(connections, project)
  // 默认进入「AI 协同」常用态（若从 ReviewHint 直接打开审查视图则保持 worktree）
  const [aiMode, setAiMode] = useState(() => !reviewActive)
  const mode: 'workbench' | 'worktree' | 'history' = aiMode ? 'workbench' : reviewActive ? 'worktree' : 'history'

  /** 多仓库项目（如非 git 容器目录）下的子仓库清单与当前选中仓库 */
  const [repos, setRepos] = useState<GitRepoEntry[]>([])
  const [reposLoading, setReposLoading] = useState(false)
  const [reposError, setReposError] = useState('')
  const [selectedRepoDir, setSelectedRepoDir] = useState<string | null>(null)
  const lastRepoByProject = useRef<Map<string, string>>(new Map())

  /** 仓库状态（当前分支/徽记/stash 数——顶栏展示；两模式共用） */
  const [status, setStatus] = useState<GitRepoStatus | null>(null)
  const [statusError, setStatusError] = useState('')
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<DialogState>(null)
  /** 拉取/合并等动作后的轻提示（任务区 toast 语义；3s 自清） */
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef<number | null>(null)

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
    project !== undefined && selectedRepoDir !== null && selectedRepoDir !== project.dir
      ? selectedRepoDir
      : undefined
  const hasRepo = selectedRepoDir !== null

  const loadStatus = useCallback(
    (pid: string, rArg?: string) => {
      const p = rArg !== undefined ? window.cwb.gitStatus(pid, rArg) : window.cwb.gitStatus(pid)
      void p
        .then((r) => {
          if (r.ok) {
            setStatus(r.status)
            setStatusError('')
          } else {
            setStatus(null)
            setStatusError(r.error)
          }
        })
        .catch((err: unknown) => setStatusError(errMsg(err)))
    },
    []
  )
  useEffect(() => {
    if (projectId !== null && selectedRepoDir !== null) loadStatus(projectId, repoArg)
  }, [projectId, selectedRepoDir, repoArg, loadStatus])

  useEffect(() => {
    if (projectId === null || !hasRepo || dialog !== null) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setDialog({ kind: 'push' })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [projectId, hasRepo, dialog])

  /** 统一动作入口：执行 → 提示 → 状态/审查/日志全刷新 */
  const runAction = useCallback(
    async (action: GitActionPayload): Promise<boolean> => {
      if (projectId === null || selectedRepoDir === null) return false
      setBusy(true)
      try {
        const r =
          repoArg !== undefined
            ? await window.cwb.gitAction(projectId, action, repoArg)
            : await window.cwb.gitAction(projectId, action)
        if (!r.ok) {
          setNotice(r.error ?? 'git action failed')
          return false
        }
        setNotice(t('git.actionOk'))
        loadStatus(projectId, repoArg)
        if (mode === 'worktree') void refreshReview()
        window.dispatchEvent(new CustomEvent('cwb-git-refresh'))
        return true
      } catch (err) {
        setNotice(errMsg(err))
        return false
      } finally {
        setBusy(false)
      }
    },
    [projectId, selectedRepoDir, repoArg, loadStatus, mode, refreshReview, t]
  )

  useEffect(() => {
    if (notice === '') return
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 4000)
    return () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    }
  }, [notice])

  const syncBridge = useMemo<GitSyncBridge | null>(() => {
    if (projectId === null) return null
    const act = (action: GitActionPayload, rDir?: string) =>
      rDir !== undefined ? window.cwb.gitAction(projectId, action, rDir) : window.cwb.gitAction(projectId, action)
    return {
      getRepoStatus: (rDir) =>
        rDir !== undefined ? window.cwb.gitStatus(projectId, rDir) : window.cwb.gitStatus(projectId),
      getPushPreview: (opts, rDir) =>
        rDir !== undefined
          ? window.cwb.gitPushPreview(projectId, opts, rDir)
          : window.cwb.gitPushPreview(projectId, opts),
      getCommitDetail: async (hash, rDir) => {
        const r =
          rDir !== undefined
            ? await window.cwb.gitCommitDetail(projectId, hash, rDir)
            : await window.cwb.gitCommitDetail(projectId, hash)
        return r.ok
          ? { ok: true, detail: { message: r.message, author: r.author, date: r.date, files: r.files } }
          : { ok: false, error: r.error }
      },
      getCommitFileDiff: (hash, path, rDir) =>
        rDir !== undefined
          ? window.cwb.gitCommitFileDiff(projectId, hash, path, rDir)
          : window.cwb.gitCommitFileDiff(projectId, hash, path),
      fetch: (prune, rDir) => act({ op: 'fetch', prune }, rDir),
      push: (opts, rDir) => act({ op: 'push', ...opts }, rDir),
      pull: (opts, rDir) => act({ op: 'pull', ...opts }, rDir),
      merge: (opts, rDir) => act({ op: 'merge', ...opts }, rDir),
      copyText: (text) => window.cwb.clipboardWriteText(text),
      t: (key, vars) => t(key as Parameters<typeof t>[0], vars)
    }
  }, [projectId, t])

  const cur = status?.current ?? ''
  const curBranch = status?.branches.find((b) => b.name === cur)
  /** 远程分支名 → 本地同名（检出远程=建跟踪分支） */
  const localOf = (name: string): string => name.split('/').slice(1).join('/') || name

  if (projectId === null || project === undefined) return null

  const switchMode = (m: 'workbench' | 'worktree' | 'history'): void => {
    if (selectedRepoDir === null) return
    if (m === 'workbench') {
      setAiMode(true)
      if (gitPanel !== null && gitPanel.projectId === projectId) activateGit()
      else openGitPanel(projectId)
      return
    }
    setAiMode(false)
    if (m === 'worktree') {
      if (reviewState !== null && reviewState.projectId === projectId && reviewState.cwd === selectedRepoDir) {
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
            aria-selected={mode === 'workbench'}
            className={mode === 'workbench' ? 'git-mode-btn on' : 'git-mode-btn'}
            data-testid="git-mode-workbench"
            disabled={!hasRepo}
            onClick={() => switchMode('workbench')}
          >
            ✦ AI 协同
          </button>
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
            {reviewState?.projectId === projectId && reviewState.cwd === selectedRepoDir && reviewState.files.length > 0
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
        <span className="git-branch-cur" title={cur !== '' ? `点击复制分支名：${cur}` : ''}>
          {cur !== '' && (
            <button
              type="button"
              className="btn-link mono"
              style={{ color: 'inherit', font: 'inherit', padding: 0, cursor: 'pointer' }}
              data-testid="git-copy-cur-branch"
              title={`复制分支名：${cur}`}
              onClick={() => {
                void window.cwb.clipboardWriteText(cur).catch(() => {})
                setNotice(`已复制分支名：${cur}`)
              }}
            >
              ⑂ {cur} ⧉
            </button>
          )}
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
          ⇪ {t('git.pushBtn')}{(curBranch?.ahead ?? 0) > 0 ? ` ↑${curBranch!.ahead}` : ''}
        </button>
        {activeTaskId !== null && (
          <button
            type="button"
            className="btn small"
            data-testid="git-toggle-split"
            title={gitSplit ? '全屏展开 Git 面板' : '与当前 AI 终端左右分屏'}
            onClick={toggleGitSplit}
          >
            {gitSplit ? '⤢ 全屏' : '◧ 分屏'}
          </button>
        )}
        <button
          type="button"
          className="btn small"
          data-testid="git-close-btn"
          title="关闭 Git 面板"
          aria-label="关闭 Git 面板"
          onClick={closeGitPanel}
        >
          ×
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
      {statusError !== '' && <p className="inline-error git-status-err" role="alert">{statusError}</p>}
      <div className="git-body">
        {reposLoading ? (
          <p className="git-hint" role="status">{t('git.scanningRepos')}</p>
        ) : reposError !== '' ? (
          <p className="inline-error git-status-err" role="alert">{reposError}</p>
        ) : !hasRepo ? (
          <p className="git-hint" data-testid="git-no-repos">{t('git.noReposInDir')}</p>
        ) : mode === 'workbench' ? (
          <CwbGitWorkbench
            projectId={projectId}
            {...(repoArg !== undefined ? { repoArg } : {})}
            onRequestPush={() => setDialog({ kind: 'push' })}
          />
        ) : mode === 'worktree' ? (
          <DiffReview onRequestPush={() => setDialog({ kind: 'push' })} />
        ) : (
          <GitHistory projectId={projectId} repoArg={repoArg} status={status} statusError={statusError} busy={busy} runAction={runAction} openDialog={setDialog} localOf={localOf} onOpenWorktree={() => switchMode('worktree')} />
        )}
      </div>
      {/* 底栏状态与实时反馈条（design/git-workbench-v2.html） */}
      <div className="git-status-bar">
        <span className={`git-status-dot${statusError !== '' ? ' err' : busy ? ' busy' : ''}`} />
        {notice !== '' ? (
          <span className="git-notice-inline mono" role="status" data-testid="git-notice">
            {notice}
          </span>
        ) : (
          <span className="mono">
            {busy ? t('common.loading') : `${cur || 'Git'} · ${status?.wcCount ?? 0} ${t('git.v2.topoWork')}`}
          </span>
        )}
        <span style={{ flex: 1 }} />
        <span className="mono git-status-keys">Ctrl+Enter {t('git.v2.commit')} · Esc</span>
      </div>
      {dialog !== null && dialog.kind === 'push' && project !== undefined && selectedRepoDir !== null && syncBridge !== null && (
        <GitPushDialog
          bridge={syncBridge}
          projectDir={project.dir}
          repos={repos}
          initialRepoDir={selectedRepoDir}
          initialStatus={status}
          {...(dialog.branch !== undefined ? { initialBranch: dialog.branch } : {})}
          {...(hasMirror ? { hasMirror: true } : {})}
          close={() => setDialog(null)}
          onOpenRemotes={() => setDialog({ kind: 'remotes' })}
          onAfterPush={(summary) => {
            setNotice(summary ?? t('git.actionOk'))
            loadStatus(projectId, repoArg)
            if (mode === 'worktree') void refreshReview()
            window.dispatchEvent(new CustomEvent('cwb-git-refresh'))
          }}
        />
      )}
      {dialog !== null && dialog.kind === 'pull' && project !== undefined && selectedRepoDir !== null && syncBridge !== null && (
        <GitPullDialog
          bridge={syncBridge}
          projectDir={project.dir}
          repos={repos}
          initialRepoDir={selectedRepoDir}
          initialStatus={status}
          {...(dialog.branch !== undefined ? { initialBranch: dialog.branch } : {})}
          {...(dialog.isRemote !== undefined ? { initialIsRemote: dialog.isRemote } : {})}
          close={() => setDialog(null)}
          onOpenRemotes={() => setDialog({ kind: 'remotes' })}
          onAfterPull={(dir) => {
            setNotice(t('git.actionOk'))
            loadStatus(projectId, dir !== project.dir ? dir : undefined)
            if (mode === 'worktree') void refreshReview()
            window.dispatchEvent(new CustomEvent('cwb-git-refresh'))
          }}
        />
      )}
      {dialog !== null && dialog.kind === 'merge' && project !== undefined && selectedRepoDir !== null && syncBridge !== null && (
        <GitMergeDialog
          bridge={syncBridge}
          projectDir={project.dir}
          repos={repos}
          initialRepoDir={selectedRepoDir}
          initialStatus={status}
          initialBranch={dialog.branch}
          close={() => setDialog(null)}
          onAfterMerge={(dir) => {
            setNotice(t('git.actionOk'))
            loadStatus(projectId, dir !== project.dir ? dir : undefined)
            if (mode === 'worktree') void refreshReview()
            window.dispatchEvent(new CustomEvent('cwb-git-refresh'))
          }}
        />
      )}
      {dialog !== null && dialog.kind !== 'push' && dialog.kind !== 'pull' && dialog.kind !== 'merge' && (
        <GitDialog
          state={dialog}
          projectId={projectId}
          status={status}
          close={() => setDialog(null)}
          runAction={runAction}
          reloadStatus={() => { if (selectedRepoDir !== null) loadStatus(projectId, repoArg) }}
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
  runAction: (a: GitActionPayload) => Promise<boolean>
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
  const [filter, setFilter] = useState('')
  const [branchFilter, setBranchFilter] = useState('')
  /** v2.2.7（用户需求）：分支过滤——null=--all 全分支；分支右键「查看提交记录」设置 */
  const [logBranch, setLogBranch] = useState<string | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [detail, setDetail] = useState<{
    hash: string
    message: string
    author: string
    date: string
    files: GitCommitFileInfo[]
    branches: string[]
  } | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  /** v2.2.5：详情加载失败显性化（此前静默空面板——用户无从得知原因） */
  const [detailError, setDetailError] = useState('')
  const [fileDiff, setFileDiff] = useState<{ hash: string; path: string; detail: DiffFileDetail } | null>(null)
  const [ctxBranch, setCtxBranch] = useState<{ x: number; y: number; name: string; isRemote: boolean } | null>(null)
  const [ctxCommit, setCtxCommit] = useState<{ x: number; y: number; hash: string } | null>(null)
  const nullBtnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setSel(null)
    setLogBranch(null)
    setDetail(null)
    setDetailError('')
    setFileDiff(null)
  }, [projectId, repoArg])

  const loadLog = useCallback((): void => {
    setLoading(true)
    const p =
      repoArg !== undefined
        ? window.cwb.gitLog(projectId, undefined, logBranch ?? undefined, repoArg)
        : window.cwb.gitLog(projectId, undefined, logBranch ?? undefined)
    void p
      .then((r) => {
        if (r.ok) {
          setCommits(r.commits)
          setLogError('')
          // v2.2.5（用户实测反馈：右栏要立即可见）——进入即自动选中首个提交，
          // 详情/变更文件/diff 入口不再藏 behind 空提示；刷新保留原选中
          setSel((prev) => prev ?? r.commits[0]?.hash ?? null)
        } else setLogError(r.error)
      })
      .catch((err: unknown) => setLogError(errMsg(err)))
      .finally(() => setLoading(false))
  }, [projectId, repoArg, logBranch])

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
    setDetailLoading(true)
    const p =
      repoArg !== undefined
        ? window.cwb.gitCommitDetail(projectId, sel, repoArg)
        : window.cwb.gitCommitDetail(projectId, sel)
    void p
      .then((r) => {
        if (r.ok) {
          setDetailError('')
          setDetail({
            hash: sel,
            message: r.message,
            author: r.author,
            date: r.date,
            files: r.files,
            branches: r.branches ?? []
          })
        } else {
          setDetailError(r.error)
          setDetail({ hash: sel, message: '', author: '', date: '', files: [], branches: [] })
        }
      })
      .catch((e: unknown) => {
        setDetailError(errMsg(e))
        setDetail({ hash: sel, message: '', author: '', date: '', files: [], branches: [] })
      })
      .finally(() => setDetailLoading(false))
  }, [sel, projectId, repoArg])

  const openFileDiff = (hash: string, path: string): void => {
    const p =
      repoArg !== undefined
        ? window.cwb.gitCommitFileDiff(projectId, hash, path, repoArg)
        : window.cwb.gitCommitFileDiff(projectId, hash, path)
    void p.then((r) => {
      if (r.ok) setFileDiff({ hash, path, detail: r.detail })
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
        label: '复制分支名',
        onClick: () => void window.cwb.clipboardWriteText(name).catch(() => {})
      },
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
    if (!current) {
      out.push({
        label: t('git.mergeIntoNamed', { name, target: status?.current ?? 'HEAD' }),
        onClick: () => openDialog({ kind: 'merge', branch: name })
      })
    }
    out.push({
      label: current
        ? t('git.pullNamed', { name })
        : t('git.pullIntoNamed', { name, target: status?.current ?? 'HEAD' }),
      onClick: () => openDialog({ kind: 'pull', branch: name, isRemote })
    })
    if (!isRemote) {
      out.push({
        label: t('git.pushNamed', { name }),
        onClick: () => openDialog({ kind: 'push', branch: name })
      })
    }
    if (!isRemote && !current) {
      out.push({
        label: t('git.deleteBranch'),
        danger: true,
        onClick: () => {
          const unmerged = window.confirm(t('git.deleteUnmerged', { name }))
          void runAction({ op: 'deleteBranch', branch: name, force: unmerged })
        }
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
                onClick={() => setSel(null)}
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
                <button
                  type="button"
                  className="git-branch-quick"
                  title={`复制分支名：${b.name}`}
                  aria-label={`复制分支名 ${b.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    void window.cwb.clipboardWriteText(b.name).catch(() => {})
                  }}
                >
                  ⧉
                </button>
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
              <button
                type="button"
                className="git-branch-quick"
                title={`复制分支名：${b.name}`}
                aria-label={`复制分支名 ${b.name}`}
                onClick={(e) => {
                  e.stopPropagation()
                  void window.cwb.clipboardWriteText(b.name).catch(() => {})
                }}
              >
                ⧉
              </button>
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
            const refPills = parseCommitRefs(c.refs)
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
                {refPills.length > 0 && (
                  <span className="git-ref-pills">
                    {refPills.map((rp) => (
                      <span key={`${rp.kind}-${rp.label}`} className={`git-ref-pill ${rp.kind}`} title={rp.label}>
                        {rp.label}
                      </span>
                    ))}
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
              {detail.branches.length > 0 && (
                <div
                  className="git-detail-branches"
                  data-testid="git-detail-branches"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6, alignItems: 'center' }}
                >
                  <span className="muted" style={{ fontSize: 11 }}>所在分支：</span>
                  {detail.branches.slice(0, 12).map((br) => (
                    <button
                      key={br}
                      type="button"
                      className={`git-ref-pill ${br.includes('/') ? 'remote' : 'local'}`}
                      style={{ cursor: 'pointer', border: 'none' }}
                      title={`点击复制分支名：${br}`}
                      onClick={() => void window.cwb.clipboardWriteText(br).catch(() => {})}
                    >
                      {br}
                    </button>
                  ))}
                  {detail.branches.length > 12 && (
                    <span className="muted mono" style={{ fontSize: 11 }}>+{detail.branches.length - 12}</span>
                  )}
                </div>
              )}
              <div className="git-detail-acts">
                <button
                  type="button"
                  className="git-act-btn"
                  title={t('git.cherryPick')}
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(t('git.cherryPickConfirm', { hash: detail.hash.slice(0, 8) }))) {
                      void runAction({ op: 'cherryPick', hash: detail.hash })
                    }
                  }}
                >
                  Cherry-pick
                </button>
                <button
                  type="button"
                  className="git-act-btn"
                  title={t('git.v2.revert')}
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`${t('git.v2.revert')} ${detail.hash.slice(0, 8)}?`)) {
                      void runAction({ op: 'revert', hash: detail.hash })
                    }
                  }}
                >
                  ↩ Revert
                </button>
                <button
                  type="button"
                  className="git-act-btn"
                  title={t('git.copyHash')}
                  onClick={() => void window.cwb.clipboardWriteText(detail.hash).catch(() => {})}
                >
                  复制 Hash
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
              onClick: () => {
                if (window.confirm(t('git.cherryPickConfirm', { hash: ctxCommit.hash.slice(0, 8) }))) {
                  void runAction({ op: 'cherryPick', hash: ctxCommit.hash })
                }
              }
            },
            { label: t('git.copyShortHash'), onClick: () => void window.cwb.clipboardWriteText(ctxCommit.hash.slice(0, 8)).catch(() => {}) },
            { label: t('git.copyHash'), onClick: () => void window.cwb.clipboardWriteText(ctxCommit.hash).catch(() => {}) }
          ]}
        />
      )}

      {/* 提交文件 diff 弹窗（DiffFileDetail——审查视图同款数据） */}
      {fileDiff !== null && (
        <div className="git-dialog-overlay" role="dialog" aria-label={fileDiff.path}>
          <div className="git-dialog-card git-filediff-card">
            <p className="git-dialog-title">
              <code>{fileDiff.hash.slice(0, 8)}</code> · {fileDiff.path}
            </p>
            <div className="git-filediff-body">
              {fileDiff.detail.binary ? (
                <p className="muted git-hint">{t('review.binary')}</p>
              ) : fileDiff.detail.hunks.length === 0 ? (
                <p className="muted git-hint">{t('git.noDiff')}</p>
              ) : (
                fileDiff.detail.hunks.map((h, i) => (
                  <pre key={i} className="git-hunk">
                    <span className="dl-hunk">{h.header}
{'\n'}</span>
                    {h.lines.map((l, j) => (
                      <span key={j} className={l.type === 'add' ? 'dl-add' : l.type === 'del' ? 'dl-del' : 'dl-ctx'}>
                        {l.text}
                        {'\n'}
                      </span>
                    ))}
                  </pre>
                ))
              )}
            </div>
            <div className="git-dialog-actions">
              <button type="button" className="btn" onClick={() => setFileDiff(null)}>
                {t('common.close')}
              </button>
            </div>
          </div>
        </div>
      )}
      {busy && <p className="git-busy" role="status">{t('git.busy')}</p>}
    </div>
  )
}

// ══════════════════════════ 操作弹窗 ═══════════════════════════

type DialogState =
  | null
  | { kind: 'pull'; branch?: string; isRemote?: boolean }
  | { kind: 'push'; branch?: string }
  | { kind: 'merge'; branch: string }
  | { kind: 'newBranch'; base?: string }
  | { kind: 'stash' }
  | { kind: 'remotes' }

interface GitDialogProps {
  state: Exclude<
    DialogState,
    null | { kind: 'push'; branch?: string } | { kind: 'pull'; branch?: string; isRemote?: boolean } | { kind: 'merge'; branch: string }
  >
  projectId: string
  status: GitRepoStatus | null
  close: () => void
  runAction: (a: GitActionPayload) => Promise<boolean>
  reloadStatus: () => void
}

function GitDialog(props: GitDialogProps) {
  const t = useI18n()
  const { state, close, runAction, status, reloadStatus } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [branchName, setBranchName] = useState('')
  const [branchBase, setBranchBase] = useState('')
  const [stashMsg, setStashMsg] = useState('')
  const [remoteName, setRemoteName] = useState('')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [remoteEdit, setRemoteEdit] = useState<{ name: string; url: string } | null>(null)

  const act = async (a: GitActionPayload, after?: () => void): Promise<void> => {
    setBusy(true)
    setError('')
    const ok = await runAction(a)
    setBusy(false)
    if (ok) {
      after?.()
      close()
    } else {
      setError(t('git.actionFailed'))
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
  const errBar = error !== '' ? <p className="inline-error" role="alert">{error}</p> : null

  switch (state.kind) {
    case 'newBranch':
      return (
        <GitOverlay onClose={close} label={t('git.newBranchTitle')}>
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
              if (e.key === 'Enter' && branchName.trim() !== '') void act({ op: 'createBranch', name: branchName.trim(), base: branchBase.trim() === '' ? undefined : branchBase.trim() })
            }}
          />
          <label className="git-field-label" htmlFor="git-new-branch-base">{t('git.branchBaseLabel')}</label>
          <input
            id="git-new-branch-base"
            className="git-dialog-input"
            placeholder={state.base ?? status?.current ?? ''}
            value={branchBase}
            onChange={(e) => setBranchBase(e.target.value)}
          />
          {errBar}
          {actions(t('git.newBranchConfirm'), () => void act({ op: 'createBranch', name: branchName.trim(), base: branchBase.trim() === '' ? (state.base ?? undefined) : branchBase.trim() }))}
        </GitOverlay>
      )
    case 'stash':
      return (
        <GitOverlay onClose={close} label={t('git.stashTitle')}>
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
                  onClick={() => {
                    if (window.confirm(t('git.stashDropConfirm', { n: String(st.index) }))) void act({ op: 'stashDrop', index: st.index })
                  }}
                >
                  {t('common.remove')}
                </button>
              </div>
            ))}
            {(status?.stashes ?? []).length === 0 && <p className="muted git-hint">{t('git.stashEmpty')}</p>}
          </div>
          <label className="git-field-label" htmlFor="git-stash-msg">{t('git.stashMsgLabel')}</label>
          <div className="git-stash-push">
            <input id="git-stash-msg" className="git-dialog-input" value={stashMsg} onChange={(e) => setStashMsg(e.target.value)} data-testid="git-stash-msg" />
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void act({ op: 'stashPush', message: stashMsg.trim() === '' ? undefined : stashMsg.trim() }, reloadStatus)}
            >
              {t('git.stashPush')}
            </button>
          </div>
          {errBar}
        </GitOverlay>
      )
    case 'remotes':
      return (
        <GitOverlay onClose={close} label={t('git.remoteTitle')}>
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
                  onClick={() => {
                    if (window.confirm(t('git.remoteRemoveConfirm', { name: r.name }))) void act({ op: 'remoteRemove', name: r.name }, reloadStatus)
                  }}
                >
                  {t('common.remove')}
                </button>
              </div>
            ))}
            {(status?.remotes ?? []).length === 0 && <p className="muted git-hint">{t('git.remoteEmpty')}</p>}
          </div>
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
                    : { op: 'remoteAdd', name: remoteName.trim(), url: remoteUrl.trim() },
                  reloadStatus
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

/** 弹窗外壳：Esc 关闭 + overlay 点击关闭（busy 时锁） */
function GitOverlay({ children, onClose, label }: { children: ReactNode; onClose: () => void; label: string }): ReactElement {
  const t = useI18n()
  const cardRef = useRef<HTMLDivElement>(null)
  // 2026-11-30 真机验收：stash/远程弹窗没有取消按钮，且开弹窗时焦点留在覆层外的触发按钮上——
  // Esc（onKeyDown 只收覆层内事件）、遮罩点击（原无 handler）、关闭 ×（原不存在）三条关闭途径
  // 全失效，弹窗关不掉。补：开弹窗收焦（autofocus 输入框优先）、遮罩点击、统一关闭 ×。
  useEffect(() => {
    const card = cardRef.current
    if (card !== null && !card.contains(document.activeElement)) card.focus()
  }, [])
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') onClose()
  }
  return (
    <div
      className="git-dialog-overlay"
      role="dialog"
      aria-label={label}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="git-dialog-card" ref={cardRef} tabIndex={-1}>
        <button type="button" className="git-dialog-close" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
          ×
        </button>
        {children}
      </div>
    </div>
  )
}
