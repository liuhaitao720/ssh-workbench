/**
 * v2.6 设置中心「预置 Agent」节（设计 design/multi-agent-orchestration-v1.html v4 修订版）：
 * - 子页签A「预置 Agent 档案」：左列卡片 rail + 右侧编辑器
 *   · 基本信息：名称 / CLI 引擎 / 权限模式 / 默认模型 / 上下文窗口 / 设为默认
 *   · Claude provider 卡：cc-switch 模式=只读展示 ~/.claude/settings.json 生效状态
 *     （脱敏，不回传密钥明文）；自定义网关=模板下拉 + 表单/JSON 双向 + 协议联动显隐
 *   · CodeBuddy / AGY：平台 Auth 卡（登录态在 CLI 侧，此处只展示+跳转）
 *   · 模型表：启用 / 设默认 / 1M 长窗 / BENCH 能力参考（静态）/ 删除 / 手动加 / 自动探测
 * - 子页签B「CLI 环境、账号与全局治理」：内嵌既有 AgentSettings（TokenGovernor /
 *   上下文窗口 / 三 CLI 账号管理原样保留——增量迁移，既有测试不破）
 * 凭据红线：gateway.apiKey 仅存本机/VM presets.json，密码框展示，不入仓库不上传。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  ClaudeCcSwitchView,
  PermissionMode,
  PresetAgentConfig,
  ProviderConfig,
  ProviderRegistryState
} from '../../../../shared/types'
import type { SettingsSectionId } from '../../store'
import { useAppStore } from '../../store'
import { useI18n } from '../../i18n'
import type { MessageKey } from '../../i18n'
import { AgentSettings } from '../AgentSettings'
import { Icon } from '../icons'
import { PasswordInput, errMsg } from './SettingsPrimitives'
import type { ConfirmPromptState } from './SettingsPrimitives'

/** BENCH 能力评分：静态参考数据（公开基准估算，UI 展示用，非持久化——对齐设计稿） */
const BENCH: Record<
  string,
  { win: string; cost: string; arch: number; long: number; code: number; rev: number }
> = {
  'claude-opus-4-6': { win: '1M', cost: '3.0x', arch: 97, long: 94, code: 95, rev: 96 },
  'claude-sonnet-4-6': { win: '200K', cost: '1.0x', arch: 89, long: 87, code: 92, rev: 91 },
  'claude-haiku-4-5': { win: '200K', cost: '0.3x', arch: 74, long: 76, code: 84, rev: 80 },
  'glm-5.0': { win: '256K', cost: '0.25x', arch: 83, long: 84, code: 88, rev: 84 },
  'glm-4.5-air': { win: '128K', cost: '0.1x', arch: 70, long: 72, code: 78, rev: 74 },
  'deepseek-v3.2': { win: '128K', cost: '0.2x', arch: 81, long: 79, code: 87, rev: 82 },
  'gemini-3-pro': { win: '1M', cost: '1.2x', arch: 92, long: 98, code: 90, rev: 92 }
}

