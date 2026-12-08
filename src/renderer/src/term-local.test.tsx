// 第 2 步 W1/W2 本机终端与纯 SSH 无副作用（确认单 2.1–2.6 / 6.5；design-r1 W1/W2）
import './test-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TermLocalExitEvent } from '../../shared/types'
import { installCwbMock, makeConnection, makeProject, makeTask } from './test-helpers'
import { useAppStore } from './store'
import { App } from './App'

const pLocal = makeProject({ id: 'pl', name: '本地', dir: 'D:\\proj-1' })
const pRemote = makeProject({ id: 'pr', name: '远程', dir: '/home/dev/app', connectionId: 'c1' })
const conn1 = makeConnection({ id: 'c1', name: 'VM-Dev' })
const tLocal = makeTask({ id: 't1', projectId: 'pl', name: '一', status: 'running' })
const tRemote = makeTask({ id: 'tr', projectId: 'pr', name: '远程活', status: 'running', cwd: '/home/dev/app/x' })

afterEach(() => {
  cleanup()
  // store 为模块单例：用例间复位终端/SSH/前台切片，防串台
  useAppStore.setState({
    termLocals: [],
    activeTermLocalId: null,
    sshActive: false,
    sshConsoleCid: null,
    sshOpenCids: [],
    sshFollowDir: null,
    sshSessionDead: false,
    sshDeadCids: [],
    gitPanel: null,
    gitActive: false,
    reviewActive: false,
    activeTaskId: null,
    connectionStates: {}
  })
})

async function openLocalViaCapsule(api: ReturnType<typeof installCwbMock>): Promise<void> {
  render(<App />)
  await act(async () => {})
  act(() => {
    useAppStore.setState({ activeTaskId: 't1', openTaskIds: ['t1'] })
  })
  fireEvent.click(screen.getByTestId('tab-term'))
  await waitFor(() => expect(api.termLocalOpen).toHaveBeenCalledWith('D:\\proj-1'))
}

