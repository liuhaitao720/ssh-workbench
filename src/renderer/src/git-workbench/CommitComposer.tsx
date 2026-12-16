/**
 * 提交构造器：支持普通提交 / Amend / 提交并推送 / 「✦ AI 生成 Commit」（直接填入输入框）。
 */
import { useRef, useState } from 'react'

interface CommitComposerProps {
  stagedCount: number
  totalCount: number
  busy: boolean
  onCommit: (message: string, amend: boolean, andPush: boolean) => Promise<boolean>
  onGenerateCommit: () => Promise<{ message: string; fallback: boolean } | null>
}

export function CommitComposer(props: CommitComposerProps) {
  const { stagedCount, totalCount, busy, onCommit, onGenerateCommit } = props
  const [msg, setMsg] = useState('')
  const [amend, setAmend] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [err, setErr] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const submit = async (andPush: boolean): Promise<void> => {
    const trimmed = msg.trim()
    if (trimmed === '') {
      setErr('请输入提交说明')
      return
    }
    if (!amend && stagedCount === 0) {
      setErr('请先暂存至少一个文件或 Hunk')
      return
    }
    setErr('')
    const ok = await onCommit(trimmed, amend, andPush)
    if (ok) {
      setMsg('')
      setAmend(false)
    }
  }

  const handleGenerate = async (): Promise<void> => {
    if (generating || busy) return
    setGenerating(true)
    setErr('')
    try {
      const res = await onGenerateCommit()
      if (res !== null && res.message.trim() !== '') {
        setMsg(res.message)
        window.requestAnimationFrame(() => inputRef.current?.focus())
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setGenerating(false)
    }
  }

  return (
    <div className="gw-composer" data-testid="gw-commit-composer">
      <div className="gw-row">
        <span style={{ fontSize: 11, color: 'var(--gw-muted)' }}>
          已暂存 {stagedCount}/{totalCount}
        </span>
        <span className="gw-spacer" />
        <button
          type="button"
          className="gw-btn ai"
          disabled={busy || generating || totalCount === 0}
          data-testid="gw-ai-commit-btn"
          title="由 AI 根据变更自动生成并填入 Commit Message"
          onClick={() => void handleGenerate()}
        >
          {generating ? '✦ 生成中…' : '✦ AI 生成 Commit'}
        </button>
      </div>
      {err !== '' && (
        <div style={{ color: 'var(--gw-danger)', fontSize: 11 }} role="alert">
          {err}
        </div>
      )}
      <textarea
        ref={inputRef}
        className="gw-textarea"
        data-testid="gw-commit-input"
        placeholder="输入提交信息（Ctrl+Enter 提交），或点击右上角由 AI 直接填入…"
        value={msg}
        onChange={(e) => setMsg(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault()
            void submit(false)
          }
        }}
      />
      <div className="gw-row">
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
          <input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} />
          Amend
        </label>
        <span className="gw-spacer" />
        <button
          type="button"
          className="gw-btn primary"
          data-testid="gw-commit-btn"
          disabled={busy || generating}
          onClick={() => void submit(false)}
        >
          ✓ 提交
        </button>
        <button
          type="button"
          className="gw-btn"
          data-testid="gw-commit-push-btn"
          disabled={busy || generating}
          onClick={() => void submit(true)}
        >
          ⇪ 提交并推送
        </button>
      </div>
    </div>
  )
}
