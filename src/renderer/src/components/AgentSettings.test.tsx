// P3 设置中心 Agent CLI 分类：默认 agent / 登录说明 / 原生模型面板入口
import './../test-setup'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installCwbMock, makeConnection, makeTask } from '../test-helpers'
import { useAppStore } from '../store'
import { AgentSettings } from './AgentSettings'

afterEach(() => {
  cleanup()
  useAppStore.setState({
    uiSettings: {},
    activeTaskId: null,
    openTaskIds: [],
    tasks: [],
    connections: [],
    sshActive: false,
    sshConsoleCid: null
  })
})

describe('P3 Agent CLI 设置', () => {
  it('默认 agent 单选：切换持久化并更新左栏摘要数据源', async () => {
    const api = installCwbMock({ projects: [], tasks: [] })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(3)
    expect((radios[0] as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByText('CodeBuddy Code'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.setAppSettings).toHaveBeenCalledWith({ defaultAgentId: 'codebuddy' })
    expect(useAppStore.getState().uiSettings.defaultAgentId).toBe('codebuddy')

    fireEvent.click(screen.getByText('Antigravity CLI (agy)'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.setAppSettings).toHaveBeenCalledWith({ defaultAgentId: 'agy' })
    expect(useAppStore.getState().uiSettings.defaultAgentId).toBe('agy')
  })

  it('本机/远程登录说明区分；远程提供打开终端入口（有连接时）', () => {
    installCwbMock({
      projects: [],
      tasks: [],
      connections: [makeConnection({ id: 'c1', name: 'VM' })]
    })
    const { unmount } = render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    expect(screen.getAllByRole('status')[0].textContent).toContain('本机任务首次启动')
    expect(screen.queryByRole('button', { name: '打开远程终端' })).toBeNull()
    unmount()

    render(<AgentSettings isLocalScope={false} connectionId="c1" onOpenSection={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    expect(screen.getAllByRole('status')[0].textContent).toContain('远程 VM')
    expect(screen.getAllByRole('button', { name: '打开远程终端' }).length).toBeGreaterThan(0)
  })

  it('上下文窗口可配置：输入 1M 失焦后写设置并更新 store；非法值回退已存值', async () => {
    const api = installCwbMock({ projects: [], tasks: [] })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    const input = screen.getByRole('spinbutton', { name: '窗口 token 数' }) as HTMLInputElement
    expect(input.value).toBe('200000')
    fireEvent.change(input, { target: { value: '1000000' } })
    fireEvent.blur(input)
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.setAppSettings).toHaveBeenCalledWith({ contextWindowTokens: 1_000_000 })
    expect(useAppStore.getState().uiSettings.contextWindowTokens).toBe(1_000_000)

    fireEvent.change(input, { target: { value: '1' } })
    fireEvent.blur(input)
    await act(async () => {
      await Promise.resolve()
    })
    expect(input.value).toBe('1000000')
  })

  // v2.4.2：长任务中用摘要替代现场可能丢信息——常驻开关只压缩不交接
  it('仅压缩不交接开关：勾选写设置并更新 store', async () => {
    const api = installCwbMock({ projects: [], tasks: [] })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    const box = screen.getByRole('checkbox', { name: /仅压缩，不提示交接/ }) as HTMLInputElement
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.setAppSettings).toHaveBeenCalledWith({ compactOnly: true })
    expect(useAppStore.getState().uiSettings.compactOnly).toBe(true)
  })

  it('费率说明存在且只读（无 emoji 图标、状态文字可访问）', () => {
    installCwbMock({ projects: [], tasks: [] })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    expect(document.querySelector('fieldset')?.getAttribute('class')).toContain('agent-picker')
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    const statuses = screen.getAllByRole('status')
    expect(statuses.length).toBeGreaterThanOrEqual(2)
    expect(statuses.some((s) => s.textContent?.includes('/model'))).toBe(true)
  })
})

// v2.4.2：远程安装 CodeBuddy + 模型费率文字提示
describe('CodeBuddy 远程安装与模型说明', () => {
  it('远程作用域「安装到当前 Ubuntu」调用 installCodebuddyCli 并回显 CLI 输出', async () => {
    const api = installCwbMock({
      projects: [],
      tasks: [],
      connections: [makeConnection({ id: 'c1', name: 'VM' })]
    })
    render(<AgentSettings isLocalScope={false} connectionId="c1" onOpenSection={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    fireEvent.click(screen.getByRole('button', { name: '安装到当前 Ubuntu' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.installCodebuddyCli).toHaveBeenCalledWith('c1')
    expect(screen.getByRole('log')).toBeDefined()
  })

  it('远程账号切换：按钮受「关闭任务窗口」门控，点击走交互式终端而非本地 CLI', async () => {
    const api = installCwbMock({
      projects: [],
      tasks: [],
      connections: [makeConnection({ id: 'c1', name: 'VM' })]
    })
    const spy = vi
      .spyOn(useAppStore.getState(), 'openCodebuddyAccountShell')
      .mockResolvedValue({ ok: true, sid: 'c1' })
    render(<AgentSettings isLocalScope={false} connectionId="c1" onOpenSection={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    const btn = screen.getByRole('button', { name: '切换账号' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: '已关闭所有 CodeBuddy 任务窗口' }))
    expect(btn.disabled).toBe(false)
    fireEvent.click(btn)
    await act(async () => {
      await Promise.resolve()
    })
    expect(spy).toHaveBeenCalledWith('c1', '/login')
    expect(api.codebuddyAccountCommand).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('远程作用域有打开的 CodeBuddy 任务时显示冲突提醒', () => {
    installCwbMock({
      projects: [],
      tasks: [],
      connections: [makeConnection({ id: 'c1', name: 'VM' })]
    })
    useAppStore.setState({
      openTaskIds: ['t1'],
      tasks: [makeTask({ id: 't1', projectId: 'p1', name: '跑着', agentId: 'codebuddy', status: 'running' })]
    })
    render(<AgentSettings isLocalScope={false} connectionId="c1" onOpenSection={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    expect(screen.getByText(/仍有 CodeBuddy 任务窗口打开/)).toBeDefined()
  })

  it('模型与费率改为文字提示（/model），不再有独立按钮', () => {
    installCwbMock({ projects: [], tasks: [] })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    expect(screen.queryByRole('button', { name: '查看模型与费率' })).toBeNull()
    expect(screen.getByText(/在 CodeBuddy 任务终端输入/)).toBeDefined()
    expect(screen.getByText('/model')).toBeDefined()
    expect(screen.getByRole('button', { name: '官网查看积分' })).toBeDefined()
  })
})

// v2.4.2：切换 CodeBuddy 登录账号（一次性 CLI，替代共享终端键入）
describe('CodeBuddy 账号切换', () => {
  it('勾选关闭任务窗口后「切换账号」执行 /login 并回显输出', async () => {
    const api = installCwbMock({ projects: [], tasks: [] })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    const btn = screen.getByRole('button', { name: '切换账号' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: '已关闭所有 CodeBuddy 任务窗口' }))
    expect(btn.disabled).toBe(false)
    fireEvent.click(btn)
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.codebuddyAccountCommand).toHaveBeenCalledWith('/login')
    expect(screen.getByRole('log')).toBeDefined()
  })

  it('仍有 CodeBuddy 任务窗口打开时，勾选后仍可执行（仅提醒不阻断）', async () => {
    const api = installCwbMock({
      projects: [],
      tasks: [makeTask({ id: 'cb-task', agentId: 'codebuddy', status: 'running' })]
    })
    useAppStore.setState({
      tasks: [makeTask({ id: 'cb-task', agentId: 'codebuddy', status: 'running' })],
      openTaskIds: ['cb-task']
    })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '已关闭所有 CodeBuddy 任务窗口' }))
    expect(screen.getByText(/仍有 CodeBuddy 任务窗口打开/)).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: '切换账号' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.codebuddyAccountCommand).toHaveBeenCalledWith('/login')
  })

  it('「退出登录」需确认；确认后执行 /logout', async () => {
    const api = installCwbMock({ projects: [], tasks: [] })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'CodeBuddy' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '已关闭所有 CodeBuddy 任务窗口' }))
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
    const dlg = screen.getByRole('alertdialog')
    fireEvent.click(within(dlg).getByRole('button', { name: '退出登录' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.codebuddyAccountCommand).toHaveBeenCalledWith('/logout')
  })

  it('agy 未安装（--version 非 0 退出）时提示未检测到，不再继续探测 usage', async () => {
    const api = installCwbMock({ projects: [], tasks: [] })
    vi.mocked(api.runCliCommand).mockResolvedValue({ commandId: 'cmd-agy-ver' })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    await act(async () => {
      await Promise.resolve()
    })
    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-agy-ver', data: "'agy' is not recognized\n" })
        cb({ commandId: 'cmd-agy-ver', type: 'exit', exitCode: 1 })
      }
    })
    expect(screen.getByText(/未检测到 agy CLI/)).toBeDefined()
    expect(api.runCliCommand).toHaveBeenCalledTimes(1)
  })

  it('agy 已安装且需登录时显示版本号与登录提示，切换到 Antigravity 标签展示安装说明', async () => {
    const api = installCwbMock({ projects: [], tasks: [] })
    vi.mocked(api.runCliCommand)
      .mockResolvedValueOnce({ commandId: 'cmd-agy-v' })
      .mockResolvedValueOnce({ commandId: 'cmd-agy-u' })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    await act(async () => {
      await Promise.resolve()
    })
    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-agy-v', data: 'agy 0.9.1\n' })
        cb({ commandId: 'cmd-agy-v', type: 'exit', exitCode: 0 })
      }
    })
    await act(async () => {
      await Promise.resolve()
    })
    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-agy-u', data: 'Please sign in first\n' })
        cb({ commandId: 'cmd-agy-u', type: 'exit', exitCode: 0 })
      }
    })
    expect(screen.getByText(/版本 agy 0\.9\.1 · 需要登录/)).toBeDefined()
    fireEvent.click(screen.getByRole('tab', { name: 'Antigravity' }))
    expect(screen.getByText('Antigravity CLI（agy）')).toBeDefined()
    expect(screen.getByText('agy models')).toBeDefined()
  })

  it('本机作用域：先检查更新 → 显示新版本与「更新」按钮 → 点击执行 agy update 并刷新版本', async () => {
    const api = installCwbMock({ projects: [], tasks: [] })
    vi.mocked(api.checkAgyUpdate).mockResolvedValue({
      current: '1.5.20',
      latest: '1.5.27',
      upToDate: false
    })
    vi.mocked(api.runCliCommand)
      .mockResolvedValueOnce({ commandId: 'cmd-agy-v1' })
      .mockResolvedValueOnce({ commandId: 'cmd-agy-u1' })
      .mockResolvedValueOnce({ commandId: 'cmd-agy-upd' })
      .mockResolvedValueOnce({ commandId: 'cmd-agy-v2' })
      .mockResolvedValueOnce({ commandId: 'cmd-agy-u2' })
    render(<AgentSettings isLocalScope onOpenSection={() => {}} />)
    await act(async () => {
      await Promise.resolve()
    })
    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-agy-v1', data: '1.5.20\n' })
        cb({ commandId: 'cmd-agy-v1', type: 'exit', exitCode: 0 })
      }
    })
    await act(async () => {
      await Promise.resolve()
    })
    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-agy-u1', data: 'ok\n' })
        cb({ commandId: 'cmd-agy-u1', type: 'exit', exitCode: 0 })
      }
    })

    fireEvent.click(screen.getByRole('tab', { name: 'Antigravity' }))
    // 未检查前只有「检查更新」，不直接展示「更新」按钮
    expect(screen.queryByRole('button', { name: '更新' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.checkAgyUpdate).toHaveBeenCalledWith(undefined)
    expect(screen.getByText(/1\.5\.20.*1\.5\.27.*可更新/)).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '更新' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.runCliCommand).toHaveBeenCalledWith('agy update', undefined)
    expect((screen.getByRole('button', { name: '更新中…' }) as HTMLButtonElement).disabled).toBe(true)

    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-agy-upd', data: 'Updated to 1.5.27\n' })
        cb({ commandId: 'cmd-agy-upd', type: 'exit', exitCode: 0 })
      }
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByRole('log').textContent).toContain('Updated to 1.5.27')

    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-agy-v2', data: '1.5.27\n' })
        cb({ commandId: 'cmd-agy-v2', type: 'exit', exitCode: 0 })
      }
    })
    await act(async () => {
      await Promise.resolve()
    })
    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-agy-u2', data: 'ok\n' })
        cb({ commandId: 'cmd-agy-u2', type: 'exit', exitCode: 0 })
      }
    })
    expect(screen.getByText(/版本 1\.5\.27 · 已登录/)).toBeDefined()
  })

  it('SSH 远程作用域：检查更新与升级均透传 connectionId；已是最新时不展示「更新」按钮', async () => {
    const api = installCwbMock({
      projects: [],
      tasks: [],
      connections: [makeConnection({ id: 'c1', name: 'VM' })]
    })
    vi.mocked(api.checkAgyUpdate)
      .mockResolvedValueOnce({ current: '1.5.27', latest: '1.5.27', upToDate: true })
      .mockResolvedValueOnce({ current: '1.5.20', latest: '1.5.27', upToDate: false })
    vi.mocked(api.runCliCommand)
      .mockResolvedValueOnce({ commandId: 'cmd-r-v1' })
      .mockResolvedValueOnce({ commandId: 'cmd-r-u1' })
      .mockResolvedValueOnce({ commandId: 'cmd-r-upd' })
      .mockResolvedValueOnce({ commandId: 'cmd-r-v2' })
      .mockResolvedValueOnce({ commandId: 'cmd-r-u2' })
    render(<AgentSettings isLocalScope={false} connectionId="c1" onOpenSection={() => {}} />)
    await act(async () => {
      await Promise.resolve()
    })
    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-r-v1', data: '1.5.20\n' })
        cb({ commandId: 'cmd-r-v1', type: 'exit', exitCode: 0 })
      }
    })
    await act(async () => {
      await Promise.resolve()
    })
    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-r-u1', data: 'ok\n' })
        cb({ commandId: 'cmd-r-u1', type: 'exit', exitCode: 0 })
      }
    })

    fireEvent.click(screen.getByRole('tab', { name: 'Antigravity' }))
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.checkAgyUpdate).toHaveBeenCalledWith('c1')
    expect(screen.getByText(/已是最新/)).toBeDefined()
    expect(screen.queryByRole('button', { name: '更新' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '检查更新' }))
    await act(async () => {
      await Promise.resolve()
    })
    fireEvent.click(screen.getByRole('button', { name: '更新' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.runCliCommand).toHaveBeenCalledWith('agy update', 'c1')

    act(() => {
      for (const cb of api.cliOutputCallbacks) {
        cb({ commandId: 'cmd-r-upd', data: 'Remote agy updated\n' })
        cb({ commandId: 'cmd-r-upd', type: 'exit', exitCode: 0 })
      }
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByRole('log').textContent).toContain('Remote agy updated')
    expect(api.runCliCommand).toHaveBeenLastCalledWith('agy --version', 'c1')
  })
})
