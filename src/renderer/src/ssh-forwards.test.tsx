import './test-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { PortForwardRule } from '../../shared/types'
import { App } from './App'
import { ForwardsEditor } from './components/ForwardsEditor'
import { terminalCache } from './components/TerminalPanel'
import { installCwbMock, makeConnection } from './test-helpers'
import type { CwbApiMock } from './test-helpers'
import { useAppStore } from './store'

/**
 * v2.7.0 端口转发面板（§9.1）renderer 面：
 * - ForwardsEditor（档案级规则编辑器）：增删行/端口填写/enabled 切换/
 *   本地端口重复与非法端口贴行提示（main 侧 parseForwards 同口收紧兜底）
 * - SshConsoleView 转发状态胶囊：ForwardsChanged 事件跟随（本连接跟随、
 *   他连接不串台、清单清空即隐藏）；listPortForwards 初拉
 */

/** 受控宿主：暴露当前 forwards 供断言 */
function EditorHost({ initial }: { initial?: PortForwardRule[] }) {
  const [fw, setFw] = useState<PortForwardRule[]>(initial ?? [])
  return (
    <div>
      <ForwardsEditor forwards={fw} onChange={setFw} />
      <div data-testid="dump">{JSON.stringify(fw)}</div>
    </div>
  )
}

const rule = (p: Partial<PortForwardRule>): PortForwardRule => ({
  id: p.id ?? 'r1',
  localPort: p.localPort ?? 0,
  remoteHost: '127.0.0.1',
  remotePort: p.remotePort ?? 0,
  enabled: p.enabled ?? true,
  ...(p.name !== undefined ? { name: p.name } : {})
})

describe('ForwardsEditor（档案级规则编辑器）', () => {
  afterEach(() => {
    cleanup()
  })

  it('添加行 → 填名称/本地端口/远端端口 → 受控状态产出完整规则', () => {
    render(<EditorHost />)
    fireEvent.click(screen.getByRole('button', { name: '＋ 添加转发规则' }))
    const name = screen.getByLabelText('名称（可选）') as HTMLInputElement
    const local = screen.getByLabelText('本地端口') as HTMLInputElement
    const remote = screen.getByLabelText('远端端口') as HTMLInputElement
    fireEvent.change(name, { target: { value: 'pg 直连' } })
    fireEvent.change(local, { target: { value: '1521' } })
    fireEvent.change(remote, { target: { value: '5432' } })
    const dump = JSON.parse(screen.getByTestId('dump').textContent ?? '[]') as PortForwardRule[]
    expect(dump).toHaveLength(1)
    expect(dump[0]).toMatchObject({
      name: 'pg 直连',
      localPort: 1521,
      remoteHost: '127.0.0.1',
      remotePort: 5432,
      enabled: true
    })
    // 行内固定展示回环白名单远端 host（决议④——UI 不提供输入）
    expect(screen.getByText('远端 127.0.0.1')).toBeDefined()
  })

  it('本地端口重复 → 行内提示（aria-invalid + 文案）；合法化后提示消失', () => {
    render(
      <EditorHost
        initial={[
          rule({ id: 'a', localPort: 1521, remotePort: 5432 }),
          rule({ id: 'b', localPort: 1521, remotePort: 8080 })
        ]}
      />
    )
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(within(row).getByLabelText('本地端口').getAttribute('aria-invalid')).toBe('true')
      expect(within(row).getByText('本地端口与另一条规则重复')).toBeDefined()
    }
    const localB = within(rows[1]).getByLabelText('本地端口') as HTMLInputElement
    fireEvent.change(localB, { target: { value: '1522' } })
    expect(screen.queryByText('本地端口与另一条规则重复')).toBeNull()
  })

  it('端口清空/越界 → 非法提示；enabled 切换与删行直通受控状态', () => {
    render(
      <EditorHost initial={[rule({ id: 'a', localPort: 1521, remotePort: 5432, name: 'pg' })]} />
    )
    const local = screen.getByLabelText('本地端口') as HTMLInputElement
    fireEvent.change(local, { target: { value: '' } })
    expect(screen.getByText('端口须为 1-65535 整数')).toBeDefined()
    const checkbox = screen.getByLabelText('连接后自动启用') as HTMLInputElement
    expect(checkbox.checked).toBe(true)
    fireEvent.click(checkbox)
    expect(JSON.parse(screen.getByTestId('dump').textContent ?? '[]')[0]).toMatchObject({
      enabled: false
    })
    fireEvent.click(screen.getByRole('button', { name: '删除规则' }))
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(screen.getByTestId('dump').textContent).toBe('[]')
  })
})

