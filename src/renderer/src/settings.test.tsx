import './test-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CwbApiMock } from './test-helpers'
import { App } from './App'
import { SettingsDialog } from './components/SettingsDialog'
import { terminalCache } from './components/TerminalPanel'
import { FONT_FAMILY_WHITELIST, isFontFamily, isFontInstalled, loadFontFamily } from './font-family'
import { installCwbMock, makeConnection, makeProject, makeTask } from './test-helpers'
import { useAppStore } from './store'
import { defaultDesktopNotifyFlags } from '../../shared/desktop-notify'
import type { AppSettings, DesktopNotifyFlags } from '../../shared/types'

/**
 * v0.9 设置中心（SettingsDialog，9 项设置逐项）：
 * 外观（主题三选/终端跟随）· 终端（字号 stepper/字体族 select）· 通知（迁自
 * About）· claude CLI（版本/更新/安装——迁自 About）· 默认隔离（NewTaskDialog
 * 预选）· 启动与窗口（getAppSettings/setAppSettings 第 31-32 法）。
 * About 瘦身断言在 about.test（身份页 + 「打开设置」入口）。
 * S14 双栏重设计：右栏按 activeSection 条件渲染（非当前 section 不在 DOM）——
 * 非外观用例先点左栏导航（gotoSection）再交互；双栏专项断言见文末 describe。
 */

const project = makeProject({ id: 'ps2', name: 'SettingsProj' })
const taskA = makeTask({ id: 't-s1', projectId: 'ps2', name: '任务甲', status: 'running' })
const taskB = makeTask({ id: 't-s2', projectId: 'ps2', name: '任务乙', status: 'running' })

beforeEach(() => {
  useAppStore.setState({
    projects: [],
    tasks: [],
    selectedProjectId: null,
    openTaskIds: [],
    activeTaskId: null,
    activityMap: {},
    skillsOpen: false,
    settingsOpen: false,
    theme: 'dark',
    effectiveTheme: 'dark',
    termFollowsTheme: false
  })
  for (const k of [
    'cwb-font-size',
    'cwb-font-family',
    'cwb-theme',
    'cwb-term-theme-follow',
    'cwb-default-isolation'
  ]) {
    window.localStorage.removeItem(k)
  }
  document.documentElement.dataset.theme = 'dark'
})
afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
  for (const t of terminalCache.values()) t.dispose()
  terminalCache.clear()
})

// ── v2.8 左栏 server 摘要与右栏状态卡同源（cwb-server 进程探活，非 SSH 连接态）──
// 2026-12-13 用户报告：home 模式 L（SSH 通、cwb-server 按设计未装）左「已连接」
// 右「未运行或不可达」自相矛盾。直渲 SettingsDialog（远程作用域）分别断言
// server 跑/不跑两种探活结果下左栏摘要与右栏卡口径一致。
describe('设置左栏 cwb-server 摘要（与状态卡同源探活）', () => {
  const homeConn = makeConnection({ id: 'c-home', name: 'home', kind: 'dev' })

  function mountRemoteScope(): void {
    useAppStore.setState({
      settingsScope: 'c-home',
      settingsOpen: true,
      settingsOpenSection: 'server',
      connections: [homeConn],
      connectionStates: { 'c-home': { state: 'connected' } },
      serverLogs: []
    })
    render(<SettingsDialog onClose={() => {}} />)
  }

  function navServerSummary(): string | undefined {
    const item = screen.getByRole('button', { name: 'cwb-server' })
    return item.querySelector('.settings-nav-summary')?.textContent ?? undefined
  }

  afterEach(() => {
    useAppStore.setState({ settingsScope: 'local', connections: [], connectionStates: {} })
  })

  it('server 在跑：左栏摘要「已连接」与右栏状态卡一致', async () => {
    const api = installCwbMock({ connections: [homeConn] })
    vi.mocked(api.getRemoteProxyStatus).mockResolvedValue({
      running: true,
      startedAt: new Date().toISOString(),
      stats: { active: 0, direct: 0, viaProxy: 5, total: 5 }
    })
    mountRemoteScope()
    await waitFor(() => expect(api.getRemoteProxyStatus).toHaveBeenCalledWith('c-home'))
    await waitFor(() => expect(navServerSummary()).toBe('已连接'))
    const dialog = screen.getByRole('dialog', { name: '设置' })
    expect(within(dialog).getByTestId('server-section').textContent).toContain('127.0.0.1:17717')
  })

  it('server 未装/未跑（模式 L home）：左栏摘要「未运行或不可达」与右栏一致——不再误报已连接', async () => {
    const api = installCwbMock({ connections: [homeConn] })
    vi.mocked(api.getRemoteProxyStatus).mockRejectedValue(
      new Error('[cwb:need-server-install] cwb-server unreachable over SSH tunnel (ECONNREFUSED)')
    )
    mountRemoteScope()
    await waitFor(() => expect(api.getRemoteProxyStatus).toHaveBeenCalledWith('c-home'))
    await waitFor(() => expect(navServerSummary()).toBe('未运行或不可达'))
    const dialog = screen.getByRole('dialog', { name: '设置' })
    expect(within(dialog).getByTestId('server-section').textContent).toContain('未运行或不可达')
  })

  it('server 健康但代理子系统未启动（home 0.2.2 实况）：状态卡判定为已连接——running 字段只是可选代理开关', async () => {
    // 2026-12-13 用户报告：安装日志「already healthy」而状态卡「未运行或不可达」——
    // proxy.status 帧能应答即 server 可达；running:false 只是 VM 侧可选代理子系统默认停止
    const api = installCwbMock({ connections: [homeConn] })
    vi.mocked(api.getRemoteProxyStatus).mockResolvedValue({
      running: false,
      stats: { total: 0, active: 0, direct: 0, viaProxy: 0 }
    })
    mountRemoteScope()
    await waitFor(() => expect(api.getRemoteProxyStatus).toHaveBeenCalledWith('c-home'))
    await waitFor(() => expect(navServerSummary()).toBe('已连接'))
    const card = within(screen.getByRole('dialog', { name: '设置' })).getByTestId('server-section')
    expect(card.textContent).toContain('127.0.0.1:17717')
    expect(card.textContent).toContain('已连接')
    expect(card.textContent).toContain('代理子系统未启动')
    expect(card.textContent).not.toContain('未运行或不可达')
    // server 在 = 重装/升级按钮（非 primary 安装）
    expect(within(card).getByRole('button', { name: '重装/升级' })).toBeDefined()
  })

  it('本机作用域：server 节不存在，不发起探活', async () => {
    const api = installCwbMock()
    useAppStore.setState({ settingsScope: 'local', settingsOpen: true })
    render(<SettingsDialog onClose={() => {}} />)
    await waitFor(() => expect(screen.getByRole('dialog', { name: '设置' })).toBeDefined())
    expect(api.getRemoteProxyStatus).not.toHaveBeenCalled()
  })
})

async function renderApp(): Promise<CwbApiMock> {
  const api = installCwbMock({ projects: [project], tasks: [taskA, taskB] })
  render(<App />)
  await waitFor(() => expect(document.querySelector('li[data-task-id="t-s1"]')).toBeDefined())
  return api
}

/** 打开设置：点展开侧栏「设置」按钮（rail ⚙ 入口在 sidebar.test 另有专门用例） */
async function openSettings(): Promise<ReturnType<typeof within>> {
  fireEvent.click(screen.getByRole('button', { name: '设置' }))
  const dialog = await screen.findByRole('dialog', { name: '设置' })
  return within(dialog)
}

/** S14 双栏：点左栏导航切到指定分类（右栏条件渲染——非当前 section 不在 DOM，
 * 非外观用例先切再交互；label 即导航按钮 aria-label，精确名可达） */
function gotoSection(s: ReturnType<typeof within>, label: string): void {
  const btn = s.queryByRole('button', { name: label })
  if (btn !== null && btn !== undefined) {
    fireEvent.click(btn)
    return
  }
  // v2.4.2：providers/cli 从左栏收敛进 Agent 标签，测试经 openSettings 直达
  const ids: Record<string, 'cli' | 'providers'> = { 'claude CLI': 'cli', '模型服务': 'providers' }
  const section = ids[label]
  if (section !== undefined) {
    act(() => useAppStore.getState().openSettings(section))
  } else {
    throw new Error(`no settings section for label: ${label}`)
  }
}

/** 向所有已注册 onCliOutput 回调注入事件（CliOutputView 订阅） */
function fireCliOutput(
  api: CwbApiMock,
  e: { commandId: string; data?: string; type?: 'exit'; exitCode?: number }
): void {
  act(() => {
    for (const cb of api.cliOutputCallbacks) cb(e)
  })
}

/** 直连 openTask（确定性，绕开单击判别；running 任务不触发自动恢复） */
function openTab(id: string): void {
  act(() => {
    useAppStore.getState().openTask(id)
  })
}

// ── 外观（迁自 About/theme.test：三选 radio + 终端跟随开关） ──────────────

