import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  BranchDiffResult,
  CheckpointInfo,
  WorkbenchDiffDetail,
  WorkbenchStatusSummary
} from '../../../shared/git-workbench'
import { GitWorkbenchProvider, GitWorkbenchView, type GitHostAdapter } from './index'

afterEach(cleanup)

function makeAdapter(overrides?: {
  summary?: WorkbenchStatusSummary
  detail?: WorkbenchDiffDetail
  isAiRunning?: boolean
}): { adapter: GitHostAdapter; sendContextToAi: ReturnType<typeof vi.fn> } {
  const sendContextToAi = vi.fn()
  const summary: WorkbenchStatusSummary = overrides?.summary ?? {
    branch: 'feat/ai-git',
    detached: false,
    ahead: 1,
    behind: 0,
    operation: null,
    conflictCount: 0,
    files: [
      { path: 'src/app.ts', status: 'M', xy: 'MM', staged: true, unstaged: true, conflict: false, add: 5, del: 2 },
      { path: 'docs/新文档.md', status: 'U', xy: '??', staged: false, unstaged: true, conflict: false, add: 3, del: 0 }
    ]
  }
  const detail: WorkbenchDiffDetail = overrides?.detail ?? {
    path: 'src/app.ts',
    status: 'M',
    scope: 'unstaged',
    binary: false,
    truncated: false,
    hunks: [
      {
        header: '@@ -1,3 +1,4 @@',
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 4,
        lines: [
          { type: 'ctx', oldNo: 1, newNo: 1, text: 'const a = 1' },
          {
            type: 'del',
            oldNo: 2,
            text: 'return null',
            spans: [
              { text: 'return ', changed: false },
              { text: 'null', changed: true }
            ]
          },
          {
            type: 'add',
            newNo: 2,
            text: 'return true',
            spans: [
              { text: 'return ', changed: false },
              { text: 'true', changed: true }
            ]
          }
        ]
      }
    ]
  }
  const pr: BranchDiffResult = {
    baseRef: 'main',
    headRef: 'HEAD',
    commits: 2,
    files: [{ path: 'src/app.ts', status: 'M', add: 5, del: 2 }]
  }
  const checkpoints: CheckpointInfo[] = [
    { id: '1', ref: 'refs/cwb/checkpoints/1', commit: 'abc12345', createdAt: 1700000000000, label: '第1轮前' }
  ]

  const adapter: GitHostAdapter = {
    api: {
      getStatusSummary: vi.fn(async () => summary),
      readFileDiff: vi.fn(async (path, scope, status) => ({ ...detail, path, scope, status })),
      stageFiles: vi.fn(async () => ({ ok: true })),
      unstageFiles: vi.fn(async () => ({ ok: true })),
      discardFile: vi.fn(async () => ({ ok: true })),
      commit: vi.fn(async () => ({ ok: true })),
      push: vi.fn(async () => ({ ok: true })),
      stageHunk: vi.fn(async () => ({ ok: true })),
      revertHunk: vi.fn(async () => ({ ok: true })),
      resolveConflict: vi.fn(async () => ({ ok: true, remainingConflicts: 0 })),
      operationAbort: vi.fn(async () => ({ ok: true })),
      operationContinue: vi.fn(async () => ({ ok: true })),
      getBranchDiff: vi.fn(async () => pr),
      readBranchFileDiff: vi.fn(async (_base, path) => ({ ...detail, path, scope: 'branch' as const })),
      listCheckpoints: vi.fn(async () => checkpoints),
      createCheckpoint: vi.fn(async () => checkpoints[0]!),
      restoreCheckpoint: vi.fn(async () => ({ ok: true })),
      resetSoft: vi.fn(async () => ({ ok: true })),
      generateCommitMessage: vi.fn(async () => ({
        message: 'feat(app): 优化返回值逻辑',
        staged: true,
        fallback: false
      }))
    },
    aiBridge: {
      isAiRunning: overrides?.isAiRunning ?? false,
      canInteract: true,
      sendContextToAi
    },
    env: {
      copyText: vi.fn(async () => {}),
      confirm: vi.fn(() => true),
      splitOpen: false,
      onToggleSplit: vi.fn()
    }
  }
  return { adapter, sendContextToAi }
}

