/**
 * Diff 阅读与交互面板：
 * - 统一 / 并排（Side-by-Side）视图切换
 * - 行内 Word-Diff 高亮
 * - Hunk 级 Stage / Unstage / Revert + 「✦ 批注发给 AI」
 * - 冲突块可视化解决（采用当前 / 采用传入 / 保留两者 / ✦ 让 AI 语义合并）
 */
import { useState, type ReactElement } from 'react'
import type {
  ConflictBlock,
  ConflictChoice,
  WordSpan,
  WorkbenchDiffDetail,
  WorkbenchDiffHunk,
  WorkbenchDiffLine
} from '../../../shared/git-workbench'

interface DiffPaneProps {
  detail: WorkbenchDiffDetail | null
  loading: boolean
  busy: boolean
  canAiInteract: boolean
  onStageHunk: (path: string, hunk: WorkbenchDiffHunk, unstage: boolean) => void
  onRevertHunk: (path: string, hunk: WorkbenchDiffHunk) => void
  onResolveConflict: (path: string, blockIndex: number, choice: ConflictChoice) => void
  onSendHunkToAi: (path: string, hunk: WorkbenchDiffHunk, note: string) => void
  onAskAiResolveConflict: (path: string, block: ConflictBlock) => void
}

function renderSpans(line: WorkbenchDiffLine): ReactElement {
  if (line.spans === undefined || line.spans.length === 0) {
    return <span>{line.text}</span>
  }
  const cls = line.type === 'add' ? 'gw-w-add' : line.type === 'del' ? 'gw-w-del' : ''
  return (
    <span>
      {line.spans.map((sp: WordSpan, i: number) =>
        sp.changed && cls !== '' ? (
          <span key={i} className={cls}>
            {sp.text}
          </span>
        ) : (
          <span key={i}>{sp.text}</span>
        )
      )}
    </span>
  )
}