const conn = makeConnection({ id: 'c1', name: 'UBUNTU-VM', host: '192.168.80.128', user: 'dev' })

beforeEach(() => {
  useAppStore.setState({
    projects: [],
    tasks: [],
    selectedProjectId: null,
    openTaskIds: [],
    activeTaskId: null,
    activityMap: {},
    settingsOpen: false,
    connections: [],
    connectionStates: {},
    serverLogs: [],
    uiSettings: {},
    pendingServerInstall: null,
    settingsOpenSection: 'general',
    settingsEditConnectionId: null,
    settingsScope: 'local',
    // SSH 视图态一并复位：前测残留 sshActive/台账会让本测 App 首挂即拉
    // listPortForwards（吃掉 mock 覆写前的默认空清单），rail 点击反成关闭
    sshActive: false,
    sshConsoleCid: null,
    sshOpenCids: [],
    sshDeadCids: [],
    sshBootVeiling: [],
    sshSessionDead: false
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
  for (const t of terminalCache.values()) t.dispose()
  terminalCache.clear()
})

async function renderApp(): Promise<CwbApiMock> {
  const api = installCwbMock({ connections: [conn] })
  render(<App />)
  await waitFor(() => expect(document.querySelector('.sidebar')).toBeDefined())
  return api
}

describe('SshConsoleView 转发状态胶囊（§9.1 状态条）', () => {
  it('无规则不显示；ForwardsChanged（本连接）→ 胶囊出现且计数正确；他连接事件不串台', async () => {
    const api = await renderApp()
    fireEvent.click(screen.getByTestId('btn-ssh-rail'))
    await waitFor(() => expect(screen.getByTestId('ssh-console')).toBeDefined())
    expect(screen.queryByTestId('ssh-forwards-strip')).toBeNull()
    const emit = vi.mocked(api.onForwardsChanged).mock.calls[0]?.[0]
    expect(emit).toBeDefined()
    act(() =>
      emit!({
        connectionId: 'c1',
        forwards: [
          { ruleId: 'r1', localPort: 1521, remoteHost: '127.0.0.1', remotePort: 5432, active: true }
        ]
      })
    )
    const pill = screen.getByTestId('ssh-forwards-strip')
    expect(pill.textContent).toContain('转发')
    expect(pill.textContent).toContain('1/1')
    expect(pill.getAttribute('data-active')).toBe('true')
    // 他连接的事件不污染本台
    act(() => emit!({ connectionId: 'c9', forwards: [] }))
    expect(screen.getByTestId('ssh-forwards-strip')).toBeDefined()
    // 清单清空 → 胶囊隐藏
    act(() => emit!({ connectionId: 'c1', forwards: [] }))
    await waitFor(() => expect(screen.queryByTestId('ssh-forwards-strip')).toBeNull())
  })

  it('部分活跃 → data-active=false 计数 0/2；挂载即经 listPortForwards 初拉', async () => {
    const api = await renderApp()
    // StrictMode 双挂载会调两次初拉——覆盖默认实现而非 mockResolvedValueOnce
    // （Once 被首个被清理实例消耗后，存活实例拿到默认空清单，胶囊不出现）
    vi.mocked(api.listPortForwards).mockImplementation(async () => [
      { ruleId: 'r1', localPort: 1521, remoteHost: '127.0.0.1', remotePort: 5432, active: true },
      { ruleId: 'r2', localPort: 3000, remoteHost: '127.0.0.1', remotePort: 3000, active: false }
    ])
    fireEvent.click(screen.getByTestId('btn-ssh-rail'))
    await waitFor(() => expect(screen.getByTestId('ssh-forwards-strip')).toBeDefined())
    expect(api.listPortForwards).toHaveBeenCalledWith('c1')
    const pill = screen.getByTestId('ssh-forwards-strip')
    expect(pill.textContent).toContain('1/2')
    expect(pill.getAttribute('data-active')).toBe('true')
    // 全部停用 → 灰态 0/2
    const emit = vi.mocked(api.onForwardsChanged).mock.calls[0]?.[0]
    act(() =>
      emit!({
        connectionId: 'c1',
        forwards: [
          { ruleId: 'r1', localPort: 1521, remoteHost: '127.0.0.1', remotePort: 5432, active: false },
          { ruleId: 'r2', localPort: 3000, remoteHost: '127.0.0.1', remotePort: 3000, active: false }
        ]
      })
    )
    expect(screen.getByTestId('ssh-forwards-strip').getAttribute('data-active')).toBe('false')
    expect(screen.getByTestId('ssh-forwards-strip').textContent).toContain('0/2')
  })
})
