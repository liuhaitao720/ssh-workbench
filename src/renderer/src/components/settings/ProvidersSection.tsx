import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { ProviderConfig, ProviderRegistryState } from '../../../../shared/types'
import { useAppStore } from '../../store'
import { useI18n } from '../../i18n'
import { pushEscape } from '../../hooks/escape-stack'
import { Icon } from '../icons'
import { PasswordInput, errMsg } from './SettingsPrimitives'
import type { ConfirmPromptState } from './SettingsPrimitives'

/** v1.4.1 provider 表单态（models 单行一模型：每行 {name, oneM}；oneM=声明支持 1M 上下文） */
interface ModelRow {
  name: string
  oneM: boolean
}

interface ProviderFormState {
  id: string
  name: string
  format: 'anthropic' | 'openai'
  baseUrl: string
  apiKey: string
  apiKeyType: 'auth_token' | 'api_key'
  modelRows: ModelRow[]
  defaultModel: string
  proxyUrl: string
  slotSonnet: string
  slotOpus: string
  slotFable: string
  slotHaiku: string
}

export type ProviderIntent =
  | { kind: 'add' }
  | { kind: 'json'; provider: ProviderConfig }
  | null

const emptyProviderForm = (): ProviderFormState => ({
  id: '',
  name: '',
  format: 'anthropic',
  baseUrl: '',
  apiKey: '',
  apiKeyType: 'auth_token',
  modelRows: [],
  defaultModel: '',
  proxyUrl: '',
  slotSonnet: '',
  slotOpus: '',
  slotFable: '',
  slotHaiku: ''
})

function looksLike1M(name: string): boolean {
  return /\[1m\]/i.test(name) || /(^|[^a-z0-9])1m([^a-z0-9]|$)/i.test(name)
}

function providerModelRows(p: Pick<ProviderConfig, 'models' | 'models1M'>): ModelRow[] {
  return p.models.map((n) => ({
    name: n,
    oneM: p.models1M !== undefined ? p.models1M.includes(n) : looksLike1M(n)
  }))
}

function modelSelectOptions(rows: ModelRow[]): ModelRow[] {
  const seen = new Set<string>()
  const out: ModelRow[] = []
  for (const r of rows) {
    const name = r.name.trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    out.push({ name, oneM: r.oneM })
  }
  return out
}

function slotSelectOptions(rows: ModelRow[], current: string): ModelRow[] {
  const opts = modelSelectOptions(rows)
  const cur = current.trim()
  if (cur !== '' && !opts.some((o) => o.name === cur)) opts.push({ name: cur, oneM: false })
  return opts
}

function providerFormToConfig(f: ProviderFormState): ProviderConfig {
  const slots: NonNullable<ProviderConfig['slotModels']> = {}
  if (f.slotSonnet.trim() !== '') slots['sonnet'] = f.slotSonnet.trim()
  if (f.slotOpus.trim() !== '') slots['opus'] = f.slotOpus.trim()
  if (f.slotFable.trim() !== '') slots['fable'] = f.slotFable.trim()
  if (f.slotHaiku.trim() !== '') slots['haiku'] = f.slotHaiku.trim()
  const names = [...new Set(f.modelRows.map((r) => r.name.trim()).filter((s) => s !== ''))]
  const declared1M = [
    ...new Set(f.modelRows.filter((r) => r.oneM && r.name.trim() !== '').map((r) => r.name.trim()))
  ].filter((n) => names.includes(n))
  return {
    id: f.id,
    name: f.name.trim(),
    format: f.format,
    baseUrl: f.baseUrl.trim(),
    apiKey: f.apiKey.trim(),
    apiKeyType: f.apiKeyType,
    models: names,
    ...(names.length > 0 ? { models1M: declared1M } : {}),
    ...(f.defaultModel !== '' ? { defaultModel: f.defaultModel } : {}),
    ...(f.proxyUrl.trim() !== '' ? { proxyUrl: f.proxyUrl.trim() } : {}),
    ...(Object.keys(slots).length > 0 ? { slotModels: slots } : {})
  }
}

