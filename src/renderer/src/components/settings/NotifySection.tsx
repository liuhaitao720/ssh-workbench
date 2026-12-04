import { useEffect, useId, useState } from 'react'
import type { ReactElement } from 'react'
import { useI18n } from '../../i18n'
import { NotifyEventsAnswer } from '../NotifyAdvanced'
import { errMsg } from './SettingsPrimitives'

export interface NotifySectionProps {
  scopeCid: string | undefined
  isLocalScope: boolean
  notifyUrl: string
  setNotifyUrl: (val: string) => void
  notifyEnabled: boolean
  setNotifyEnabled: (val: boolean) => void
  notifyDirty: boolean
  onSaved: () => void
}

export function NotifySection({
  scopeCid,
  isLocalScope,
  notifyUrl,
  setNotifyUrl,
  notifyEnabled,
  setNotifyEnabled,
  notifyDirty,
  onSaved
}: NotifySectionProps): ReactElement {
  const t = useI18n()
  const idPrefix = useId()
  const [notifyMsg, setNotifyMsg] = useState('')
  const [notifyTest, setNotifyTest] = useState<{ ok: boolean; error?: string } | null>(null)

  useEffect(() => {
    setNotifyMsg('')
    setNotifyTest(null)
  }, [scopeCid, isLocalScope])

  const saveNotify = async (): Promise<void> => {
    try {
      await window.cwb.setNotifyWebhook(notifyUrl.trim(), notifyEnabled, scopeCid)
      setNotifyMsg(t('settings.notifySaved'))
      onSaved()
    } catch (err) {
      setNotifyMsg(t('settings.notifySaveFailed', { error: errMsg(err) }))
    }
  }

  const sendTest = async (): Promise<void> => {
    try {
      setNotifyTest(await window.cwb.sendTestNotify(scopeCid))
    } catch (err) {
      setNotifyTest({ ok: false, error: errMsg(err) })
    }
  }

  return (
    <div className="dialog-section">
      <p className="section-title">
        {t('settings.notifyTitle')}
        <span className="scope-suffix">
          {isLocalScope ? t('settings.scopeSuffixLocal') : t('settings.scopeSuffixRemote')}
        </span>
      </p>
      <div className="notify-legacy settings-card">
        <div className="notify-row">
          <label className="form-label" htmlFor={`${idPrefix}-url`}>
            {t('settings.notifyUrlLabel')}
          </label>
          <input
            id={`${idPrefix}-url`}
            className="notify-url"
            type="text"
            placeholder={t('settings.notifyPlaceholder')}
            aria-label="webhook URL"
            value={notifyUrl}
            onChange={(e) => {
              setNotifyUrl(e.target.value)
              setNotifyMsg('')
            }}
          />
          <label className="dialog-check">
            <input
              className="switch-input"
              type="checkbox"
              checked={notifyEnabled}
              onChange={(e) => {
                setNotifyEnabled(e.target.checked)
                setNotifyMsg('')
              }}
            />
            {t('common.enable')}
          </label>
        </div>
        <div className="dialog-actions">
          <button
            type="button"
            className={notifyDirty ? 'btn primary' : 'btn'}
            onClick={() => void saveNotify()}
          >
            {t('common.save')}
          </button>
          <button
            type="button"
            className="btn"
            disabled={notifyUrl.trim() === ''}
            title={notifyUrl.trim() === '' ? t('settings.notifyNeedUrl') : undefined}
            onClick={() => void sendTest()}
          >
            {t('settings.notifyTest')}
          </button>
          {notifyDirty && <span className="hint-inline warn-inline">{t('settings.notifyUnsaved')}</span>}
        </div>
        {notifyMsg !== '' && (
          <p className="muted" role="status">
            {notifyMsg}
          </p>
        )}
        {notifyTest !== null && (
          <p className={notifyTest.ok ? 'muted ok' : 'inline-error'} role="status">
            {notifyTest.ok
              ? t('settings.notifyTestOk')
              : t('settings.notifyTestFailed', {
                  error: notifyTest.error ?? t('settings.notifyUnknownError')
                })}
          </p>
        )}
        <p className="hint-small">{t('settings.notifyHint')}</p>
        <NotifyEventsAnswer cid={scopeCid} />
        <NotifyTrail />
      </div>
    </div>
  )
}

/** v2.0.1 通知推送留痕（设置 Webhook 页诊断区）：最近 8 次尝试 + 本机开关态提醒 */
function NotifyTrail(): ReactElement | null {
  const t = useI18n()
  const [trail, setTrail] = useState<Array<{ at: string; taskId: string; status: string; detail?: string }>>([])
  const [localEnabled, setLocalEnabled] = useState(true)

  useEffect(() => {
    void window.cwb
      .getNotifyTrail()
      .then((r) => {
        setTrail(r.trail)
        setLocalEnabled(r.localEnabled)
      })
      .catch(() => {})
    return window.cwb.onNotifyTrail((e) => setTrail((prev) => [...prev, e].slice(-8)))
  }, [])

  if (trail.length === 0) return null
  return (
    <div className="notify-trail" data-testid="notify-trail">
      <p className="hint-small" style={{ marginBottom: 2 }}>
        {t('settings.notifyTrailTitle')}
        {!localEnabled && <span className="inline-error"> · {t('settings.notifyTrailLocalOff')}</span>}
      </p>
      <ul>
        {trail.map((e) => (
          <li key={e.at + e.taskId} data-status={e.status}>
            {new Date(e.at).toLocaleTimeString()} · {e.status}
            {e.detail !== undefined ? ` · ${e.detail}` : ''} · {e.taskId.slice(0, 8)}
          </li>
        ))}
      </ul>
    </div>
  )
}
