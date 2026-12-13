/**
 * v2.8 模式 L（设计_异地开发调试部署方案 §14）：任务终端右上角镜像状态胶囊 + 状态浮窗。
 *
 * 仅模式 L 任务显示（项目有 mirrorDir 且任务未显式 routeMode='remote'）——模式 R 任务
 * 改动即时落远端，无镜像语义。锚点胶囊 = 镜像分支 + commit 对齐态（已对齐绿 / ↑N 待推 /
 * ↓N 待拉 / ↑A↓B 分叉琥珀 / ●N 未提交 / 新分支 / 离线灰）；点击弹**状态浮窗**
 * （2026-12-13 用户指令：分支信息做成浮窗，与 Git 工作台入口组合）：
 * 本地分支 / 远端同名分支 / commit 对齐 / 远端检出（异分支警示）/ 离线诊断 +
 * 动作（刷新检测/同步镜像/推送镜像，失败走既有 mirror-error-toast）+
 * 「打开 Git 工作台」（openGitPanel——工作台对镜像项目路由本地镜像仓，见 GitPanel/main）。
 *
 * 刷新策略（§14 胶囊，无轮询）：挂载（含 tab 重新激活）懒检一次 + 手动刷新 +
 * sync/push 成功后 store 侧自动重检——fetch 是网络动作，只在动作沿变化。
 */
import { useEffect, useRef, useState } from 'react'
import type { TaskRecord } from '../../../shared/types'
import { activeMirrorDirOf, useAppStore } from '../store'
import { useI18n } from '../i18n'
import { pushEscape } from '../hooks/escape-stack'
import { Icon } from './icons'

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
  const wrapRef = useRef<HTMLSpanElement>(null)

  const activeMirrorDir = activeMirrorDirOf(connections, project)
  const isModeL = activeMirrorDir !== undefined && task.routeMode !== 'remote'
  // 懒检：模式 L 任务终端挂载（含 tab 重激活）时拉一次；无轮询
  useEffect(() => {
    if (!isModeL || project === undefined) return
    void check(project.id)
  }, [isModeL, project?.id, check])

  // 切换任务或切离模式 L 时关闭浮窗，避免隐藏态滞留全局 pushEscape / mousedown 监听
  useEffect(() => {
    setOpen(false)
  }, [isModeL, task.id])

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

  if (!isModeL || project === undefined) return null

  const st = result?.status
  const tag = st === undefined ? 'checking' : stateTagOf(st)
  // 对齐态文字：diverged 拼接双向计数；其余一对一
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
  // 远端同名分支引用：新分支（无 origin/<branch>）或离线（未知）时无值
  const upstreamRef = st !== undefined && !st.offline && !st.newBranch ? `origin/${st.branch}` : '—'

  // 远端检出分支与镜像分支不一致 → 推送不落其工作区（警示行，不阻断）
  const remoteBranch = result?.remoteBranch
  const remoteDiff = remoteBranch !== undefined && st !== undefined && st.branch !== remoteBranch

  return (
    <span className="mirror-cap-wrap" ref={wrapRef} style={{ position: 'relative', flex: 'none' }}>
      <button
        type="button"
        className="mirror-cap"
        data-testid="mirror-capsule"
        data-state={tag}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={tr('mirror.capTitle')}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="mirror-cap-branch mono" data-testid="mirror-cap-branch">
          {st?.branch ?? '…'}
        </span>
        <span className="mirror-cap-align" data-testid="mirror-cap-align">
          {alignText}
        </span>
        {st !== undefined && st.dirtyCount > 0 && (
          <span className="mirror-cap-dirty" data-testid="mirror-cap-dirty" title={tr('mirror.capDirty', { n: st.dirtyCount })}>
            ●{st.dirtyCount}
          </span>
        )}
      </button>
      {open && (
        <div
          className="mirror-pop"
          data-testid="mirror-capsule-pop"
          role="dialog"
          aria-label={tr('mirror.capMenuTitle')}
        >
          <div className="mirror-pop-head">
            <Icon name="git-branch" size={12} />
            {tr('mirror.popTitle', { name: project.name })}
          </div>
          <div className="mirror-pop-rows" data-testid="mirror-pop-rows">
            <div className="mirror-pop-row">
              <span className="mirror-pop-k">{tr('mirror.popLocal')}</span>
              <span className="mirror-pop-v mono">
                {st?.branch ?? '…'}
                {st !== undefined && st.dirtyCount > 0 && (
                  <span className="mirror-pop-dirty"> · {tr('mirror.capDirty', { n: st.dirtyCount })}</span>
                )}
              </span>
            </div>
            <div className="mirror-pop-row">
              <span className="mirror-pop-k">{tr('mirror.popRemote')}</span>
              <span className="mirror-pop-v mono">{upstreamRef}</span>
            </div>
            <div className="mirror-pop-row">
              <span className="mirror-pop-k">{tr('mirror.popAlign')}</span>
              <span className="mirror-pop-v" data-state={tag}>
                {alignText}
              </span>
            </div>
            {remoteBranch !== undefined && (
              <div className="mirror-pop-row">
                <span className="mirror-pop-k">{tr('mirror.popCheckedOut')}</span>
                <span className="mirror-pop-v mono" data-testid="mirror-cap-remote">
                  {remoteBranch}
                  {remoteDiff && <span className="mirror-pop-diff-note">（{tr('mirror.capRemoteDiff')}）</span>}
                </span>
              </div>
            )}
            {st?.offline === true && st.message !== undefined && st.message !== '' && (
              <div className="mirror-pop-msg mono" title={st.message} data-testid="mirror-pop-msg">
                {st.message}
              </div>
            )}
          </div>
          <div className="mirror-pop-acts">
            <button
              type="button"
              className="btn small"
              data-testid="mirror-cap-refresh"
              onClick={() => {
                setOpen(false)
                void check(project.id)
              }}
            >
              {tr('mirror.capRefresh')}
            </button>
            <button
              type="button"
              className="btn small"
              data-testid="mirror-cap-sync"
              onClick={() => {
                setOpen(false)
                void sync(project.id)
              }}
            >
              {tr('tree.mirrorSync')}
            </button>
            <button
              type="button"
              className="btn small"
              data-testid="mirror-cap-push"
              onClick={() => {
                setOpen(false)
                void push(project.id)
              }}
            >
              {tr('tree.mirrorPush')}
            </button>
          </div>
          <div className="mirror-pop-foot">
            <button
              type="button"
              className="btn small"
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