describe('第 2 步 W1 本机终端（确认单 2.1–2.6）', () => {
  it('胶囊本机打开：termLocalOpen(项目目录) + 记录 + 前台 + 两级名 tab；再点单实例不重开（2.3）', async () => {
    const api = installCwbMock({ projects: [pLocal], tasks: [tLocal] })
    await openLocalViaCapsule(api)
    expect(useAppStore.getState().activeTermLocalId).toBe('tl-mock')
    const tab = screen.getByTestId('term-tab')
    expect(tab.textContent).toContain('本地')
    expect(tab.textContent).toContain('终端')
    fireEvent.click(screen.getByTestId('tab-term'))
    expect(vi.mocked(api.termLocalOpen).mock.calls).toHaveLength(1)
  })

  it('关闭确认（2.6）：running 关闭先弹窗；取消不关；确认杀进程并移除记录', async () => {
    const api = installCwbMock({ projects: [pLocal], tasks: [tLocal] })
    await openLocalViaCapsule(api)
    fireEvent.click(within(screen.getByTestId('term-tab')).getByRole('button', { name: '关闭 tab' }))
    const dlg = await screen.findByRole('dialog', { name: '关闭终端？' })
    fireEvent.click(within(dlg).getByRole('button', { name: '取消' }))
    expect(useAppStore.getState().termLocals).toHaveLength(1)
    fireEvent.click(within(screen.getByTestId('term-tab')).getByRole('button', { name: '关闭 tab' }))
    const dlg2 = await screen.findByRole('dialog', { name: '关闭终端？' })
    fireEvent.click(within(dlg2).getByRole('button', { name: '关闭并终止进程' }))
    await waitFor(() => expect(useAppStore.getState().termLocals).toHaveLength(0))
    expect(api.termLocalClose).toHaveBeenCalledWith('tl-mock')
  })

  it('退出态（3.2）：exit 事件留 tab 显示「已退出·Enter 重开」；Enter 重开再 spawn', async () => {
    const api = installCwbMock({ projects: [pLocal], tasks: [tLocal] })
    await openLocalViaCapsule(api)
    const emitExit = vi.mocked(api.onTermLocalExit).mock.calls[0]?.[0]
    expect(emitExit).toBeDefined()
    act(() => emitExit!({ id: 'tl-mock', exitCode: 0 } satisfies TermLocalExitEvent))
    const overlay = await screen.findByRole('status')
    expect(overlay.textContent).toContain('已退出 (0)')
    fireEvent.keyDown(overlay, { key: 'Enter' })
    await waitFor(() => expect(vi.mocked(api.termLocalOpen).mock.calls).toHaveLength(2))
  })

  it('标题栏标签状态与连接胶囊跟随本机终端（与 Git 面板同口径互切）', async () => {
    const pLocalB = makeProject({ id: 'plb', name: '新项目', dir: 'D:\\proj-b', isGit: true })
    const api = installCwbMock({ projects: [pLocal, pLocalB, pRemote], tasks: [tLocal, tRemote], connections: [conn1] })
    render(<App />)
    await act(async () => {})
    act(() => {
      useAppStore.setState({
        activeTaskId: 'tr',
        openTaskIds: ['tr'],
        connectionStates: { c1: { state: 'connected' } }
      })
    })
    const remoteTaskTab = screen.getByRole('tab', { name: /远程-远程活/ })
    expect(remoteTaskTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('tab-conn').textContent).toContain('VM-Dev')

    // 通过 Git 面板切到新项目后点「终端」→ 打开新项目目录的本机终端，且标签高亮与连接状态同步切换
    act(() => useAppStore.getState().openGitPanel('plb'))
    expect(screen.getByTestId('git-tab').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('tab-conn').textContent).toContain('本机')

    fireEvent.click(screen.getByTestId('tab-term'))
    await waitFor(() => expect(api.termLocalOpen).toHaveBeenCalledWith('D:\\proj-b'))
    const termTab = screen.getByTestId('term-tab')
    expect(termTab.getAttribute('aria-selected')).toBe('true')
    expect(termTab.classList.contains('active')).toBe(true)
    expect(termTab.getAttribute('title')).toContain('D:\\proj-b')
    expect(remoteTaskTab.getAttribute('aria-selected')).toBe('false')
    expect(screen.getByTestId('git-tab').getAttribute('aria-selected')).toBe('false')
    expect(screen.getByTestId('tab-conn').textContent).toContain('本机')

    // 点回 Git 面板（或任务 tab）→ activeTermLocalId 清空，互斥生效
    fireEvent.click(screen.getByTestId('git-tab'))
    expect(useAppStore.getState().activeTermLocalId).toBeNull()
    expect(screen.getByTestId('git-tab').getAttribute('aria-selected')).toBe('true')
    expect(termTab.getAttribute('aria-selected')).toBe('false')

    // jumpToTab / cycleTab 切到 term 项 → 重新激活终端标签而非落到 SSH
    const seq = useAppStore.getState()
    const termIdx = 1 // [tr, term(tl-mock), git]
    expect(seq.termLocals).toHaveLength(1)
    act(() => useAppStore.getState().jumpToTab(termIdx))
    expect(useAppStore.getState().activeTermLocalId).toBe('tl-mock')
    expect(useAppStore.getState().sshActive).toBe(false)
    expect(screen.getByTestId('term-tab').getAttribute('aria-selected')).toBe('true')
  })

  it('常规功能：无选中右键快速粘贴、Ctrl+V / Shift+Insert 粘贴、Shift+右键全选后右键智能复制、清屏', async () => {
    const api = installCwbMock({ projects: [pLocal], tasks: [tLocal] })
    await openLocalViaCapsule(api)
    const host = document.querySelector('.term-local-host .term-host') as HTMLElement
    expect(host).not.toBeNull()

    // 1. 无选中普通右键 → 直接快速粘贴（不弹菜单）
    vi.mocked(api.clipboardReadText).mockResolvedValue('quick-paste')
    fireEvent.contextMenu(host)
    await waitFor(() => expect(api.termLocalWrite).toHaveBeenCalledWith('tl-mock', 'quick-paste'))
    expect(screen.queryByRole('menu')).toBeNull()

    // 2. Ctrl+V / Shift+Insert 快捷键粘贴
    const ta = host.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement
    expect(ta).not.toBeNull()
    vi.mocked(api.termLocalWrite).mockClear()
    vi.mocked(api.clipboardReadText).mockResolvedValue('ctrl-v-text')
    fireEvent.keyDown(ta, { key: 'v', ctrlKey: true })
    await waitFor(() => expect(api.termLocalWrite).toHaveBeenCalledWith('tl-mock', 'ctrl-v-text'))

    vi.mocked(api.termLocalWrite).mockClear()
    vi.mocked(api.clipboardReadText).mockResolvedValue('shift-ins-text')
    fireEvent.keyDown(ta, { key: 'Insert', shiftKey: true })
    await waitFor(() => expect(api.termLocalWrite).toHaveBeenCalledWith('tl-mock', 'shift-ins-text'))

    // 3. 写入内容后 Shift+右键 → 全选 → 普通右键智能复制（并清选中，下次右键可再次粘贴）
    const emitData = vi.mocked(api.onTermLocalData).mock.calls[0]?.[0]
    expect(emitData).toBeDefined()
    act(() => emitData!({ id: 'tl-mock', data: 'local-hello\r\n' }))
    fireEvent.contextMenu(host, { shiftKey: true })
    fireEvent.click(await screen.findByRole('menuitem', { name: '全选' }))

    vi.mocked(api.termLocalWrite).mockClear()
    fireEvent.contextMenu(host)
    expect(api.clipboardWriteText).toHaveBeenCalledWith(expect.stringContaining('local-hello'))
    expect(api.termLocalWrite).not.toHaveBeenCalled()

    // 4. Shift+右键 → 清屏、Ctrl+Shift+V、Shift+右键粘贴
    fireEvent.contextMenu(host, { shiftKey: true })
    fireEvent.click(await screen.findByRole('menuitem', { name: '清屏' }))
    vi.mocked(api.clipboardReadText).mockResolvedValue('menu-paste')
    fireEvent.contextMenu(host, { shiftKey: true })
    fireEvent.click(await screen.findByRole('menuitem', { name: '粘贴' }))
    await waitFor(() => expect(api.termLocalWrite).toHaveBeenCalledWith('tl-mock', 'menu-paste'))
  })

  it('鼠标上报开启时右键不穿透到 xterm 鼠标上报，contextmenu 仅粘贴一次', async () => {
    const api = installCwbMock({ projects: [pLocal], tasks: [tLocal] })
    await openLocalViaCapsule(api)
    const host = document.querySelector('.term-local-host .term-host') as HTMLElement
    const xtermEl = host.querySelector('.xterm') as HTMLElement
    const emitData = vi.mocked(api.onTermLocalData).mock.calls[0]?.[0]
    expect(emitData).toBeDefined()
    act(() => emitData!({ id: 'tl-mock', data: '\x1b[?1000h\x1b[?1006h\x1b[?2004h' }))
    await new Promise((r) => setTimeout(r, 30))

    let bubbleRightDown = 0
    xtermEl.addEventListener('mousedown', (ev) => {
      if (ev.button === 2) bubbleRightDown++
    })
    fireEvent.mouseDown(xtermEl, { button: 2 })
    expect(bubbleRightDown).toBe(0)

    vi.mocked(api.termLocalWrite).mockClear()
    vi.mocked(api.clipboardReadText).mockResolvedValue('local-once')
    fireEvent.contextMenu(host)
    await waitFor(() =>
      expect(api.termLocalWrite).toHaveBeenCalledWith('tl-mock', '\x1b[200~local-once\x1b[201~')
    )
    expect(api.termLocalWrite).toHaveBeenCalledTimes(1)
  })

  it('显示区域随容器/窗口铺满变化：term-local-host 继承 100% 宽高且 window resize 触发 fit 同步', async () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/src/styles.css'), 'utf8')
    expect(css).toContain('.term-local-host{width:100%;height:100%;')
    expect(css).toContain('.term-local-wrap{width:100%;height:100%;')
    expect(css).toContain('.term-local-host .term-host{flex:1 1 0;width:100%;height:auto;')

    const api = installCwbMock({ projects: [pLocal], tasks: [tLocal] })
    await openLocalViaCapsule(api)
    const localHost = document.querySelector('.term-local-host') as HTMLElement
    const mount = localHost.querySelector('.term-host-mount') as HTMLElement
    expect(localHost.querySelector('.term-local-wrap')).not.toBeNull()
    expect(mount).not.toBeNull()
    // 模拟非零尺寸容器并触发 resize → termLocalResize 同步新尺寸
    Object.defineProperty(mount, 'offsetWidth', { configurable: true, value: 960 })
    Object.defineProperty(mount, 'offsetHeight', { configurable: true, value: 640 })
    vi.mocked(api.termLocalResize).mockClear()
    fireEvent(window, new Event('resize'))
    await waitFor(() => expect(api.termLocalResize).toHaveBeenCalled())
  })
})