function providerConfigToForm(raw: Record<string, unknown>, fallbackId: string): ProviderFormState {
  const str = (k: string): string => (typeof raw[k] === 'string' ? (raw[k] as string) : '')
  const slots = (raw['slotModels'] as Record<string, unknown> | undefined) ?? {}
  const slotStr = (k: string): string => (typeof slots[k] === 'string' ? (slots[k] as string) : '')
  const modelNames = Array.isArray(raw['models'])
    ? (raw['models'] as unknown[]).filter((m): m is string => typeof m === 'string')
    : []
  const declared1M =
    raw['models1M'] !== undefined && Array.isArray(raw['models1M'])
      ? (raw['models1M'] as unknown[]).filter((m): m is string => typeof m === 'string')
      : undefined
  return {
    id: str('id') !== '' ? str('id') : fallbackId,
    name: str('name'),
    format: raw['format'] === 'openai' ? 'openai' : 'anthropic',
    baseUrl: str('baseUrl'),
    apiKey: str('apiKey'),
    apiKeyType: raw['apiKeyType'] === 'api_key' ? 'api_key' : 'auth_token',
    modelRows: modelNames.map((n) => ({
      name: n,
      oneM: declared1M !== undefined ? declared1M.includes(n) : looksLike1M(n)
    })),
    defaultModel: str('defaultModel'),
    proxyUrl: str('proxyUrl'),
    slotSonnet: slotStr('sonnet'),
    slotOpus: slotStr('opus'),
    slotFable: slotStr('fable'),
    slotHaiku: slotStr('haiku')
  }
}

export interface ProvidersSectionProps {
  scopeCid: string | undefined
  providerState: ProviderRegistryState
  reloadProviders: () => Promise<void>
  requestConfirm: (prompt: ConfirmPromptState) => void
  initialIntent?: ProviderIntent
  onIntentConsumed?: () => void
}

