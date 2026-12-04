import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { AppUpdateInfo, AppUpdateProgressEvent } from '../../../../shared/types'
import { useAppStore } from '../../store'
import { APP_VERSION, BUILD_DATE } from '../../app-info'
import { pushEscape } from '../../hooks/escape-stack'
import { useI18n } from '../../i18n'
import { MarkdownView } from '../MarkdownView'
import { errMsg } from './SettingsPrimitives'
import type { ConfirmPromptState } from './SettingsPrimitives'

export interface AboutSectionProps {
  appUpd: AppUpdateInfo | null
  setAppUpd: (info: AppUpdateInfo | null) => void
  appUpdProgress: AppUpdateProgressEvent | null
  appUpdReady: boolean
  setAppUpdReady: (ready: boolean) => void
  autoUpdate: boolean
  setAutoUpdate: (on: boolean) => void
  requestConfirm: (prompt: ConfirmPromptState) => void
}

export function AboutSection({
  appUpd,
  setAppUpd,
  appUpdProgress,
  appUpdReady,
  setAppUpdReady,
  autoUpdate,
  setAutoUpdate,
  requestConfirm
}: AboutSectionProps): ReactElement {
  const t = useI18n()
  const [appUpdChecking, setAppUpdChecking] = useState(false)
  const [appUpdError, setAppUpdError] = useState('')
  /** v2.4.1 内置使用帮助：只读视图，内容来自随版本打包的 Markdown */
  const [helpOpen, setHelpOpen] = useState(false)
  const [helpText, setHelpText] = useState('')
  const [helpError, setHelpError] = useState('')

  useEffect(() => {
    if (!helpOpen) return
    return pushEscape(() => setHelpOpen(false))
  }, [helpOpen])

  const checkAppUpd = async (): Promise<void> => {
    setAppUpdChecking(true)
    setAppUpdError('')
    try {
      const info = await window.cwb.checkAppUpdate(true)
      setAppUpd(info)
      setAppUpdReady(false)
      useAppStore.getState().setAppUpdateInfo(info)
    } catch (err) {
      setAppUpdError(errMsg(err))
    } finally {
      setAppUpdChecking(false)
    }
  }

  const downloadAppUpd = async (): Promise<void> => {
    setAppUpdError('')
    setAppUpdReady(false)
    const r = await window.cwb.downloadAppUpdate()
    if (!r.ok) setAppUpdError(r.error ?? t('settings.appDownloadFailed'))
  }

  const installAppUpd = (): void => {
    requestConfirm({
      title: t('settings.confirmAppUpgradeTitle'),
      body: t('settings.appInstallConfirm'),
      confirmLabel: t('settings.appInstallNow'),
      danger: true,
      onConfirm: async () => {
        const r = await window.cwb.installAppUpdate()
        if (!r.ok) setAppUpdError(r.error ?? t('settings.appInstallStartFailed'))
      }
    })
  }

  return (
    <div className="dialog-section settings-cards-stack">
      <section className="settings-card">
        <p className="section-title">{t('settings.sectionAbout')}</p>
        <div className="about-head">
          <div className="kv about-app-name">SSH Workbench</div>
          <span className="pill neutral">{t('about.version', { version: APP_VERSION })}</span>
          <button
            type="button"
            className="help-link"
            onClick={() => {
              setHelpOpen(true)
              setHelpText('')
              setHelpError('')
              void window.cwb
                .helpGet()
                .then((r) => {
                  setHelpText(r.text)
                  setHelpError(r.error ?? '')
                })
                .catch((err: unknown) => setHelpError(errMsg(err)))
            }}
          >
            {t('about.helpLink')}
          </button>
        </div>
        {BUILD_DATE !== '' && <div className="kv">{t('about.build', { date: BUILD_DATE })}</div>}
        <div className="kv">
          {t('about.license')}{' '}
          <a href="https://opensource.org/licenses/MIT" target="_blank" rel="noreferrer">
            MIT
          </a>
          {t('about.licenseTail')}
        </div>
        <div className="kv">{t('about.author')}</div>
      </section>

      <section className="settings-card">
        <p className="section-title">{t('settings.appUpdateTitle')}</p>
        <label className="dialog-check">
          <input
            className="switch-input"
            type="checkbox"
            checked={autoUpdate}
            onChange={(e) => {
              setAutoUpdate(e.target.checked)
              void window.cwb.setAppSettings({ autoUpdate: e.target.checked })
            }}
          />
          {t('settings.autoUpdate')}
        </label>
        <p className="hint-small">{t('settings.autoUpdateHint')}</p>
        <div className="dialog-actions">
          <button
            type="button"
            className="btn"
            disabled={appUpdChecking}
            onClick={() => void checkAppUpd()}
          >
            {appUpdChecking ? t('common.detecting') : t('settings.checkUpdate')}
          </button>
          {appUpd?.platformSupported === false && (
            <p className="muted" role="note">
              {t('appUpd.manualUpdateHint')}
            </p>
          )}
          {appUpd !== null && !appUpd.upToDate && !appUpdReady && appUpd.platformSupported !== false && (
            <button
              type="button"
              className="btn primary"
              disabled={
                appUpdProgress?.phase === 'downloading' || appUpdProgress?.phase === 'verifying'
              }
              onClick={() => void downloadAppUpd()}
            >
              {appUpdProgress?.phase === 'downloading'
                ? t('settings.appDownloading', { percent: appUpdProgress.percent })
                : appUpdProgress?.phase === 'verifying'
                  ? t('settings.appVerifying')
                  : t('settings.appDownload')}
            </button>
          )}
          {appUpdReady && (
            <button type="button" className="btn primary" onClick={installAppUpd}>
              {t('settings.appInstallNow')}
            </button>
          )}
        </div>
        {appUpdProgress?.phase === 'waiting-tasks' && (
          <p className="muted" role="status">
            {t('settings.appWaitingTasks', { count: appUpdProgress.count })}
          </p>
        )}
        {appUpdProgress?.phase === 'installing' && (
          <p className="muted" role="status">
            {t('settings.appAutoInstalling')}
          </p>
        )}
        {appUpd !== null && (
          <p className="muted">
            {t('settings.appUpdateLine', {
              current: appUpd.current,
              latest: appUpd.latest,
              state: appUpd.upToDate ? t('settings.cliUpToDate') : t('settings.cliUpdatable')
            })}
            {appUpd.manifestError !== undefined &&
              t('settings.appManifestError', { error: appUpd.manifestError })}
          </p>
        )}
        {appUpdProgress?.phase === 'downloading' && (
          <progress className="upd-progress" max={100} value={appUpdProgress.percent} />
        )}
        {appUpd !== null && appUpd.notes.length > 0 && (
          <div className="upd-notes">
            {appUpd.notes.map((n) => (
              <div key={n.version} className="upd-notes-ver">
                <p className="upd-notes-title">v{n.version}</p>
                <ul>
                  {n.items.map((it, i) => (
                    <li key={i}>{it}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
        {appUpd !== null && appUpd.notesError !== undefined && (
          <p className="muted">{t('settings.notesFailed', { error: appUpd.notesError })}</p>
        )}
        {appUpdError !== '' && (
          <p className="inline-error" role="alert">
            {appUpdError}
          </p>
        )}
        <p className="hint-small">{t('settings.appUpdateHint', { version: APP_VERSION })}</p>
      </section>

      {helpOpen && (
        <div
          className="dialog-overlay help-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setHelpOpen(false)
          }}
        >
          <div className="dialog help-dialog" role="dialog" aria-modal="true" aria-label={t('about.helpTitle')}>
            <p className="dialog-title">{t('about.helpTitle')}</p>
            <div className="help-body">
              {helpError !== '' ? (
                <p className="inline-error">{helpError}</p>
              ) : helpText === '' ? (
                <p className="muted">{t('about.helpLoading')}</p>
              ) : (
                <MarkdownView content={helpText} className="help-markdown" />
              )}
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setHelpOpen(false)}>
                {t('about.helpClose')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
