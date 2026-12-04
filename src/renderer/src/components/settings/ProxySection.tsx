import { useId } from 'react'
import type { ReactElement } from 'react'
import type { LocalProxyStatus } from '../../../../shared/types'
import { useI18n } from '../../i18n'
import { RemoteProxyPanel } from '../ConnectionsSettings'

export interface ProxySectionProps {
  isLocalScope: boolean
  scopeCid: string | undefined
  proxyStatus: LocalProxyStatus | null
  proxyAutoStart: boolean
  proxyError: string
  toggleProxy: () => Promise<void>
  toggleProxyAutoStart: (on: boolean) => void
}

export function ProxySection({
  isLocalScope,
  scopeCid,
  proxyStatus,
  proxyAutoStart,
  proxyError,
  toggleProxy,
  toggleProxyAutoStart
}: ProxySectionProps): ReactElement {
  const t = useI18n()
  const idPrefix = useId()

  const proxyRunFor = (): string => {
    if (proxyStatus?.startedAt === undefined) return ''
    const mins = Math.max(0, Math.floor((Date.now() - new Date(proxyStatus.startedAt).getTime()) / 60_000))
    const h = Math.floor(mins / 60)
    const m = mins % 60
    return h > 0 ? t('settings.proxyRunFor', { h, m }) : t('settings.proxyRunForMin', { m })
  }

  if (!isLocalScope) {
    return (
      <div className="dialog-section">
        <p className="section-title">
          {t('settings.sectionProxy')}
          <span className="scope-suffix">{t('settings.scopeSuffixRemote')}</span>
        </p>
        <RemoteProxyPanel cid={scopeCid} />
      </div>
    )
  }

  return (
    <div className="dialog-section">
      <p className="section-title">
        {t('settings.sectionProxy')}
        <span className="scope-suffix">{t('settings.scopeSuffixLocal')}</span>
      </p>
      <div className={proxyStatus?.running === true ? 'proxy-card' : 'proxy-card off'}>
        <span className="proxy-dot" />
        <div className="proxy-info">
          <b>{t('settings.proxyName')}</b>
          <span className="proxy-meta">
            {proxyStatus === null
              ? t('common.detecting')
              : proxyStatus.running
                ? `127.0.0.1:${proxyStatus.port ?? ''} · ${proxyRunFor()}`
                : t('settings.proxyStopped')}
          </span>
          <span className="proxy-meta soft">{t('settings.proxyRouteHint')}</span>
        </div>
        {proxyStatus?.running === true && (
          <span className="proxy-stats">
            {t('settings.proxyRequests', { n: proxyStatus.stats.total })}
            {' · '}
            {t('settings.proxyActive', { n: proxyStatus.stats.active })}
            <br />
            {t('settings.proxySplit', {
              d: proxyStatus.stats.direct,
              v: proxyStatus.stats.viaProxy
            })}
          </span>
        )}
        <button
          type="button"
          className={proxyStatus?.running === true ? 'btn' : 'btn primary'}
          onClick={() => void toggleProxy()}
        >
          {proxyStatus?.running === true ? t('settings.proxyStopBtn') : t('settings.proxyStartBtn')}
        </button>
      </div>
      <div className="settings-card">
        <div className="settings-form">
          <div className="form-row">
            <label className="form-label" htmlFor={`${idPrefix}-autostart`}>
              {t('settings.proxyAutoStartLabel')}
            </label>
            <div className="form-control">
              <label className="switch-row" htmlFor={`${idPrefix}-autostart`}>
                <input
                  id={`${idPrefix}-autostart`}
                  className="switch-input"
                  type="checkbox"
                  aria-label={t('settings.proxyAutoStartLabel')}
                  checked={proxyAutoStart}
                  onChange={(e) => toggleProxyAutoStart(e.target.checked)}
                />
                <span className="hint-inline wrap">{t('settings.proxyAutoStartHint')}</span>
              </label>
            </div>
          </div>
        </div>
      </div>
      {proxyError !== '' && (
        <p className="inline-error" role="alert">
          {proxyError}
        </p>
      )}
    </div>
  )
}
