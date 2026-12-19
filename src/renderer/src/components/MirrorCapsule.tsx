/**
 * v2.8 Git 指挥浮窗 v2（模式 L 镜像状态胶囊 + 轻量指挥舱）：
 *
 * - 锚点胶囊：模式徽章（镜像 L）+ 分支名 + 对齐态 + 脏计数
 * - 展开浮窗：
 *   1) 顶部三段式同步拓扑条（工作区 → 本地镜像 → 远端 Home）+ 远端异分支/离线预警
 *   2) 三功能微分页：同步与状态 / 变更与提交（勾选暂存+一行提交/提交并推送）/ 快捷切分支
 *   3) 底部就地命令反馈条 + 「展开 Git 工作台 ↗」
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DiffFileEntry, GitBranchInfo, TaskRecord } from '../../../shared/types'
import { activeMirrorDirOf, useAppStore } from '../store'
import { useI18n } from '../i18n'
import { pushEscape } from '../hooks/escape-stack'
import { Icon } from './icons'

type PopTab = 'sync' | 'changes' | 'branches'

/** 对齐态判定：offline > newBranch > diverged > ahead > behind > aligned */
function stateTagOf(s: {
  offline: boolean
  newBranch: boolean
  ahead: number | null
  behind: number | null
}): string {
  if (s.offline) return 'offline'
  if (s.newBranch) return 'new'
  const ahead = s.ahead ?? 0
  const behind = s.behind ?? 0
  if (ahead > 0 && behind > 0) return 'diverged'
  if (ahead > 0) return 'ahead'
  if (behind > 0) return 'behind'
  return 'aligned'
}