describe('外观：主题三选 + 终端跟随', () => {
  it('radio 三选：dataset.theme 与 localStorage("cwb-theme") 联动；system 经 matchMedia 解析', async () => {
    const api = await renderApp()
    const s = await openSettings()
    // 默认 dark（无存储值回 dark）
    expect((s.getByRole('radio', { name: '深色' }) as HTMLInputElement).checked).toBe(true)

    fireEvent.click(s.getByRole('radio', { name: '浅色' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(window.localStorage.getItem('cwb-theme')).toBe('light')
    // v2.6.1 同步 main（uiTheme）：原生标题栏/输入法候选框随 nativeTheme 跟随界面主题
    expect(vi.mocked(api.setAppSettings)).toHaveBeenCalledWith({ uiTheme: 'light' })

    fireEvent.click(s.getByRole('radio', { name: '深色' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem('cwb-theme')).toBe('dark')
    expect(vi.mocked(api.setAppSettings)).toHaveBeenCalledWith({ uiTheme: 'dark' })

    // 跟随系统：setTheme 内经 matchMedia 解析（mock matches 切换验证两分支）
    const original = window.matchMedia
    const mm = vi.fn().mockReturnValue({ matches: true })
    window.matchMedia = mm as unknown as typeof window.matchMedia
    try {
      fireEvent.click(s.getByRole('radio', { name: '跟随系统' }))
      expect(document.documentElement.dataset.theme).toBe('dark')
      expect(window.localStorage.getItem('cwb-theme')).toBe('system')
      expect(mm).toHaveBeenCalled()
      mm.mockReturnValue({ matches: false })
      fireEvent.click(s.getByRole('radio', { name: '深色' })) // 先离开 system 再回
      fireEvent.click(s.getByRole('radio', { name: '跟随系统' }))
      expect(document.documentElement.dataset.theme).toBe('light')
    } finally {
      window.matchMedia = original
    }
  })

  it('「终端跟随界面主题」checkbox：默认不勾；勾选/取消写 store + 持久化', async () => {
    await renderApp()
    const s = await openSettings()
    const cb = s.getByRole('checkbox', { name: '终端跟随界面主题' }) as HTMLInputElement
    expect(cb.checked).toBe(false)
    fireEvent.click(cb)
    expect(useAppStore.getState().termFollowsTheme).toBe(true)
    expect(window.localStorage.getItem('cwb-term-theme-follow')).toBe('1')
    fireEvent.click(cb)
    expect(useAppStore.getState().termFollowsTheme).toBe(false)
    expect(window.localStorage.getItem('cwb-term-theme-follow')).toBe('0')
  })
})

// ── 终端：字号 stepper（changeFontSize 通路）+ 字体族 select（changeFontFamily） ──

describe('终端：字号 stepper 与字体族 select', () => {
  it('字号 stepper：输入 18 → changeFontSize 通路（persist + options + 活动 ptyResize）', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, '通用') // v1.4 四页合并为通用
    openTab('t-s1')
    const term = await waitFor(() => {
      const t = terminalCache.get('t-s1')
      expect(t).toBeDefined()
      return t!
    })
    vi.mocked(api.ptyResize).mockClear()

    fireEvent.change(s.getByLabelText('终端字号'), { target: { value: '18' } })
    expect(term.options.fontSize).toBe(18)
    expect(window.localStorage.getItem('cwb-font-size')).toBe('18')
    expect((s.getByLabelText('终端字号') as HTMLInputElement).value).toBe('18')
    expect(api.ptyResize).toHaveBeenCalledWith('t-s1', term.cols, term.rows)
  })

  it('字体族 select：Consolas → options.fontFamily + persist + 活动 ptyResize', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, '通用') // v1.4 四页合并为通用
    openTab('t-s1')
    const term = await waitFor(() => {
      const t = terminalCache.get('t-s1')
      expect(t).toBeDefined()
      return t!
    })
    expect(term.options.fontFamily).toBe('Cascadia Mono') // 默认（白名单回退）

    vi.mocked(api.ptyResize).mockClear()
    fireEvent.change(s.getByLabelText('终端字体'), { target: { value: 'Consolas' } })
    expect(term.options.fontFamily).toBe('Consolas')
    expect(window.localStorage.getItem('cwb-font-family')).toBe('Consolas')
    expect(api.ptyResize).toHaveBeenCalledWith('t-s1', term.cols, term.rows)
  })

  it('loadFontFamily：缺失/白名单外回 Cascadia Mono；新实例采用持久化值', async () => {
    expect(loadFontFamily()).toBe('Cascadia Mono')
    window.localStorage.setItem('cwb-font-family', 'Comic Sans') // 白名单外
    expect(loadFontFamily()).toBe('Cascadia Mono')

    await renderApp()
    window.localStorage.setItem('cwb-font-family', 'Cascadia Code')
    openTab('t-s1')
    await waitFor(() => expect(terminalCache.get('t-s1')).toBeDefined())
    expect(terminalCache.get('t-s1')!.options.fontFamily).toBe('Cascadia Code')
  })
})

// ── 通知（迁自 About） ────────────────────────────────────────────────────

describe('通知设置（v0.5④N，迁自 About）', () => {
  it('getNotifyConfig 预填；保存 → setNotifyWebhook(url, true) 参数断言', async () => {
    const api = await renderApp()
    vi.mocked(api.getNotifyConfig).mockResolvedValue({
      url: 'https://qyapi.weixin.qq.com/hook',
      enabled: false,
      channel: 'wecom'
    })
    const s = await openSettings()
    gotoSection(s, 'Webhook 通知')
    const urlInput = (await s.findByLabelText('webhook URL')) as HTMLInputElement
    expect(urlInput.value).toBe('https://qyapi.weixin.qq.com/hook')
    expect((s.getByRole('checkbox', { name: '启用' }) as HTMLInputElement).checked).toBe(false)

    fireEvent.change(urlInput, { target: { value: 'https://qyapi.weixin.qq.com/hook2' } })
    fireEvent.click(s.getByRole('checkbox', { name: '启用' }))
    fireEvent.click(s.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(api.setNotifyWebhook).toHaveBeenCalledWith('https://qyapi.weixin.qq.com/hook2', true, undefined) // v1.7.0 第三参=cid（本机=undefined）
    )
    expect(await s.findByText('已保存')).toBeDefined()
  })

  it('测试推送：成功/失败结果行内显示；URL 为空时禁用', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, 'Webhook 通知')
    const urlInput = (await s.findByLabelText('webhook URL')) as HTMLInputElement
    expect(
      (s.getByRole('button', { name: '测试推送' }) as HTMLButtonElement).disabled
    ).toBe(true) // 空 URL 禁用

    fireEvent.change(urlInput, { target: { value: 'https://hook' } })
    const testBtn = s.getByRole('button', { name: '测试推送' }) as HTMLButtonElement
    expect(testBtn.disabled).toBe(false)
    fireEvent.click(testBtn)
    await waitFor(() => expect(api.sendTestNotify).toHaveBeenCalledTimes(1))
    expect(await s.findByText('测试推送成功')).toBeDefined()

    vi.mocked(api.sendTestNotify).mockResolvedValue({ ok: false, error: 'timeout' })
    fireEvent.click(s.getByRole('button', { name: '测试推送' }))
    expect(await s.findByText('测试推送失败：timeout')).toBeDefined()
  })
})

// ── v1.4 模型服务（provider 档案 CRUD + 默认切换） ────────────────────────

