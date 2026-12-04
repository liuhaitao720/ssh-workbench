import { useState } from 'react'
import type { ReactElement } from 'react'
import type { AppChangelogEntry } from '../../../../shared/types'
import { useAppStore } from '../../store'
import { useI18n } from '../../i18n'
import { CliOutputView } from '../CliOutputView'
import { errMsg } from './SettingsPrimitives'
import type { ConfirmPromptState } from './SettingsPrimitives'

const IS_LINUX_UI = (window as unknown as { cwb?: { platform?: string } }).cwb?.platform === 'linux'
const NATIVE_INSTALL_CMD = IS_LINUX_UI
  ? 'curl -fsSL https://claude.ai/install.sh | bash'
  : 'powershell.exe -NoProfile -Command "irm https://claude.ai/install.ps1 | iex"'
const NPM_INSTALL_CMD = 'npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code'
const CLAUDE_DOCS_URL = 'https://claude.ai/docs/setup'

export interface CliSectionProps {
  scopeCid: string | undefined
  cliInfo: { version: string; path: string } | null
  cliError: string
  commandId: string | null
  setCommandId: (id: string | null) => void
  refreshCliInfo: () => Promise<void>
  requestConfirm: (prompt: ConfirmPromptState) => void
}

export function CliSection({
  scopeCid,
  cliInfo,
  cliError,
  commandId,
  setCommandId,
  refreshCliInfo,
  requestConfirm
}: CliSectionProps): ReactElement {
  const t = useI18n()
  const connections = useAppStore((s) => s.connections)

  const [updateInfo, setUpdateInfo] = useState<{
    current: string
    latest: string
    upToDate: boolean
    degraded?: boolean
  } | null>(null)
  const [cliNotes, setCliNotes] = useState<{ notes: AppChangelogEntry[]; error?: string } | null>(null)
  const [updateError, setUpdateError] = useState('')
  const [checking, setChecking] = useState(false)
  const [installMethod, setInstallMethod] = useState<'native' | 'npm'>('native')
  const [installError, setInstallError] = useState('')
  const [starting, setStarting] = useState(false)

  const installed = cliInfo !== null && cliInfo.version !== ''
  const npmInstallDisabled = false

  const checkUpdate = async (): Promise<void> => {
    setChecking(true)
    setUpdateError('')
    setCliNotes(null)
    try {
      const info = await window.cwb.checkClaudeUpdate(scopeCid)
      setUpdateInfo(info)
      if (info.current !== '' && info.latest !== '' && info.degraded !== true) {
        try {
          setCliNotes(await window.cwb.getClaudeChangelog(info.current, info.latest))
        } catch (err) {
          setCliNotes({ notes: [], error: errMsg(err) })
        }
      }
    } catch (err) {
      setUpdateError(errMsg(err))
    } finally {
      setChecking(false)
    }
  }

  const runUpdate = async (): Promise<void> => {
    setUpdateError('')
    setStarting(true)
    try {
      const r = await window.cwb.runCliCommand('claude update', scopeCid)
      setCommandId(r.commandId)
    } catch (err) {
      setUpdateError(errMsg(err))
    } finally {
      setStarting(false)
    }
  }

  const runInstall = (): void => {
    const cmd = installMethod === 'native' ? NATIVE_INSTALL_CMD : NPM_INSTALL_CMD
    requestConfirm({
      title: t('settings.confirmInstallCliTitle'),
      body: t('settings.installConfirm', { cmd }),
      confirmLabel: t('settings.install'),
      danger: false,
      onConfirm: async () => {
        setInstallError('')
        setStarting(true)
        try {
          const r = await window.cwb.installClaudeCli(installMethod, scopeCid)
          setCommandId(r.commandId)
        } catch (err) {
          setInstallError(errMsg(err))
        } finally {
          setStarting(false)
        }
      }
    })
  }

  return (
    <div className="dialog-section">
      <p className="section-title">{t('settings.sectionCli')}</p>
      <p className="hint-small">{t('s6.cliRemoteNote')}</p>
      {cliInfo === null && cliError === '' && <p className="muted">{t('common.detecting')}</p>}
      {cliError !== '' && (
        <p className="inline-error" role="alert">
          {cliError}
        </p>
      )}
      {installed && (
        <div className="settings-card">
          <div className="kv">{t('settings.cliVersion', { version: cliInfo.version })}</div>
          {cliInfo.path.startsWith('ssh:') && (
            <div className="kv path" data-testid="cli-remote-source">
              {t('s6.cliRemoteSource', {
                name: connections.find((c) => cliInfo.path === `ssh:${c.id}`)?.name ?? ''
              })}
            </div>
          )}
          {!cliInfo.path.startsWith('ssh:') && (
            <div className="kv path" title={cliInfo.path}>
              {t('settings.cliPath', { path: cliInfo.path })}
            </div>
          )}
        </div>
      )}
      {cliInfo !== null && !installed && (
        <div className="settings-card">
          <div className="kv warn">{t('settings.cliNotInstalled')}</div>
          <div className="install-methods" role="radiogroup" aria-label={t('settings.installMethodsAria')}>
            <label>
              <input
                type="radio"
                name="install-method"
                checked={installMethod === 'native'}
                onChange={() => setInstallMethod('native')}
              />
              {t('settings.installNative')}
            </label>
            <label title={npmInstallDisabled ? t('settings.installNpmNoNode') : undefined}>
              <input
                type="radio"
                name="install-method"
                checked={installMethod === 'npm'}
                disabled={npmInstallDisabled}
                onChange={() => setInstallMethod('npm')}
              />
              {t('settings.installNpm')}
            </label>
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn primary" onClick={runInstall}>
              {t('settings.install')}
            </button>
            <a className="btn" href={CLAUDE_DOCS_URL} target="_blank" rel="noreferrer">
              {t('settings.installDocs')}
            </a>
          </div>
          {installError !== '' && (
            <p className="inline-error" role="alert">
              {installError}
            </p>
          )}
        </div>
      )}
      {installed && (
        <>
          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              disabled={checking}
              onClick={() => void checkUpdate()}
            >
              {checking ? t('common.detecting') : t('settings.checkUpdate')}
            </button>
            {updateInfo !== null && !updateInfo.upToDate && (
              <button
                type="button"
                className="btn primary"
                disabled={commandId !== null || starting}
                onClick={() => void runUpdate()}
              >
                {starting
                  ? t('settings.starting')
                  : commandId !== null
                    ? t('settings.updating')
                    : t('settings.update')}
              </button>
            )}
          </div>
          {updateInfo !== null &&
            (updateInfo.degraded === true ? (
              <p className="muted">{t('settings.cliDegraded')}</p>
            ) : (
              <p className="muted">
                {t('settings.cliVersionLine', {
                  current: updateInfo.current,
                  latest: updateInfo.latest,
                  state: updateInfo.upToDate ? t('settings.cliUpToDate') : t('settings.cliUpdatable')
                })}
              </p>
            ))}
          {updateError !== '' && (
            <p className="inline-error" role="alert">
              {updateError}
            </p>
          )}
          {cliNotes !== null && cliNotes.notes.length > 0 && (
            <div className="upd-notes">
              {cliNotes.notes.map((n) => (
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
          {cliNotes !== null && cliNotes.notes.length === 0 && cliNotes.error === undefined && (
            <p className="muted">{t('settings.notesNone')}</p>
          )}
          {cliNotes?.error !== undefined && (
            <p className="muted">{t('settings.notesFailed', { error: cliNotes.error })}</p>
          )}
        </>
      )}
      <CliOutputView
        commandId={commandId}
        onExit={() => {
          void refreshCliInfo()
        }}
      />
    </div>
  )
}
