import './test-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { TaskTermStrip } from './components/TaskTermStrip'
import { installCwbMock, makeConnection, makeProject, makeTask } from './test-helpers'
import { useAppStore } from './store'

/**
 * v2.8 模式 L（§14）：任务终端右上角镜像状态胶囊。
 * 直渲 TaskTermStrip（ctxbar 全量依赖走 test-helpers cwb mock + 真 store）——
 * 覆盖：模式 L 渲染/对齐态/分叉+脏计数、离线态、模式 R 与普通任务不渲染、
 * 菜单动作（刷新/同步/推送走 store flows）与远端检出分支信息行。
 */

const capProject = makeProject({
  id: 'pc',
  name: 'CapProj',
  isGit: true,
  dir: '/srv/stock/cap',
  connectionId: 'conn-1',
  mirrorDir: 'D:\\WorkWithAI\\mirrors\\cap'
})

const mirrorConn = makeConnection({ id: 'conn-1', localMirrorEnabled: true })

beforeEach(() => {
  useAppStore.setState({
    projects: [capProject],
    connections: [mirrorConn],
    tasks: [],
    activityMap: {},
    mirrorStatusMap: {},
    mirrorError: null
  })
})
afterEach(cleanup)

function mountStrip(taskOpts: Parameters<typeof makeTask>[0] = {}) {
  const api = installCwbMock({ projects: [capProject] })
  const task = makeTask({
    id: 't-cap',
    projectId: 'pc',
    status: 'running',
    cwd: 'D:\\WorkWithAI\\mirrors\\cap',
    ...taskOpts
  })
  render(<TaskTermStrip task={task} remote={false} />)
  return api
}