describe('模型服务（v1.4 providers）', () => {
  const glm = {
    id: 'p-glm',
    name: 'GLM',
    format: 'anthropic' as const,
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    apiKey: 'sk-glm',
    models: ['glm-4.6', 'glm-4.5-air'],
    defaultModel: 'glm-4.6'
  }
  const gw = {
    id: 'p-gw',
    name: '公司网关',
    format: 'openai' as const,
    baseUrl: 'https://gw.example/anthropic',
    apiKey: 'k2',
    models: [],
  }

  it('列表预填（格式徽标/默认标记/URL）；编辑 → 改名保存 payload 断言', async () => {
    const api = await renderApp()
    vi.mocked(api.listProviders).mockResolvedValue({
      providers: [glm, gw],
      defaultProviderId: 'p-glm'
    })
    const s = await openSettings()
    gotoSection(s, '模型服务')

    // 左栏摘要会显示默认 provider 名（GLM 出现两次）——行内断言经 URL title 定位行
    const glmRow = (await s.findByTitle('https://open.bigmodel.cn/api/anthropic')).closest('li') as HTMLElement
    expect(within(glmRow).getByText('GLM')).toBeDefined()
    expect(within(glmRow).getByText('Anthropic')).toBeDefined() // 格式徽标
    expect(within(glmRow).getByText('默认')).toBeDefined() // 默认标记
    const gwRow = s.getByTitle('https://gw.example/anthropic').closest('li') as HTMLElement
    expect(within(gwRow).getByText('公司网关')).toBeDefined()
    expect(within(gwRow).getByText('OpenAI 兼容')).toBeDefined()

    // 编辑 GLM：改名为 GLM-2 → 保存（payload 含原 id 与模型列表）
    fireEvent.click(within(glmRow).getByRole('button', { name: '编辑' }))
    const nameInput = (await s.findByLabelText('名称')) as HTMLInputElement
    expect(nameInput.value).toBe('GLM')
    fireEvent.change(nameInput, { target: { value: 'GLM-2' } })
    fireEvent.click(s.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(api.saveProvider).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.saveProvider).mock.calls[0][0]).toMatchObject({
      id: 'p-glm',
      name: 'GLM-2',
      format: 'anthropic',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      models: ['glm-4.6', 'glm-4.5-air'],
      defaultModel: 'glm-4.6'
    })
  })

  it('新增：空名/空 URL 禁用保存；models 单行一模型逐行录入（含 1M 声明）后提交', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, '模型服务')

    fireEvent.click(await s.findByRole('button', { name: '新增 provider' }))
    const saveBtn = (await s.findByRole('button', { name: '保存' })) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true) // 空名/空 URL 禁用

    fireEvent.change(s.getByLabelText('名称'), { target: { value: 'Kimi' } })
    fireEvent.change(s.getByLabelText('API 端点'), {
      target: { value: 'https://api.moonshot.cn/anthropic' }
    })
    fireEvent.change(s.getByLabelText('API Key'), { target: { value: 'sk-kimi' } })
    fireEvent.click(s.getByRole('button', { name: '添加模型' }))
    fireEvent.click(s.getByRole('button', { name: '添加模型' }))
    const nameInputs = s.getAllByLabelText('模型名')
    fireEvent.change(nameInputs[0], { target: { value: ' kimi-k2 ' } })
    fireEvent.change(nameInputs[1], { target: { value: 'kimi-latest' } })
    fireEvent.click(s.getAllByLabelText('1M 上下文')[0]) // 声明 kimi-k2 支持 1M
    expect((saveBtn as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(saveBtn)
    await waitFor(() => expect(api.saveProvider).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.saveProvider).mock.calls[0][0]).toMatchObject({
      name: 'Kimi',
      baseUrl: 'https://api.moonshot.cn/anthropic',
      apiKey: 'sk-kimi',
      apiKeyType: 'auth_token',
      models: ['kimi-k2', 'kimi-latest'],
      models1M: ['kimi-k2']
    })
  })

  it('设为默认 / 删除（confirm 确认）；保存失败错误行内展示', async () => {
    const api = await renderApp()
    vi.mocked(api.listProviders).mockResolvedValue({ providers: [glm, gw] })
    const s = await openSettings()
    gotoSection(s, '模型服务')
    await s.findByText('GLM')

    // 设为默认（无默认时两行都显示该按钮；点公司网关行内按钮）
    fireEvent.click(
      within(s.getByText('公司网关').closest('li') as HTMLElement).getByRole('button', { name: '设为默认' })
    )
    await waitFor(() =>
      expect(api.setDefaultProvider).toHaveBeenCalledWith('p-gw', undefined) // v1.7.0 cid
    )

    // 删除：ConfirmDialog 取消 → 不调；确认 → 调
    fireEvent.click(
      within(s.getByText('GLM').closest('li') as HTMLElement).getByRole('button', { name: '移除' })
    )
    const cancelDlg = screen.getByRole('alertdialog')
    fireEvent.click(within(cancelDlg).getByRole('button', { name: '取消' }))
    expect(api.removeProvider).not.toHaveBeenCalled()

    fireEvent.click(
      within(s.getByText('GLM').closest('li') as HTMLElement).getByRole('button', { name: '移除' })
    )
    const confirmDlg = screen.getByRole('alertdialog')
    fireEvent.click(within(confirmDlg).getByRole('button', { name: '移除' }))
    await waitFor(() => expect(api.removeProvider).toHaveBeenCalledWith('p-glm', undefined))

    // 保存失败（main 校验拒绝）→ inline-error
    vi.mocked(api.saveProvider).mockRejectedValue(new Error('API 端点必须是 http(s) URL'))
    fireEvent.click(s.getByRole('button', { name: '新增 provider' }))
    fireEvent.change(s.getByLabelText('名称'), { target: { value: 'X' } })
    fireEvent.change(s.getByLabelText('API 端点'), {
      target: { value: 'https://x' }
    })
    fireEvent.click(s.getByRole('button', { name: '保存' }))
    expect(await s.findByText('API 端点必须是 http(s) URL')).toBeDefined()
  })

  it('v1.4 JSON 直编：行内「JSON」直达 → textarea 预填档案 JSON → 改名保存（models 数组原样）', async () => {
    const api = await renderApp()
    vi.mocked(api.listProviders).mockResolvedValue({ providers: [glm] })
    const s = await openSettings()
    gotoSection(s, '模型服务')
    await s.findByText('GLM')

    fireEvent.click(
      within(s.getByTitle('https://open.bigmodel.cn/api/anthropic').closest('li') as HTMLElement).getByRole('button', { name: 'JSON' })
    )
    const area = (await s.findByLabelText('JSON')) as HTMLTextAreaElement
    const shown = JSON.parse(area.value) as Record<string, unknown>
    expect(shown).toMatchObject({ id: 'p-glm', name: 'GLM', models: ['glm-4.6', 'glm-4.5-air'] })

    // 直改 JSON：改名 + 增模型 → 保存 → payload 与 JSON 同形（数组未拆散）
    const edited = { ...shown, name: 'GLM-2', models: [...(shown['models'] as string[]), 'glm-air'] }
    fireEvent.change(area, { target: { value: JSON.stringify(edited, null, 2) } })
    fireEvent.click(s.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(api.saveProvider).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.saveProvider).mock.calls[0][0]).toMatchObject({
      id: 'p-glm',
      name: 'GLM-2',
      models: ['glm-4.6', 'glm-4.5-air', 'glm-air']
    })
  })

  it('v1.4 JSON 直编：语法错误行内提示且不提交；表单⇄JSON 切换互通（JSON 改动回表单可见）', async () => {
    const api = await renderApp()
    vi.mocked(api.listProviders).mockResolvedValue({ providers: [glm] })
    const s = await openSettings()
    gotoSection(s, '模型服务')
    await s.findByText('GLM')

    // 表单 → JSON 切换（序列化当前表单）
    fireEvent.click(
      within(s.getByText('GLM').closest('li') as HTMLElement).getByRole('button', { name: '编辑' })
    )
    fireEvent.click(s.getByRole('tab', { name: 'JSON' }))
    const area = (await s.findByLabelText('JSON')) as HTMLTextAreaElement

    // 语法错误 → 不提交 + 行内 JSON 解析失败
    fireEvent.change(area, { target: { value: '{broken' } })
    fireEvent.click(s.getByRole('button', { name: '保存' }))
    expect(await s.findByText(/JSON 解析失败/)).toBeDefined()
    expect(api.saveProvider).not.toHaveBeenCalled()

    // 修好并切回表单：JSON 里的改动回填到表单字段
    fireEvent.change(area, {
      target: { value: JSON.stringify({ id: 'p-glm', name: 'GLM-3', format: 'anthropic', baseUrl: 'https://g', apiKey: 'k', models: ['m1'], proxyUrl: 'http://127.0.0.1:7890' }) }
    })
    fireEvent.click(s.getByRole('tab', { name: '表单' }))
    expect((s.getByLabelText('名称') as HTMLInputElement).value).toBe('GLM-3')
    expect((s.getAllByLabelText('模型名')[0] as HTMLInputElement).value).toBe('m1')
  })

  it('v1.4 网络代理（anthropic 原生需开代理，照搬 cc-switch）：字段随格式显隐；填写随保存提交', async () => {
    const api = await renderApp()
    vi.mocked(api.listProviders).mockResolvedValue({ providers: [glm] })
    const s = await openSettings()
    gotoSection(s, '模型服务')

    // 编辑 anthropic 档案 → 代理字段可见
    fireEvent.click(
      within(s.getByTitle('https://open.bigmodel.cn/api/anthropic').closest('li') as HTMLElement).getByRole('button', { name: '编辑' })
    )
    const proxyInput = (await s.findByLabelText('网络代理')) as HTMLInputElement
    fireEvent.change(proxyInput, { target: { value: 'http://127.0.0.1:7890' } })
    fireEvent.click(s.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(api.saveProvider).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.saveProvider).mock.calls[0][0]).toMatchObject({
      id: 'p-glm',
      proxyUrl: 'http://127.0.0.1:7890'
    })

    // 切 openai 格式 → 代理/档位组常驻置灰（零跳动；配置保留）
    fireEvent.click(s.getByRole('button', { name: '新增 provider' }))
    fireEvent.change(s.getByLabelText('名称'), { target: { value: 'G' } })
    fireEvent.change(s.getByLabelText('API 端点'), { target: { value: 'https://g' } })
    fireEvent.change(s.getByLabelText('端点格式'), { target: { value: 'openai' } })
    const proxyInOpenai = s.getByLabelText('网络代理')
    expect(proxyInOpenai.closest('.fmt-block')?.getAttribute('aria-disabled')).toBe('true')
    expect(s.getByText(/OpenAI 兼容格式：协议转换由网关承担/)).toBeDefined()
  })

  it('v1.4 模型探测：成功合并预设列表（去重保序）；失败行内提示', async () => {
    const api = await renderApp()
    vi.mocked(api.listProviders).mockResolvedValue({ providers: [glm] })
    // v2.2.5：探测改走草稿通道（当前表单参数）
    vi.mocked(api.probeProviderModelsDraft).mockResolvedValue({ ok: true, models: ['glm-4.6', 'glm-4.7'] })
    const s = await openSettings()
    gotoSection(s, '模型服务')
    fireEvent.click(
      within(s.getByTitle('https://open.bigmodel.cn/api/anthropic').closest('li') as HTMLElement).getByRole('button', { name: '编辑' })
    )

    fireEvent.click(await s.findByRole('button', { name: '探测模型' }))
    expect(await s.findByText('探测到 2 个模型')).toBeDefined()
    // 草稿参数=表单现值（端点/Key/格式/鉴权形态）
    expect(vi.mocked(api.probeProviderModelsDraft).mock.calls[0]![0]).toMatchObject({
      baseUrl: 'https://open.bigmodel.cn/api/anthropic'
    })
    const rowNames = s
      .getAllByLabelText('模型名')
      .map((el: HTMLElement) => (el as HTMLInputElement).value)
    expect(rowNames).toEqual(['glm-4.6', 'glm-4.5-air', 'glm-4.7']) // 已有行不动 + 新增追加

    // 失败 → 行内错误
    vi.mocked(api.probeProviderModelsDraft).mockResolvedValue({ ok: false, error: 'HTTP 401' })
    fireEvent.click(s.getByRole('button', { name: '探测模型' }))
    expect(await s.findByText('探测失败：HTTP 401')).toBeDefined()
  })

  it('v2.2.5 新增 provider：不保存直接用当前输入参数探测（缺参数禁用+提示）', async () => {
    const api = await renderApp()
    vi.mocked(api.listProviders).mockResolvedValue({ providers: [] })
    vi.mocked(api.probeProviderModelsDraft).mockResolvedValue({ ok: true, models: ['m-1'] })
    const s = await openSettings()
    gotoSection(s, '模型服务')
    fireEvent.click(s.getByRole('button', { name: '新增 provider' }))
    // 初始缺参数 → 探测按钮禁用（title 提示）
    const probeBtn = s.getByRole('button', { name: '探测模型' }) as HTMLButtonElement
    expect(probeBtn.disabled).toBe(true)
    expect(s.getByTitle('请先填写端点地址与 API Key 再探测')).toBeDefined()
    // 填参 → 探测可用 → 草稿探测（未保存，不带 id）
    fireEvent.change(s.getByLabelText('API 端点'), { target: { value: 'https://gw.example/api' } })
    fireEvent.change(s.getByLabelText('API Key'), { target: { value: 'sk-draft-123' } })
    await waitFor(() => expect((s.getByRole('button', { name: '探测模型' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(s.getByRole('button', { name: '探测模型' }))
    expect(await s.findByText('探测到 1 个模型')).toBeDefined()
    expect(api.probeProviderModelsDraft).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://gw.example/api', apiKey: 'sk-draft-123', format: 'anthropic' }),
      undefined
    )
    expect(api.saveProvider).not.toHaveBeenCalled() // 全程未保存
  })

  it('v1.4.1 档位映射：从预设模型行下拉选择（含 1M 标注）；保存 payload 带 slotModels', async () => {
    const api = await renderApp()
    vi.mocked(api.listProviders).mockResolvedValue({ providers: [glm] })
    const s = await openSettings()
    gotoSection(s, '模型服务')
    fireEvent.click(
      within(s.getByTitle('https://open.bigmodel.cn/api/anthropic').closest('li') as HTMLElement).getByRole('button', { name: '编辑' })
    )

    // 先补一行声明 1M 的模型（glm-5[1m]），档位下拉应出现带（1M）标注的选项
    fireEvent.click(s.getByRole('button', { name: '添加模型' }))
    const nameInputs = s.getAllByLabelText('模型名')
    fireEvent.change(nameInputs[nameInputs.length - 1], { target: { value: 'glm-5[1m]' } })
    fireEvent.click(s.getAllByLabelText('1M 上下文')[nameInputs.length - 1])
    expect(s.getAllByText('glm-5[1m]（1M）').length).toBeGreaterThan(0)

    fireEvent.change(await s.findByLabelText('Sonnet'), { target: { value: 'glm-4.6' } })
    fireEvent.change(s.getByLabelText('Opus'), { target: { value: 'glm-4.5-air' } })
    fireEvent.change(s.getByLabelText('Fable'), { target: { value: 'glm-5[1m]' } })
    fireEvent.click(s.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(api.saveProvider).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.saveProvider).mock.calls[0][0]).toMatchObject({
      id: 'p-glm',
      models: ['glm-4.6', 'glm-4.5-air', 'glm-5[1m]'],
      models1M: ['glm-5[1m]'],
      slotModels: { sonnet: 'glm-4.6', opus: 'glm-4.5-air', fable: 'glm-5[1m]' } // haiku 空省略
    })

    // openai 格式 → 档位组常驻置灰（配置保留不丢）
    fireEvent.click(s.getByRole('button', { name: '新增 provider' }))
    fireEvent.change(s.getByLabelText('名称'), { target: { value: 'G' } })
    fireEvent.change(s.getByLabelText('API 端点'), { target: { value: 'https://g' } })
    fireEvent.change(s.getByLabelText('端点格式'), { target: { value: 'openai' } })
    const slotInOpenai = s.getByLabelText('Sonnet')
    expect(slotInOpenai.closest('.fmt-block')?.getAttribute('aria-disabled')).toBe('true')
  })
})

// ── claude CLI（迁自 About：版本/检查更新/更新/安装） ──────────────────────

describe('claude CLI（迁自 About）', () => {
  it('版本+实际路径显示（getClaudeVersionInfo 实调）', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, 'claude CLI')
    expect(api.getClaudeVersionInfo).toHaveBeenCalledTimes(1)
    expect(await s.findByText('版本 2.1.301')).toBeDefined() // mock 默认返回
    expect(s.getByText('路径 C:\\claude.cmd')).toBeDefined()
  })

  it('检查更新 → 显示当前/最新/可更新 → 点「更新」→ runCliCommand("claude update")；输出追加+exit 提示+关闭 killCliCommand', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, 'claude CLI')
    fireEvent.click(s.getByRole('button', { name: '检查更新' }))
    expect(await s.findByText(/当前 2\.1\.301 · 最新 2\.1\.304 · 可更新/)).toBeDefined()

    fireEvent.click(s.getByRole('button', { name: '更新' }))
    await waitFor(() => expect(api.runCliCommand).toHaveBeenCalledWith('claude update', undefined))
    // mock runCliCommand 返回 {commandId:'cmd-test'} → onCliOutput 输出区追加
    await waitFor(() => expect(s.getByRole('log')).toBeDefined())
    fireCliOutput(api, { commandId: 'cmd-test', data: 'Updating claude code...\n' })
    await waitFor(() => expect(s.getByRole('log').textContent).toContain('Updating claude code'))
    // exit → 退出码 + 生效提示
    fireCliOutput(api, { commandId: 'cmd-test', type: 'exit', exitCode: 0 })
    await waitFor(() =>
      expect(s.getByText(/已完成（退出码 0）——新任务生效，旧任务恢复（resume）后生效/)).toBeDefined()
    )
    // 完成后刷新版本信息（spec T9）
    await waitFor(() => expect(api.getClaudeVersionInfo).toHaveBeenCalled())

    // 关闭弹窗 → killCliCommand 防孤儿
    fireEvent.click(s.getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(api.killCliCommand).toHaveBeenCalledWith('cmd-test'))
  })

  it('v1.1.0 检查更新同时展示 claude CLI 更新说明（区间条目 + 失败降级提示）', async () => {
    const api = await renderApp()
    vi.mocked(api.getClaudeChangelog).mockResolvedValue({
      notes: [
        { version: '2.1.304', items: ['新增 --foo 参数', '修复启动卡顿'] },
        { version: '2.1.303', items: ['小修'] }
      ]
    })
    const s = await openSettings()
    gotoSection(s, 'claude CLI')
    fireEvent.click(s.getByRole('button', { name: '检查更新' }))
    await waitFor(() =>
      expect(api.getClaudeChangelog).toHaveBeenCalledWith('2.1.301', '2.1.304')
    )
    expect(await s.findByText('v2.1.304')).toBeDefined()
    expect(s.getByText('新增 --foo 参数')).toBeDefined()
    expect(s.getByText('v2.1.303')).toBeDefined()

    // 双路失败 → 明确降级提示（不静默）
    vi.mocked(api.getClaudeChangelog).mockResolvedValue({ notes: [], error: 'HTTP 403' })
    fireEvent.click(s.getByRole('button', { name: '检查更新' }))
    expect(await s.findByText(/更新说明获取失败：HTTP 403/)).toBeDefined()
  })

  it('已是最新：upToDate=true → 无「更新」按钮；degraded → 降级提示', async () => {
    const api = await renderApp()
    vi.mocked(api.checkClaudeUpdate).mockResolvedValue({
      current: '2.1.301',
      latest: '2.1.301',
      upToDate: true
    })
    const s = await openSettings()
    gotoSection(s, 'claude CLI')
    fireEvent.click(s.getByRole('button', { name: '检查更新' }))
    expect(await s.findByText(/已是最新/)).toBeDefined()
    expect(s.queryByRole('button', { name: '更新' })).toBeNull()

    // degraded（无 node 环境）：显示降级提示
    vi.mocked(api.checkClaudeUpdate).mockResolvedValue({
      current: '2.1.301',
      latest: '',
      upToDate: false,
      degraded: true
    })
    fireEvent.click(s.getByRole('button', { name: '检查更新' }))
    expect(await s.findByText(/未检测到 node 环境/)).toBeDefined()
  })

  it('未安装：显示安装区；选 npm → 二次确认（完整命令）→ installClaudeCli("npm")', async () => {
    const api = await renderApp()
    vi.mocked(api.getClaudeVersionInfo).mockResolvedValue({ version: '', path: '' })
    const s = await openSettings()
    gotoSection(s, 'claude CLI')
    expect(await s.findByText('未安装 claude CLI')).toBeDefined()
    expect(s.queryByRole('button', { name: '检查更新' })).toBeNull() // 未装不查更新

    fireEvent.click(s.getByRole('radio', { name: /npm 安装/ }))
    fireEvent.click(s.getByRole('button', { name: '下载安装' }))
    const npmDlg = screen.getByRole('alertdialog')
    // spec R5：确认框完整展示命令
    expect(npmDlg.textContent).toContain('npm install -g @anthropic-ai/claude-code')
    fireEvent.click(within(npmDlg).getByRole('button', { name: '下载安装' }))
    await waitFor(() =>
      expect(api.installClaudeCli).toHaveBeenCalledWith('npm', undefined) // v1.7.0 cid
    )

    // 原生安装器（默认）：确认展示 irm 模板
    vi.mocked(api.installClaudeCli).mockClear()
    fireEvent.click(s.getByRole('radio', { name: /原生安装器/ }))
    fireEvent.click(s.getByRole('button', { name: '下载安装' }))
    const nativeDlg = screen.getByRole('alertdialog')
    expect(nativeDlg.textContent).toContain('irm https://claude.ai/install.ps1')
    fireEvent.click(within(nativeDlg).getByRole('button', { name: '下载安装' }))
    await waitFor(() => expect(api.installClaudeCli).toHaveBeenCalledWith('native', undefined))
  })

  it('二次确认取消 → installClaudeCli 不被调用', async () => {
    const api = await renderApp()
    vi.mocked(api.getClaudeVersionInfo).mockResolvedValue({ version: '', path: '' })
    const s = await openSettings()
    gotoSection(s, 'claude CLI')
    await s.findByText('未安装 claude CLI')
    fireEvent.click(s.getByRole('button', { name: '下载安装' }))
    const dlg = screen.getByRole('alertdialog')
    fireEvent.click(within(dlg).getByRole('button', { name: '取消' }))
    await new Promise((r) => setTimeout(r, 0))
    expect(api.installClaudeCli).not.toHaveBeenCalled()
  })
})

