import { forwardRef, useState } from 'react'
import type { InputHTMLAttributes, ReactElement } from 'react'
import { useI18n } from '../../i18n'
import { ConfirmDialog } from '../ConfirmDialog'
import { Icon } from '../icons'

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export interface ConfirmPromptState {
  title: string
  body: string
  confirmLabel?: string
  danger?: boolean
  onConfirm: () => void | Promise<void>
}

export function SettingsConfirmModal({
  prompt,
  onClose
}: {
  prompt: ConfirmPromptState | null
  onClose: () => void
}): ReactElement | null {
  if (prompt === null) return null
  return (
    <ConfirmDialog
      title={prompt.title}
      body={prompt.body}
      confirmLabel={prompt.confirmLabel}
      danger={prompt.danger ?? true}
      onClose={onClose}
      onConfirm={() => {
        void prompt.onConfirm()
      }}
    />
  )
}

/** 带显示/隐藏切换的密钥输入（保留原生 input 属性与测试查询语义） */
export const PasswordInput = forwardRef<
  HTMLInputElement,
  Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>
>(function PasswordInput({ className, ...props }, ref): ReactElement {
  const t = useI18n()
  const [visible, setVisible] = useState(false)

  return (
    <div className="secret-input-wrap">
      <input
        {...props}
        ref={ref}
        type={visible ? 'text' : 'password'}
        className={className ? `settings-input grow mono ${className}` : 'settings-input grow mono'}
      />
      <button
        type="button"
        className="btn-icon secret-toggle"
        aria-label={visible ? t('settings.hideSecret') : t('settings.showSecret')}
        aria-pressed={visible}
        title={visible ? t('settings.hideSecret') : t('settings.showSecret')}
        onClick={() => setVisible((v) => !v)}
      >
        <Icon name={visible ? 'eye-off' : 'eye'} size={14} />
      </button>
    </div>
  )
})
