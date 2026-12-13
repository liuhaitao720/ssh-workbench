import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store'
import type { SettingsSectionId } from '../store'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { ConnectionsSection } from './ConnectionsSettings'
import { SettingsScopeBar } from './SettingsScopeBar'
import { SkillsSection } from './SkillsSection'
import { DesktopNotifySettings } from './DesktopNotifySettings'
import { ServerSection, useRemoteProxyStatus } from './ServerSection'
import { Icon } from './icons'
import type { IconName } from './icons'
import { loadFontFamily } from '../font-family'
import { loadFontSize } from '../font-size'
import { useI18n } from '../i18n'
import type { MessageKey } from '../i18n'
import type {
  AppUpdateInfo,
  AppUpdateProgressEvent,
  LocalProxyStatus,
  ProviderRegistryState
} from '../../../shared/types'
import { SettingsConfirmModal, errMsg } from './settings/SettingsPrimitives'
import type { ConfirmPromptState } from './settings/SettingsPrimitives'
import { GeneralSection } from './settings/GeneralSection'
import { ProvidersSection } from './settings/ProvidersSection'
import type { ProviderIntent } from './settings/ProvidersSection'
import { PresetAgentsSection } from './settings/PresetAgentsSection'
import { CliSection } from './settings/CliSection'
import { ProxySection } from './settings/ProxySection'
import { NotifySection } from './settings/NotifySection'
import { AboutSection } from './settings/AboutSection'

const LOCAL_SECTIONS: ReadonlyArray<{ id: SettingsSectionId; labelKey: MessageKey; icon: IconName }> = [
  { id: 'general', labelKey: 'settings.sectionGeneral', icon: 'sliders' },
  { id: 'connections', labelKey: 'settings.sectionConn', icon: 'server' },
  { id: 'providers', labelKey: 'settings.sectionProviders', icon: 'cpu' },
  { id: 'cli', labelKey: 'settings.sectionCli', icon: 'terminal' },
  { id: 'agents', labelKey: 'settings.sectionAgents', icon: 'cpu' },
  { id: 'proxy', labelKey: 'settings.sectionProxy', icon: 'globe' },
  { id: 'notify', labelKey: 'settings.sectionNotify', icon: 'bell' },
  { id: 'skills', labelKey: 'settings.sectionSkills', icon: 'package' },
  { id: 'about', labelKey: 'settings.sectionAbout', icon: 'info' }
]

const REMOTE_SECTIONS: ReadonlyArray<{ id: SettingsSectionId; labelKey: MessageKey; icon: IconName }> = [
  { id: 'cli', labelKey: 'settings.sectionCli', icon: 'terminal' },
  { id: 'agents', labelKey: 'settings.sectionAgents', icon: 'cpu' },
  { id: 'server', labelKey: 'settings.sectionServer', icon: 'shield' },
  { id: 'proxy', labelKey: 'settings.sectionProxy', icon: 'globe' },
  { id: 'providers', labelKey: 'settings.sectionProviders', icon: 'cpu' },
  { id: 'notify', labelKey: 'settings.sectionNotify', icon: 'bell' },
  { id: 'skills', labelKey: 'settings.sectionSkills', icon: 'package' }
]

/** v2.4.1 左栏按场景分组；只渲染当前作用域实际存在的分类 */
const NAV_GROUPS: ReadonlyArray<{ id: string; labelKey: MessageKey; sections: SettingsSectionId[] }> = [
  { id: 'workbench', labelKey: 'settings.navGroupWorkbench', sections: ['general'] },
  { id: 'agent', labelKey: 'settings.navGroupAgent', sections: ['agents'] },
  { id: 'network', labelKey: 'settings.navGroupNetwork', sections: ['connections', 'proxy'] },
  { id: 'extension', labelKey: 'settings.navGroupExtension', sections: ['notify', 'skills', 'server'] },
  { id: 'about', labelKey: 'settings.navGroupAbout', sections: ['about'] }
]

