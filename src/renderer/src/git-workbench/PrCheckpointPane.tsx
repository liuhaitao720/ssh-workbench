/**
 * PR 分支聚合 Diff + 无侵入轮次 Checkpoint 安全点 + Reset --soft 面板。
 */
import { useCallback, useEffect, useState } from 'react'
import type {
  BranchDiffResult,
  CheckpointInfo,
  WorkbenchDiffDetail
} from '../../../shared/git-workbench'
import { useGitAdapter } from './adapter'
import { DiffPane } from './DiffPane'

interface PrCheckpointPaneProps {
  onMutated: () => void
  onNotice: (text: string) => void
}

export function PrCheckpointPane({ onMutated, onNotice }: PrCheckpointPaneProps) {
  const adapter = useGitAdapter()
  const [baseRef, setBaseRef] = useState('main')
  const [pr, setPr] = useState<BranchDiffResult | null>(null)
  const [prErr, setPrErr] = useState('')
  const [selPath, setSelPath] = useState<string | null>(null)
  const [detail, setDetail] = useState<WorkbenchDiffDetail | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [checkpoints, setCheckpoints] = useState<CheckpointInfo[]>([])
  const [busy, setBusy] = useState(false)

  const loadAll = useCallback(async () => {
    setPrErr('')
    const [prRes, cpRes] = await Promise.allSettled([
      adapter.api.getBranchDiff(baseRef),
      adapter.api.listCheckpoints()
    ])
    if (prRes.status === 'fulfilled') {
      setPr(prRes.value)
      if (prRes.value.files.length > 0 && selPath === null) {
        setSelPath(prRes.value.files[0]!.path)
      }
    } else {
      setPr(null)
      setPrErr(prRes.reason instanceof Error ? prRes.reason.message : String(prRes.reason))
    }
    if (cpRes.status === 'fulfilled') setCheckpoints(cpRes.value)
  }, [adapter, baseRef, selPath])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    if (selPath === null) {
      setDetail(null)
      return
    }
    let cancelled = false
    setLoadingDetail(true)
    void adapter.api
      .readBranchFileDiff(baseRef, selPath)
      .then((d) => {
        if (!cancelled) setDetail(d)
      })
      .catch(() => {
        if (!cancelled) setDetail(null)
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false)
      })
    return () => {
      cancelled = true
    }
  }, [adapter, baseRef, selPath])

  const handleCreateCp = async () => {
    setBusy(true)
    try {
      const cp = await adapter.api.createCheckpoint(`手动安全点 ${new Date().toLocaleTimeString()}`)
      onNotice(`已创建安全点 ${cp.commit}`)
      await loadAll()
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRestoreCp = async (cp: CheckpointInfo) => {
    if (!adapter.env.confirm(`确认恢复到安全点「${cp.label}」？（恢复前会自动备份当前工作区）`)) return
    setBusy(true)
    try {
      const r = await adapter.api.restoreCheckpoint(cp.ref)
      onNotice(r.ok ? '已恢复安全点（当前状态已自动备份）' : (r.error ?? '恢复失败'))
      if (r.ok) {
        onMutated()
        await loadAll()
      }
    } finally {
      setBusy(false)
    }
  }

  const handleResetSoft = async () => {
    if (!adapter.env.confirm('确认执行 git reset --soft HEAD~1（撤销最近一次提交，保留改动在暂存区）？')) return
    setBusy(true)
    try {
      const r = await adapter.api.resetSoft('HEAD~1')
      onNotice(r.ok ? '已软回退最近一次提交（改动保留在暂存区）' : (r.error ?? '回退失败'))
      if (r.ok) {
        onMutated()
        await loadAll()
      }
    } finally {
      setBusy(false)
    }
  }

  const handlePrAiReview = () => {
    if (pr === null) return
    const fileList = pr.files.map((f) => `${f.status} ${f.path} (+${f.add ?? 0}/-${f.del ?? 0})`).join('\n')
    adapter.aiBridge.sendContextToAi({
      intent: 'pr-review',
      instruction: `请对当前分支相对 ${baseRef} 的 PR 聚合改动（${pr.commits} 次提交，${pr.files.length} 个文件）做一次完整的 Code Review，重点排查逻辑缺陷与边界条件：\n${fileList}`
    })
    onNotice('已发送 PR 聚合清单到当前 AI 会话')
  }

  return (
    <div className="gw-body" data-testid="gw-pr-checkpoint-pane">
      <div className="gw-left">
        <div className="gw-tools">
          <div className="gw-row">
            <span style={{ fontSize: 11, color: 'var(--gw-muted)' }}>基线</span>
            <input
              className="gw-input mono"
              aria-label="对比基线分支"
              value={baseRef}
              onChange={(e) => {
                setBaseRef(e.target.value)
                setSelPath(null)
              }}
            />
            <button type="button" className="gw-btn" onClick={() => void loadAll()}>
              对比
            </button>
          </div>
          <div className="gw-row">
            <button
              type="button"
              className="gw-btn ai"
              disabled={pr === null || pr.files.length === 0 || !adapter.aiBridge.canInteract}
              title={
                pr !== null && pr.files.length === 0
                  ? '当前分支相对基线暂无已提交改动，请先提交或切回「工作区变更」审查'
                  : '将 PR 聚合清单发送到当前 AI 会话进行 Code Review'
              }
              onClick={handlePrAiReview}
            >
              ✦ AI PR 自审
            </button>
            <button type="button" className="gw-btn" disabled={busy} onClick={() => void handleResetSoft()}>
              ↩ Reset --soft
            </button>
          </div>
        </div>

        <div className="gw-list">
          <div className="gw-group-head">
            <span>PR 聚合文件 ({pr?.files.length ?? 0})</span>
          </div>
          {prErr !== '' && <div className="gw-empty">{prErr}</div>}
          {prErr === '' && pr !== null && pr.files.length === 0 && (
            <div style={{ padding: '6px 10px', color: 'var(--gw-muted)', fontSize: 11 }}>
              相对 {baseRef} 暂无已提交改动（未提交改动请切回「工作区变更」查看）
            </div>
          )}
          {pr?.files.map((f) => (
            <div
              key={f.path}
              className={`gw-file-item${selPath === f.path ? ' sel' : ''}`}
              onClick={() => setSelPath(f.path)}
            >
              <span className={`gw-badge ${f.status}`}>{f.status}</span>
              <span className="gw-fname mono" title={f.path}>
                {f.path}
              </span>
              <span className="gw-stat mono">
                {f.add !== undefined && <span className="gw-add">+{f.add}</span>}{' '}
                {f.del !== undefined && <span className="gw-del">-{f.del}</span>}
              </span>
            </div>
          ))}

          <div className="gw-group-head" style={{ marginTop: 8 }}>
            <span>安全点 Checkpoints ({checkpoints.length})</span>
            <span className="gw-spacer" />
            <button type="button" className="gw-btn" disabled={busy} onClick={() => void handleCreateCp()}>
              ⚑ 打点
            </button>
          </div>
          {checkpoints.length === 0 && (
            <div style={{ padding: '6px 10px', color: 'var(--gw-muted)', fontSize: 11 }}>
              暂无安全点（点击“打点”可无侵入保存当前工作区快照）
            </div>
          )}
          {checkpoints.map((cp) => (
            <div key={cp.ref} className="gw-file-item" data-testid="gw-checkpoint-row">
              <span className="gw-fname" title={cp.label}>
                <code className="mono">{cp.commit}</code> {cp.label}
              </span>
              <button
                type="button"
                className="gw-btn danger"
                disabled={busy}
                onClick={() => void handleRestoreCp(cp)}
              >
                恢复
              </button>
            </div>
          ))}
        </div>
      </div>

      <DiffPane
        detail={detail}
        loading={loadingDetail}
        busy={busy}
        canAiInteract={adapter.aiBridge.canInteract}
        onStageHunk={() => {}}
        onRevertHunk={() => {}}
        onResolveConflict={() => {}}
        onAskAiResolveConflict={() => {}}
        onSendHunkToAi={(path, hunk, note) => {
          const snippet = hunk.lines.map((l) => `${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}${l.text}`).join('\n')
          adapter.aiBridge.sendContextToAi({
            intent: 'review-fix',
            filePath: path,
            lineRange: hunk.header,
            snippet,
            instruction: note
          })
          onNotice(`已将 ${path} 批注发送到 AI 会话`)
        }}
      />
    </div>
  )
}
