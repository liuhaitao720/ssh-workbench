import './test-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App } from './App'
import { installCwbMock, makeConnection, makeProject, makeTask } from './test-helpers'
import { useAppStore } from './store'
import type { GitRepoStatus } from '../../shared/types'

/**
 * v2.2.5 Git 工作台（合并审查窗口——用户指令）：项目菜单打开 → 历史模式
 * （分支/时间线/详情）→ 动作弹窗（拉取 --rebase / 推送 -f 确认）→ 模式切到
 * 工作区（openReview→listDiff，DiffReview 嵌入）。IPC 面 mock（gitStatus/
 * gitLog/gitCommitDetail/gitAction/listDiff）。
 */

const gitProject = makeProject({ id: 'p1', name: 'RepoA', dir: '/home/dev/repo-a', isGit: true })
const task1 = makeTask({ id: 't1', projectId: 'p1', name: '任务一', cwd: '/home/dev/repo-a' })

function statusFixture(): GitRepoStatus {
  return {
    current: 'main',
    branches: [
      { name: 'main', isRemote: false, upstream: 'origin/main', behind: 3, short: 'c7d9c32' },
      { name: 'feature/x', isRemote: false, ahead: 2, short: '550badc' },
      { name: 'origin/main', isRemote: true, short: 'dead00f' }
    ],
    remotes: [{ name: 'origin', fetchUrl: 'https://github.com/u/repo-a.git' }],
    stashes: [{ index: 0, short: 'a1b2c3d', message: 'WIP on main' }],
    wcCount: 2
  }
}

const COMMITS = [
  { graph: '* ', hash: '550badc4f2d7', short: '550badc', author: 'Haitao LIU', date: '2026-11-23T14:32:11+08:00', subject: 'fix(term): v2.2.4 追加', refs: 'HEAD -> feature/x' },
  { graph: '|\n| * ', hash: 'c7d9c3244e0', short: 'c7d9c32', author: 'Haitao LIU', date: '2026-11-23T14:10:00+08:00', subject: 'docs(release): v2.2.4 发布说明', refs: undefined }
]

beforeEach(() => {
  useAppStore.setState({
    projects: [gitProject],
    tasks: [task1],
    openTaskIds: ['t1'],
    activeTaskId: 't1',
    selectedProjectId: 'p1',
    activityMap: {},
    settingsOpen: false,
    connections: [],
    connectionStates: {},
    serverLogs: [],
    uiSettings: {},
    filesTargetConn: null,
    pendingServerInstall: null,
    settingsScope: 'local',
    reviewState: null,
    gitPanel: null,
    gitActive: false,
    reviewActive: false,
    sshActive: false
  })
  localStorage.removeItem('cwb-language')
})
afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
})

async function openViaMenu(api: ReturnType<typeof installCwbMock>): Promise<void> {
  vi.mocked(api.gitStatus).mockResolvedValue({ ok: true, status: statusFixture() })
  vi.mocked(api.gitLog).mockResolvedValue({ ok: true, commits: COMMITS })
  vi.mocked(api.gitPushPreview).mockImplementation(async (_pid, opts) => ({
    ok: true,
    preview: {
      remote: opts.remote,
      localBranch: opts.localBranch,
      remoteBranch: opts.remoteBranch,
      isNewBranch: opts.remoteBranch !== 'main',
      hasUpstream: opts.localBranch === 'main',
      ...(opts.localBranch === 'main' ? { upstream: 'origin/main' } : {}),
      ahead: opts.localBranch === 'feature/x' ? 2 : 0,
      behind: opts.localBranch === 'main' ? 3 : 0,
      commits:
        opts.localBranch === 'feature/x'
          ? [
              { hash: '550badc4f2d7', short: '550badc', author: 'Haitao LIU', date: '2026-11-23T14:32:11+08:00', subject: 'fix(term): v2.2.4 追加' },
              { hash: 'c7d9c3244e0', short: 'c7d9c32', author: 'Haitao LIU', date: '2026-11-23T14:10:00+08:00', subject: 'docs(release): v2.2.4 发布说明' }
            ]
          : [],
      truncated: false
    }
  }))
  render(<App />)
  // 项目行「项目操作」菜单 → Git 管理…
  const row = await waitFor(() => document.querySelector('li[data-project-id="p1"]') as HTMLElement)
  fireEvent.click(within(row).getByRole('button', { name: '项目操作' }))
  fireEvent.click(await screen.findByText('Git 管理…'))
  await waitFor(() => expect(screen.getByTestId('git-frame')).toBeDefined())
  // v3 默认直接进入「AI 协同」分屏常用态；本套件测试历史模式功能，先切到「历史」页签
  fireEvent.click(screen.getByTestId('git-mode-history'))
  await waitFor(() => expect(screen.getByTestId('git-history')).toBeDefined())
}