export function ProvidersSection({
  scopeCid,
  providerState,
  reloadProviders,
  requestConfirm,
  initialIntent = null,
  onIntentConsumed
}: ProvidersSectionProps): ReactElement {
  const t = useI18n()
  const idPrefix = useId()
  const connectionsList = useAppStore((s) => s.connections)

  const [copyMenuFor, setCopyMenuFor] = useState<string | null>(null)
  const [providerForm, setProviderForm] = useState<ProviderFormState | null>(null)
  const [providerError, setProviderError] = useState('')
  const [providerMsg, setProviderMsg] = useState('')
  const [providerProbing, setProviderProbing] = useState(false)
  const [providerFormMode, setProviderFormMode] = useState<'form' | 'json'>('form')
  const [providerJsonText, setProviderJsonText] = useState('')
  const copyMenuRef = useRef<HTMLSpanElement | null>(null)
  const errorRef = useRef<HTMLParagraphElement | null>(null)

  useEffect(() => {
    setProviderForm(null)
    setProviderFormMode('form')
    setProviderError('')
    setProviderMsg('')
    setCopyMenuFor(null)
  }, [scopeCid])

  const openProviderJson = useCallback((p: ProviderConfig): void => {
    setProviderError('')
    setProviderMsg('')
    setProviderForm({
      id: p.id,
      name: p.name,
      format: p.format,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      apiKeyType: p.apiKeyType ?? 'auth_token',
      modelRows: providerModelRows(p),
      defaultModel: p.defaultModel ?? '',
      proxyUrl: p.proxyUrl ?? '',
      slotSonnet: p.slotModels?.sonnet ?? '',
      slotOpus: p.slotModels?.opus ?? '',
      slotFable: p.slotModels?.fable ?? '',
      slotHaiku: p.slotModels?.haiku ?? ''
    })
    setProviderJsonText(JSON.stringify(p, null, 2))
    setProviderFormMode('json')
  }, [])

  const startAddProvider = useCallback((): void => {
    setProviderError('')
    setProviderMsg('')
    setProviderForm(emptyProviderForm())
    setProviderFormMode('form')
  }, [])

  useEffect(() => {
    if (initialIntent === null) return
    if (initialIntent.kind === 'add') startAddProvider()
    else openProviderJson(initialIntent.provider)
    onIntentConsumed?.()
  }, [initialIntent, onIntentConsumed, openProviderJson, startAddProvider])

  useEffect(() => {
    if (copyMenuFor === null) return
    const pop = pushEscape(() => setCopyMenuFor(null))
    const onMouseDown = (e: MouseEvent): void => {
      if (copyMenuRef.current !== null && !copyMenuRef.current.contains(e.target as Node)) {
        setCopyMenuFor(null)
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    return () => {
      pop()
      window.removeEventListener('mousedown', onMouseDown)
    }
  }, [copyMenuFor])

  const copyTargets = useMemo(() => {
    const cur = scopeCid
    return [
      ...(cur === undefined ? [] : [{ key: 'local', label: t('settings.scopeLocal'), scope: { kind: 'local' as const } }]),
      ...connectionsList
        .filter((c) => c.id !== cur && c.kind !== 'ssh')
        .map((c) => ({ key: c.id, label: c.name, scope: { kind: 'remote' as const, id: c.id } }))
    ]
  }, [connectionsList, scopeCid, t])

  const copyProviderTo = (
    provider: ProviderConfig,
    target: { key: string; label: string; scope: { kind: 'local' } | { kind: 'remote'; id: string } }
  ): void => {
    setCopyMenuFor(null)
    requestConfirm({
      title: t('settings.confirmCopyProviderTitle'),
      body: t('settings.providerCopyConfirm', { provider: provider.name, target: target.label }),
      confirmLabel: t('common.confirm'),
      danger: false,
      onConfirm: async () => {
        try {
          await window.cwb.copyProvider(
            scopeCid === undefined ? { kind: 'local' } : { kind: 'remote', id: scopeCid },
            target.scope,
            provider.id
          )
          setProviderMsg(t('settings.providerCopyOk', { name: target.label }))
        } catch (err) {
          setProviderError(errMsg(err))
        }
      }
    })
  }

  const saveProviderForm = async (): Promise<void> => {
    if (providerForm === null) return
    setProviderError('')
    setProviderMsg('')
    let config: ProviderConfig
    if (providerFormMode === 'json') {
      try {
        const parsed: unknown = JSON.parse(providerJsonText)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error(t('settings.providerJsonParseError', { error: 'object' }))
        }
        config = { ...(providerFormToConfig(providerForm) as ProviderConfig), ...(parsed as ProviderConfig) }
      } catch (err) {
        setProviderError(
          err instanceof SyntaxError
            ? t('settings.providerJsonParseError', { error: err.message })
            : errMsg(err)
        )
        return
      }
    } else {
      config = providerFormToConfig(providerForm)
    }
    try {
      await window.cwb.saveProvider(config, scopeCid)
      setProviderForm(null)
      setProviderFormMode('form')
      setProviderMsg(t('settings.providerSaved'))
      await reloadProviders()
    } catch (err) {
      setProviderError(errMsg(err))
    }
  }

  const switchProviderFormMode = (mode: 'form' | 'json'): void => {
    if (providerForm === null || mode === providerFormMode) return
    setProviderError('')
    if (mode === 'json') {
      setProviderJsonText(JSON.stringify(providerFormToConfig(providerForm), null, 2))
      setProviderFormMode('json')
      return
    }
    try {
      const parsed: unknown = JSON.parse(providerJsonText)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new SyntaxError('object')
      }
      setProviderForm(providerConfigToForm(parsed as Record<string, unknown>, providerForm.id))
      setProviderFormMode('form')
    } catch (err) {
      setProviderError(
        err instanceof SyntaxError
          ? t('settings.providerJsonParseError', { error: err.message })
          : errMsg(err)
      )
    }
  }

  const probeModels = async (): Promise<void> => {
    if (providerForm === null) return
    const baseUrl = providerForm.baseUrl.trim()
    const apiKey = providerForm.apiKey.trim()
    if (baseUrl === '' || apiKey === '') {
      setProviderError(t('settings.providerProbeNeedParams'))
      return
    }
    setProviderProbing(true)
    setProviderError('')
    setProviderMsg('')
    try {
      const r = await window.cwb.probeProviderModelsDraft(
        {
          baseUrl,
          apiKey,
          apiKeyType: providerForm.apiKeyType,
          format: providerForm.format,
          ...(providerForm.proxyUrl.trim() !== '' ? { proxyUrl: providerForm.proxyUrl.trim() } : {})
        },
        scopeCid
      )
      if (!r.ok) {
        setProviderError(t('settings.providerProbeFailed', { error: r.error ?? '' }))
        return
      }
      const fetched = r.models ?? []
      const existing = new Set(
        providerForm.modelRows.map((r) => r.name.trim()).filter((n) => n !== '')
      )
      const appended = fetched
        .map((n) => n.trim())
        .filter((n) => n !== '' && !existing.has(n))
        .map((n) => ({ name: n, oneM: looksLike1M(n) }))
      setProviderForm({ ...providerForm, modelRows: [...providerForm.modelRows, ...appended] })
      setProviderMsg(t('settings.providerProbeOk', { count: fetched.length }))
    } catch (err) {
      setProviderError(t('settings.providerProbeFailed', { error: errMsg(err) }))
    } finally {
      setProviderProbing(false)
    }
  }

  const startEditProvider = (p: ProviderConfig): void => {
    setProviderError('')
    setProviderMsg('')
    setProviderForm({
      id: p.id,
      name: p.name,
      format: p.format,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      apiKeyType: p.apiKeyType ?? 'auth_token',
      modelRows: providerModelRows(p),
      defaultModel: p.defaultModel ?? '',
      proxyUrl: p.proxyUrl ?? '',
      slotSonnet: p.slotModels?.sonnet ?? '',
      slotOpus: p.slotModels?.opus ?? '',
      slotFable: p.slotModels?.fable ?? '',
      slotHaiku: p.slotModels?.haiku ?? ''
    })
    setProviderFormMode('form')
  }

  const makeProviderDefault = async (id: string): Promise<void> => {
    setProviderError('')
    setProviderMsg('')
    try {
      await window.cwb.setDefaultProvider(id, scopeCid)
      setProviderMsg(t('settings.providerSaved'))
      await reloadProviders()
    } catch (err) {
      setProviderError(errMsg(err))
    }
  }

  const removeProviderRow = (p: ProviderConfig): void => {
    requestConfirm({
      title: t('settings.confirmRemoveProviderTitle'),
      body: t('settings.providerRemoveConfirm', { name: p.name }),
      confirmLabel: t('common.remove'),
      danger: true,
      onConfirm: async () => {
        setProviderError('')
        setProviderMsg('')
        try {
          await window.cwb.removeProvider(p.id, scopeCid)
          await reloadProviders()
        } catch (err) {
          setProviderError(errMsg(err))
        }
      }
    })
  }

  return (
    <div className="dialog-section">
      <p className="section-title">{t('settings.providerTitle')}</p>
      <p className="hint-small">{t('settings.providerHint')}</p>

      {providerForm === null ? (
        <>
          {providerState.providers.length === 0 && (
            <p className="muted">{t('settings.providerEmpty')}</p>
          )}
          {providerState.providers.length > 0 && (
            <ul className="provider-list">
              {providerState.providers.map((p) => (
                <li key={p.id} className="provider-row">
                  <span className={`provider-fmt ${p.format}`}>
                    {p.format === 'anthropic'
                      ? t('settings.providerFmtAnthropic')
                      : t('settings.providerFmtOpenai')}
                  </span>
                  <span className="provider-name">
                    {p.name}
                    {p.id === providerState.defaultProviderId && (
                      <span className="provider-default-tag">
                        {t('settings.providerDefaultTag')}
                      </span>
                    )}
                  </span>
                  <span className="provider-url" title={p.baseUrl}>
                    {p.baseUrl}
                  </span>
                  <span className="provider-actions">
                    <span
                      className="provider-copy-menu"
                      ref={copyMenuFor === p.id ? copyMenuRef : undefined}
                    >
                      <button
                        type="button"
                        className="btn small"
                        aria-haspopup="menu"
                        aria-expanded={copyMenuFor === p.id}
                        disabled={copyTargets.length === 0}
                        onClick={() => setCopyMenuFor(copyMenuFor === p.id ? null : p.id)}
                      >
                        {t('settings.providerCopyBtn')}
                      </button>
                      {copyMenuFor === p.id && (
                        <span className="provider-copy-pop" role="menu">
                          <span className="cap">{t('settings.scopeBarLabel')}</span>
                          {copyTargets.map((tg) => (
                            <button
                              key={tg.key}
                              type="button"
                              role="menuitem"
                              onClick={() => copyProviderTo(p, tg)}
                            >
                              {tg.label}
                            </button>
                          ))}
                        </span>
                      )}
                    </span>
                    {p.id !== providerState.defaultProviderId && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => void makeProviderDefault(p.id)}
                      >
                        {t('settings.providerSetDefault')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => startEditProvider(p)}
                    >
                      {t('common.edit')}
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      title={t('settings.providerJsonHint')}
                      onClick={() => openProviderJson(p)}
                    >
                      {t('settings.providerJsonTab')}
                    </button>
                    <button
                      type="button"
                      className="btn small danger"
                      onClick={() => removeProviderRow(p)}
                    >
                      {t('common.remove')}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="dialog-actions">
            <button type="button" className="btn" onClick={startAddProvider}>
              {t('settings.providerAdd')}
            </button>
          </div>
          {providerMsg !== '' && (
            <p className="muted ok" role="status">
              {providerMsg}
            </p>
          )}
          {providerError !== '' && (
            <p className="inline-error" role="alert">
              {providerError}
            </p>
          )}
        </>
      ) : (
        <div className="providers-layout">
          <div className="providers-rail">
            <button
              type="button"
              className={`providers-rail-item add${providerForm.id === '' ? ' on' : ''}`}
              onClick={startAddProvider}
            >
              <Icon name="plus" size={12} /> {t('settings.providerAdd')}
            </button>
            {providerState.providers.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`providers-rail-item${providerForm.id === p.id ? ' on' : ''}`}
                title={p.baseUrl}
                onClick={() => startEditProvider(p)}
              >
                <span className={`provider-fmt ${p.format}`}>
                  {p.format === 'anthropic'
                    ? t('settings.providerFmtAnthropic')
                    : t('settings.providerFmtOpenai')}
                </span>
                <span className="rail-name">{p.name}</span>
                {p.id === providerState.defaultProviderId && (
                  <span className="rail-default" title={t('settings.providerDefaultTag')}>
                    ●
                  </span>
                )}
              </button>
            ))}
          </div>
          <div className="providers-main">
            <div className="provider-form" role="form" aria-label={t('settings.providerTitle')}>
              <div className="provider-form-head">
                <p className="section-title">
                  {providerForm.id === ''
                    ? t('settings.providerAddTitle')
                    : t('settings.providerEditTitle')}
                </p>
                <div className="form-mode-toggle" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={providerFormMode === 'form'}
                    className={providerFormMode === 'form' ? 'on' : ''}
                    onClick={() => switchProviderFormMode('form')}
                  >
                    {t('settings.providerFormTab')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={providerFormMode === 'json'}
                    className={providerFormMode === 'json' ? 'on' : ''}
                    onClick={() => switchProviderFormMode('json')}
                  >
                    {t('settings.providerJsonTab')}
                  </button>
                </div>
              </div>
              {providerFormMode === 'json' && (
                <p className="hint-small">{t('settings.providerJsonHint')}</p>
              )}
              {providerFormMode === 'form' && (
                <div className="settings-form">
                  <div className="form-row">
                    <label className="form-label" htmlFor={`${idPrefix}-name`}>
                      {t('settings.providerName')}
                    </label>
                    <div className="form-control">
                      <input
                        id={`${idPrefix}-name`}
                        className="settings-input grow"
                        type="text"
                        aria-label={t('settings.providerName')}
                        placeholder={t('settings.providerNamePlaceholder')}
                        value={providerForm.name}
                        onChange={(e) => setProviderForm({ ...providerForm, name: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-row">
                    <label className="form-label" htmlFor={`${idPrefix}-fmt`}>
                      {t('settings.providerFormat')}
                    </label>
                    <div className="form-control">
                      <select
                        id={`${idPrefix}-fmt`}
                        className="settings-select val"
                        aria-label={t('settings.providerFormat')}
                        value={providerForm.format}
                        onChange={(e) =>
                          setProviderForm({
                            ...providerForm,
                            format: e.target.value === 'openai' ? 'openai' : 'anthropic'
                          })
                        }
                      >
                        <option value="anthropic">{t('settings.providerFmtAnthropic')}</option>
                        <option value="openai">{t('settings.providerFmtOpenai')}</option>
                      </select>
                    </div>
                  </div>
                  <div className="form-row">
                    <label className="form-label" htmlFor={`${idPrefix}-url`}>
                      {t('settings.providerBaseUrl')}
                    </label>
                    <div className="form-control">
                      <input
                        id={`${idPrefix}-url`}
                        className="settings-input grow mono"
                        type="text"
                        aria-label={t('settings.providerBaseUrl')}
                        placeholder={t('settings.providerBaseUrlPlaceholder')}
                        value={providerForm.baseUrl}
                        onChange={(e) => setProviderForm({ ...providerForm, baseUrl: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-row">
                    <label className="form-label" htmlFor={`${idPrefix}-key`}>
                      {t('settings.providerApiKey')}
                    </label>
                    <div className="form-control">
                      <PasswordInput
                        id={`${idPrefix}-key`}
                        autoComplete="off"
                        aria-label={t('settings.providerApiKey')}
                        value={providerForm.apiKey}
                        onChange={(e) => setProviderForm({ ...providerForm, apiKey: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-row">
                    <label className="form-label" htmlFor={`${idPrefix}-keytype`}>
                      {t('settings.providerApiKeyType')}
                    </label>
                    <div className="form-control">
                      <select
                        id={`${idPrefix}-keytype`}
                        className="settings-select val"
                        aria-label={t('settings.providerApiKeyType')}
                        value={providerForm.apiKeyType}
                        onChange={(e) =>
                          setProviderForm({
                            ...providerForm,
                            apiKeyType: e.target.value === 'api_key' ? 'api_key' : 'auth_token'
                          })
                        }
                      >
                        <option value="auth_token">{t('settings.providerApiKeyTypeToken')}</option>
                        <option value="api_key">{t('settings.providerApiKeyTypeKey')}</option>
                      </select>
                    </div>
                  </div>
                  <div className="form-row">
                    <span className="form-label">{t('settings.providerModels')}</span>
                    <div className="form-control">
                      {providerForm.modelRows.map((row, i) => (
                        <div className="model-row" key={i}>
                          <input
                            className="settings-input grow mono"
                            type="text"
                            aria-label={t('settings.providerModelName')}
                            placeholder={t('settings.providerModelsPlaceholder')}
                            value={row.name}
                            onChange={(e) => {
                              const name = e.target.value
                              const modelRows = providerForm.modelRows.map((r, j) =>
                                j === i ? { ...r, name } : r
                              )
                              const names = modelRows
                                .map((r) => r.name.trim())
                                .filter((x) => x !== '')
                              if (
                                providerForm.defaultModel !== '' &&
                                !names.includes(providerForm.defaultModel)
                              ) {
                                setProviderForm({ ...providerForm, modelRows, defaultModel: '' })
                                return
                              }
                              setProviderForm({ ...providerForm, modelRows })
                            }}
                          />
                          <label className="model-1m" title={t('settings.providerModel1MHint')}>
                            <input
                              type="checkbox"
                              checked={row.oneM}
                              onChange={(e) => {
                                const oneM = e.target.checked
                                setProviderForm({
                                  ...providerForm,
                                  modelRows: providerForm.modelRows.map((r, j) =>
                                    j === i ? { ...r, oneM } : r
                                  )
                                })
                              }}
                            />
                            {t('settings.providerModel1M')}
                          </label>
                          <button
                            type="button"
                            className="btn small"
                            aria-label={t('settings.providerModelRemove')}
                            onClick={() => {
                              const modelRows = providerForm.modelRows.filter((_, j) => j !== i)
                              const names = modelRows
                                .map((r) => r.name.trim())
                                .filter((x) => x !== '')
                              if (
                                providerForm.defaultModel !== '' &&
                                !names.includes(providerForm.defaultModel)
                              ) {
                                setProviderForm({ ...providerForm, modelRows, defaultModel: '' })
                                return
                              }
                              setProviderForm({ ...providerForm, modelRows })
                            }}
                          >
                            <Icon name="x" size={12} />
                          </button>
                        </div>
                      ))}
                      <div className="model-row-actions">
                        <button
                          type="button"
                          className="btn small"
                          onClick={() =>
                            setProviderForm({
                              ...providerForm,
                              modelRows: [...providerForm.modelRows, { name: '', oneM: false }]
                            })
                          }
                        >
                          {t('settings.providerModelAdd')}
                        </button>
                        <button
                          type="button"
                          className="btn small"
                          disabled={
                            providerProbing ||
                            providerForm.baseUrl.trim() === '' ||
                            providerForm.apiKey.trim() === ''
                          }
                          title={
                            providerForm.baseUrl.trim() === '' || providerForm.apiKey.trim() === ''
                              ? t('settings.providerProbeNeedParams')
                              : undefined
                          }
                          onClick={() => void probeModels()}
                        >
                          {providerProbing ? t('common.detecting') : t('settings.providerProbe')}
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="form-row">
                    <label className="form-label" htmlFor={`${idPrefix}-defmodel`}>
                      {t('settings.providerDefaultModel')}
                    </label>
                    <div className="form-control">
                      <select
                        id={`${idPrefix}-defmodel`}
                        className="settings-select val"
                        aria-label={t('settings.providerDefaultModel')}
                        value={providerForm.defaultModel}
                        onChange={(e) =>
                          setProviderForm({ ...providerForm, defaultModel: e.target.value })
                        }
                      >
                        <option value="">{t('settings.providerDefaultModelNone')}</option>
                        {modelSelectOptions(providerForm.modelRows).map((o) => (
                          <option key={o.name} value={o.name}>
                            {o.name}
                            {o.oneM ? t('settings.providerModel1MTag') : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* v1.4 Anthropic 专属组常驻置灰（切换格式零跳动；配置保留不丢） */}
                  <div
                    className={
                      providerForm.format === 'anthropic' ? 'fmt-block' : 'fmt-block disabled'
                    }
                    aria-disabled={providerForm.format !== 'anthropic'}
                  >
                    <p className="form-subtitle">{t('settings.providerSlotTitle')}</p>
                    <div className="settings-form">
                      <div className="form-row">
                        <div className="form-control slots form-row-indent">
                          <div className="slot">
                            <label htmlFor={`${idPrefix}-slot-sonnet`}>Sonnet</label>
                            <select
                              id={`${idPrefix}-slot-sonnet`}
                              aria-label={t('settings.providerSlotSonnet')}
                              value={providerForm.slotSonnet}
                              onChange={(e) =>
                                setProviderForm({ ...providerForm, slotSonnet: e.target.value })
                              }
                            >
                              <option value="">{t('settings.providerSlotNone')}</option>
                              {slotSelectOptions(providerForm.modelRows, providerForm.slotSonnet).map(
                                (o) => (
                                  <option key={o.name} value={o.name}>
                                    {o.name}
                                    {o.oneM ? t('settings.providerModel1MTag') : ''}
                                  </option>
                                )
                              )}
                            </select>
                          </div>
                          <div className="slot">
                            <label htmlFor={`${idPrefix}-slot-opus`}>Opus</label>
                            <select
                              id={`${idPrefix}-slot-opus`}
                              aria-label={t('settings.providerSlotOpus')}
                              value={providerForm.slotOpus}
                              onChange={(e) =>
                                setProviderForm({ ...providerForm, slotOpus: e.target.value })
                              }
                            >
                              <option value="">{t('settings.providerSlotNone')}</option>
                              {slotSelectOptions(providerForm.modelRows, providerForm.slotOpus).map(
                                (o) => (
                                  <option key={o.name} value={o.name}>
                                    {o.name}
                                    {o.oneM ? t('settings.providerModel1MTag') : ''}
                                  </option>
                                )
                              )}
                            </select>
                          </div>
                          <div className="slot">
                            <label htmlFor={`${idPrefix}-slot-fable`}>Fable</label>
                            <select
                              id={`${idPrefix}-slot-fable`}
                              aria-label={t('settings.providerSlotFable')}
                              value={providerForm.slotFable}
                              onChange={(e) =>
                                setProviderForm({ ...providerForm, slotFable: e.target.value })
                              }
                            >
                              <option value="">{t('settings.providerSlotNone')}</option>
                              {slotSelectOptions(providerForm.modelRows, providerForm.slotFable).map(
                                (o) => (
                                  <option key={o.name} value={o.name}>
                                    {o.name}
                                    {o.oneM ? t('settings.providerModel1MTag') : ''}
                                  </option>
                                )
                              )}
                            </select>
                          </div>
                          <div className="slot">
                            <label htmlFor={`${idPrefix}-slot-haiku`}>Haiku</label>
                            <select
                              id={`${idPrefix}-slot-haiku`}
                              aria-label={t('settings.providerSlotHaiku')}
                              value={providerForm.slotHaiku}
                              onChange={(e) =>
                                setProviderForm({ ...providerForm, slotHaiku: e.target.value })
                              }
                            >
                              <option value="">{t('settings.providerSlotNone')}</option>
                              {slotSelectOptions(providerForm.modelRows, providerForm.slotHaiku).map(
                                (o) => (
                                  <option key={o.name} value={o.name}>
                                    {o.name}
                                    {o.oneM ? t('settings.providerModel1MTag') : ''}
                                  </option>
                                )
                              )}
                            </select>
                          </div>
                        </div>
                      </div>
                    </div>
                    <p className="form-subtitle">{t('settings.providerNetTitle')}</p>
                    <div className="settings-form">
                      <div className="form-row">
                        <label className="form-label" htmlFor={`${idPrefix}-proxy`}>
                          {t('settings.providerProxy')}
                        </label>
                        <div className="form-control">
                          <input
                            id={`${idPrefix}-proxy`}
                            className="settings-input grow mono"
                            type="text"
                            aria-label={t('settings.providerProxy')}
                            placeholder={t('settings.providerProxyPlaceholder')}
                            value={providerForm.proxyUrl}
                            onChange={(e) =>
                              setProviderForm({ ...providerForm, proxyUrl: e.target.value })
                            }
                          />
                        </div>
                      </div>
                      <div className="form-row">
                        <div className="form-control form-row-indent">
                          <span className="hint-inline wrap">{t('settings.providerProxyHint')}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                  {providerForm.format === 'openai' && (
                    <p className="hint-small">{t('settings.providerOpenaiNote')}</p>
                  )}
                </div>
              )}

              {providerFormMode === 'json' && (
                <textarea
                  className="provider-json-input"
                  aria-label={t('settings.providerJsonTab')}
                  spellCheck={false}
                  value={providerJsonText}
                  onChange={(e) => {
                    setProviderJsonText(e.target.value)
                    setProviderError('')
                  }}
                />
              )}
              <div className="dialog-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={
                    providerFormMode === 'json'
                      ? providerJsonText.trim() === ''
                      : providerForm.name.trim() === '' || providerForm.baseUrl.trim() === ''
                  }
                  onClick={() => void saveProviderForm()}
                >
                  {t('common.save')}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setProviderForm(null)
                    setProviderFormMode('form')
                    setProviderError('')
                  }}
                >
                  {t('common.cancel')}
                </button>
              </div>
              {providerMsg !== '' && (
                <p className="muted ok" role="status">
                  {providerMsg}
                </p>
              )}
              {providerError !== '' && (
                <p ref={errorRef} className="inline-error" role="alert">
                  {providerError}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
      <p className="hint-small">{t('settings.providerSecretHint')}</p>
    </div>
  )
}