describe('镜像状态胶囊（模式 L 任务终端右上角）', () => {
  it('模式 L 任务：挂载懒检一次，对齐态绿（0/0）+ 分支名', async () => {
    const api = mountStrip()
    const cap = await screen.findByTestId('mirror-capsule')
    await waitFor(() => expect(api.projectMirrorStatus).toHaveBeenCalledWith('pc'))
    expect(cap.getAttribute('data-state')).toBe('aligned')
    expect(within(cap).getByTestId('mirror-cap-branch').textContent).toBe('master')
    expect(within(cap).getByTestId('mirror-cap-align').textContent).toBe('已对齐')
    expect(within(cap).queryByTestId('mirror-cap-dirty')).toBeNull()
  })

  it('分叉+脏工作区：↑待推/↓待拉 + ●未提交计数；远端检出其他分支 → 菜单提示行', async () => {
    const api = installCwbMock({ projects: [capProject] })
    // 首检（挂载懒检）即返回分叉态——Once 值须在挂载前就位
    vi.mocked(api.projectMirrorStatus).mockResolvedValueOnce({
      status: { branch: 'feature/x', dirtyCount: 3, ahead: 2, behind: 1, newBranch: false, offline: false },
      remoteBranch: 'master'
    })
    const task = makeTask({ id: 't-cap', projectId: 'pc', status: 'running', cwd: 'D:\\WorkWithAI\\mirrors\\cap' })
    render(<TaskTermStrip task={task} remote={false} />)
    const cap = await screen.findByTestId('mirror-capsule')
    await waitFor(() => expect(cap.getAttribute('data-state')).toBe('diverged'))
    expect(within(cap).getByTestId('mirror-cap-align').textContent).toContain('2 待推')
    expect(within(cap).getByTestId('mirror-cap-align').textContent).toContain('1 待拉')
    expect(within(cap).getByTestId('mirror-cap-dirty').textContent).toContain('3')

    // 浮窗：远端检出分支（master）≠ 镜像分支（feature/x）→ 异分支警示（推送不落其工作区）
    fireEvent.click(cap)
    const pop = screen.getByTestId('mirror-capsule-pop')
    expect(within(pop).getByTestId('mirror-cap-remote').textContent).toContain('master')
    expect(within(pop).getByTestId('mirror-cap-remote').textContent).toContain('不落其工作区')
    // 明细行：本地分支 / 远端同名分支 / commit 对齐
    expect(within(pop).getByTestId('mirror-pop-rows').textContent).toContain('本地分支')
    expect(within(pop).getByTestId('mirror-pop-rows').textContent).toContain('origin/feature/x')
  })

  it('浮窗动作：刷新检测重拉状态；同步/推送走 store flows（成功后自动重检）；打开 Git 工作台', async () => {
    const api = mountStrip()
    const openSpy = vi.spyOn(useAppStore.getState(), 'openGitPanel')
    await screen.findByTestId('mirror-capsule')
    await waitFor(() => expect(api.projectMirrorStatus).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByTestId('mirror-capsule'))
    fireEvent.click(screen.getByTestId('mirror-cap-refresh'))
    await waitFor(() => expect(api.projectMirrorStatus).toHaveBeenCalledTimes(2))
    expect(screen.queryByTestId('mirror-capsule-pop')).toBeNull()

    // 推送：成功（code 0）→ store 自动重检（+1 次状态调用）
    fireEvent.click(screen.getByTestId('mirror-capsule'))
    fireEvent.click(screen.getByTestId('mirror-cap-push'))
    await waitFor(() => expect(api.pushProjectMirror).toHaveBeenCalledWith('pc'))
    await waitFor(() => expect(api.projectMirrorStatus).toHaveBeenCalledTimes(3))

    // 同步同理
    fireEvent.click(screen.getByTestId('mirror-capsule'))
    fireEvent.click(screen.getByTestId('mirror-cap-sync'))
    await waitFor(() => expect(api.syncProjectMirror).toHaveBeenCalledWith('pc'))
    await waitFor(() => expect(api.projectMirrorStatus).toHaveBeenCalledTimes(4))

    // 打开 Git 工作台：与 TabBar Git 按钮同一 openGitPanel 动作（镜像项目路由本地镜像仓）
    fireEvent.click(screen.getByTestId('mirror-capsule'))
    fireEvent.click(screen.getByTestId('mirror-cap-opengit'))
    expect(openSpy).toHaveBeenCalledWith('pc')
    expect(screen.queryByTestId('mirror-capsule-pop')).toBeNull()
  })

  it('离线（fetch 失败）：灰态 + 离线文案；诊断尾部进浮窗', async () => {
    const api = mountStrip()
    // 首检（默认对齐）过后注入离线结果，再触发一次检测——胶囊就地变灰
    vi.mocked(api.projectMirrorStatus).mockResolvedValue({
      status: {
        branch: 'master',
        dirtyCount: 0,
        ahead: null,
        behind: null,
        newBranch: false,
        offline: true,
        message: 'ssh: connect to host 100.99.205.96 port 22: Connection timed out'
      }
    })
    await act(async () => {
      await useAppStore.getState().checkMirrorStatusFlow('pc')
    })
    const cap = await screen.findByTestId('mirror-capsule')
    expect(cap.getAttribute('data-state')).toBe('offline')
    expect(within(cap).getByTestId('mirror-cap-align').textContent).toContain('离线')
    fireEvent.click(cap)
    expect(screen.getByTestId('mirror-capsule-pop').textContent).toContain('Connection timed out')
  })

  it('模式 R 任务（routeMode="remote"）与普通本地项目任务均不渲染胶囊', async () => {
    // 模式 R：镜像项目但任务显式远端
    mountStrip({ routeMode: 'remote' })
    await act(async () => {})
    expect(screen.queryByTestId('mirror-capsule')).toBeNull()
    cleanup()

    // 普通本地项目（无 mirrorDir）
    const plain = makeProject({ id: 'pl', name: 'Plain', isGit: true, dir: 'D:\\plain' })
    installCwbMock({ projects: [plain] })
    useAppStore.setState({ projects: [plain] })
    const task = makeTask({ id: 't-plain', projectId: 'pl', status: 'running' })
    render(<TaskTermStrip task={task} remote={false} />)
    await act(async () => {})
    expect(screen.queryByTestId('mirror-capsule')).toBeNull()
  })

  it('状态探测异常：落 offline 降级态并展示诊断，不永久停在「检测中…」', async () => {
    const api = mountStrip()
    vi.mocked(api.projectMirrorStatus).mockRejectedValue(new Error('git not found'))
    useAppStore.setState({ mirrorStatusMap: {} })
    await act(async () => {
      await useAppStore.getState().checkMirrorStatusFlow('pc')
    })
    const cap = await screen.findByTestId('mirror-capsule')
    expect(cap.getAttribute('data-state')).toBe('offline')
    fireEvent.click(cap)
    expect(screen.getByTestId('mirror-capsule-pop').textContent).toContain('git not found')
  })

  it('v2 指挥浮窗：切到「变更与提交」分页勾选文件并快捷提交，底部回显命令', async () => {
    const api = mountStrip()
    vi.mocked(api.listDiff).mockResolvedValue({
      base: 'HEAD',
      files: [{ path: 'src/a.ts', status: 'M', staged: true, add: 4, del: 1 }]
    })
    vi.mocked(api.gitAction).mockResolvedValue({ ok: true })
    await screen.findByTestId('mirror-capsule')
    fireEvent.click(screen.getByTestId('mirror-capsule'))
    fireEvent.click(screen.getByTestId('mirror-tab-changes'))
    await waitFor(() => expect(api.listDiff).toHaveBeenCalledWith('pc', 'D:\\WorkWithAI\\mirrors\\cap'))
    fireEvent.change(screen.getByTestId('mirror-qc-input'), { target: { value: 'fix: quick commit' } })
    fireEvent.click(screen.getByTestId('mirror-qc-commit'))
    await waitFor(() =>
      expect(api.gitAction).toHaveBeenCalledWith(
        'pc',
        { op: 'commit', message: 'fix: quick commit' },
        'D:\\WorkWithAI\\mirrors\\cap'
      )
    )
    expect(screen.getByTestId('mirror-cmd-echo').textContent).toContain('OK')
  })

  it('连接未开启本地镜像开发模式（默认关闭）时，即使项目带 mirrorDir 也不渲染胶囊', async () => {
    useAppStore.setState({
      connections: [makeConnection({ id: 'conn-1' })]
    })
    mountStrip()
    await act(async () => {})
    expect(screen.queryByTestId('mirror-capsule')).toBeNull()
  })
})