function renderSideBySide(lines: WorkbenchDiffLine[]): ReactElement {
  const left: Array<WorkbenchDiffLine | null> = []
  const right: Array<WorkbenchDiffLine | null> = []
  for (const l of lines) {
    if (l.type === 'ctx') {
      left.push(l)
      right.push(l)
    } else if (l.type === 'del') {
      left.push(l)
      right.push(null)
    } else {
      left.push(null)
      right.push(l)
    }
  }
  const renderCol = (arr: Array<WorkbenchDiffLine | null>, isRight: boolean) => (
    <div className="gw-sbs-col mono">
      {arr.map((l, idx) => (
        <div key={idx} className={`gw-sbs-line${l === null ? '' : ` ${l.type}`}`}>
          <span className="gw-lno">{l === null ? '' : isRight ? (l.newNo ?? '') : (l.oldNo ?? '')}</span>
          <span>{l === null ? ' ' : l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
          {l === null ? <span> </span> : renderSpans(l)}
        </div>
      ))}
    </div>
  )
  return (
    <div className="gw-sbs">
      {renderCol(left, false)}
      {renderCol(right, true)}
    </div>
  )
}

export function DiffPane(props: DiffPaneProps) {
  const {
    detail,
    loading,
    busy,
    canAiInteract,
    onStageHunk,
    onRevertHunk,
    onResolveConflict,
    onSendHunkToAi,
    onAskAiResolveConflict
  } = props
  const [sideBySide, setSideBySide] = useState(false)
  const [commentIdx, setCommentIdx] = useState<number | null>(null)
  const [commentText, setCommentText] = useState('')

  if (loading) return <div className="gw-empty">正在加载 Diff…</div>
  if (detail === null) return <div className="gw-empty">在左侧选择文件以审查 Diff</div>

  const scopeLabel =
    detail.scope === 'staged'
      ? '已暂存 (--cached)'
      : detail.scope === 'untracked'
        ? '新建文件全文预览'
        : detail.scope === 'branch'
          ? 'PR 分支聚合对比'
          : '工作区未暂存'

  const canHunkStage = detail.scope === 'staged' || detail.scope === 'unstaged'
  const canHunkRevert = detail.scope === 'unstaged' && detail.status !== 'C'

  return (
    <div className="gw-diff-pane" data-testid="gw-diff-pane">
      <div className="gw-diff-head">
        <span className={`gw-badge ${detail.status}`}>{detail.status === 'U' ? '?' : detail.status}</span>
        <b className="mono" style={{ fontSize: 12 }}>
          {detail.path}
        </b>
        <span style={{ fontSize: 11, color: 'var(--gw-muted)' }}>· {scopeLabel}</span>
        {detail.truncated && (
          <span style={{ fontSize: 11, color: 'var(--gw-warn)' }}>（内容超长已截断）</span>
        )}
        <span className="gw-spacer" />
        <button
          type="button"
          className={`gw-btn${sideBySide ? ' active' : ''}`}
          data-testid="gw-toggle-sbs"
          onClick={() => setSideBySide((v) => !v)}
        >
          {sideBySide ? '☰ 统一视图' : '◫ 并排视图'}
        </button>
      </div>

      <div className="gw-diff-scroll">
        {detail.conflicts !== undefined && detail.conflicts.length > 0 && (
          <>
            {detail.conflicts.map((blk) => (
              <div key={blk.index} className="gw-hunk" data-testid="gw-conflict-block">
                <div className="gw-hunk-bar">
                  <b style={{ color: 'var(--gw-danger)' }}>
                    冲突块 #{blk.index + 1}（L{blk.startLine}–L{blk.endLine}）
                  </b>
                  <span className="gw-spacer" />
                  <button
                    type="button"
                    className="gw-btn"
                    disabled={busy}
                    onClick={() => onResolveConflict(detail.path, blk.index, 'ours')}
                  >
                    采用当前 ({blk.oursLabel})
                  </button>
                  <button
                    type="button"
                    className="gw-btn"
                    disabled={busy}
                    onClick={() => onResolveConflict(detail.path, blk.index, 'theirs')}
                  >
                    采用传入 ({blk.theirsLabel})
                  </button>
                  <button
                    type="button"
                    className="gw-btn"
                    disabled={busy}
                    onClick={() => onResolveConflict(detail.path, blk.index, 'both')}
                  >
                    保留两者
                  </button>
                  <button
                    type="button"
                    className="gw-btn ai"
                    disabled={busy || !canAiInteract}
                    onClick={() => onAskAiResolveConflict(detail.path, blk)}
                  >
                    ✦ 让 AI 语义合并
                  </button>
                </div>
                <div className="mono">
                  {blk.oursLines.map((ln, i) => (
                    <div key={`o-${i}`} className="gw-line del">
                      <span className="gw-lno">A</span>
                      <span className="gw-lno" />
                      <span>&lt;</span>
                      <span>{ln}</span>
                    </div>
                  ))}
                  {blk.theirsLines.map((ln, i) => (
                    <div key={`t-${i}`} className="gw-line add">
                      <span className="gw-lno" />
                      <span className="gw-lno">B</span>
                      <span>&gt;</span>
                      <span>{ln}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </>
        )}

        {detail.binary ? (
          <div className="gw-empty">二进制文件，暂不支持文本 Diff 预览</div>
        ) : detail.hunks.length === 0 ? (
          <div className="gw-empty">该视图下无文本变更</div>
        ) : (
          detail.hunks.map((h, idx) => (
            <div key={idx} className="gw-hunk" data-testid="gw-hunk">
              <div className="gw-hunk-bar mono">
                <span>{h.header}</span>
                <span className="gw-spacer" />
                {canAiInteract && (
                  <button
                    type="button"
                    className="gw-btn ai"
                    data-testid="gw-hunk-ai-btn"
                    onClick={() => {
                      setCommentIdx((cur) => (cur === idx ? null : idx))
                      setCommentText('')
                    }}
                  >
                    ✦ 批注发给 AI
                  </button>
                )}
                {canHunkStage && (
                  <button
                    type="button"
                    className="gw-btn"
                    disabled={busy}
                    data-testid="gw-hunk-stage-btn"
                    onClick={() => onStageHunk(detail.path, h, detail.scope === 'staged')}
                  >
                    {detail.scope === 'staged' ? '− Unstage Hunk' : '+ Stage Hunk'}
                  </button>
                )}
                {canHunkRevert && (
                  <button
                    type="button"
                    className="gw-btn danger"
                    disabled={busy}
                    data-testid="gw-hunk-revert-btn"
                    onClick={() => onRevertHunk(detail.path, h)}
                  >
                    ↩ Revert Hunk
                  </button>
                )}
              </div>

              {sideBySide ? (
                renderSideBySide(h.lines)
              ) : (
                <div className="mono">
                  {h.lines.map((l, li) => (
                    <div key={li} className={`gw-line ${l.type}`}>
                      <span className="gw-lno">{l.oldNo ?? ''}</span>
                      <span className="gw-lno">{l.newNo ?? ''}</span>
                      <span>{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
                      {renderSpans(l)}
                    </div>
                  ))}
                </div>
              )}

              {commentIdx === idx && (
                <div className="gw-comment-box" data-testid="gw-inline-comment">
                  <input
                    className="gw-input"
                    autoFocus
                    placeholder="输入修改要求（回车直接发送到当前 AI 会话）…"
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        onSendHunkToAi(detail.path, h, commentText.trim() || '请检查并优化这段改动')
                        setCommentIdx(null)
                      }
                    }}
                  />
                  <div className="gw-row">
                    <span className="gw-spacer" />
                    <button type="button" className="gw-btn" onClick={() => setCommentIdx(null)}>
                      取消
                    </button>
                    <button
                      type="button"
                      className="gw-btn ai"
                      onClick={() => {
                        onSendHunkToAi(detail.path, h, commentText.trim() || '请检查并优化这段改动')
                        setCommentIdx(null)
                      }}
                    >
                      发送到 AI
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