export function MirrorCapsule({ task }: { task: TaskRecord }): React.JSX.Element | null {
  const tr = useI18n()
  const project = useAppStore((s) => s.projects.find((p) => p.id === task.projectId))
  const connections = useAppStore((s) => s.connections)
  const result = useAppStore((s) =>
    project !== undefined ? s.mirrorStatusMap[project.id] : undefined
  )
  const check = useAppStore((s) => s.checkMirrorStatusFlow)
  const sync = useAppStore((s) => s.syncMirrorFlow)
  const push = useAppStore((s) => s.pushMirrorFlow)
  const openGitPanel = useAppStore((s) => s.openGitPanel)

  const [open, setOpen] = useState(false)
  const [popTab, setPopTab] = useState<PopTab>('sync')
  const [files, setFiles] = useState<DiffFileEntry[]>([])
  const [filesLoading, setFilesLoading] = useState(false)
  const [filesError, setFilesError] = useState('')
  const [branches, setBranches] = useState<GitBranchInfo[]>([])
  const [branchesLoading, setBranchesLoading] = useState(false)
  const [branchesError, setBranchesError] = useState('')
  const [commitMsg, setCommitMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [cmdEcho, setCmdEcho] = useState<{ text: string; isErr: boolean } | null>(null)
  const wrapRef = useRef<HTMLSpanElement>(null)

  const activeMirrorDir = activeMirrorDirOf(connections, project)
  const isModeL = activeMirrorDir !== undefined && task.routeMode !== 'remote'

  const mirrorDir = isModeL ? activeMirrorDir : undefined

  // 懒检：模式 L 任务终端挂载（含 tab 重激活）时拉一次；无轮询
  useEffect(() => {
    if (!isModeL || project === undefined) return
    void check(project.id)
  }, [isModeL, project?.id, check])

  // 切换任务/项目或切离模式 L 时关闭浮窗并清空缓存，避免跨项目串态与监听滞留
  useEffect(() => {
    setOpen(false)
    setCmdEcho(null)
    setFiles([])
    setBranches([])
  }, [isModeL, task.id, project?.id])

  useEffect(() => {
    if (!open || !isModeL) return
    const offEsc = pushEscape(() => setOpen(false))
    const onDown = (ev: MouseEvent): void => {
      if (wrapRef.current?.contains(ev.target as Node) === true) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => {
      offEsc()
      document.removeEventListener('mousedown', onDown)
    }
  }, [open, isModeL])

  const loadFiles = useCallback(async () => {
    if (project === undefined || mirrorDir === undefined) return
    setFilesLoading(true)
    setFilesError('')
    try {
      const r = await window.cwb.listDiff(project.id, mirrorDir)
      setFiles(r.files)
    } catch (err) {
      setFiles([])
      setFilesError(err instanceof Error ? err.message : String(err))
    } finally {
      setFilesLoading(false)
    }
  }, [project, mirrorDir])

  const loadBranches = useCallback(async () => {
    if (project === undefined || mirrorDir === undefined) return
    setBranchesLoading(true)
    setBranchesError('')
    try {
      const r = await window.cwb.gitStatus(project.id, mirrorDir)
      if (r.ok) {
        setBranches(r.status.branches.filter((b) => !b.isRemote))
      } else {
        setBranches([])
        setBranchesError(r.error)
      }
    } catch (err) {
      setBranches([])
      setBranchesError(err instanceof Error ? err.message : String(err))
    } finally {
      setBranchesLoading(false)
    }
  }, [project, mirrorDir])

  // 切到「变更与提交」或「快捷切分支」时按需拉取，并清旧命令回显
  useEffect(() => {
    setCmdEcho(null)
    if (!open || !isModeL) return
    if (popTab === 'changes') void loadFiles()
    if (popTab === 'branches') void loadBranches()
  }, [open, isModeL, popTab, loadFiles, loadBranches])

  // 监听 Git 工作台刷新广播，浮窗打开时保持同步
  useEffect(() => {
    if (!open || !isModeL) return
    const onRefresh = (): void => {
      if (popTab === 'changes') void loadFiles()
      if (popTab === 'branches') void loadBranches()
    }
    window.addEventListener('cwb-git-refresh', onRefresh)
    return () => window.removeEventListener('cwb-git-refresh', onRefresh)
  }, [open, isModeL, popTab, loadFiles, loadBranches])

  if (!isModeL || project === undefined || mirrorDir === undefined) return null

  const st = result?.status
  const tag = st === undefined ? 'checking' : stateTagOf(st)
  const alignText =
    st === undefined
      ? tr('mirror.capChecking')
      : tag === 'offline'
        ? tr('mirror.capOffline')
        : tag === 'new'
          ? tr('mirror.capNewBranch')
          : tag === 'diverged'
            ? `${tr('mirror.capAhead', { n: st.ahead ?? 0 })} ${tr('mirror.capBehind', { n: st.behind ?? 0 })}`
            : tag === 'ahead'
              ? tr('mirror.capAhead', { n: st.ahead ?? 0 })
              : tag === 'behind'
                ? tr('mirror.capBehind', { n: st.behind ?? 0 })
                : tr('mirror.capAligned')

  const upstreamRef = st !== undefined && !st.offline && !st.newBranch ? `origin/${st.branch}` : '—'
  const remoteBranch = result?.remoteBranch
  const remoteDiff = remoteBranch !== undefined && st !== undefined && st.branch !== remoteBranch
  const stagedCount = files.filter((f) => f.staged === true).length

  const runQuickGit = async (
    label: string,
    action: Parameters<typeof window.cwb.gitAction>[1],
    after?: () => Promise<void>
  ): Promise<boolean> => {
    setBusy(true)
    try {
      const r = await window.cwb.gitAction(project.id, action, mirrorDir)
      if (!r.ok) {
        setCmdEcho({ text: `${label}\n${r.error ?? 'failed'}`, isErr: true })
        return false
      }
      setCmdEcho({ text: `${label} · OK`, isErr: false })
      if (after !== undefined) await after()
      void check(project.id)
      window.dispatchEvent(new CustomEvent('cwb-git-refresh'))
      return true
    } catch (err) {
      setCmdEcho({ text: `${label}\n${err instanceof Error ? err.message : String(err)}`, isErr: true })
      return false
    } finally {
      setBusy(false)
    }
  }

  const toggleStage = async (f: DiffFileEntry): Promise<void> => {
    // MM 文件存在未暂存修改时优先 stage，全部已暂存才 unstage
    const shouldUnstage = f.staged === true && f.unstaged !== true
    await runQuickGit(
      shouldUnstage ? `git reset HEAD -- ${f.path}` : `git add -- ${f.path}`,
      shouldUnstage ? { op: 'unstage', paths: [f.path] } : { op: 'stage', paths: [f.path] },
      loadFiles
    )
  }

  const handleQuickCommit = async (andPush: boolean): Promise<void> => {
    const msg = commitMsg.trim()
    if (msg === '') {
      setCmdEcho({ text: tr('git.v2.commitEmpty'), isErr: true })
      return
    }
    if (files.length === 0) {
      setCmdEcho({ text: tr('git.v2.noChanges'), isErr: true })
      return
    }
    if (stagedCount === 0 && files.length > 0) {
      // 未显式勾选时自动暂存全部，提升浮窗快捷提交流畅度
      const okStage = await runQuickGit('git add -A', { op: 'stage' })
      if (!okStage) return
    }
    const okCommit = await runQuickGit(`git commit -m "${msg}"`, { op: 'commit', message: msg }, async () => {
      setCommitMsg('')
      await loadFiles()
    })
    if (okCommit && andPush) {
      setBusy(true)
      try {
        const res = await window.cwb.pushProjectMirror(project.id)
        if (res.code !== 0) {
          setCmdEcho({ text: `git push origin HEAD\n${res.output}`, isErr: true })
        } else {
          setCmdEcho({ text: 'git commit && git push origin HEAD · OK', isErr: false })
        }
        void check(project.id)
      } catch (err) {
        setCmdEcho({
          text: `git push origin HEAD\n${err instanceof Error ? err.message : String(err)}`,
          isErr: true
        })
      } finally {
        setBusy(false)
      }
    }
  }

  return (
    <span className="mirror-cap-wrap" ref={wrapRef} style={{ position: 'relative', flex: 'none' }}>
      <button
        type="button"
        className={`mirror-cap${open ? ' open' : ''}`}
        data-testid="mirror-capsule"
        data-state={tag}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={tr('mirror.capTitle')}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="mirror-cap-mode">{tr('git.v2.modeTagMirror')}</span>
        <span className="mirror-cap-branch mono" data-testid="mirror-cap-branch">
          {st?.branch ?? '…'}
        </span>
        <span className="mirror-cap-sep" aria-hidden="true" />
        <span className="mirror-cap-align" data-testid="mirror-cap-align">
          {alignText}
        </span>
        {st !== undefined && st.dirtyCount > 0 && (
          <span
            className="mirror-cap-dirty"
            data-testid="mirror-cap-dirty"
            title={tr('mirror.capDirty', { n: st.dirtyCount })}
          >
            ●{st.dirtyCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className="mirror-pop mirror-pop-v2"
          data-testid="mirror-capsule-pop"
          role="dialog"
          aria-label={tr('mirror.capMenuTitle')}
        >
          {/* 1. 头部 + 三段式同步拓扑条 */}
          <div className="mirror-pop-head-v2">
            <div className="mirror-pop-head">
              <Icon name="git-branch" size={12} />
              <span>{tr('mirror.popTitle', { name: project.name })}</span>
              <span style={{ flex: 1 }} />
              <button
                type="button"
                className="btn small"
                data-testid="mirror-cap-refresh"
                disabled={busy}
                onClick={() => {
                  setOpen(false)
                  void check(project.id)
                }}
              >
                ⟳ {tr('mirror.capRefresh')}
              </button>
            </div>

            {/* 三段式拓扑条（保留 mirror-pop-rows 语义：本地分支 / origin/<branch> / 对齐态） */}
            <div className="mirror-topo-strip" data-testid="mirror-pop-rows">
              <div className="mirror-topo-node">
                <span className="mirror-topo-k">{tr('git.v2.topoWork')}</span>
                <span className="mirror-topo-v mono" data-dirty={st !== undefined && st.dirtyCount > 0 ? 'true' : 'false'}>
                  {st !== undefined && st.dirtyCount > 0
                    ? tr('git.v2.topoWorkDirty', { n: st.dirtyCount })
                    : tr('git.v2.topoWorkClean')}
                </span>
              </div>
              <span className="mirror-topo-arrow mono" aria-hidden="true">──▶</span>
              <div className="mirror-topo-node">
                <span className="mirror-topo-k">{tr('mirror.popLocal')}</span>
                <span className="mirror-topo-v mono" title={st?.branch ?? ''}>{st?.branch ?? '…'}</span>
                <span className="mirror-topo-sub" data-state={tag}>{alignText}</span>
              </div>
              <span className="mirror-topo-arrow mono" aria-hidden="true">◀─▶</span>
              <div className="mirror-topo-node">
                <span className="mirror-topo-k">{tr('git.v2.topoEndHome')}</span>
                <span className="mirror-topo-v mono" title={upstreamRef}>{upstreamRef}</span>
              </div>
            </div>

            {remoteBranch !== undefined && (
              <div
                className={`mirror-alert-bar${remoteDiff ? ' warn' : ''}`}
                data-testid="mirror-cap-remote"
              >
                <span>{tr('mirror.popCheckedOut')}: <b className="mono">{remoteBranch}</b></span>
                {remoteDiff && <span className="mirror-pop-diff-note">（{tr('mirror.capRemoteDiff')}）</span>}
              </div>
            )}

            {st?.offline === true && st.message !== undefined && st.message !== '' && (
              <div className="mirror-pop-msg mono" title={st.message} data-testid="mirror-pop-msg">
                {st.message}
              </div>
            )}
          </div>

          {/* 2. 三微分页导航 */}
          <div className="mirror-pop-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={popTab === 'sync'}
              className={`mirror-pop-tab${popTab === 'sync' ? ' active' : ''}`}
              data-testid="mirror-tab-sync"
              onClick={() => setPopTab('sync')}
            >
              {tr('git.v2.tabSync')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={popTab === 'changes'}
              className={`mirror-pop-tab${popTab === 'changes' ? ' active' : ''}`}
              data-testid="mirror-tab-changes"
              onClick={() => setPopTab('changes')}
            >
              {tr('git.v2.tabChanges')}
              {st !== undefined && st.dirtyCount > 0 && (
                <span className="mirror-tab-cnt">{st.dirtyCount}</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={popTab === 'branches'}
              className={`mirror-pop-tab${popTab === 'branches' ? ' active' : ''}`}
              data-testid="mirror-tab-branches"
              onClick={() => setPopTab('branches')}
            >
              {tr('git.v2.tabBranches')}
            </button>
          </div>

          {/* 分页 1：同步与远端动作卡片 */}
          {popTab === 'sync' && (
            <div className="mirror-sync-grid">
              <button
                type="button"
                className="mirror-sync-card"
                data-testid="mirror-cap-sync"
                disabled={busy}
                onClick={() => {
                  setOpen(false)
                  void sync(project.id)
                }}
              >
                <b>⇩ {tr('tree.mirrorSync')}</b>
                <span>{tr('git.v2.syncDesc')}</span>
              </button>
              <button
                type="button"
                className="mirror-sync-card"
                data-testid="mirror-cap-push"
                disabled={busy}
                onClick={() => {
                  setOpen(false)
                  void push(project.id)
                }}
              >
                <b>⇪ {tr('tree.mirrorPush')}</b>
                <span>{tr('git.v2.pushDesc')}</span>
              </button>
              <button
                type="button"
                className="mirror-sync-card"
                data-testid="mirror-cap-fetch"
                disabled={busy}
                onClick={() => void runQuickGit('git fetch origin --prune', { op: 'fetch', prune: true })}
              >
                <b>⟳ {tr('git.v2.fetch')}</b>
                <span>{tr('git.v2.fetchDesc')}</span>
              </button>
              <button
                type="button"
                className="mirror-sync-card"
                data-testid="mirror-cap-stash"
                disabled={busy}
                onClick={() => void runQuickGit('git stash push', { op: 'stashPush' })}
              >
                <b>◫ {tr('git.v2.stashQuick')}</b>
                <span>{tr('git.v2.stashQuickDesc')}</span>
              </button>
            </div>
          )}

          {/* 分页 2：浮窗内直接勾选暂存 + 一行提交 / 提交并推送 */}
          {popTab === 'changes' && (
            <div className="mirror-pop-changes" data-testid="mirror-pane-changes">
              <div className="mirror-pop-files">
                {filesLoading ? (
                  <div className="mirror-pop-empty">{tr('common.detecting')}</div>
                ) : filesError !== '' ? (
                  <div className="mirror-pop-msg mono" role="alert">
                    {tr('git.loadFailed', { err: filesError })}
                  </div>
                ) : files.length === 0 ? (
                  <div className="mirror-pop-empty">{tr('git.v2.noChanges')}</div>
                ) : (
                  files.map((f) => (
                    <label key={f.path} className="mirror-pop-file-row">
                      <input
                        type="checkbox"
                        checked={f.staged === true}
                        disabled={busy}
                        onChange={() => void toggleStage(f)}
                      />
                      <span className="diff-status-chip" data-status={f.status}>
                        {f.status === 'U' ? '?' : f.status}
                      </span>
                      <span className="mirror-pop-file-path mono" title={f.path}>{f.path}</span>
                      {(f.add !== undefined || f.del !== undefined) && (
                        <span className="mirror-pop-file-stat mono">
                          {f.add !== undefined && <span className="diff-add">+{f.add}</span>}
                          {f.del !== undefined && <span className="diff-del"> −{f.del}</span>}
                        </span>
                      )}
                    </label>
                  ))
                )}
              </div>
              <div className="mirror-quick-commit">
                <input
                  type="text"
                  className="mirror-qc-input"
                  data-testid="mirror-qc-input"
                  placeholder={tr('git.v2.commitPlaceholder')}
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault()
                      void handleQuickCommit(false)
                    }
                  }}
                />
                <div className="mirror-qc-acts">
                  <button
                    type="button"
                    className="btn small primary"
                    data-testid="mirror-qc-commit"
                    disabled={busy}
                    onClick={() => void handleQuickCommit(false)}
                  >
                    ✓ {tr('git.v2.commit')}
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    data-testid="mirror-qc-commit-push"
                    disabled={busy}
                    onClick={() => void handleQuickCommit(true)}
                  >
                    ⇪ {tr('git.v2.commitPush')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 分页 3：快捷分支切换 */}
          {popTab === 'branches' && (
            <div className="mirror-pop-branches" data-testid="mirror-pane-branches">
              {branchesLoading ? (
                <div className="mirror-pop-empty">{tr('common.detecting')}</div>
              ) : branchesError !== '' ? (
                <div className="mirror-pop-msg mono" role="alert">
                  {tr('git.loadFailed', { err: branchesError })}
                </div>
              ) : branches.length === 0 ? (
                <div className="mirror-pop-empty">—</div>
              ) : (
                branches.map((b) => {
                  const isCur = b.name === st?.branch
                  return (
                    <button
                      key={b.name}
                      type="button"
                      className={`mirror-pop-branch-row${isCur ? ' cur' : ''}`}
                      disabled={busy || isCur}
                      onClick={() =>
                        void runQuickGit(`git switch ${b.name}`, { op: 'switch', branch: b.name }, loadBranches)
                      }
                    >
                      <span className="mono">{isCur ? '●' : '○'} {b.name}</span>
                      <span style={{ flex: 1 }} />
                      <span className="mirror-pop-branch-tag">
                        {isCur ? tr('git.v2.currentTag') : tr('git.v2.switchTo')}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          )}

          {/* 3. 就地命令回显条 */}
          {cmdEcho !== null && (
            <div className={`mirror-cmd-echo mono${cmdEcho.isErr ? ' err' : ''}`} data-testid="mirror-cmd-echo">
              {cmdEcho.text}
            </div>
          )}

          {/* 4. 底栏：展开完整工作台 */}
          <div className="mirror-pop-foot">
            <button
              type="button"
              className="btn small primary"
              data-testid="mirror-cap-opengit"
              onClick={() => {
                setOpen(false)
                openGitPanel(project.id)
              }}
            >
              <Icon name="git-branch" size={12} />
              {tr('mirror.popOpenGit')}
            </button>
          </div>
        </div>
      )}
    </span>
  )
}