// ── 应用更新（v1.1.0：检测/changelog 展示/下载升级 + 侧栏角标；
//    v1.2.2 并入「关于」分类——身份与更新同页） ─────────────────────────────

describe('应用更新（「关于」分类内）', () => {
  it('检查更新 → 可更新：版本对比 + CHANGELOG 区间展示 + 下载→就绪→重启并升级链路', async () => {
    const api = installCwbMock({ projects: [project], tasks: [taskA] })
    vi.mocked(api.checkAppUpdate).mockResolvedValue({
      current: '1.1.0',
      latest: '1.2.0',
      upToDate: false,
      notes: [
        { version: '1.2.0', items: ['新功能甲', '修复乙'] },
        { version: '1.1.9', items: ['小修'] }
      ]
    })
    render(<App />)
    const s = await openSettings()
    gotoSection(s, '关于')
    fireEvent.click(s.getByRole('button', { name: '检查更新' }))
    expect(await s.findByText(/最新 v1.2.0 · 可更新/)).toBeDefined()
    expect(s.getByText('v1.2.0')).toBeDefined()
    expect(s.getByText('新功能甲')).toBeDefined()
    expect(s.getByText('v1.1.9')).toBeDefined()
    expect(s.queryByText('已是最新')).toBeNull()

    // 下载 → 进度事件 ready → 「立即升级」出现；确认框取消则不 install
    fireEvent.click(s.getByRole('button', { name: '下载更新' }))
    await waitFor(() => expect(api.downloadAppUpdate).toHaveBeenCalled())
    act(() => {
      for (const cb of api.appUpdateProgressCallbacks) cb({ phase: 'ready' })
    })
    const installBtn = await s.findByRole('button', { name: '立即升级' })
    fireEvent.click(installBtn)
    const upgradeDlg = screen.getByRole('alertdialog')
    fireEvent.click(within(upgradeDlg).getByRole('button', { name: '取消' }))
    expect(api.installAppUpdate).not.toHaveBeenCalled()
  })

  it('已是最新：显示当前版本说明；侧栏版本按钮出现角标仅在有新版时', async () => {
    const api = installCwbMock({ projects: [project], tasks: [taskA] })
    vi.mocked(api.checkAppUpdate).mockResolvedValue({
      current: '1.1.0',
      latest: '1.1.0',
      upToDate: true,
      notes: [{ version: '1.1.0', items: ['自更新上线'] }]
    })
    render(<App />)
    const s = await openSettings()
    gotoSection(s, '关于')
    fireEvent.click(s.getByRole('button', { name: '检查更新' }))
    expect(await s.findByText(/已是最新/)).toBeDefined()
    expect(s.getByText('自更新上线')).toBeDefined()
    expect(s.queryByRole('button', { name: '下载更新' })).toBeNull()
    // 已是最新 → 侧栏无角标
    expect(screen.queryByTitle(/有新版本/)).toBeNull()

    // 侧栏角标：store 落可更新结果后出现（启动静默检查同路径）
    act(() => {
      useAppStore.getState().setAppUpdateInfo({
        current: '1.1.0',
        latest: '1.2.0',
        upToDate: false,
        notes: []
      })
    })
    expect(screen.getByTitle('有新版本 v1.2.0')).toBeDefined()
  })

  it('自动升级开关（v2.0.1 缺省关）：点击开启写 settings；available 事件落 store；waiting-tasks 显示等待态', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, '关于')
    // v2.0.1（用户指令）：缺省关——默认仅检查不自动升级
    const auto = s.getByRole('checkbox', { name: '有新版本时自动升级' }) as HTMLInputElement
    expect(auto.checked).toBe(false)

    // 自动检查结果经进度事件送到界面（无需用户点「检查更新」）
    act(() => {
      for (const cb of api.appUpdateProgressCallbacks) {
        cb({
          phase: 'available',
          info: { current: '1.2.1', latest: '1.3.0', upToDate: false, notes: [{ version: '1.3.0', items: ['自动升级'] }] }
        })
      }
    })
    expect(await s.findByText(/最新 v1.3.0 · 可更新/)).toBeDefined()
    expect(s.getByText('自动升级')).toBeDefined()

    // 有任务在跑 → 等待态文案（含数量）
    act(() => {
      for (const cb of api.appUpdateProgressCallbacks) cb({ phase: 'waiting-tasks', count: 2 })
    })
    expect((await s.findAllByRole('status')).some((el: HTMLElement) => el.textContent === '更新已就绪，等待 2 个任务结束后自动升级')).toBe(true)
    // 就绪后按钮变成「立即升级」（自动路径会自动执行，这是手动兜底）
    expect(s.getByRole('button', { name: '立即升级' })).toBeDefined()

    // v2.0.1：缺省关——点击=开启（写 true）；此前缺省开点击写 false 的口径已过时
    fireEvent.click(auto)
    await waitFor(() => expect(api.setAppSettings).toHaveBeenCalledWith({ autoUpdate: true }))
  })
})