describe('v2.2.5 Git 工作台（L2.5 装配）', () => {
  it('项目菜单「Git 管理…」→ Git tab + 历史模式：分支列表/时间线/顶栏（当前分支+Stash 数）', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    await openViaMenu(api)
    expect(api.gitStatus).toHaveBeenCalledWith('p1')
    expect(api.gitLog).toHaveBeenCalledWith('p1', undefined, undefined)
    // 分支列表：本地组当前置顶 + ahead/behind；远程组
    const frame = screen.getByTestId('git-frame')
    expect(within(frame).getByText('main')).toBeDefined()
    expect(within(frame).getAllByTestId('git-branch')).toHaveLength(3)
    expect(within(frame).getAllByText('↓3').length).toBeGreaterThan(0)
    // 提交行 + graph 前缀渲染
    expect(within(frame).getAllByTestId('git-commit')).toHaveLength(2)
    expect(within(frame).getByText('fix(term): v2.2.4 追加')).toBeDefined()
    // 顶栏：Stash (1)
    expect(within(frame).getByText(/Stash \(1\)/)).toBeDefined()
    // 任务 tab 留存退后台
    expect(document.querySelector('li[data-task-id="t1"]')).toBeDefined()
  })

  it('点击提交 → gitCommitDetail（文件 ±行数渲染）；切到工作区 → openReview（listDiff）+ DiffReview 嵌入', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    vi.mocked(api.listDiff).mockResolvedValue({
      base: 'HEAD' as const,
      files: [{ path: 'src/a.ts', status: 'M' as const, add: 3, del: 1 }]
    })
    await openViaMenu(api)
    // 提交详情
    vi.mocked(api.gitCommitDetail).mockResolvedValue({
      ok: true,
      message: 'fix(term): 主题\n\n正文',
      author: 'Haitao LIU',
      date: '2026-11-23T14:32:11+08:00',
      files: [
        { path: 'src/a.ts', status: 'M', add: 12, del: 4 },
        { path: 'old.ts', oldPath: 'prev.ts', path2: undefined, status: 'R' } as never
      ]
    })
    fireEvent.click(screen.getAllByTestId('git-commit')[0]!)
    await waitFor(() => expect(api.gitCommitDetail).toHaveBeenCalledWith('p1', '550badc4f2d7'))
    await waitFor(() => expect(screen.getByText('+12')).toBeDefined())
    // 模式切换 → 工作区（openReview → listDiff → DiffReview 文件行嵌入）
    fireEvent.click(screen.getByTestId('git-mode-worktree'))
    await waitFor(() => expect(api.listDiff).toHaveBeenCalledWith('p1', '/home/dev/repo-a'))
    await waitFor(() => expect(screen.getByText('src/a.ts')).toBeDefined())
    // 切回历史（gitActive）
    fireEvent.click(screen.getByTestId('git-mode-history'))
    await waitFor(() => expect(screen.getAllByTestId('git-commit').length).toBeGreaterThan(0))
  })

  it('分支右键「检出 checkout」→ gitAction {op:switch}；远程分支 → switchTrack', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    await openViaMenu(api)
    vi.mocked(api.gitAction).mockResolvedValue({ ok: true })
    // 本地分支 feature/x（非当前）右键 → 检出
    const row = screen.getAllByTestId('git-branch').find((el) => el.getAttribute('data-branch') === 'feature/x')!
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByText('检出 checkout'))
    await waitFor(() => expect(api.gitAction).toHaveBeenCalledWith('p1', { op: 'switch', branch: 'feature/x' }))
  })

  it('拉取弹窗选 --rebase → {op:pull,mode:rebase}；IDEA 式推送弹窗：受保护分支强推需输入分支名确认', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    await openViaMenu(api)
    vi.mocked(api.gitAction).mockResolvedValue({ ok: true })
    // 拉取：直接 pull 可选仓库/remote/branch，选 --rebase → 确认
    fireEvent.click(screen.getByTitle('拉取（git pull）'))
    const dlg = await screen.findByRole('dialog', { name: '拉取（git pull）' })
    expect((within(dlg).getByTestId('git-pull-remote') as HTMLSelectElement).value).toBe('origin')
    expect((within(dlg).getByTestId('git-pull-branch') as HTMLInputElement).value).toBe('main')
    fireEvent.click(within(dlg).getByLabelText('变基 --rebase'))
    fireEvent.click(within(dlg).getByTestId('git-pull-submit'))
    await waitFor(() =>
      expect(api.gitAction).toHaveBeenCalledWith('p1', { op: 'pull', mode: 'rebase', remote: 'origin', branch: 'main' })
    )
    // 推送：打开 IDEA 式弹窗 → 展开 split 菜单 → 选强制推送 (-f) → 受保护分支 main 需输入确认
    fireEvent.click(screen.getByTitle('推送（git push）'))
    const pdlg = await screen.findByRole('dialog', { name: '推送（git push）' })
    await waitFor(() => expect(api.gitPushPreview).toHaveBeenCalledWith('p1', expect.objectContaining({ localBranch: 'main', remote: 'origin', remoteBranch: 'main' })))
    fireEvent.click(within(pdlg).getByTestId('git-push-menu-btn'))
    fireEvent.click(within(pdlg).getByTestId('git-push-opt-force'))
    const confirmBox = await within(pdlg).findByTestId('git-push-force-confirm')
    expect(confirmBox.textContent).toContain('受保护分支')
    const submitForce = within(confirmBox).getByTestId('git-push-force-submit') as HTMLButtonElement
    expect(submitForce.disabled).toBe(true)
    fireEvent.change(within(confirmBox).getByTestId('git-push-protected-input'), { target: { value: 'main' } })
    expect(submitForce.disabled).toBe(false)
    fireEvent.click(submitForce)
    await waitFor(() =>
      expect(api.gitAction).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ op: 'push', force: true, forceMode: 'force', remote: 'origin', localBranch: 'main', remoteBranch: 'main' })
      )
    )
  })

  it('IDEA 式推送弹窗：分支右键定向推送（非当前分支 + 新分支自动 -u + upToCommit + 被拒恢复）', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    vi.mocked(api.gitCommitDetail).mockResolvedValue({
      ok: true,
      message: 'fix(term): v2.2.4 追加',
      author: 'Haitao LIU',
      date: '2026-11-23T14:32:11+08:00',
      files: [{ path: 'src/a.ts', status: 'M', add: 5, del: 1 }]
    })
    await openViaMenu(api)
    // 远程分支右键不显示「推送」，显示 IDEA 式命名 Pull/Merge
    const remoteRow = screen.getAllByTestId('git-branch').find((el) => el.getAttribute('data-branch') === 'origin/main')!
    fireEvent.contextMenu(remoteRow)
    await waitFor(() => expect(screen.getByText('查看提交记录')).toBeDefined())
    expect(screen.queryByRole('menuitem', { name: /推送/ })).toBeNull()
    expect(screen.getByText("拉取 'origin/main' 到 'main'…")).toBeDefined()
    expect(screen.getByText("合并 'origin/main' 到 'main'…")).toBeDefined()
    fireEvent.keyDown(window, { key: 'Escape' })

    // 本地分支 feature/x 右键 → 推送（选中 feature/x 而非 main）
    const featRow = screen.getAllByTestId('git-branch').find((el) => el.getAttribute('data-branch') === 'feature/x')!
    fireEvent.contextMenu(featRow)
    fireEvent.click(await screen.findByText("推送 'feature/x'…"))
    const pdlg = await screen.findByTestId('git-push-dialog')
    await waitFor(() => expect(within(pdlg).getByTestId('git-push-new-badge')).toBeDefined())
    expect((within(pdlg).getByTestId('git-push-local-branch') as HTMLSelectElement).value).toBe('feature/x')
    expect(within(pdlg).getAllByTestId('git-push-commit')).toHaveLength(2)

    // 修改目标分支名并选择「仅推至第 2 条 commit」
    fireEvent.change(within(pdlg).getByTestId('git-push-remote-branch'), { target: { value: 'feature/y' } })
    const commitsAfter = await within(pdlg).findAllByTestId('git-push-commit')
    fireEvent.contextMenu(commitsAfter[1]!)
    expect(within(pdlg).getByTestId('git-push-upto-chip').textContent).toContain('c7d9c32')

    // 模拟被拒（non-fast-forward）→ 弹窗保留并展示 Pull (Rebase) 恢复按钮
    vi.mocked(api.gitAction).mockResolvedValueOnce({
      ok: false,
      error: '! [rejected] feature/x -> feature/y (non-fast-forward)'
    })
    fireEvent.click(within(pdlg).getByTestId('git-push-submit'))
    await waitFor(() => expect(within(pdlg).getByTestId('git-push-errors')).toBeDefined())
    expect(api.gitAction).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({
        op: 'push',
        remote: 'origin',
        localBranch: 'feature/x',
        remoteBranch: 'feature/y',
        upToCommit: 'c7d9c3244e0'
      })
    )
    const recover = within(pdlg).getByTestId('git-push-recover')
    vi.mocked(api.gitAction).mockResolvedValueOnce({ ok: true })
    fireEvent.click(within(recover).getByText('Pull (Rebase)'))
    await waitFor(() => expect(api.gitAction).toHaveBeenCalledWith('p1', { op: 'pull', mode: 'rebase' }))
  })

  it('IDEA 式分支右键 Pull 与 Merge（支持远程分支合并 + --squash）', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    await openViaMenu(api)
    vi.mocked(api.gitAction).mockResolvedValue({ ok: true })
    // 右键远程分支 origin/main → Pull 弹窗预填 origin / main
    const remoteRow = screen.getAllByTestId('git-branch').find((el) => el.getAttribute('data-branch') === 'origin/main')!
    fireEvent.contextMenu(remoteRow)
    fireEvent.click(await screen.findByText("拉取 'origin/main' 到 'main'…"))
    const pullDlg = await screen.findByTestId('git-pull-dialog')
    expect((within(pullDlg).getByTestId('git-pull-remote') as HTMLSelectElement).value).toBe('origin')
    expect((within(pullDlg).getByTestId('git-pull-branch') as HTMLInputElement).value).toBe('main')
    fireEvent.click(within(pullDlg).getByTestId('git-pull-submit'))
    await waitFor(() =>
      expect(api.gitAction).toHaveBeenCalledWith('p1', { op: 'pull', mode: 'default', remote: 'origin', branch: 'main' })
    )
    // 右键远程分支 origin/main → Merge 弹窗预填 origin/main，选 --squash
    fireEvent.contextMenu(remoteRow)
    fireEvent.click(await screen.findByText("合并 'origin/main' 到 'main'…"))
    const mergeDlg = await screen.findByTestId('git-merge-dialog')
    expect((within(mergeDlg).getByTestId('git-merge-source') as HTMLSelectElement).value).toBe('origin/main')
    fireEvent.click(within(mergeDlg).getByTestId('git-merge-squash'))
    fireEvent.click(within(mergeDlg).getByTestId('git-merge-submit'))
    await waitFor(() =>
      expect(api.gitAction).toHaveBeenCalledWith('p1', { op: 'merge', branch: 'origin/main', mode: 'squash' })
    )
  })

  it('v2.2.7 分支右键「查看提交记录」→ gitLog 带分支过滤 + chip 可清除回全分支', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    await openViaMenu(api)
    // 本地分支 feature/x 右键 → 查看提交记录
    const row = screen.getAllByTestId('git-branch').find((el) => el.getAttribute('data-branch') === 'feature/x')!
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByText('查看提交记录'))
    await waitFor(() => expect(api.gitLog).toHaveBeenLastCalledWith('p1', undefined, 'feature/x'))
    // chip 显示分支名
    const chip = await screen.findByTestId('git-log-branch-chip')
    expect(chip.textContent).toContain('feature/x')
    // × 清除 → 回全分支（undefined）且 chip 消失
    fireEvent.click(chip.querySelector('button')!)
    await waitFor(() => expect(api.gitLog).toHaveBeenLastCalledWith('p1', undefined, undefined))
    await waitFor(() => expect(screen.queryByTestId('git-log-branch-chip')).toBeNull())
  })

  it('v2.2.6 工作区未提交变更卡：wcCount>0 显示（含文件数）→ 点击直达工作区模式（listDiff+DiffReview 渲染）', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    vi.mocked(api.listDiff).mockResolvedValue({
      base: 'HEAD' as const,
      files: [{ path: 'src/a.ts', status: 'M' as const, add: 3, del: 1 }]
    })
    await openViaMenu(api)
    // statusFixture wcCount=2 → 卡片渲染含文件数
    const card = await screen.findByTestId('git-wc-card')
    expect(card.textContent).toContain('工作区未提交变更')
    expect(card.textContent).toContain('2 个文件')
    fireEvent.click(card)
    // 直达工作区模式：openReview → listDiff → DiffReview 文件列表渲染
    await waitFor(() => expect(api.listDiff).toHaveBeenCalledWith('p1', '/home/dev/repo-a'))
    await waitFor(() => expect(screen.getByText('src/a.ts')).toBeDefined())
    expect(screen.getByTestId('git-frame')).toBeDefined()
  })

  it('Stash 面板：push 带消息 → {op:stashPush,message}；远程管理：添加 origin2 → {op:remoteAdd}', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    await openViaMenu(api)
    vi.mocked(api.gitAction).mockResolvedValue({ ok: true })
    // Stash
    fireEvent.click(screen.getByTitle('Stash 暂存区'))
    const sdlg = await screen.findByRole('dialog', { name: 'Stash 暂存区' })
    expect(within(sdlg).getByTestId('git-stash-row')).toBeDefined() // 列表渲染
    fireEvent.change(within(sdlg).getByTestId('git-stash-msg'), { target: { value: 'wip 一下' } })
    fireEvent.click(within(sdlg).getByText('暂存当前变更'))
    await waitFor(() => expect(api.gitAction).toHaveBeenCalledWith('p1', { op: 'stashPush', message: 'wip 一下' }))
    // 远程管理
    fireEvent.click(screen.getByTitle('远程仓库 URL 管理'))
    const rdlg = await screen.findByRole('dialog', { name: '远程仓库 URL 管理' })
    expect(within(rdlg).getByTestId('git-remote-row')).toBeDefined()
    fireEvent.change(within(rdlg).getAllByRole('textbox')[0]!, { target: { value: 'origin2' } })
    fireEvent.change(within(rdlg).getAllByRole('textbox')[1]!, { target: { value: 'https://github.com/u/r2.git' } })
    fireEvent.click(within(rdlg).getByText('添加'))
    await waitFor(() =>
      expect(api.gitAction).toHaveBeenCalledWith('p1', {
        op: 'remoteAdd',
        name: 'origin2',
        url: 'https://github.com/u/r2.git'
      })
    )
  })

  it('Git 弹窗关闭途径（2026-11-30 真机验收修正）：stash/远程开弹窗即收焦，Esc / 遮罩点击 / 右上 × 均可关闭', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    await openViaMenu(api)
    // 收焦：开弹窗后焦点落在覆层内（原先留在覆层外触发按钮上，Esc 不生效）
    fireEvent.click(screen.getByTitle('Stash 暂存区'))
    const sdlg = await screen.findByRole('dialog', { name: 'Stash 暂存区' })
    expect(sdlg.contains(document.activeElement)).toBe(true)
    // Esc（不必先点进弹窗）
    fireEvent.keyDown(sdlg, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stash 暂存区' })).toBeNull())
    // 遮罩点击（点覆层本身、非卡片）
    fireEvent.click(screen.getByTitle('Stash 暂存区'))
    const s2 = await screen.findByRole('dialog', { name: 'Stash 暂存区' })
    fireEvent.click(s2)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stash 暂存区' })).toBeNull())
    // 右上 ×（全部 GitDialog 统一；stash/远程原先没有取消按钮）
    fireEvent.click(screen.getByTitle('Stash 暂存区'))
    const s3 = await screen.findByRole('dialog', { name: 'Stash 暂存区' })
    fireEvent.click(within(s3).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stash 暂存区' })).toBeNull())
    // 远程弹窗同验 Esc
    fireEvent.click(screen.getByTitle('远程仓库 URL 管理'))
    const rdlg2 = await screen.findByRole('dialog', { name: '远程仓库 URL 管理' })
    fireEvent.keyDown(rdlg2, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '远程仓库 URL 管理' })).toBeNull())
  })

  it('非 git 容器项目（多仓库子目录）：扫描子仓库并支持切换仓库与空仓库提示', async () => {
    const nicProject = makeProject({ id: 'p-nic', name: 'nic', dir: '/home/dev/nic', isGit: false, connectionId: 'c1' })
    const nicTask = makeTask({ id: 't-nic', projectId: 'p-nic', name: 'NIC 任务' })
    const api = installCwbMock({ projects: [nicProject], tasks: [nicTask] })
    vi.mocked(api.gitListRepos).mockResolvedValue({
      ok: true,
      repos: [
        { name: 'repo-a', relPath: 'repo-a', dir: '/home/dev/nic/repo-a' },
        { name: 'sub/repo-b', relPath: 'sub/repo-b', dir: '/home/dev/nic/sub/repo-b' }
      ]
    })
    vi.mocked(api.gitStatus).mockResolvedValue({ ok: true, status: statusFixture() })
    vi.mocked(api.gitLog).mockResolvedValue({ ok: true, commits: COMMITS })

    render(<App />)
    await act(async () => {
      useAppStore.getState().openGitPanel('p-nic')
    })

    const select = (await screen.findByTestId('git-repo-select')) as HTMLSelectElement
    expect(select.value).toBe('/home/dev/nic/repo-a')
    fireEvent.click(screen.getByTestId('git-mode-history'))
    await waitFor(() => expect(api.gitStatus).toHaveBeenCalledWith('p-nic', '/home/dev/nic/repo-a'))
    await waitFor(() => expect(api.gitLog).toHaveBeenCalledWith('p-nic', undefined, undefined, '/home/dev/nic/repo-a'))

    // 切换子仓库 → 重新加载新子仓库状态与提交记录
    fireEvent.change(select, { target: { value: '/home/dev/nic/sub/repo-b' } })
    await waitFor(() => expect(api.gitStatus).toHaveBeenCalledWith('p-nic', '/home/dev/nic/sub/repo-b'))
    await waitFor(() => expect(api.gitLog).toHaveBeenCalledWith('p-nic', undefined, undefined, '/home/dev/nic/sub/repo-b'))

    // 无子仓库时显示空提示
    vi.mocked(api.gitListRepos).mockResolvedValueOnce({ ok: true, repos: [] })
    await act(async () => {
      useAppStore.getState().closeGitPanel()
    })
    await act(async () => {
      useAppStore.getState().openGitPanel('p-nic')
    })
    expect(await screen.findByTestId('git-no-repos')).toBeDefined()
  })

  it('v2.8 模式 L：镜像项目工作台=本地镜像仓——仓库清单不走 gitListRepos，gitStatus 显式带镜像 dir', async () => {
    const mirrorProj = makeProject({
      id: 'p-mir',
      name: 'MirrorRepo',
      dir: '/srv/stock/mirror-proj',
      connectionId: 'conn-1',
      mirrorDir: 'D:\\WorkWithAI\\mirrors\\mirror-proj',
      isGit: true
    })
    const api = installCwbMock({
      projects: [mirrorProj],
      connections: [makeConnection({ id: 'conn-1', localMirrorEnabled: true })]
    })
    vi.mocked(api.gitStatus).mockResolvedValue({ ok: true, status: statusFixture() })
    vi.mocked(api.gitLog).mockResolvedValue({ ok: true, commits: COMMITS })

    render(<App />)
    await act(async () => {
      useAppStore.getState().openGitPanel('p-mir')
    })
    fireEvent.click(await screen.findByTestId('git-mode-history'))

    // 镜像项目 isGit → 仓库清单直接本地镜像仓（不远端扫描）；repoDir ≠ project.dir
    // → gitStatus/gitLog 显式带镜像 dir（main 侧 gitRunnerFor 镜像分支据此走本地 runner）
    await waitFor(() => expect(api.gitStatus).toHaveBeenCalledWith('p-mir', 'D:\\WorkWithAI\\mirrors\\mirror-proj'))
    await waitFor(() =>
      expect(api.gitLog).toHaveBeenCalledWith('p-mir', undefined, undefined, 'D:\\WorkWithAI\\mirrors\\mirror-proj')
    )
    expect(api.gitListRepos).not.toHaveBeenCalled()
    expect(screen.getByTestId('git-topo-banner')).toBeDefined()
  })

  it('v2.8 Git 工作台 v2：顶栏 Fetch + 工作区变更分组暂存与提交构造器', async () => {
    const api = installCwbMock({ projects: [gitProject], tasks: [task1] })
    vi.mocked(api.listDiff).mockResolvedValue({
      base: 'HEAD' as const,
      files: [
        { path: 'src/staged.ts', status: 'M' as const, staged: true, add: 5, del: 2 },
        { path: 'src/unstaged.ts', status: 'A' as const, staged: false, add: 10 }
      ]
    })
    vi.mocked(api.gitAction).mockResolvedValue({ ok: true })
    await openViaMenu(api)

    // 顶栏 Fetch
    fireEvent.click(screen.getByTestId('git-fetch-btn'))
    await waitFor(() => expect(api.gitAction).toHaveBeenCalledWith('p1', { op: 'fetch', prune: true }))

    // 切到工作区模式 → 看到提交构造器与全部暂存按钮
    fireEvent.click(screen.getByTestId('git-mode-worktree'))
    await screen.findByTestId('git-commit-composer')
    fireEvent.click(screen.getByTestId('diff-stage-all'))
    await waitFor(() => expect(api.gitAction).toHaveBeenCalledWith('p1', { op: 'stage' }))

    // 提交已暂存改动
    fireEvent.change(screen.getByTestId('git-commit-input'), { target: { value: 'feat: workbench v2' } })
    fireEvent.click(screen.getByTestId('git-commit-btn'))
    await waitFor(() =>
      expect(api.gitAction).toHaveBeenCalledWith('p1', { op: 'commit', message: 'feat: workbench v2', amend: false })
    )
  })
})