/** 网关模板（设计稿「从已有网关配置填入」）：静态已知端点，落表单后仍可手改 */
const GW_TEMPLATES: ReadonlyArray<{ label: string; format: 'anthropic' | 'openai'; baseUrl: string }> = [
  { label: 'Anthropic 官方', format: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  { label: 'GLM (智谱)', format: 'anthropic', baseUrl: 'https://open.bigmodel.cn/api/anthropic' },
  { label: 'DeepSeek', format: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic' },
  { label: 'Kimi (Moonshot)', format: 'anthropic', baseUrl: 'https://api.moonshot.cn/anthropic' },
  { label: 'OpenAI 兼容网关', format: 'openai', baseUrl: '' }
]

/** 各 CLI 的权限模式档位（claude 四档；codebuddy/agy 两档——spawn 侧同口径） */
const PERMS: Record<PresetAgentConfig['cli'], ReadonlyArray<{ v: PermissionMode; k: MessageKey }>> = {
  claude: [
    { v: 'default', k: 'perm.default' },
    { v: 'auto', k: 'perm.auto' },
    { v: 'plan', k: 'perm.plan' },
    { v: 'bypass', k: 'perm.bypass' }
  ],
  codebuddy: [
    { v: 'default', k: 'perm.default' },
    { v: 'bypass', k: 'perm.bypassShort' }
  ],
  agy: [
    { v: 'default', k: 'perm.default' },
    { v: 'bypass', k: 'perm.bypass' }
  ]
}

const WIN_PRESETS: ReadonlyArray<{ label: string; v: number }> = [
  { label: '200K', v: 200_000 },
  { label: '500K', v: 500_000 },
  { label: '1M', v: 1_000_000 },
  { label: '2M', v: 2_000_000 }
]

/** 新档位草稿模板（id 空 = 保存时分配 uuid；claude 默认落自定义网关模式） */
const blankPreset = (): PresetAgentConfig => ({
  id: '',
  name: '',
  cli: 'claude',
  permissionMode: 'default',
  contextWindowTokens: 200_000,
  providerSource: 'custom',
  gateway: { format: 'anthropic', baseUrl: '', apiKey: '' },
  models: []
})

/** 「＋ 新增预置」的临时选中 id（保存取得真实 id 后归位） */
const NEW_ID = '__new__'

export function PresetAgentsSection({
  isLocalScope,
  connectionId,
  onOpenSection,
  providerState,
  onProviderEdit,
  onProviderAdd,
  onDetectModels,
  requestConfirm
}: {
  isLocalScope: boolean
  connectionId?: string
  onOpenSection: (id: SettingsSectionId) => void
  providerState?: ProviderRegistryState
  onProviderEdit?: (p: ProviderConfig) => void
  onProviderAdd?: () => void
  onDetectModels?: () => void
  requestConfirm: (p: ConfirmPromptState) => void
}): React.JSX.Element {
  const t = useI18n()
  const connections = useAppStore((s) => s.connections)
  const devConns = useMemo(() => connections.filter((c) => c.kind !== 'ssh'), [connections])
  const scopeName =
    connectionId !== undefined ? (connections.find((c) => c.id === connectionId)?.name ?? '') : ''
  const cid = !isLocalScope ? connectionId : undefined

  const [tab, setTab] = useState<'profiles' | 'env'>('profiles')
  const [presets, setPresets] = useState<PresetAgentConfig[]>([])
  const [curId, setCurId] = useState<string>('')
  const [draft, setDraft] = useState<PresetAgentConfig>(blankPreset)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [ccView, setCcView] = useState<ClaudeCcSwitchView | null>(null)
  const [gwView, setGwView] = useState<'form' | 'json'>('form')
  const [gwJson, setGwJson] = useState('')
  const [probing, setProbing] = useState(false)
  const [addingModel, setAddingModel] = useState(false)
  const [newModel, setNewModel] = useState('')
  const [copyOpen, setCopyOpen] = useState(false)

  const isNew = curId === NEW_ID
  const cur = useMemo(
    () => (isNew ? undefined : presets.find((p) => p.id === curId)),
    [presets, curId, isNew]
  )

  const reload = useCallback(async (): Promise<void> => {
    try {
      const state = await window.cwb.listPresets(cid)
      setPresets(state.presets)
    } catch {
      setPresets([])
    } finally {
      setLoading(false)
    }
  }, [cid])

  useEffect(() => {
    void reload()
  }, [reload])

  // 选中归一：列表变化后当前 id 不存在（且不在新增态）→ 落默认预置 → 首个，并重置草稿
  useEffect(() => {
    if (isNew) return
    if (presets.length === 0) {
      if (curId !== '') setCurId('')
      setDraft(blankPreset())
      return
    }
    const target =
      presets.find((p) => p.id === curId) ?? presets.find((p) => p.isDefault === true) ?? presets[0]
    if (target !== undefined && target.id !== curId) {
      setCurId(target.id)
      setDraft(target)
    }
  }, [presets, curId, isNew])

  // cc-switch 只读视图：编辑 claude+cc-switch 档案时读取（脱敏，不回密钥明文）
  useEffect(() => {
    if (draft.cli !== 'claude' || draft.providerSource !== 'cc-switch') {
      setCcView(null)
      return
    }
    let alive = true
    window.cwb
      .readCcSwitchSettings(cid)
      .then((v) => {
        if (alive) setCcView(v)
      })
      .catch(() => {
        if (alive) setCcView({ ok: false })
      })
    return () => {
      alive = false
    }
  }, [draft.cli, draft.providerSource, cid])

  const rereadCc = (): void => {
    window.cwb
      .readCcSwitchSettings(cid)
      .then((v) => setCcView(v))
      .catch(() => setCcView({ ok: false }))
  }

  const openPreset = (id: string): void => {
    const p = presets.find((x) => x.id === id)
    if (p === undefined) return
    setCurId(id)
    setDraft(p)
    setMsg('')
    setErr('')
    setGwView('form')
    setCopyOpen(false)
    setAddingModel(false)
    setNewModel('')
  }

  const addNew = (): void => {
    setCurId(NEW_ID)
    setDraft(blankPreset())
    setMsg('')
    setErr('')
    setGwView('form')
    setCopyOpen(false)
    setAddingModel(false)
    setNewModel('')
  }

  const patch = (p: Partial<PresetAgentConfig>): void => {
    setDraft((d) => ({ ...d, ...p }))
  }

  const patchGw = (g: Partial<NonNullable<PresetAgentConfig['gateway']>>): void => {
    setDraft((d) => ({
      ...d,
      gateway: { format: 'anthropic', baseUrl: '', apiKey: '', ...d.gateway, ...g }
    }))
  }

  const switchCli = (cli: PresetAgentConfig['cli']): void => {
    setDraft((d) => ({
      ...d,
      cli,
      // 权限档位随引擎收紧（新引擎无对应档时落 default）
      permissionMode: PERMS[cli].some((x) => x.v === d.permissionMode) ? d.permissionMode : 'default'
    }))
  }

  // ── 网关表单 ↔ JSON 双向（设计稿 gwFormView/gwJsonView 段选；切换时同步） ──
  const toJsonView = (): void => {
    setGwJson(JSON.stringify(draft.gateway ?? {}, null, 2))
    setGwView('json')
  }
  const fromJsonView = (): void => {
    if (gwView !== 'json') {
      setGwView('form')
      return
    }
    try {
      const parsed = JSON.parse(gwJson) as Record<string, unknown>
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new SyntaxError('object')
      }
      const format = parsed['format'] === 'openai' ? ('openai' as const) : ('anthropic' as const)
      const baseUrl = typeof parsed['baseUrl'] === 'string' ? parsed['baseUrl'] : ''
      const apiKey = typeof parsed['apiKey'] === 'string' ? parsed['apiKey'] : ''
      const apiKeyType = parsed['apiKeyType'] === 'api_key' ? ('api_key' as const) : undefined
      const proxyUrl = typeof parsed['proxyUrl'] === 'string' ? parsed['proxyUrl'] : ''
      const slotsRaw = parsed['slotModels']
      const slotModels =
        slotsRaw !== undefined && typeof slotsRaw === 'object' && slotsRaw !== null
          ? (slotsRaw as NonNullable<PresetAgentConfig['gateway']>['slotModels'])
          : undefined
      patchGw({
        format,
        baseUrl,
        apiKey,
        ...(apiKeyType !== undefined ? { apiKeyType } : {}),
        ...(proxyUrl !== '' ? { proxyUrl } : {}),
        ...(slotModels !== undefined ? { slotModels } : {})
      })
      setGwView('form')
    } catch (e) {
      setErr(
        e instanceof SyntaxError
          ? t('settings.providerJsonParseError', { error: e.message })
          : errMsg(e)
      )
    }
  }

  // ── 模型表操作（models=全量已知；disabledModels 反向表达「启用」勾选） ──
  const enabledModels = useMemo(
    () => draft.models.filter((m) => !(draft.disabledModels ?? []).includes(m)),
    [draft.models, draft.disabledModels]
  )
  const toggleModel = (m: string): void => {
    const dis = draft.disabledModels ?? []
    const enabling = dis.includes(m)
    const next = enabling ? dis.filter((x) => x !== m) : [...dis, m]
    patch({
      disabledModels: next.length > 0 ? next : undefined,
      // 停用默认模型时清默认（否则新建任务会带出停用模型）
      ...(draft.defaultModel === m && !enabling ? { defaultModel: undefined } : {})
    })
  }
  const toggle1M = (m: string): void => {
    const cur1m = draft.models1M ?? []
    patch({ models1M: cur1m.includes(m) ? cur1m.filter((x) => x !== m) : [...cur1m, m] })
  }
  const removeModel = (m: string): void => {
    patch({
      models: draft.models.filter((x) => x !== m),
      models1M: (draft.models1M ?? []).filter((x) => x !== m),
      disabledModels: (draft.disabledModels ?? []).filter((x) => x !== m),
      ...(draft.defaultModel === m ? { defaultModel: undefined } : {})
    })
  }
  const addManualModel = (): void => {
    const m = newModel.trim()
    if (m === '' || draft.models.includes(m)) {
      setAddingModel(false)
      setNewModel('')
      return
    }
    patch({ models: [...draft.models, m] })
    setAddingModel(false)
    setNewModel('')
  }

  const probeModels = async (): Promise<void> => {
    const gw = draft.gateway
    if (gw === undefined || gw.baseUrl.trim() === '' || gw.apiKey.trim() === '') {
      setErr(t('preset.needGateway'))
      return
    }
    setProbing(true)
    setErr('')
    setMsg('')
    try {
      const r = await window.cwb.probeProviderModelsDraft(
        {
          baseUrl: gw.baseUrl.trim(),
          apiKey: gw.apiKey.trim(),
          apiKeyType: gw.apiKeyType ?? 'auth_token',
          format: gw.format,
          ...(gw.proxyUrl !== undefined && gw.proxyUrl.trim() !== ''
            ? { proxyUrl: gw.proxyUrl.trim() }
            : {})
        },
        cid
      )
      if (!r.ok) {
        setErr(t('preset.probeFailed', { error: r.error ?? '' }))
        return
      }
      const fetched = (r.models ?? []).map((n) => n.trim()).filter((n) => n !== '')
      const merged = [...new Set([...draft.models, ...fetched])]
      // 新探测到的模型默认启用（不进停用表）；已停用的保持停用
      const dis = (draft.disabledModels ?? []).filter((m) => merged.includes(m))
      patch({
        models: merged,
        ...(dis.length > 0 ? { disabledModels: dis } : { disabledModels: undefined })
      })
      setMsg(t('preset.probeDone', { n: fetched.length }))
    } catch (e) {
      setErr(t('preset.probeFailed', { error: errMsg(e) }))
    } finally {
      setProbing(false)
    }
  }

  // ── 保存（校验 → IPC → 刷新列表并选中保存后的记录） ──
  const save = async (): Promise<void> => {
    setErr('')
    setMsg('')
    if (draft.name.trim() === '') {
      setErr(t('preset.errNameRequired'))
      return
    }
    const win = Math.round(draft.contextWindowTokens)
    if (!Number.isFinite(win) || win < 10_000 || win > 2_000_000) {
      setErr(t('preset.winInvalid'))
      return
    }
    if (
      draft.cli === 'claude' &&
      draft.providerSource === 'custom' &&
      (draft.gateway?.baseUrl ?? '').trim() === ''
    ) {
      setErr(t('preset.needGateway'))
      return
    }
    try {
      const saved = await window.cwb.savePreset(
        { ...draft, name: draft.name.trim(), contextWindowTokens: win },
        cid
      )
      await reload()
      setCurId(saved.id)
      setDraft(saved)
      setMsg(t('preset.saved'))
    } catch (e) {
      setErr(errMsg(e))
    }
  }

  const duplicate = (): void => {
    setDraft((d) => ({
      ...d,
      id: '',
      name: d.name.trim() === '' ? '' : `${d.name} (copy)`,
      isDefault: undefined
    }))
    setCurId(NEW_ID)
    setMsg('')
    setErr('')
    setAddingModel(false)
    setNewModel('')
  }

  const remove = (): void => {
    if (cur === undefined) return
    requestConfirm({
      title: t('common.confirm'),
      body: t('preset.deleteConfirm', { name: cur.name }),
      confirmLabel: t('preset.delete'),
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            await window.cwb.removePreset(cur.id, cid)
            await reload()
          } catch (e) {
            setErr(errMsg(e))
          }
        })()
      }
    })
  }

  const copyTo = (target: 'local' | string): void => {
    if (cur === undefined) return
    setCopyOpen(false)
    const src = cid !== undefined ? { kind: 'remote' as const, id: cid } : { kind: 'local' as const }
    const dst = target === 'local' ? { kind: 'local' as const } : { kind: 'remote' as const, id: target }
    void (async () => {
      try {
        const saved = await window.cwb.copyPreset(src, dst, cur.id)
        // 目标=当前作用域 → 刷新并选中副本；跨作用域复制仅提示结果
        if ((dst.kind === 'local' && cid === undefined) || (dst.kind === 'remote' && dst.id === cid)) {
          await reload()
          setCurId(saved.id)
          setDraft(saved)
        }
        setMsg(t('preset.copyDone'))
      } catch (e) {
        setErr(errMsg(e))
      }
    })()
  }

  const gw = draft.gateway
  const gwFormat = gw?.format ?? 'anthropic'

  return (
    <div className="dialog-section">
      <div className="preset-subtabs" role="tablist" aria-label={t('settings.sectionAgents')}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'profiles'}
          className={tab === 'profiles' ? 'preset-subtab active' : 'preset-subtab'}
          data-testid="preset-subtab-profiles"
          onClick={() => setTab('profiles')}
        >
          {t('preset.tabProfiles')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'env'}
          className={tab === 'env' ? 'preset-subtab active' : 'preset-subtab'}
          data-testid="preset-subtab-env"
          onClick={() => setTab('env')}
        >
          {t('preset.tabEnv')}
        </button>
      </div>
      {tab === 'env' ? (
        <AgentSettings
          isLocalScope={isLocalScope}
          connectionId={connectionId}
          onOpenSection={onOpenSection}
          providerState={providerState}
          onProviderEdit={onProviderEdit}
          onProviderAdd={onProviderAdd}
          onDetectModels={onDetectModels}
        />
      ) : (
        <div className="preset-workspace">
          <div className="preset-rail" data-testid="preset-rail">
            <p className="preset-rail-title">{t('preset.listTitle')}</p>
            <button type="button" className="btn small" data-testid="preset-add" onClick={addNew}>
              {t('preset.add')}
            </button>
            <div className="preset-rail-list">
              {loading && <p className="muted">{t('common.detecting')}</p>}
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={p.id === curId ? 'preset-card active' : 'preset-card'}
                  data-testid={`preset-card-${p.id}`}
                  onClick={() => openPreset(p.id)}
                >
                  <span className="preset-card-name">
                    {p.name}
                    {p.isDefault === true && (
                      <span className="preset-badge def">{t('newTask.presetBadgeDefault')}</span>
                    )}
                  </span>
                  <span className="preset-card-meta">
                    <span className="preset-dot" data-cli={p.cli} />
                    {p.cli === 'claude'
                      ? p.providerSource === 'cc-switch'
                        ? t('newTask.presetBadgeCc')
                        : t('newTask.presetBadgeCustom')
                      : t('newTask.presetBadgePlatform')}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="preset-editor" data-testid="preset-editor">
            <p className="preset-scope-hint">
              {isLocalScope
                ? t('preset.scopeHintLocal')
                : t('preset.scopeHintRemote', { name: scopeName })}
            </p>
            {msg !== '' && (
              <p className="muted ok" role="status">
                {msg}
              </p>
            )}
            {err !== '' && (
              <p className="inline-error" role="alert">
                {err}
              </p>
            )}

            <div className="preset-editor-head">
              <p className="preset-section-title">
                {isNew
                  ? t('preset.add')
                  : t('preset.editTitle', { name: draft.name.trim() !== '' ? draft.name : curId })}
              </p>
              <div className="preset-head-actions">
                <button type="button" className="btn small" onClick={duplicate}>
                  {t('preset.duplicate')}
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  disabled={!isNew && cur === undefined}
                  onClick={remove}
                >
                  {t('preset.delete')}
                </button>
                <div className="preset-copy-wrap">
                  <button
                    type="button"
                    className="btn small"
                    disabled={isNew}
                    onClick={() => setCopyOpen((v) => !v)}
                  >
                    {t('preset.copyToRemote')}
                  </button>
                  {copyOpen && (
                    <div className="preset-copy-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        disabled={cid === undefined}
                        onClick={() => copyTo('local')}
                      >
                        {t('preset.copyLocal')}
                      </button>
                      {devConns
                        .filter((c) => c.id !== cid)
                        .map((c) => (
                          <button key={c.id} type="button" role="menuitem" onClick={() => copyTo(c.id)}>
                            {c.name}
                          </button>
                        ))}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="btn small primary"
                  data-testid="preset-save"
                  onClick={() => void save()}
                >
                  {t('preset.save')}
                </button>
              </div>
            </div>

            {/* ── 基本信息 ── */}
            <div className="preset-section">
              <div className="preset-grid-3">
                <label className="preset-field">
                  <span>{t('preset.name')}</span>
                  <input
                    className="settings-input"
                    type="text"
                    value={draft.name}
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                </label>
                <label className="preset-field">
                  <span>{t('preset.cliEngine')}</span>
                  <select
                    className="settings-select"
                    value={draft.cli}
                    onChange={(e) => switchCli(e.target.value as PresetAgentConfig['cli'])}
                  >
                    <option value="claude">Claude Code</option>
                    <option value="codebuddy">CodeBuddy</option>
                    <option value="agy">Antigravity (agy)</option>
                  </select>
                </label>
                <label className="preset-field">
                  <span>{t('preset.permMode')}</span>
                  <select
                    className="settings-select"
                    value={draft.permissionMode}
                    onChange={(e) => patch({ permissionMode: e.target.value as PermissionMode })}
                  >
                    {(PERMS[draft.cli] ?? []).map((x) => (
                      <option key={x.v} value={x.v}>
                        {t(x.k)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="preset-field">
                  <span>
                    {t('preset.defModel')} <em className="preset-hint">{t('preset.defModelHint')}</em>
                  </span>
                  <select
                    className="settings-select"
                    value={draft.defaultModel ?? ''}
                    onChange={(e) =>
                      patch({ defaultModel: e.target.value === '' ? undefined : e.target.value })
                    }
                  >
                    <option value="">
                      {draft.cli === 'claude' && draft.providerSource === 'cc-switch'
                        ? t('preset.followCc')
                        : t('preset.followCli')}
                    </option>
                    {enabledModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="preset-field">
                  <span>
                    {t('preset.window')} <em className="preset-hint">{t('preset.windowHint')}</em>
                  </span>
                  <span className="preset-win-row">
                    <input
                      className="settings-input"
                      type="number"
                      min={10_000}
                      max={2_000_000}
                      step={10_000}
                      value={draft.contextWindowTokens}
                      onChange={(e) => patch({ contextWindowTokens: Number(e.target.value) })}
                    />
                    {WIN_PRESETS.map((w) => (
                      <button
                        key={w.v}
                        type="button"
                        className={draft.contextWindowTokens === w.v ? 'btn mini on' : 'btn mini'}
                        onClick={() => patch({ contextWindowTokens: w.v })}
                      >
                        {w.label}
                      </button>
                    ))}
                  </span>
                </div>
                <label className="preset-field check">
                  <input
                    type="checkbox"
                    checked={draft.isDefault === true}
                    onChange={(e) => patch({ isDefault: e.target.checked ? true : undefined })}
                  />
                  <span>{t('preset.isDefault')}</span>
                </label>
              </div>
            </div>

            {/* ── Claude provider 卡（cc-switch / 自定义网关按需显隐） ── */}
            {draft.cli === 'claude' && (
              <div className="preset-section">
                <p className="preset-section-title">
                  {t('preset.providerTitle')}
                  <em className="preset-hint"> · {t('preset.providerSubHint')}</em>
                </p>
                <div className="preset-src-seg" role="radiogroup" aria-label={t('preset.providerTitle')}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={draft.providerSource === 'cc-switch'}
                    className={draft.providerSource === 'cc-switch' ? 'on' : ''}
                    onClick={() => patch({ providerSource: 'cc-switch', gateway: undefined })}
                  >
                    {t('preset.srcCcSwitch')}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={draft.providerSource !== 'cc-switch'}
                    className={draft.providerSource !== 'cc-switch' ? 'on' : ''}
                    onClick={() => patch({ providerSource: 'custom' })}
                  >
                    {t('preset.srcCustom')}
                  </button>
                </div>

                {draft.providerSource === 'cc-switch' ? (
                  <div className="cc-box" data-testid="cc-box">
                    <div className="cc-box-head">
                      <span>{t('preset.ccSynced')}</span>
                      <button type="button" className="btn mini" onClick={rereadCc}>
                        {t('preset.ccRefresh')}
                      </button>
                    </div>
                    <p className="muted">{t('preset.ccAutoRead')}</p>
                    {ccView === null ? (
                      <p className="muted">{t('common.detecting')}</p>
                    ) : !ccView.ok ? (
                      <p className="inline-error">{ccView.error ?? t('preset.ccMissing')}</p>
                    ) : (
                      <dl className="kv-grid">
                        <dt>{t('preset.ccBaseUrl')}</dt>
                        <dd className="mono">{ccView.baseUrl ?? '—'}</dd>
                        <dt>{t('preset.ccAuth')}</dt>
                        <dd>
                          {ccView.authType === undefined
                            ? t('preset.ccAuthNone')
                            : t('preset.ccAuthSet', {
                                type:
                                  ccView.authType === 'auth_token'
                                    ? 'ANTHROPIC_AUTH_TOKEN'
                                    : 'ANTHROPIC_API_KEY'
                              })}
                        </dd>
                        <dt>{t('preset.ccModel')}</dt>
                        <dd className="mono">{ccView.model ?? '—'}</dd>
                        {ccView.slots !== undefined && (
                          <>
                            <dt>{t('preset.ccSlots')}</dt>
                            <dd className="mono">
                              {(
                                [
                                  ['sonnet', ccView.slots.sonnet],
                                  ['opus', ccView.slots.opus],
                                  ['fable', ccView.slots.fable],
                                  ['haiku', ccView.slots.haiku]
                                ] as const
                              )
                                .filter(([, v]) => v !== undefined && v !== '')
                                .map(([k, v]) => `${k}→${v}`)
                                .join(' · ') || '—'}
                            </dd>
                          </>
                        )}
                      </dl>
                    )}
                  </div>
                ) : (
                  <div className="gw-box">
                    <label className="preset-field">
                      <span>{t('preset.gwTemplate')}</span>
                      <select
                        className="settings-select"
                        value=""
                        onChange={(e) => {
                          const tpl = GW_TEMPLATES[Number(e.target.value)]
                          if (tpl !== undefined)
                            patchGw({
                              format: tpl.format,
                              ...(tpl.baseUrl !== '' ? { baseUrl: tpl.baseUrl } : {})
                            })
                        }}
                      >
                        <option value="">{t('preset.gwTplManual')}</option>
                        {GW_TEMPLATES.map((tpl, i) => (
                          <option key={tpl.label} value={i}>
                            {tpl.label}
                            {tpl.baseUrl !== '' ? ` · ${tpl.baseUrl}` : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="preset-src-seg">
                      <button
                        type="button"
                        className={gwView === 'form' ? 'on' : ''}
                        onClick={fromJsonView}
                      >
                        {t('preset.gwFormView')}
                      </button>
                      <button type="button" className={gwView === 'json' ? 'on' : ''} onClick={toJsonView}>
                        {t('preset.gwJsonView')}
                      </button>
                    </div>
                    {gwView === 'form' ? (
                      <div className="preset-grid-2">
                        <label className="preset-field">
                          <span>{t('preset.gwFormat')}</span>
                          <select
                            className="settings-select"
                            value={gwFormat}
                            onChange={(e) => patchGw({ format: e.target.value === 'openai' ? 'openai' : 'anthropic' })}
                          >
                            <option value="anthropic">{t('preset.gwFormatAnthropic')}</option>
                            <option value="openai">{t('preset.gwFormatOpenai')}</option>
                          </select>
                        </label>
                        {gwFormat === 'anthropic' && (
                          <label className="preset-field">
                            <span>{t('preset.gwKeyType')}</span>
                            <select
                              className="settings-select"
                              value={gw?.apiKeyType ?? 'auth_token'}
                              onChange={(e) =>
                                patchGw(
                                  e.target.value === 'api_key'
                                    ? { apiKeyType: 'api_key' }
                                    : { apiKeyType: undefined }
                                )
                              }
                            >
                              <option value="auth_token">{t('preset.gwKeyTypeAuth')}</option>
                              <option value="api_key">{t('preset.gwKeyTypeApi')}</option>
                            </select>
                          </label>
                        )}
                        <label className="preset-field wide">
                          <span>{t('preset.gwBaseUrl')}</span>
                          <input
                            className="settings-input mono"
                            type="text"
                            value={gw?.baseUrl ?? ''}
                            placeholder="https://…"
                            onChange={(e) => patchGw({ baseUrl: e.target.value })}
                          />
                        </label>
                        <label className="preset-field wide">
                          <span>
                            {t('preset.gwKey')} <em className="preset-hint">{t('preset.gwKeyHint')}</em>
                          </span>
                          <PasswordInput
                            value={gw?.apiKey ?? ''}
                            onChange={(e) => patchGw({ apiKey: e.target.value })}
                          />
                        </label>
                        <label className="preset-field wide">
                          <span>
                            {t('preset.gwProxy')} <em className="preset-hint">{t('preset.gwProxyHint')}</em>
                          </span>
                          <input
                            className="settings-input mono"
                            type="text"
                            value={gw?.proxyUrl ?? ''}
                            onChange={(e) => patchGw({ proxyUrl: e.target.value })}
                          />
                        </label>
                        {gwFormat === 'anthropic' && (
                          <div className="preset-field wide">
                            <span>{t('preset.gwSlots')}</span>
                            <div className="preset-grid-4">
                              {(
                                [
                                  ['sonnet', 'preset.gwSlotSonnet'],
                                  ['opus', 'preset.gwSlotOpus'],
                                  ['fable', 'preset.gwSlotFable'],
                                  ['haiku', 'preset.gwSlotHaiku']
                                ] as const
                              ).map(([slot, key]) => (
                                <label key={slot} className="preset-field">
                                  <span>{t(key)}</span>
                                  <input
                                    className="settings-input mono"
                                    type="text"
                                    list="cwb-preset-slot-models"
                                    value={gw?.slotModels?.[slot] ?? ''}
                                    onChange={(e) => {
                                      const v = e.target.value
                                      const slots = { ...(gw?.slotModels ?? {}) }
                                      if (v === '') delete slots[slot]
                                      else slots[slot] = v
                                      patchGw({
                                        slotModels: Object.keys(slots).length > 0 ? slots : undefined
                                      })
                                    }}
                                  />
                                </label>
                              ))}
                            </div>
                            <datalist id="cwb-preset-slot-models">
                              {enabledModels.map((m) => (
                                <option key={m} value={m} />
                              ))}
                            </datalist>
                          </div>
                        )}
                      </div>
                    ) : (
                      <label className="preset-field wide">
                        <span>{t('preset.gwJsonHint')}</span>
                        <textarea
                          className="preset-json mono"
                          rows={10}
                          spellCheck={false}
                          value={gwJson}
                          onChange={(e) => setGwJson(e.target.value)}
                        />
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ── CodeBuddy / AGY 平台 Auth 卡 ── */}
            {draft.cli !== 'claude' && (
              <div className="preset-section">
                <p className="preset-section-title">{t('preset.platformAuthTitle')}</p>
                <div className="cc-box">
                  <div className="cc-box-head">
                    <span>{t('preset.platformAuthOk')}</span>
                  </div>
                  <p className="muted">
                    {draft.cli === 'codebuddy'
                      ? t('preset.platformAuthDescCb')
                      : t('preset.platformAuthDescAgy')}
                  </p>
                  <button type="button" className="btn mini" onClick={() => setTab('env')}>
                    {t('preset.platformAuthGo')}
                  </button>
                </div>
              </div>
            )}

            {/* ── 模型表 ── */}
            <div className="preset-section">
              <p className="preset-section-title">
                {t('preset.modelsTitle')}
                <em className="preset-hint"> · {t('preset.modelsHint')}</em>
              </p>
              <div className="preset-model-actions">
                <button
                  type="button"
                  className="btn mini"
                  data-testid="preset-add-model"
                  onClick={() => setAddingModel(true)}
                >
                  {t('preset.addManualModel')}
                </button>
                {/* v2.6 探测按钮按模式显隐：仅 Claude 自定义网关有 /models 端点可拉取；
                    cc-switch（凭据不回传）/ CodeBuddy / AGY 显示不可探测说明而非可点的报错按钮 */}
                {draft.cli === 'claude' && draft.providerSource === 'custom' ? (
                  <button
                    type="button"
                    className="btn mini"
                    disabled={probing}
                    onClick={() => void probeModels()}
                  >
                    {probing ? t('preset.probing') : t('preset.probe')}
                  </button>
                ) : (
                  <span className="preset-probe-note muted">{t('preset.probeUnavailable')}</span>
                )}
              </div>
              {addingModel && (
                <div className="preset-model-add">
                  <input
                    autoFocus
                    className="settings-input mono"
                    type="text"
                    value={newModel}
                    onChange={(e) => setNewModel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') addManualModel()
                    }}
                  />
                  <button type="button" className="btn mini primary" onClick={addManualModel}>
                    {t('common.confirm')}
                  </button>
                  <button
                    type="button"
                    className="btn mini"
                    onClick={() => {
                      setAddingModel(false)
                      setNewModel('')
                    }}
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              )}
              <table className="model-table" data-testid="preset-model-table">
                <thead>
                  <tr>
                    <th>{t('preset.colEnable')}</th>
                    <th>{t('preset.colDefault')}</th>
                    <th>{t('preset.colModel')}</th>
                    {draft.cli === 'claude' && <th>{t('preset.col1M')}</th>}
                    <th>{t('preset.colWinCost')}</th>
                    <th>{t('preset.colArch')}</th>
                    <th>{t('preset.colLong')}</th>
                    <th>{t('preset.colCode')}</th>
                    <th>{t('preset.colRev')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {draft.models.length === 0 && (
                    <tr>
                      <td colSpan={draft.cli === 'claude' ? 10 : 9} className="muted">
                        {draft.cli === 'claude' && draft.providerSource === 'cc-switch'
                          ? t('preset.followCc')
                          : t('preset.followCli')}
                      </td>
                    </tr>
                  )}
                  {draft.models.map((m) => {
                    const enabled = !(draft.disabledModels ?? []).includes(m)
                    const bench = BENCH[m] ?? null
                    return (
                      <tr key={m} className={enabled ? '' : 'off'}>
                        <td>
                          <input type="checkbox" checked={enabled} onChange={() => toggleModel(m)} aria-label={m} />
                        </td>
                        <td>
                          <input
                            type="radio"
                            name="preset-def-model"
                            checked={draft.defaultModel === m}
                            disabled={!enabled}
                            onChange={() => patch({ defaultModel: m })}
                            aria-label={m}
                          />
                        </td>
                        <td className="mono">{m}</td>
                        {draft.cli === 'claude' && (
                          <td>
                            <input
                              type="checkbox"
                              checked={(draft.models1M ?? []).includes(m)}
                              onChange={() => toggle1M(m)}
                              aria-label={m}
                            />
                          </td>
                        )}
                        <td>{bench !== null ? `${bench.win} / ${bench.cost}` : '—'}</td>
                        {(
                          [
                            ['arch', bench?.arch],
                            ['long', bench?.long],
                            ['code', bench?.code],
                            ['rev', bench?.rev]
                          ] as const
                        ).map(([k, v]) => (
                          <td key={k}>
                            {v === undefined ? (
                              '—'
                            ) : (
                              <span className="score-mini">
                                <span className="bar-bg">
                                  <span className={v >= 90 ? 'bar-fg hi' : 'bar-fg'} style={{ width: `${v}%` }} />
                                </span>
                                {v}
                              </span>
                            )}
                          </td>
                        ))}
                        <td>
                          <button
                            type="button"
                            className="btn mini danger"
                            aria-label={t('preset.delete')}
                            onClick={() => removeModel(m)}
                          >
                            <Icon name="x" size={12} />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <p className="muted preset-cap-ref">{t('preset.capRefTitle')}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