// ── 启动与窗口（第 31-32 法：getAppSettings/setAppSettings） ────────────────

describe('启动与窗口', () => {
  it('getAppSettings 初始化（mock 默认托盘常驻）；选「退出应用」→ setAppSettings({closeToTray:false})', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, '通用')
    // S6 起 getAppSettings 有两个消费方（设置弹窗 + loadSidebarPrefs 侧栏持久化键），
    // 精确 1 次不再成立——断言「已被调用」+ 值初始化语义不变
    await waitFor(() => expect(api.getAppSettings).toHaveBeenCalled())
    expect(
      (s.getByRole('radio', { name: '最小化到托盘（常驻）' }) as HTMLInputElement).checked
    ).toBe(true) // mock 默认 closeToTray=true

    fireEvent.click(s.getByRole('radio', { name: '退出应用' }))
    await waitFor(() => expect(api.setAppSettings).toHaveBeenCalledWith({ closeToTray: false }))
  })

  it('开机自启 checkbox：勾选 → setAppSettings({launchAtLogin:true})', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, '通用')
    fireEvent.click(s.getByRole('checkbox', { name: '开机自启' }))
    await waitFor(() => expect(api.setAppSettings).toHaveBeenCalledWith({ launchAtLogin: true }))
  })
})

// ── 新建任务默认隔离（v0.9⑦ persist；v2.6 单阶段=段选高亮直接创建） ─────────

describe('新建任务默认隔离', () => {
  it('隔离段选「共享项目根目录」→ persist("shared") + createTask isolation:shared；重开段选仍高亮 shared', async () => {
    const api = await renderApp()
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true }) // Ctrl+N 开对话框（当前选中项目）
    const dlg = screen.getByRole('dialog', { name: '新建任务' })
    await within(dlg).findByTestId('nt-presets') // 预置列表异步拉取完成
    const nameInput = within(dlg).getByPlaceholderText('任务名')
    fireEvent.change(nameInput, { target: { value: '隔离记忆' } })
    // 默认（无记录）：worktree 段高亮；单阶段无第二次确认
    expect(within(dlg).getByRole('radio', { name: /独立 Worktree/ }).className).toContain('on')
    fireEvent.click(within(dlg).getByRole('radio', { name: /共享项目根目录/ }))
    fireEvent.click(within(dlg).getByTestId('nt-create'))
    await waitFor(() =>
      expect(api.createTask).toHaveBeenCalledWith('ps2', '隔离记忆', {
        isolation: 'shared',
        presetId: 'preset-cc-switch',
        permissionMode: 'default'
      })
    )
    expect(window.localStorage.getItem('cwb-default-isolation')).toBe('shared')

    // 重开对话框：仍单阶段直显，段选高亮 shared（persist 沿用）
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    const dlg2 = screen.getByRole('dialog', { name: '新建任务' })
    await within(dlg2).findByTestId('nt-presets') // 预置列表异步拉取完成
    expect(within(dlg2).getByPlaceholderText('任务名')).toBeDefined()
    expect(within(dlg2).getByRole('radio', { name: /共享项目根目录/ }).className).toContain('on')
    expect(within(dlg2).getByRole('radio', { name: /独立 Worktree/ }).className).not.toContain('on')
  })
})

// ── 弹窗基线（Escape/关闭——对齐 About/Skills 先例） ────────────────────────

describe('设置弹窗基线', () => {
  it('Escape 关闭（document 级——焦点留在触发按钮场景）', async () => {
    await renderApp()
    await openSettings()
    expect(screen.getByRole('dialog', { name: '设置' })).toBeDefined()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '设置' })).toBeNull())
  })
})

// ── S14 双栏导航（左分类+当前值摘要；右内容条件渲染） ──────────────────────

describe('设置双栏导航（S14；v1.4 终端并入外观）', () => {
  it('默认选中「通用」：主题/终端/通知/启动四组同页可见（v1.4 合并）', async () => {
    await renderApp()
    const s = await openSettings()
    expect(s.getByRole('radio', { name: '深色' })).toBeDefined() // 外观组
    expect(s.getByLabelText('终端字号')).toBeDefined() // 终端组
    // v1.7.0：通知迁独立分类（「Webhook 通知」），通用页不再含 webhook 表单
    expect(s.queryByLabelText('webhook URL')).toBeNull()
    expect(s.getByRole('radio', { name: '退出应用' })).toBeDefined() // 启动组
    expect(s.queryByRole('button', { name: '外观' })).toBeNull() // 旧分类已删
    expect(s.getByRole('button', { name: '通用' }).getAttribute('aria-current')).toBe('true')
    expect(s.queryByRole('button', { name: '模型服务' })).toBeNull()
  })

  it('点「模型服务」导航：内容更替（通用内容消失、aria-current 转移）', async () => {
    await renderApp()
    const s = await openSettings()
    gotoSection(s, '模型服务')
    expect(s.getByRole('button', { name: '新增 provider' })).toBeDefined()
    expect(s.queryByRole('radio', { name: '深色' })).toBeNull()
    expect(s.queryByRole('button', { name: '模型服务' })).toBeNull()
    expect(s.getByRole('button', { name: '通用' }).getAttribute('aria-current')).toBeNull()
  })

  it('左栏当前值摘要：通用含主题+字号、随主题实时更新、cli 版本（v1.4 四页合并后）', async () => {
    await renderApp()
    const s = await openSettings()
    // 通用：主题+字号派生（吸收原外观/终端摘要）
    expect(s.getByRole('button', { name: '通用' }).textContent).toContain('15px')
    expect(s.getByRole('button', { name: '通用' }).textContent).toContain('深色')
    fireEvent.click(s.getByRole('radio', { name: '浅色' }))
    expect(s.getByRole('button', { name: '通用' }).textContent).toContain('浅色')
    // v2.4.2：providers/cli 从左栏收敛，不再有独立导航摘要
    expect(s.queryByRole('button', { name: 'claude CLI' })).toBeNull()
    // 旧分类（外观/通知/启动）已并入通用——左栏不再出现
    expect(s.queryByRole('button', { name: '外观' })).toBeNull()
    expect(s.queryByRole('button', { name: '通知' })).toBeNull()
    expect(s.queryByRole('button', { name: '启动' })).toBeNull()
  })

  it('v1.4 本地代理状态卡：运行中显示端口/统计，停止调 IPC；随应用启动写设置', async () => {
    const api = await renderApp()
    vi.mocked(api.getProxyStatus).mockResolvedValue({
      running: true,
      port: 12700,
      startedAt: new Date(Date.now() - 90_000).toISOString(),
      stats: { total: 12, active: 2, direct: 9, viaProxy: 3 }
    })
    const s = await openSettings()
    gotoSection(s, '代理') // v1.7.0：本地代理自「模型服务」迁独立「代理」分类
    expect(await s.findByText('本地代理')).toBeDefined()
    expect(s.getByText(/127\.0\.0\.1:12700/)).toBeDefined()
    expect(s.getByText(/请求 12/)).toBeDefined()

    // 停止 → stopProxy
    fireEvent.click(s.getByRole('button', { name: '停止' }))
    await waitFor(() => expect(api.stopProxy).toHaveBeenCalledTimes(1))

    // 随应用启动 → setAppSettings({proxyAutoStart:true})
    fireEvent.click(s.getByRole('checkbox', { name: '随应用启动' }))
    await waitFor(() => expect(api.setAppSettings).toHaveBeenCalledWith({ proxyAutoStart: true }))
  })
})

