import './test-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TopUsageBadge,
  creditLines,
  formatCredits,
  formatExpiry,
  formatResetTime,
  formatTokensInM
} from './components/TopUsageBadge'
import { useLanguageStore } from './i18n'
import { useAppStore } from './store'
import { installCwbMock, makeProject, makeTask } from './test-helpers'

describe('TopUsageBadge（右上角 CLI 用量显示）', () => {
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

  it('Claude CLI：展示当前任务累计消耗 token（M 为单位）', () => {
    const task = makeTask({ id: 't-claude', projectId: 'p1', agentId: 'claude' })
    useAppStore.setState({
      tasks: [task],
      usageByTask: { 't-claude': { tokens: 50_000, model: 'claude-sonnet', totalTokens: 1_250_000 } }
    })
    render(<TopUsageBadge task={task} />)
    const badge = screen.getByTestId('tab-usage')
    expect(badge.getAttribute('data-agent')).toBe('claude')
    expect(badge.textContent).toBe('Token 1.25M')
  })

  it('agy CLI：展示当前账号 5 小时与周剩余用量及重置时间，点击强制刷新', async () => {
    const api = installCwbMock()
    const reset5h = '2026-12-09T06:22:45Z'
    const resetWk = '2026-12-14T00:52:06Z'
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
        }
      ]
    })

    const task = makeTask({ id: 't-agy', projectId: 'p1', agentId: 'agy' })
    useAppStore.setState({ tasks: [task] })
    render(<TopUsageBadge task={task} />)

    await waitFor(() => expect(api.agyUsageGet).toHaveBeenCalledWith(undefined, false))
    const badge = screen.getByTestId('tab-usage')
    await waitFor(() => expect(badge.textContent).toContain('5h 100%'))
    expect(badge.textContent).toContain('周 53%')
    expect(badge.textContent).toContain(formatResetTime(resetWk, 'weekly'))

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
    render(<TopUsageBadge task={task} />)

    await waitFor(() => expect(api.codebuddyCreditsGet).toHaveBeenCalledWith(undefined, false))
    const badge = screen.getByTestId('tab-usage')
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
    render(<TopUsageBadge task={task} />)
    const badge = screen.getByTestId('tab-usage')
    await waitFor(() => expect(badge.textContent).toContain('CodeBuddy 未登录'))
  })
})