/**
 * 设置中心弹窗（v2.4.1 场景分组导航 + v2.5.0 审查重构）：
 * - 顶部作用域条：本机 | 各开发连接
 * - 左栏分组导航 + 图标 + 实时摘要 + 右栏单节独立滚动
 * - 模块化拆分：各分类逻辑收敛到 settings/*Section.tsx，保持壳层轻量清晰
 */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const t = useI18n()
  const theme = useAppStore((s) => s.theme)
  const connections = useAppStore((s) => s.connections)
  const connectionStates = useAppStore((s) => s.connectionStates)
  const defaultAgentId = useAppStore((s) => s.uiSettings.defaultAgentId)
  const scope = useAppStore((s) => s.settingsScope)
  const scopeCid = scope !== 'local' ? scope : undefined
  const isLocalScope = scope === 'local'
  const scopeConnected = scopeCid !== undefined && connectionStates[scopeCid]?.state === 'connected'
  const sectionLocked = scopeCid !== undefined && !scopeConnected
  // 左栏 server 摘要与右栏状态卡同源（cwb-server 进程探活，非 SSH 连接态）——
  // 此前写死 scopeConnected，SSH 通而 server 未跑时（模式 L 的 home 按设计不装）
  // 左「已连接」右「未运行或不可达」自相矛盾（2026-12-13 用户报告）
  const remoteServer = useRemoteProxyStatus(isLocalScope ? undefined : scopeCid)

  // ── 通用 ──
  const [fontFamily, setFontFamily] = useState<string>(() => loadFontFamily())
  const [fontSizeInput, setFontSizeInput] = useState<string>(() => String(loadFontSize()))
  const [installedFonts, setInstalledFonts] = useState<string[]>([])
  const [closeToTray, setCloseToTray] = useState(true)
  const [launchAtLogin, setLaunchAtLogin] = useState(false)
  const [downloadDir, setDownloadDir] = useState('')
  const [downloadMode, setDownloadMode] = useState<'direct' | 'ask'>('direct')
  const [downloadPerConn, setDownloadPerConn] = useState(true)

  // ── claude CLI ──
  const [cliInfo, setCliInfo] = useState<{ version: string; path: string } | null>(null)
  const [cliError, setCliError] = useState('')
  const [commandId, setCommandId] = useState<string | null>(null)

  // ── 模型服务 ──
  const [providerState, setProviderState] = useState<ProviderRegistryState>({ providers: [] })
  const [providerIntent, setProviderIntent] = useState<ProviderIntent>(null)

  // ── v2.6 预置 Agent（左栏摘要=默认预置名；节内容见 PresetAgentsSection） ──
  const [defaultPresetName, setDefaultPresetName] = useState('')

  // ── 代理 ──
  const [proxyStatus, setProxyStatus] = useState<LocalProxyStatus | null>(null)
  const [proxyAutoStart, setProxyAutoStart] = useState(false)
  const [proxyError, setProxyError] = useState('')

  // ── Webhook 通知（含未保存状态追踪） ──
  const [notifyUrl, setNotifyUrl] = useState('')
  const [notifyEnabled, setNotifyEnabled] = useState(false)
  const [savedNotifyUrl, setSavedNotifyUrl] = useState('')
  const [savedNotifyEnabled, setSavedNotifyEnabled] = useState(false)
  const notifyDirty = notifyUrl !== savedNotifyUrl || notifyEnabled !== savedNotifyEnabled

  // ── 应用更新 ──
  const [appUpd, setAppUpd] = useState<AppUpdateInfo | null>(() => useAppStore.getState().appUpdateInfo)
  const [appUpdProgress, setAppUpdProgress] = useState<AppUpdateProgressEvent | null>(null)
  const [appUpdReady, setAppUpdReady] = useState(false)
  const [autoUpdate, setAutoUpdate] = useState(false)

  // ── 确认对话框（替代原生 window.confirm） ──
  const [confirmPrompt, setConfirmPrompt] = useState<ConfirmPromptState | null>(null)

  // ── 导航与读屏播报 ──
  const [settingsLive, setSettingsLive] = useState('')
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    () => useAppStore.getState().settingsOpenSection
  )
  useEffect(() => {
    const found = (isLocalScope ? LOCAL_SECTIONS : REMOTE_SECTIONS).find((s) => s.id === activeSection)
    setSettingsLive(t('settings.sectionLive', { name: t((found?.labelKey ?? 'settings.sectionGeneral') as MessageKey) }))
  }, [activeSection, isLocalScope, t])

  // v2.4.2：左栏收敛后 providers/cli 不再有导航入口，仍支持 openSettings(section) 直达
  const storeSection = useAppStore((state) => state.settingsOpenSection)
  useEffect(() => setActiveSection(storeSection), [storeSection])

  useEffect(() => {
    setActiveSection((prev) => {
      const ids = isLocalScope ? LOCAL_SECTIONS : REMOTE_SECTIONS
      return ids.some((sec) => sec.id === prev) ? prev : ids[0].id
    })
  }, [scope, isLocalScope])

  const initialEditConnectionId = useRef(useAppStore.getState().settingsEditConnectionId)

  // 通知配置加载：仅作用域身份变化时重拉（alive 防切作用域竞态）
  useEffect(() => {
    let alive = true
    window.cwb
      .getNotifyConfig(scopeCid)
      .then((c) => {
        if (!alive) return
        setNotifyUrl(c.url)
        setNotifyEnabled(c.enabled)
        setSavedNotifyUrl(c.url)
        setSavedNotifyEnabled(c.enabled)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [scope, isLocalScope, scopeCid])

  // 应用更新进度订阅
  useEffect(() => {
    return window.cwb.onAppUpdateProgress((e) => {
      if (e.phase === 'available') {
        setAppUpd(e.info)
        useAppStore.getState().setAppUpdateInfo(e.info)
        return
      }
      setAppUpdProgress(e)
      setAppUpdReady(e.phase === 'ready' || e.phase === 'waiting-tasks' || e.phase === 'installing')
    })
  }, [])

  const refreshCliInfo = useCallback(async (): Promise<void> => {
    try {
      setCliInfo(await window.cwb.getClaudeVersionInfo(scopeCid))
      setCliError('')
    } catch (err) {
      setCliInfo(null)
      setCliError(errMsg(err))
    }
  }, [scopeCid])

  const reloadProviders = useCallback(async (): Promise<void> => {
    try {
      setProviderState(await window.cwb.listProviders(scopeCid))
    } catch {
      // 读取失败保持现值
    }
  }, [scopeCid])

  // 打开与作用域切换时加载配置（带 alive 竞态保护）
  useEffect(() => {
    let alive = true
    window.cwb
      .getClaudeVersionInfo(scopeCid)
      .then((info) => {
        if (!alive) return
        setCliInfo(info)
        setCliError('')
      })
      .catch((err) => {
        if (!alive) return
        setCliInfo(null)
        setCliError(errMsg(err))
      })

    window.cwb
      .listProviders(scopeCid)
      .then((state) => {
        if (alive) setProviderState(state)
      })
      .catch(() => {})

    // v2.6 预置摘要：默认预置名（失败回退 defaultAgentId 文案）
    window.cwb
      .listPresets(scopeCid)
      .then((s) => {
        if (!alive) return
        const def = s.presets.find((p) => p.isDefault === true) ?? s.presets[0]
        setDefaultPresetName(def?.name ?? '')
      })
      .catch(() => {})

    if (isLocalScope) {
      window.cwb
        .getInstalledMonoFonts()
        .then((list) => {
          if (alive) setInstalledFonts(list)
        })
        .catch(() => {})
    }

    window.cwb
      .getProxyStatus()
      .then((s) => {
        if (alive) setProxyStatus(s)
      })
      .catch(() => {})

    window.cwb
      .getAppSettings()
      .then((s) => {
        if (!alive) return
        setCloseToTray(s.closeToTray)
        setLaunchAtLogin(s.launchAtLogin)
        setAutoUpdate(s.autoUpdate === true)
        setProxyAutoStart(s.proxyAutoStart === true)
        setDownloadDir(s.downloadDir ?? '')
        setDownloadMode(s.downloadMode === 'ask' ? 'ask' : 'direct')
        setDownloadPerConn(s.downloadPerConnection !== false)
      })
      .catch(() => {})

    return () => {
      alive = false
    }
  }, [scope, isLocalScope, scopeConnected, scopeCid])

  // 本地代理页激活时轮询状态（修复历史条件错写成 providers 的 bug）
  useEffect(() => {
    if (activeSection !== 'proxy' || !isLocalScope) return
    let alive = true
    const refresh = (): void => {
      window.cwb
        .getProxyStatus()
        .then((s) => {
          if (alive) setProxyStatus(s)
        })
        .catch(() => {})
    }
    refresh()
    const timer = window.setInterval(refresh, 5_000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [activeSection, isLocalScope])

  const toggleProxy = async (): Promise<void> => {
    setProxyError('')
    try {
      const r = proxyStatus?.running
        ? await window.cwb.stopProxy()
        : await window.cwb.startProxy()
      setProxyStatus(r)
    } catch (err) {
      setProxyError(t('settings.proxyStartFailed', { error: errMsg(err) }))
    }
  }

  const toggleProxyAutoStart = (on: boolean): void => {
    setProxyAutoStart(on)
    void window.cwb.setAppSettings({ proxyAutoStart: on })
  }

  // 卸载时终止仍在执行的 CLI 命令
  const commandIdRef = useRef(commandId)
  commandIdRef.current = commandId
  useEffect(
    () => () => {
      if (commandIdRef.current !== null) window.cwb.killCliCommand(commandIdRef.current)
    },
    []
  )

  useEscapeClose(onClose)

  const clearProviderIntent = useCallback(() => setProviderIntent(null), [])

  const installed = cliInfo !== null && cliInfo.version !== ''
  const themeLabelMap: Record<string, string> = {
    system: t('settings.themeSystem'),
    dark: t('settings.themeDark'),
    light: t('settings.themeLight')
  }
  const devConnections = connections.filter((c) => c.kind !== 'ssh')

  const sectionSummaries: Record<SettingsSectionId, string> = {
    general: `${themeLabelMap[theme] ?? ''} · ${
      fontSizeInput === '' ? String(loadFontSize()) : fontSizeInput
    }px`,
    providers:
      providerState.providers.length === 0
        ? t('settings.providerSummaryNone')
        : (providerState.providers.find((p) => p.id === providerState.defaultProviderId)?.name ??
          t('settings.providerSummaryCount', { count: providerState.providers.length })),
    connections:
      devConnections.length === 0
        ? t('settings.providerSummaryNone')
        : t('settings.providerSummaryCount', { count: devConnections.length }),
    cli: installed
      ? cliInfo.version
      : cliInfo !== null || cliError !== ''
        ? t('settings.cliStateNotInstalled')
        : t('common.detecting'),
    agents:
      defaultPresetName !== ''
        ? defaultPresetName
        : defaultAgentId === 'codebuddy'
          ? 'CodeBuddy'
          : defaultAgentId === 'agy'
            ? 'Antigravity'
            : 'Claude Code',
    proxy: isLocalScope
      ? proxyStatus === null
        ? ''
        : proxyStatus.running
          ? t('settings.proxySummaryRunning', { port: proxyStatus.port ?? '' })
          : t('settings.proxySummaryStopped')
      : '',
    notify:
      savedNotifyUrl.trim() === ''
        ? t('settings.notifyStateUnset')
        : savedNotifyEnabled
          ? t('settings.notifyStateOn')
          : t('settings.notifyStateOff'),
    skills: '',
    server:
      remoteServer.status !== null
        ? t('conn.state.connected')
        : remoteServer.error === ''
          ? '' // 首次探活中（或本机作用域无此节）——不显示无据摘要
          : t('settings.serverDown'),
    about:
      appUpd === null
        ? t('settings.updateStateUnchecked')
        : appUpd.upToDate
          ? t('settings.updateStateLatest', { version: appUpd.current })
          : t('settings.updateStateAvailable', { version: appUpd.latest })
  }

  return (
    <div
      className="dialog-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="dialog settings-dialog" role="dialog" aria-label={t('settings.aria')}>
        <a className="settings-skip-link" href="#settings-content">{t('settings.skipContent')}</a>
        <p className="dialog-title">
          {t('settings.title')}
          <button
            type="button"
            className="settings-close-x"
            aria-label={t('settings.closeAria')}
            onClick={() => useAppStore.getState().closeSettings()}
          >
            <Icon name="x" size={14} />
          </button>
        </p>
        <SettingsScopeBar />
        <p className="settings-live" role="status" aria-live="polite" data-testid="settings-live">
          {settingsLive}
        </p>
        <div className="settings-layout">
          <nav className="settings-nav" aria-label={t('settings.navAria')}>
            {NAV_GROUPS.map((group) => {
              const items = (isLocalScope ? LOCAL_SECTIONS : REMOTE_SECTIONS).filter((sec) =>
                group.sections.includes(sec.id)
              )
              if (items.length === 0) return null
              return (
                <div key={group.id} className="settings-nav-group">
                  <p className="settings-nav-group-label">{t(group.labelKey)}</p>
                  {items.map((sec) => {
                    const id = sec.id
                    const label = t(sec.labelKey)
                    return (
                      <button
                        key={id}
                        type="button"
                        className={activeSection === id ? 'settings-nav-item active' : 'settings-nav-item'}
                        aria-label={label}
                        aria-current={activeSection === id ? 'true' : undefined}
                        onClick={() => setActiveSection(id)}
                      >
                        <span className="settings-nav-row">
                          <Icon name={sec.icon} size={14} className="settings-nav-icon" />
                          <span className="settings-nav-label">{label}</span>
                        </span>
                        {sectionSummaries[id] !== '' && (
                          <span className="settings-nav-summary">{sectionSummaries[id]}</span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )
            })}
          </nav>
          <div className="settings-body" id="settings-content">
            {activeSection === 'general' && isLocalScope && (
              <GeneralSection
                fontFamily={fontFamily}
                setFontFamily={setFontFamily}
                fontSizeInput={fontSizeInput}
                setFontSizeInput={setFontSizeInput}
                installedFonts={installedFonts}
                closeToTray={closeToTray}
                setCloseToTray={setCloseToTray}
                launchAtLogin={launchAtLogin}
                setLaunchAtLogin={setLaunchAtLogin}
                downloadDir={downloadDir}
                setDownloadDir={setDownloadDir}
                downloadMode={downloadMode}
                setDownloadMode={setDownloadMode}
                downloadPerConn={downloadPerConn}
                setDownloadPerConn={setDownloadPerConn}
              />
            )}

            {activeSection === 'providers' && (sectionLocked ? (
              <LockedGate />
            ) : (
              <ProvidersSection
                scopeCid={scopeCid}
                providerState={providerState}
                reloadProviders={reloadProviders}
                requestConfirm={setConfirmPrompt}
                initialIntent={providerIntent}
                onIntentConsumed={clearProviderIntent}
              />
            ))}

            {activeSection === 'notify' && (sectionLocked ? (
              <LockedGate />
            ) : (
              <NotifySection
                scopeCid={scopeCid}
                isLocalScope={isLocalScope}
                notifyUrl={notifyUrl}
                setNotifyUrl={setNotifyUrl}
                notifyEnabled={notifyEnabled}
                setNotifyEnabled={setNotifyEnabled}
                notifyDirty={notifyDirty}
                onSaved={() => {
                  setSavedNotifyUrl(notifyUrl.trim())
                  setSavedNotifyEnabled(notifyEnabled)
                }}
              />
            ))}

            {/* 桌面提醒为本机设置，远程未连接时仍位于 LockedGate 之外保持可用 */}
            {activeSection === 'notify' && <DesktopNotifySettings isLocalScope={isLocalScope} />}

            {/* v2.6：预置 Agent 双子页签（档案编辑 + 内嵌 CLI 环境治理）；
                未连接的远程作用域走 LockedGate（与其他节同口径） */}
            {activeSection === 'agents' && (sectionLocked ? (
              <LockedGate />
            ) : (
              <PresetAgentsSection
                isLocalScope={isLocalScope}
                connectionId={scopeCid}
                onOpenSection={(id) => setActiveSection(id)}
                providerState={providerState}
                onProviderEdit={(p) => {
                  setProviderIntent({ kind: 'json', provider: p })
                  setActiveSection('providers')
                }}
                onProviderAdd={() => {
                  setProviderIntent({ kind: 'add' })
                  setActiveSection('providers')
                }}
                onDetectModels={() => setActiveSection('providers')}
                requestConfirm={setConfirmPrompt}
              />
            ))}

            {activeSection === 'proxy' && (sectionLocked ? (
              <LockedGate />
            ) : (
              <ProxySection
                isLocalScope={isLocalScope}
                scopeCid={scopeCid}
                proxyStatus={proxyStatus}
                proxyAutoStart={proxyAutoStart}
                proxyError={proxyError}
                toggleProxy={toggleProxy}
                toggleProxyAutoStart={toggleProxyAutoStart}
              />
            ))}

            {activeSection === 'skills' && (sectionLocked ? (
              <LockedGate />
            ) : (
              <SkillsSection cid={scopeCid} />
            ))}

            {activeSection === 'server' && (sectionLocked ? (
              <LockedGate />
            ) : (
              scopeCid !== undefined && <ServerSection cid={scopeCid} />
            ))}

            {/* v2.4.1：连接与自检只在本机作用域；远程作用域不再显示该入口 */}
            {activeSection === 'connections' && isLocalScope && (
              <ConnectionsSection initialEditId={initialEditConnectionId.current} />
            )}

            {activeSection === 'cli' && (sectionLocked ? (
              <LockedGate />
            ) : (
              <CliSection
                scopeCid={scopeCid}
                cliInfo={cliInfo}
                cliError={cliError}
                commandId={commandId}
                setCommandId={setCommandId}
                refreshCliInfo={refreshCliInfo}
                requestConfirm={setConfirmPrompt}
              />
            ))}

            {activeSection === 'about' && isLocalScope && (
              <AboutSection
                appUpd={appUpd}
                setAppUpd={setAppUpd}
                appUpdProgress={appUpdProgress}
                appUpdReady={appUpdReady}
                setAppUpdReady={setAppUpdReady}
                autoUpdate={autoUpdate}
                setAutoUpdate={setAutoUpdate}
                requestConfirm={setConfirmPrompt}
              />
            )}
          </div>
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
      <SettingsConfirmModal prompt={confirmPrompt} onClose={() => setConfirmPrompt(null)} />
    </div>
  )
}

function LockedGate() {
  const t = useI18n()
  const scope = useAppStore((s) => s.settingsScope)
  const connections = useAppStore((s) => s.connections)
  const connectFlow = useAppStore((s) => s.connectFlow)
  const cid = scope !== 'local' ? scope : undefined
  const name = connections.find((c) => c.id === cid)?.name ?? ''
  return (
    <div className="scope-locked" data-testid="scope-locked">
      <Icon name="lock" size={22} />
      <p className="muted">{t('settings.scopeLockedHint')}</p>
      <button type="button" className="btn primary" onClick={() => cid !== undefined && void connectFlow(cid)}>
        {t('settings.scopeLockedCta', { name })}
      </button>
    </div>
  )
}