describe('v0.9.3 免费商用字体扩容', () => {
  it('白名单扩至 20+（含 CJK 友好：更纱/霞鹜/Noto CJK）', async () => {
    expect(FONT_FAMILY_WHITELIST.length).toBeGreaterThanOrEqual(20)
    expect(FONT_FAMILY_WHITELIST).toContain('JetBrains Mono')
    expect(FONT_FAMILY_WHITELIST).toContain('Sarasa Mono SC')
    expect(FONT_FAMILY_WHITELIST).toContain('LXGW WenKai Mono')
    expect(FONT_FAMILY_WHITELIST).toContain('Noto Sans Mono CJK SC')
  })

  it('isFontInstalled：jsdom 字体探测 API 不可用 → null（不标注）；白名单校验仍生效', () => {
    // jsdom 无真实字体引擎——check 可能 false 或异常，两种都接受为「可标注」语义
    const r = isFontInstalled('JetBrains Mono')
    expect(r === null || typeof r === 'boolean').toBe(true)
    expect(isFontFamily('JetBrains Mono')).toBe(true)
    expect(isFontFamily('Bookerly')).toBe(false)
  })
})

describe('v0.9.4 字体下拉只显示本机已装（用户指令）', () => {
  it('mock 本机 Cascadia/Consolas/SimSun → 下拉恰含三者，不含未装的 JetBrains Mono', async () => {
    installCwbMock({ projects: [] })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: '设置' }))
    const dialog = await screen.findByRole('dialog', { name: '设置' })
    fireEvent.click(within(dialog).getByRole('button', { name: '通用' }))
    const select = await screen.findByLabelText('终端字体')
    const values = within(select)
      .getAllByRole('option')
      .map((o) => (o as HTMLOptionElement).value)
    expect(values).toContain('Cascadia Mono')
    expect(values).toContain('SimSun-ExtB') // 不在白名单——本机检测追加
    expect(values).not.toContain('JetBrains Mono') // 白名单但未装——不显示
  })
})

describe('v2.1.2 ② 开发视图剔除纯 SSH（设置中心）', () => {
  it('作用域条无纯 SSH 连接 tab（普通连接 tab 仍在）；连接表单固定徽标取代 kind 单选', async () => {
    const dev = makeConnection({ id: 'c1', name: 'VM-Dev' })
    const pure = makeConnection({ id: 'c9', name: '跳板机', kind: 'ssh' })
    installCwbMock({ projects: [project], tasks: [taskA, taskB], connections: [dev, pure] })
    useAppStore.setState({ connections: [dev, pure] })
    render(<App />)
    await waitFor(() => expect(document.querySelector('li[data-task-id="t-s1"]')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '设置' }))
    const dialog = await screen.findByRole('dialog', { name: '设置' })
    // 设置作用域条：纯 SSH 无 tab（增删改在 SSH 视图完成）；普通连接 tab 仍在
    expect(within(dialog).queryByTestId('scope-tab-c9')).toBeNull()
    expect(within(dialog).getByTestId('scope-tab-c1')).toBeDefined()
    // 连接表单：kind 单选移除，固定徽标（conn.kindDevBadge）常驻
    fireEvent.click(within(dialog).getByRole('button', { name: '连接与自检' }))
    await waitFor(() =>
      expect(document.querySelector('.conn-list [data-connection-id="c1"]')).not.toBeNull()
    )
    // v2.1.2 ② 补刀：档案列表同样剔除纯 SSH——设置中心任何角落不见纯 SSH 行
    expect(document.querySelector('.conn-list [data-connection-id="c9"]')).toBeNull()
    const row = document.querySelector('.conn-list [data-connection-id="c1"]') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: '编辑' }))
    const form = await screen.findByRole('form', { name: '远程连接' })
    expect(within(form).getByText('远程开发（claude 任务 + cwb-server）')).toBeDefined()
    expect(within(form).queryByRole('radio', { name: '纯 SSH（仅控制台与文件，不装 claude）' })).toBeNull()
  })
})

// ── v2.3.0 桌面提醒设置块（确认单 1.17=A / 1.19=A；S1b） ─────────────────────
// 本机设置（存本机 settings.json）：挂在「Webhook 通知」分类内、远程作用域 LockedGate 之外。
// zh 文案里桌面提醒「等待答复」与推送事件「等待答复」同名（en 为「Turn failed」）——
// 查开关一律先 within(getByTestId('desktop-notify')) 收窄；整页按名查会命中两个。

