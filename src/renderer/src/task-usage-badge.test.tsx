import './test-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TaskUsageBadge,
  claudePlanLevel,
  creditLines,
  formatCredits,
  formatExpiry,
  formatResetTime,
  formatTokensCompact,
  formatTokensInM,
  pickPrimaryClaudeTokenKind,
  summarizeAgyGroup
} from './components/TaskUsageBadge'
import { useLanguageStore } from './i18n'
import { useAppStore } from './store'
import { installCwbMock, makeConnection, makeProject, makeTask } from './test-helpers'

describe('TaskUsageBadge（任务标题栏内嵌 CLI 用量显示）', () => {
  beforeEach(() => {
    useLanguageStore.setState({ language: 'zh' })
    installCwbMock()
    useAppStore.setState({
      projects: [makeProject({ id: 'p1', name: 'proj', dir: '/tmp/proj' })],
      tasks: [],
      usageByTask: {}
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('formatTokensInM：按 M 为单位格式化（空值显示 —）', () => {
    expect(formatTokensInM(null)).toBe('—')
    expect(formatTokensInM(undefined)).toBe('—')
    expect(formatTokensInM(0)).toBe('0.00M')
    expect(formatTokensInM(1_254_320)).toBe('1.25M')
    expect(formatTokensInM(12_340_000)).toBe('12.3M')
    expect(formatTokensInM(123_400_000)).toBe('123M')
  })

  it('Claude CLI：展示总消耗与主要消耗用途（如 读缓存），tooltip 含四项明细', () => {
    expect(formatTokensCompact(185_400)).toBe('185k')
    expect(formatTokensCompact(1_250_000)).toBe('1.25M')
    expect(
      pickPrimaryClaudeTokenKind({ input: 40_000, cacheWrite: 100_000, cacheRead: 1_060_000, output: 50_000 })
    ).toEqual({ kind: 'cacheRead', tokens: 1_060_000 })

    const task = makeTask({ id: 't-claude-detail', projectId: 'p1', agentId: 'claude' })
    useAppStore.setState({
      tasks: [task],
      usageByTask: {
        't-claude-detail': {
          tokens: 50_000,
          model: 'claude-sonnet',
          totalTokens: 1_250_000,
          tokenBreakdown: { input: 40_000, cacheWrite: 100_000, cacheRead: 1_060_000, output: 50_000 }
        }
      }
    })
    render(<TaskUsageBadge task={task} />)
    const badge = screen.getByTestId('task-usage')
    expect(badge.classList.contains('ctx-usage-readonly')).toBe(true)
    expect(badge.textContent).toContain('总1.25M')
    expect(badge.textContent).toContain('读缓存1.06M')
    expect(badge.title).toContain('读缓存')
    expect(badge.title).toContain('85%')
  })

  it('Claude CLI：无分项数据时回退展示累计 Token（M 为单位）', () => {
    const task = makeTask({ id: 't-claude', projectId: 'p1', agentId: 'claude' })
    useAppStore.setState({
      tasks: [task],
      usageByTask: { 't-claude': { tokens: 50_000, model: 'claude-sonnet', totalTokens: 1_250_000 } }
    })
    render(<TaskUsageBadge task={task} />)
    const badge = screen.getByTestId('task-usage')
    expect(badge.getAttribute('data-agent')).toBe('claude')
    expect(badge.textContent).toBe('Token 1.25M')
  })

  it('Claude CLI：探测到套餐剩余用量与重置时间时优先展示（替代 token 消耗），点击强制刷新', async () => {
    const api = installCwbMock()
    const reset5h = '2026-12-09T06:22:45Z'
    const resetWk = '2026-12-14T00:52:06Z'
    vi.mocked(api.claudePlanUsageGet).mockResolvedValue({
      status: 'ok',
      fetchedAt: 1000,
      plan: 'pro',
      groups: [
        {
          name: 'Claude Plan',
          buckets: [
            { id: 'claude-5h', window: '5h', remainingFraction: 0.58, resetTime: reset5h },
            { id: 'claude-weekly', window: 'weekly', remainingFraction: 0.14, resetTime: resetWk }
          ]
        }
      ]
    })
    const task = makeTask({ id: 't-claude-plan', projectId: 'p1', agentId: 'claude' })
    useAppStore.setState({
      tasks: [task],
      usageByTask: {
        't-claude-plan': { tokens: 50_000, model: 'claude-sonnet', totalTokens: 1_250_000 }
      }
    })
    render(<TaskUsageBadge task={task} />)

    await waitFor(() => expect(api.claudePlanUsageGet).toHaveBeenCalledWith(undefined, false))
    const badge = screen.getByTestId('task-usage')
    await waitFor(() => expect(badge.textContent).toContain('58%'))
    expect(badge.classList.contains('ctx-usage-btn')).toBe(true)
    expect(badge.getAttribute('data-agent')).toBe('claude')
    expect(badge.getAttribute('data-status')).toBe('ok')
    expect(badge.textContent).toContain('14%')
    expect(badge.textContent).not.toContain('Token')
    expect(badge.textContent).not.toContain('1.25M')
    expect(badge.querySelector('[data-level="ok"]')).not.toBeNull()
    expect(badge.querySelector('[data-level="low"]')).not.toBeNull()
    expect(badge.title).toContain('套餐: pro')
    expect(badge.title).toContain(formatResetTime(reset5h, '5h'))
    expect(badge.title).toContain(formatResetTime(resetWk, 'weekly'))

    await act(async () => {
      fireEvent.click(badge)
    })
    expect(api.claudePlanUsageGet).toHaveBeenCalledWith(undefined, true)
  })

  it('claudePlanLevel：耗尽 / 低余量（≤20%）/ 正常分级', () => {
    expect(claudePlanLevel(0)).toBe('empty')
    expect(claudePlanLevel(20)).toBe('low')
    expect(claudePlanLevel(21)).toBe('ok')
  })

  it('summarizeAgyGroup：紧凑摘要、状态分级与禁用兜底', () => {
    expect(
      summarizeAgyGroup({
        name: 'Gemini Models',
        buckets: [
          { id: 'g-5h', window: '5h', remainingFraction: 0.93 },
          { id: 'g-wk', window: 'weekly', remainingFraction: 0.51 }
        ]
      })
    ).toEqual({ tag: 'Gem', vals: '93/51%', barPct: 51, level: 'ok' })

    expect(
      summarizeAgyGroup({
        name: 'Claude and GPT models',
        buckets: [
          { id: '3p-5h', window: '5h', remainingFraction: 1, disabled: true },
          { id: '3p-wk', window: 'weekly', remainingFraction: 0 }
        ]
      })
    ).toEqual({ tag: 'C/G', vals: '—/0%', barPct: 0, level: 'empty' })

    expect(
      summarizeAgyGroup({
        name: 'Gemini Models',
        buckets: [
          { id: 'g-5h', window: '5h', remainingFraction: 0.15 },
          { id: 'g-wk', window: 'weekly', remainingFraction: 0.8 }
        ]
      })
    ).toEqual({ tag: 'Gem', vals: '15/80%', barPct: 15, level: 'low' })

    expect(
      summarizeAgyGroup({
        name: 'Claude and GPT models',
        buckets: [
          { id: '3p-5h', window: '5h', remainingFraction: 1, disabled: true },
          { id: '3p-wk', window: 'weekly', remainingFraction: 1, disabled: true }
        ]
      })
    ).toEqual({ tag: 'C/G', vals: '—/—', barPct: 0, level: 'disabled' })
  })

  it('agy CLI：同屏展示 Gemini 与 Claude/GPT 双组配额，tooltip 保留重置时间，点击强制刷新', async () => {
    const api = installCwbMock()
    const reset5h = '2026-12-09T06:22:45Z'
    const resetWk = '2026-12-14T00:52:06Z'
    const reset3pWk = '2026-12-11T09:17:31Z'
    vi.mocked(api.agyUsageGet).mockResolvedValue({
      status: 'ok',
      fetchedAt: 1000,
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-5h', window: '5h', remainingFraction: 0.996, resetTime: reset5h },
            { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.53, resetTime: resetWk }
          ]
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-5h', window: '5h', remainingFraction: 1, disabled: true },
            { id: '3p-weekly', window: 'weekly', remainingFraction: 0, resetTime: reset3pWk }
          ]
        }
      ]
    })

    const task = makeTask({ id: 't-agy', projectId: 'p1', agentId: 'agy' })
    useAppStore.setState({ tasks: [task] })
    render(<TaskUsageBadge task={task} />)

    await waitFor(() => expect(api.agyUsageGet).toHaveBeenCalledWith(undefined, false))
    const badge = screen.getByTestId('task-usage')
    await waitFor(() => expect(badge.textContent).toContain('Gem100/53%'))
    expect(badge.textContent).toContain('C/G—/0%')
    expect(badge.querySelector('[data-level="ok"]')).not.toBeNull()
    expect(badge.querySelector('[data-level="empty"]')).not.toBeNull()
    expect(badge.title).toContain('Gemini Models')
    expect(badge.title).toContain('Claude and GPT models')
    expect(badge.title).toContain(formatResetTime(resetWk, 'weekly'))
    expect(badge.title).toContain(formatResetTime(reset3pWk, 'weekly'))

    await act(async () => {
      fireEvent.click(badge)
    })
    expect(api.agyUsageGet).toHaveBeenCalledWith(undefined, true)
  })

  it('formatCredits / formatExpiry / creditLines：紧凑积分与到期格式', () => {
    expect(formatCredits(null)).toBe('—')
    expect(formatCredits(500)).toBe('500')
    expect(formatCredits(369.71000001)).toBe('369.71')
    const now = Date.parse('2026-12-09T00:00:00Z')
    expect(formatExpiry(undefined, now)).toBe('')
    expect(formatExpiry(Date.parse('2026-12-03T00:00:00Z'), now)).toBe('')
    const exp = new Date(2026, 11, 20).getTime()
    expect(formatExpiry(exp, now)).toBe('12-20')
    expect(formatExpiry(new Date(2027, 0, 4).getTime(), now)).toBe('2027-01-04')
    expect(creditLines([{ name: '签到包', remaining: 69.71, expireAt: exp }], now)).toEqual(['签到包: 69.71 (12-20)'])
  })

  it('CodeBuddy CLI：展示当前账号积分余额与最近到期时间，点击强制刷新', async () => {
    const api = installCwbMock()
    const expireAt = new Date(2026, 11, 20).getTime()
    vi.mocked(api.codebuddyCreditsGet).mockResolvedValue({
      status: 'ok',
      remaining: 369.71,
      total: 500,
      expireAt,
      packages: [{ name: '签到包', remaining: 69.71, expireAt }],
      fetchedAt: 1
    })
    const task = makeTask({ id: 't-cb', projectId: 'p1', agentId: 'codebuddy' })
    useAppStore.setState({ tasks: [task] })
    render(<TaskUsageBadge task={task} />)

    await waitFor(() => expect(api.codebuddyCreditsGet).toHaveBeenCalledWith(undefined, false))
    const badge = screen.getByTestId('task-usage')
    await waitFor(() => expect(badge.textContent).toContain('积分 369.71'))
    expect(badge.textContent).toContain('12-20 到期')
    expect(badge.title).toContain('签到包: 69.71')
    await act(async () => {
      fireEvent.click(badge)
    })
    expect(api.codebuddyCreditsGet).toHaveBeenCalledWith(undefined, true)
  })

  it('CodeBuddy CLI：未登录 / 查询失败显示明确文案，不误报 0 积分', async () => {
    const api = installCwbMock()
    vi.mocked(api.codebuddyCreditsGet).mockResolvedValue({
      status: 'need-login',
      remaining: null,
      total: null,
      packages: [],
      fetchedAt: 1
    })
    const task = makeTask({ id: 't-cb2', projectId: 'p1', agentId: 'codebuddy' })
    useAppStore.setState({ tasks: [task] })
    render(<TaskUsageBadge task={task} />)
    const badge = screen.getByTestId('task-usage')
    await waitFor(() => expect(badge.textContent).toContain('CodeBuddy 未登录'))
    expect(badge.getAttribute('data-status')).toBe('need-login')
  })

  it('模式 L 镜像项目：用量三通道全走本机（cid=undefined）——此前误读远端 VM 报「未登录」', async () => {
    const api = installCwbMock()
    const mirrorProject = makeProject({
      id: 'p-mir',
      name: 'Mirror',
      dir: '/srv/stock/mirror',
      connectionId: 'conn-1',
      mirrorDir: 'D:\\WorkWithAI\\mirrors\\mirror'
    })
    vi.mocked(api.codebuddyCreditsGet).mockResolvedValue({
      status: 'ok',
      remaining: 369.71,
      total: 500,
      packages: [{ remaining: 369.71 }],
      fetchedAt: 1
    })
    // ① codebuddy：模式 L（routeMode 缺省）→ cid=undefined（本机登录态），绝不带 conn-1
    const taskL = makeTask({ id: 't-mir-l', projectId: 'p-mir', agentId: 'codebuddy' })
    useAppStore.setState({
      projects: [mirrorProject],
      connections: [makeConnection({ id: 'conn-1', localMirrorEnabled: true })],
      tasks: [taskL]
    })
    render(<TaskUsageBadge task={taskL} />)
    await waitFor(() => expect(api.codebuddyCreditsGet).toHaveBeenCalledWith(undefined, false))
    await waitFor(() => expect(screen.getByTestId('task-usage').textContent).toContain('积分 369.71'))
    cleanup()

    // ② claude 套餐：同判（本机套餐探测）
    const taskClaude = makeTask({ id: 't-mir-claude', projectId: 'p-mir', agentId: 'claude' })
    useAppStore.setState({ tasks: [taskClaude] })
    render(<TaskUsageBadge task={taskClaude} />)
    await waitFor(() => expect(api.claudePlanUsageGet).toHaveBeenCalledWith(undefined, false))
    cleanup()

    // ③ agy：同判
    const taskAgy = makeTask({ id: 't-mir-agy', projectId: 'p-mir', agentId: 'agy' })
    useAppStore.setState({ tasks: [taskAgy] })
    render(<TaskUsageBadge task={taskAgy} />)
    await waitFor(() => expect(api.agyUsageGet).toHaveBeenCalledWith(undefined, false))
    cleanup()

    // ④ 模式 R（routeMode='remote'）→ 显式回远端：带 conn-1
    const taskR = makeTask({ id: 't-mir-r', projectId: 'p-mir', agentId: 'codebuddy', routeMode: 'remote' })
    useAppStore.setState({ tasks: [taskR] })
    render(<TaskUsageBadge task={taskR} />)
    await waitFor(() => expect(api.codebuddyCreditsGet).toHaveBeenCalledWith('conn-1', false))
  })
})