describe('GitWorkbenchView (portable UI)', () => {
  it('展示 MM 双态分离、未跟踪文件可点击、Reviewed 进度条与并排视图切换', async () => {
    const { adapter } = makeAdapter()
    render(
      <GitWorkbenchProvider adapter={adapter}>
        <GitWorkbenchView />
      </GitWorkbenchProvider>
    )

    await waitFor(() => expect(screen.getByTestId('gw-diff-pane')).toBeTruthy())
    expect(screen.getByTestId('gw-review-progress').textContent).toContain('已审查 0/2')

    // 默认只显示已跟踪文件（未跟踪文件 docs/新文档.md 暂不混入）
    expect(screen.queryByTestId('gw-file-untracked')).toBeNull()

    // 切换到「未跟踪」视图 → 显示 docs/新文档.md（带推荐标签）并验证一键暂存推荐源码（需确认）
    fireEvent.click(screen.getByTestId('gw-filter-untracked'))
    expect(screen.getAllByTestId('gw-tree-dir').some((el) => el.textContent?.includes('docs'))).toBe(true)
    expect(screen.getByTestId('gw-rec-tag').textContent).toBe('推荐')
    fireEvent.click(screen.getByTestId('gw-stage-rec-sources'))
    expect(adapter.env.confirm).toHaveBeenCalled()
    await waitFor(() => expect(adapter.api.stageFiles).toHaveBeenCalledWith(['docs/新文档.md']))

    fireEvent.click(screen.getByLabelText('暂存目录 docs'))
    await waitFor(() => expect(adapter.api.stageFiles).toHaveBeenCalledWith(['docs/新文档.md']))

    // 切换到「全部」视图 → 已跟踪与未跟踪同时可见
    fireEvent.click(screen.getByTestId('gw-filter-all'))

    // 勾选左侧复选框直接暂存该文件
    fireEvent.click(screen.getByLabelText('暂存 docs/新文档.md'))
    await waitFor(() => expect(adapter.api.stageFiles).toHaveBeenCalledWith(['docs/新文档.md']))

    // 点击行尾「审」按钮标记为已审查
    fireEvent.click(screen.getByLabelText('已审查 docs/新文档.md'))
    expect(screen.getByTestId('gw-review-progress').textContent).toContain('已审查 1/2')

    // 点击未跟踪文件 → 以 scope='untracked' 拉取预览
    fireEvent.click(screen.getByTestId('gw-file-untracked'))
    await waitFor(() =>
      expect(adapter.api.readFileDiff).toHaveBeenCalledWith('docs/新文档.md', 'untracked', 'U')
    )

    // 点击已暂存区文件 → 以 scope='staged' 拉取 --cached diff
    fireEvent.click(screen.getByTestId('gw-file-staged'))
    await waitFor(() =>
      expect(adapter.api.readFileDiff).toHaveBeenCalledWith('src/app.ts', 'staged', 'M')
    )

    // 切换并排视图
    fireEvent.click(screen.getByTestId('gw-toggle-sbs'))
    expect(screen.getByTestId('gw-toggle-sbs').textContent).toContain('统一视图')
  })

  it('Hunk 级 Stage/Revert + 批注发给 AI + AI 交互生成 Commit', async () => {
    const { adapter, sendContextToAi } = makeAdapter()
    render(
      <GitWorkbenchProvider adapter={adapter}>
        <GitWorkbenchView />
      </GitWorkbenchProvider>
    )

    await waitFor(() => expect(screen.getByTestId('gw-hunk-stage-btn')).toBeTruthy())
    fireEvent.click(screen.getByTestId('gw-hunk-stage-btn'))
    await waitFor(() => expect(adapter.api.stageHunk).toHaveBeenCalledTimes(1))

    // Hunk 批注发给 AI
    fireEvent.click(screen.getByTestId('gw-hunk-ai-btn'))
    const commentInput = screen.getByPlaceholderText(/输入修改要求/)
    fireEvent.change(commentInput, { target: { value: '请补充空值判断' } })
    fireEvent.click(screen.getByText('发送到 AI'))
    expect(sendContextToAi).toHaveBeenCalledWith(
      expect.objectContaining({
        intent: 'review-fix',
        filePath: 'src/app.ts',
        instruction: '请补充空值判断'
      })
    )

    // AI 直接生成并填入 Commit Message 输入框
    fireEvent.click(screen.getByTestId('gw-ai-commit-btn'))
    await waitFor(() => {
      const input = screen.getByTestId('gw-commit-input') as HTMLTextAreaElement
      expect(input.value).toBe('feat(app): 优化返回值逻辑')
    })
  })

  it('冲突态横幅、冲突块解决与 AI 运行中并发护栏', async () => {
    const { adapter } = makeAdapter({
      isAiRunning: true,
      summary: {
        branch: 'main',
        detached: false,
        ahead: 0,
        behind: 0,
        operation: { kind: 'merge', branch: null },
        conflictCount: 1,
        files: [
          { path: 'src/conflict.ts', status: 'C', xy: 'UU', staged: false, unstaged: true, conflict: true }
        ]
      },
      detail: {
        path: 'src/conflict.ts',
        status: 'C',
        scope: 'unstaged',
        binary: false,
        truncated: false,
        hunks: [],
        conflicts: [
          {
            index: 0,
            startLine: 1,
            endLine: 5,
            oursLabel: 'HEAD',
            theirsLabel: 'feat',
            oursLines: ['const a = 1'],
            theirsLines: ['const a = 2']
          }
        ]
      }
    })

    render(
      <GitWorkbenchProvider adapter={adapter}>
        <GitWorkbenchView />
      </GitWorkbenchProvider>
    )

    await waitFor(() => expect(screen.getByTestId('gw-conflict-banner')).toBeTruthy())
    expect(screen.getByTestId('gw-ai-running-banner')).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('gw-conflict-block')).toBeTruthy())

    fireEvent.click(screen.getByText('采用传入 (feat)'))
    await waitFor(() =>
      expect(adapter.api.resolveConflict).toHaveBeenCalledWith('src/conflict.ts', 0, 'theirs')
    )
  })

  it('PR 聚合 Diff 与 Checkpoint 安全点面板交互', async () => {
    const { adapter, sendContextToAi } = makeAdapter()
    render(
      <GitWorkbenchProvider adapter={adapter}>
        <GitWorkbenchView />
      </GitWorkbenchProvider>
    )

    fireEvent.click(screen.getByTestId('gw-tab-pr'))
    await waitFor(() => expect(screen.getByTestId('gw-pr-checkpoint-pane')).toBeTruthy())
    expect(screen.getByTestId('gw-checkpoint-row').textContent).toContain('第1轮前')

    fireEvent.click(screen.getByText('✦ AI PR 自审'))
    expect(sendContextToAi).toHaveBeenCalledWith(expect.objectContaining({ intent: 'pr-review' }))

    fireEvent.click(screen.getByText('恢复'))
    await waitFor(() =>
      expect(adapter.api.restoreCheckpoint).toHaveBeenCalledWith('refs/cwb/checkpoints/1')
    )
  })

  it('PR 聚合改动为 0 文件时禁用 AI PR 自审按钮并提示', async () => {
    const { adapter } = makeAdapter()
    vi.mocked(adapter.api.getBranchDiff).mockResolvedValue({
      baseRef: 'main',
      headRef: 'HEAD',
      commits: 0,
      files: []
    })
    render(
      <GitWorkbenchProvider adapter={adapter}>
        <GitWorkbenchView />
      </GitWorkbenchProvider>
    )
    fireEvent.click(screen.getByTestId('gw-tab-pr'))
    await waitFor(() => expect(screen.getByTestId('gw-pr-checkpoint-pane')).toBeTruthy())
    const btn = screen.getByText('✦ AI PR 自审') as HTMLButtonElement
    await waitFor(() => expect(btn.disabled).toBe(true))
  })
})