describe('v2.3.0 桌面提醒设置块（确认单 1.17 / 1.19）', () => {
  const DEFAULTS = defaultDesktopNotifyFlags()
  /** 展示顺序：等待答复 / 异常结束 / 本轮完成 / 进程自行退出（任务书与 i18n 键序一致） */
  const SWITCH_NAMES = ['等待答复', '异常结束', '本轮完成', '进程自行退出']
  /** 按展示顺序取四个开关的勾选态（查询结果不自带元素类型——回调参须显式标注，否则 TS7006） */
  const switchStates = (block: ReturnType<typeof within>): boolean[] =>
    block.getAllByRole('checkbox').map((el: HTMLElement) => (el as HTMLInputElement).checked)

  // 顶层 beforeEach 不复位作用域 / 连接态 / uiSettings：本组会切远程作用域、预置持久化键，
  // 前后各自复位免得外泄到其它用例（既有夹具不动——只追加）
  const resetScope = (): void => {
    act(() => {
      useAppStore.setState({
        settingsScope: 'local',
        connections: [],
        connectionStates: {},
        uiSettings: {}
      })
    })
  }
  beforeEach(resetScope)
  afterEach(resetScope)

  /** 同顶层 renderApp，另可预置 getAppSettings 的持久化键 / 连接档案，并在 render 前改写 mock
   *  （loadSidebarPrefs 在 mount 即拉取——事后覆写 getAppSettings 来不及，照 installCwbMock 注释） */
  async function renderAppWith(
    opts: {
      appSettings?: Partial<AppSettings>
      connections?: ReturnType<typeof makeConnection>[]
      beforeRender?: (api: CwbApiMock) => void
    } = {}
  ): Promise<CwbApiMock> {
    const api = installCwbMock({
      projects: [project],
      tasks: [taskA, taskB],
      appSettings: opts.appSettings,
      connections: opts.connections
    })
    if (opts.connections !== undefined) useAppStore.setState({ connections: opts.connections })
    opts.beforeRender?.(api)
    render(<App />)
    await waitFor(() => expect(document.querySelector('li[data-task-id="t-s1"')).toBeDefined())
    return api
  }

  /** 打开设置并切到「Webhook 通知」；返回弹窗查询域 + 桌面提醒块查询域 */
  async function openNotify(): Promise<{
    s: ReturnType<typeof within>
    block: ReturnType<typeof within>
  }> {
    const s = await openSettings()
    gotoSection(s, 'Webhook 通知')
    const block = within(await s.findByTestId('desktop-notify'))
    return { s, block }
  }

  it('四个开关渲染：可访问名称与顺序固定、初值等于 defaultDesktopNotifyFlags()（缺省不落键）；位于推送配置之后', async () => {
    await renderAppWith() // getAppSettings 不带 desktopNotify 键（缺省不落键）
    const { s, block } = await openNotify()
    expect(block.getByText('桌面提醒')).toBeDefined()
    expect(block.getByText('窗口失焦或任务不在前台时提醒；全屏时不弹；便携版可能不显示')).toBeDefined()
    const boxes = block.getAllByRole('checkbox')
    expect(boxes).toHaveLength(4)
    for (const name of SWITCH_NAMES) expect(block.getByRole('checkbox', { name })).toBeDefined()
    expect(boxes.map((el: HTMLElement) => el.closest('label')?.textContent)).toEqual(SWITCH_NAMES)
    // 初值即缺省组（按展示顺序 awaiting / stopFailure / stop / exit）
    const expected = [DEFAULTS.awaiting, DEFAULTS.stopFailure, DEFAULTS.stop, DEFAULTS.exit]
    expect(switchStates(block)).toEqual(expected)
    // 读回完成后 store 落的是完整缺省组（未落键 → resolve 补齐），界面不变
    await waitFor(() => expect(useAppStore.getState().uiSettings.desktopNotify).toEqual(DEFAULTS))
    expect(switchStates(block)).toEqual(expected)
    // 同一分类内、推送配置之后：webhook 表单在前，桌面提醒块在后
    const url = await s.findByLabelText('webhook URL')
    expect(
      s.getByTestId('desktop-notify').compareDocumentPosition(url) & Node.DOCUMENT_POSITION_PRECEDING
    ).toBeTruthy()
  })

  it('切换「等待答复」→ setAppSettings({ desktopNotify: 合并后的四个布尔 })，界面随之更新', async () => {
    const api = await renderAppWith()
    const { block } = await openNotify()
    await waitFor(() => expect(useAppStore.getState().uiSettings.desktopNotify).toEqual(DEFAULTS))
    const awaiting = block.getByRole('checkbox', { name: '等待答复' }) as HTMLInputElement
    expect(awaiting.checked).toBe(true)

    // mount 时的语言同步 setAppSettings({ language }) 与本断言无关——先清
    vi.mocked(api.setAppSettings).mockClear()
    fireEvent.click(awaiting)
    const after = { ...DEFAULTS, awaiting: false }
    await waitFor(() => expect(api.setAppSettings).toHaveBeenCalledTimes(1))
    expect(api.setAppSettings).toHaveBeenCalledWith({ desktopNotify: after })
    expect(useAppStore.getState().uiSettings.desktopNotify).toEqual(after)
    expect(awaiting.checked).toBe(false)

    // 界面绑定 store：不经点击直接改 store，开关随之变化、其余三个不受影响
    // （点击后直接读 checked 在 jsdom 下由原生切换而变，单凭它证明不了「界面更新」）
    act(() => useAppStore.getState().setDesktopNotify({ exit: true }))
    expect(switchStates(block)).toEqual([false, true, false, true])
    expect(api.setAppSettings).toHaveBeenLastCalledWith({ desktopNotify: { ...after, exit: true } })
  })

  it('远程作用域未连接（sectionLocked）：推送部分是 LockedGate，桌面提醒块仍可见、可切换', async () => {
    const dev = makeConnection({ id: 'c1', name: 'VM-Dev' })
    const api = await renderAppWith({ connections: [dev] })
    const s = await openSettings()
    fireEvent.click(s.getByTestId('scope-tab-c1')) // 未连接：connectionStates 无 c1 → sectionLocked
    gotoSection(s, 'Webhook 通知')
    expect(useAppStore.getState().settingsScope).toBe('c1')
    expect(useAppStore.getState().connectionStates.c1?.state).toBeUndefined()

    // 推送部分：锁定空态；webhook 表单与推送事件开关都不渲染
    expect(s.getByTestId('scope-locked')).not.toBeNull()
    expect(s.queryByLabelText('webhook URL')).toBeNull()
    expect(s.queryByTestId('notify-advanced')).toBeNull()

    // 桌面提醒是本机设置——照常可见、可切换
    const block = within(s.getByTestId('desktop-notify'))
    const awaiting = block.getByRole('checkbox', { name: '等待答复' }) as HTMLInputElement
    await waitFor(() => expect(useAppStore.getState().uiSettings.desktopNotify).toEqual(DEFAULTS))
    expect(awaiting.checked).toBe(true)
    vi.mocked(api.setAppSettings).mockClear()
    fireEvent.click(awaiting)
    await waitFor(() =>
      expect(api.setAppSettings).toHaveBeenCalledWith({ desktopNotify: { ...DEFAULTS, awaiting: false } })
    )
    expect(awaiting.checked).toBe(false)
    expect(useAppStore.getState().uiSettings.desktopNotify).toEqual({ ...DEFAULTS, awaiting: false })
  })

  it('getAppSettings 已有 desktopNotify 时，开关反映已存值（与缺省逐项相反）；读入本身不写回', async () => {
    const stored: DesktopNotifyFlags = { awaiting: false, stop: true, stopFailure: false, exit: true }
    const api = await renderAppWith({ appSettings: { desktopNotify: stored } })
    const { block } = await openNotify()
    // 展示顺序 awaiting / stopFailure / stop / exit
    await waitFor(() => expect(switchStates(block)).toEqual([false, false, true, true]))
    expect(useAppStore.getState().uiSettings.desktopNotify).toEqual(stored)
    // 只读入：没有任何一次 setAppSettings 携带 desktopNotify（mount 的语言同步不算）
    expect(
      vi.mocked(api.setAppSettings).mock.calls.filter(([patch]) => patch.desktopNotify !== undefined)
    ).toHaveLength(0)
  })

  it('设置读回完成前（uiSettings.desktopNotify 为 undefined）：按缺省组渲染不崩，切换以缺省组为合并基', async () => {
    const api = await renderAppWith({
      // getAppSettings 永不返回 = loadSidebarPrefs 未完成（真实启动的头几毫秒）
      beforeRender: (a) => vi.mocked(a.getAppSettings).mockReturnValue(new Promise<AppSettings>(() => {}))
    })
    expect(useAppStore.getState().uiSettings.desktopNotify).toBeUndefined()
    const { block } = await openNotify()
    expect(switchStates(block)).toEqual([true, true, false, false])
    const stop = block.getByRole('checkbox', { name: '本轮完成' }) as HTMLInputElement
    fireEvent.click(stop)
    await waitFor(() =>
      expect(api.setAppSettings).toHaveBeenCalledWith({ desktopNotify: { ...DEFAULTS, stop: true } })
    )
    expect(stop.checked).toBe(true)
  })

  it('语义分组：外层容器是 role="group"、组名「桌面提醒」，四个开关都在组内（与同页同名的推送开关区分）', async () => {
    await renderAppWith()
    const { s } = await openNotify()
    const groups = s.getAllByRole('group', { name: '桌面提醒' }) as HTMLElement[]
    expect(groups).toHaveLength(1)
    // 锚点即分组（data-testid 保留在外层容器上）
    expect(groups[0]).toBe(s.getByTestId('desktop-notify'))
    const group = within(groups[0])
    expect(group.getAllByRole('checkbox')).toHaveLength(4)
    for (const name of SWITCH_NAMES) expect(group.getByRole('checkbox', { name })).toBeDefined()
    // 推送事件开关不在组内（推送「每轮完成」≠ 桌面「本轮完成」）
    expect(group.queryByRole('checkbox', { name: '每轮完成' })).toBeNull()
  })

  it('标题的作用域后缀：远程作用域下追加「 · 本机」（本块始终是本机设置），本机作用域下不含', async () => {
    const dev = makeConnection({ id: 'c1', name: 'VM-Dev' })
    await renderAppWith({ connections: [dev] })
    const s = await openSettings()
    gotoSection(s, 'Webhook 通知')
    const title = (): HTMLElement | null =>
      (s.getByTestId('desktop-notify') as HTMLElement).querySelector('.form-subtitle')

    // 本机作用域：标题就是「桌面提醒」，没有作用域后缀
    await s.findByTestId('desktop-notify')
    expect(title()?.textContent).toBe('桌面提醒')
    expect(title()?.querySelector('.scope-suffix')).toBeNull()

    // 远程作用域（未连接：推送被 LockedGate 锁住，桌面提醒块照常）：标题标明这是本机设置
    fireEvent.click(s.getByTestId('scope-tab-c1'))
    gotoSection(s, 'Webhook 通知')
    expect(useAppStore.getState().settingsScope).toBe('c1')
    expect(s.getByTestId('scope-locked')).not.toBeNull()
    expect(title()?.textContent).toBe('桌面提醒 · 本机')
    expect(title()?.querySelector('.scope-suffix')?.textContent).toBe(' · 本机')
    // 组名不随标题后缀变：读屏报的仍是「桌面提醒」
    expect(s.getAllByRole('group', { name: '桌面提醒' })).toHaveLength(1)
  })
})

// v2.4.2：文件传输只属于通用页（设计稿对齐）
describe('设置结构对齐（v2.4.2）', () => {
  it('文件传输字段只在通用页出现，切到通知页后消失', async () => {
    await renderApp()
    const s = await openSettings()
    expect(s.getByText('下载目录')).toBeDefined()
    gotoSection(s, 'Webhook 通知')
    expect(s.queryByText('下载目录')).toBeNull()
  })
})

// v2.4.2：通用页卡片布局对齐设计原型（标题/说明/行内勾选/带文字的浏览按钮）
describe('通用页卡片布局', () => {
  it('四张卡片均有 h3 标题与常驻说明；勾选行自带标签；目录浏览按钮带文字', async () => {
    await renderApp()
    await openSettings()
    const cards = document.querySelectorAll('.settings-card')
    expect(cards.length).toBe(4)
    cards.forEach((card) => {
      expect(card.querySelector('h3.settings-card-title')).not.toBeNull()
      expect(card.querySelector('.settings-card-desc')).not.toBeNull()
      expect(card.querySelector('.form-subtitle')).toBeNull()
    })
    expect(document.querySelectorAll('.settings-card .form-row-check .settings-check').length).toBe(3)
    expect(screen.getByRole('button', { name: '浏览' })).toBeDefined()
  })
})