describe('第 2 步 W2 纯 SSH 无副作用与上下文终端（确认单 6.5 / 2.5）', () => {
  it('竖条=纯 SSH：远程任务在前台点竖条也不带 cd 注入（sshFollowDir 恒 null）', async () => {
    const api = installCwbMock({ projects: [pRemote], tasks: [tRemote], connections: [conn1] })
    render(<App />)
    await act(async () => {})
    fireEvent.click(screen.getByTestId('btn-ssh-rail'))
    await waitFor(() => expect(api.openSshShell).toHaveBeenCalledWith('c1'))
    expect(useAppStore.getState().sshFollowDir).toBeNull()
  })

  it('胶囊远程前台任务=上下文 SSH 终端：保留 cd 注入（sshFollowDir=任务目录 explicit）', async () => {
    const api = installCwbMock({ projects: [pRemote], tasks: [tRemote], connections: [conn1] })
    render(<App />)
    await act(async () => {})
    act(() => {
      useAppStore.setState({
        activeTaskId: 'tr',
        openTaskIds: ['tr']
      })
    })
    fireEvent.click(screen.getByTestId('tab-term'))
    await waitFor(() => expect(api.openSshShell).toHaveBeenCalledWith('c1'))
    // 定向 cd 的跟随目录在就绪门揭幕时落地（提示符拍到达）——就绪门订阅晚于首拍，轮询内补发
    const emit = vi.mocked(api.onSshData).mock.calls[0]?.[0]
    expect(emit).toBeDefined()
    await waitFor(() => {
      act(() => emit!({ connectionId: 'c1', data: '\r\ndev@vm:~$ ' }))
      expect(useAppStore.getState().sshFollowDir).toMatchObject({
        connectionId: 'c1',
        path: '/home/dev/app/x',
        source: 'explicit'
      })
    })
  })

  it('胶囊 SSH 前台=当前连接纯 SSH（2.5）：再点不注入目录', async () => {
    const api = installCwbMock({ projects: [pRemote], tasks: [tRemote], connections: [conn1] })
    render(<App />)
    await act(async () => {})
    fireEvent.click(screen.getByTestId('btn-ssh-rail'))
    await waitFor(() => expect(useAppStore.getState().sshActive).toBe(true))
    fireEvent.click(screen.getByTestId('tab-term'))
    await act(async () => {})
    expect(useAppStore.getState().sshFollowDir).toBeNull()
    expect(api.openSshShell).toHaveBeenCalledWith('c1')
  })
})