describe('v2.5.0 设置中心审查回归（结构修复 / 无障碍 / 交互细节 / 3 Agent CLI）', () => {
  const resetScope = (): void => {
    act(() => {
      useAppStore.setState({
        settingsScope: 'local',
        connections: [],
        connectionStates: {},
        uiSettings: {}
      })
    })
  }
  beforeEach(resetScope)
  afterEach(resetScope)

  it('文件传输仅在本机「通用」页渲染，切到其他分类或远程作用域不泄露', async () => {
    const dev = makeConnection({ id: 'c1', name: 'VM-Dev' })
    installCwbMock({ projects: [project], tasks: [taskA], connections: [dev] })
    useAppStore.setState({ connections: [dev] })
    render(<App />)
    await waitFor(() => expect(document.querySelector('li[data-task-id="t-s1"]')).toBeDefined())
    const s = await openSettings()

    expect(s.getByLabelText('下载目录')).toBeDefined()
    gotoSection(s, '模型服务')
    expect(s.queryByLabelText('下载目录')).toBeNull()
    gotoSection(s, '代理')
    expect(s.queryByLabelText('下载目录')).toBeNull()

    fireEvent.click(s.getByTestId('scope-tab-c1'))
    expect(s.queryByLabelText('下载目录')).toBeNull()
  })

  it('作用域条支持 ArrowRight/ArrowLeft/Home/End 键盘导航', async () => {
    const c1 = makeConnection({ id: 'c1', name: 'VM-1' })
    const c2 = makeConnection({ id: 'c2', name: 'VM-2' })
    installCwbMock({ projects: [project], tasks: [taskA], connections: [c1, c2] })
    useAppStore.setState({ connections: [c1, c2] })
    render(<App />)
    await waitFor(() => expect(document.querySelector('li[data-task-id="t-s1"]')).toBeDefined())
    const s = await openSettings()

    const tablist = s.getByRole('tablist', { name: '配置作用域' })
    fireEvent.keyDown(tablist, { key: 'ArrowRight' })
    expect(useAppStore.getState().settingsScope).toBe('c1')
    fireEvent.keyDown(tablist, { key: 'End' })
    expect(useAppStore.getState().settingsScope).toBe('c2')
    fireEvent.keyDown(tablist, { key: 'Home' })
    expect(useAppStore.getState().settingsScope).toBe('local')
  })

  it('RemoteProxyPanel 跟随顶部作用域 cid 切换，不滞留首个连接', async () => {
    const c1 = makeConnection({ id: 'c1', name: 'VM-1' })
    const c2 = makeConnection({ id: 'c2', name: 'VM-2' })
    const api = installCwbMock({ projects: [project], tasks: [taskA], connections: [c1, c2] })
    useAppStore.setState({
      connections: [c1, c2],
      connectionStates: { c1: { state: 'connected' }, c2: { state: 'connected' } }
    })
    render(<App />)
    await waitFor(() => expect(document.querySelector('li[data-task-id="t-s1"]')).toBeDefined())
    const s = await openSettings()

    fireEvent.click(s.getByTestId('scope-tab-c2'))
    gotoSection(s, '代理')
    const panel = await s.findByTestId('remote-proxy-panel')
    await waitFor(() => expect(api.getRemoteProxyStatus).toHaveBeenCalledWith('c2'))
    expect((within(panel).getByLabelText('远程连接') as HTMLSelectElement).value).toBe('c2')
  })

  it('密钥显隐切换 + 复制到弹出菜单 Esc 只关菜单不关设置窗 + 字号 stepper', async () => {
    const c1 = makeConnection({ id: 'c1', name: 'VM-1' })
    const api = installCwbMock({ projects: [project], tasks: [taskA], connections: [c1] })
    useAppStore.setState({ connections: [c1] })
    vi.mocked(api.listProviders).mockResolvedValue({
      providers: [
        {
          id: 'p1',
          name: 'TestP',
          format: 'anthropic',
          baseUrl: 'https://api.example.com',
          apiKey: 'sk-secret',
          models: ['m1']
        }
      ]
    })
    render(<App />)
    await waitFor(() => expect(document.querySelector('li[data-task-id="t-s1"]')).toBeDefined())
    const s = await openSettings()

    // 字号 stepper 按钮
    fireEvent.click(s.getByRole('button', { name: '增大字号' }))
    expect((s.getByLabelText('终端字号') as HTMLInputElement).value).toBe('16')
    fireEvent.click(s.getByRole('button', { name: '减小字号' }))
    expect((s.getByLabelText('终端字号') as HTMLInputElement).value).toBe('15')

    gotoSection(s, '模型服务')
    await s.findByText('TestP')

    // 复制到菜单 Esc 只关闭菜单
    fireEvent.click(s.getByRole('button', { name: '复制到 ▾' }))
    expect(s.getByRole('menu')).toBeDefined()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(s.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('dialog', { name: '设置' })).toBeDefined()

    // 编辑表单密钥显隐
    fireEvent.click(s.getByRole('button', { name: '编辑' }))
    const keyInput = s.getByLabelText('API Key') as HTMLInputElement
    expect(keyInput.type).toBe('password')
    fireEvent.click(s.getByRole('button', { name: '显示密钥' }))
    expect(keyInput.type).toBe('text')
    fireEvent.click(s.getByRole('button', { name: '隐藏密钥' }))
    expect(keyInput.type).toBe('password')
  })

  it('左栏 Agent 摘要显示默认预置名（v2.6 预置 Agent 落地；mock 缺省=cc-switch 档案）', async () => {
    await renderApp()
    const s = await openSettings()
    const navBtn = s.getByRole('button', { name: '预置 Agent' })
    expect(navBtn.textContent).toContain('Claude (跟随 cc-switch)')
  })
})

// ── v2.6 预置 Agent 节（设计 multi-agent-orchestration-v1.html：双子页签 + 预置编辑器） ──

describe('v2.6 预置 Agent 节', () => {
  async function openAgents(): Promise<ReturnType<typeof within>> {
    await renderApp()
    const s = await openSettings()
    gotoSection(s, '预置 Agent')
    // 列表异步拉取完成（mock 默认 cc-switch+codebuddy+agy 三档案）
    await s.findByTestId('preset-editor')
    // 选中归一是 presets 加载后的第二轮 effect——等默认档案卡片带 active 再交互
    await waitFor(() =>
      expect(s.getByTestId('preset-card-preset-cc-switch').className).toContain('active')
    )
    return s
  }

  it('双子页签默认「预置 Agent 档案」：rail 三卡片、默认徽章、cc-switch 档案默认选中', async () => {
    const s = await openAgents()
    expect(s.getByTestId('preset-subtab-profiles').getAttribute('aria-selected')).toBe('true')
    expect(s.getByTestId('preset-card-preset-cc-switch').className).toContain('active')
    expect(s.getByTestId('preset-card-preset-codebuddy')).toBeDefined()
    expect(s.getByTestId('preset-card-preset-agy')).toBeDefined()
    // 默认徽章
    expect(within(s.getByTestId('preset-card-preset-cc-switch')).getByText('默认')).toBeDefined()
    // 左栏摘要=默认预置名（与导航断言互证）
    expect(s.getByRole('button', { name: '预置 Agent' }).textContent).toContain('Claude (跟随 cc-switch)')
  })

  it('cc-switch 档案：只读视图展示生效端点与脱敏鉴权形态（不回显密钥明文）；刷新按钮走 readCcSwitchSettings', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, '预置 Agent')
    await s.findByTestId('preset-editor')
    await waitFor(() => expect(api.readCcSwitchSettings).toHaveBeenCalled())
    const box = s.getByTestId('cc-box')
    await waitFor(() => expect(box.textContent).toContain('https://api.example-gateway.com/anthropic'))
    expect(box.textContent).toContain('ANTHROPIC_AUTH_TOKEN')
    // 凭据红线：只报鉴权形态，不回显 mock 里的明文
    expect(box.textContent).not.toContain('sk-live-secret')
    fireEvent.click(within(box).getByRole('button', { name: '↻ 重新读取' }))
    await waitFor(() => expect(api.readCcSwitchSettings).toHaveBeenCalledTimes(2))
  })

  it('切「自定义网关」：表单显隐（Base URL/密钥/档位映射）；保存校验空端点报错、填写后 savePreset 落库', async () => {
    const api = await renderApp()
    const s = await openSettings()
    gotoSection(s, '预置 Agent')
    const editor = await s.findByTestId('preset-editor')
    // 选中归一是 presets 加载后的第二轮 effect——等默认档案选中再交互
    await waitFor(() =>
      expect(s.getByTestId('preset-card-preset-cc-switch').className).toContain('active')
    )
    const editor$ = within(editor)
    // cc-switch → 自定义网关段选
    fireEvent.click(editor$.getByRole('radio', { name: '自定义网关' }))
    // 空端点保存 → 就近报错（预设校验）
    fireEvent.click(editor$.getByTestId('preset-save'))
    expect(editor$.getByRole('alert').textContent).toContain('API 端点')
    // 填端点+密钥 → 保存成功（savePreset 被调用；档案卡与摘要刷新）
    fireEvent.change(editor$.getByPlaceholderText('https://…'), { target: { value: 'https://gw.example.com' } })
    const keyInput = editor$.getByLabelText(/API Key \/ Token/) as HTMLInputElement
    expect(keyInput.type).toBe('password')
    fireEvent.change(keyInput, { target: { value: 'sk-new' } })
    fireEvent.click(editor$.getByTestId('preset-save'))
    await waitFor(() => expect(api.savePreset).toHaveBeenCalled())
    const savedArg = vi.mocked(api.savePreset).mock.calls.at(-1)?.[0] as unknown
    expect((savedArg as { name?: string })?.name).toBeDefined()
    await waitFor(() => expect(editor$.getByRole('status').textContent).toContain('已保存'))
  })

  it('v2.6 探测按钮按模式显隐：cc-switch/CodeBuddy/AGY 显示不可探测说明；Claude 自定义网关显示探测按钮且走草稿通道', async () => {
    const api = await renderApp()
    vi.mocked(api.probeProviderModelsDraft).mockResolvedValue({ ok: true, models: ['m-1'] })
    const s = await openSettings()
    gotoSection(s, '预置 Agent')
    const editor = await s.findByTestId('preset-editor')
    await waitFor(() =>
      expect(s.getByTestId('preset-card-preset-cc-switch').className).toContain('active')
    )
    const editor$ = within(editor)
    // cc-switch：没有可点的探测按钮，只有不可探测说明（凭据不回传，无密钥可探测）
    expect(editor$.queryByRole('button', { name: /探测模型/ })).toBeNull()
    expect(editor$.getByText(/该模式不探测/)).toBeDefined()
    // CodeBuddy / AGY：模型由 CLI 平台侧维护，同样不探测
    fireEvent.click(s.getByTestId('preset-card-preset-codebuddy'))
    await waitFor(() => expect(s.getByTestId('preset-card-preset-codebuddy').className).toContain('active'))
    expect(editor$.queryByRole('button', { name: /探测模型/ })).toBeNull()
    expect(editor$.getByText(/该模式不探测/)).toBeDefined()
    // 回到 claude 档案 → 切自定义网关：按钮回归，探测走草稿 IPC
    fireEvent.click(s.getByTestId('preset-card-preset-cc-switch'))
    await waitFor(() => expect(s.getByTestId('preset-card-preset-cc-switch').className).toContain('active'))
    fireEvent.click(editor$.getByRole('radio', { name: '自定义网关' }))
    fireEvent.change(editor$.getByPlaceholderText('https://…'), { target: { value: 'https://gw.example.com' } })
    fireEvent.change(editor$.getByLabelText(/API Key \/ Token/) as HTMLInputElement, { target: { value: 'sk-probe' } })
    fireEvent.click(editor$.getByRole('button', { name: /探测模型/ }))
    expect(await editor$.findByText('✓ 自动探测完成，共 1 个模型')).toBeDefined()
    expect(api.probeProviderModelsDraft).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://gw.example.com' }),
      undefined
    )
  })

  it('子页签B「CLI 环境、账号与全局治理」：内嵌既有 AgentSettings（总览 Tab 含窗口 token 数）', async () => {
    const s = await openAgents()
    fireEvent.click(s.getByTestId('preset-subtab-env'))
    expect(s.getByRole('tab', { name: '总览' })).toBeDefined()
    expect(s.getByLabelText('窗口 token 数')).toBeDefined()
  })
})
