import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  claudeCredentialsFilePath,
  claudeSettingsFilePath,
  fetchClaudePlanUsage,
  parseClaudeOAuthAccessToken,
  parseClaudePlanSource,
  parseClaudePlanUsage,
  remainingFractionOf,
  REMOTE_NODE_SCRIPT,
  resetClaudePlanUsageCache
} from './claude-plan-usage'

const execFileAsync = promisify(execFile)

describe('claude-plan-usage（Claude 订阅/套餐配额探测）', () => {
  beforeEach(() => {
    resetClaudePlanUsageCache()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('parseClaudeOAuthAccessToken：提取 claudeAiOauth.accessToken，坏结构返回 null', () => {
    expect(
      parseClaudeOAuthAccessToken({ claudeAiOauth: { accessToken: 'tok', scopes: ['x'] } })
    ).toBe('tok')
    expect(parseClaudeOAuthAccessToken({ claudeAiOauth: {} })).toBeNull()
    expect(parseClaudeOAuthAccessToken({})).toBeNull()
    expect(parseClaudeOAuthAccessToken(null)).toBeNull()
    expect(claudeCredentialsFilePath()).toBe(join(homedir(), '.claude', '.credentials.json'))
    expect(claudeSettingsFilePath()).toBe(join(homedir(), '.claude', 'settings.json'))
  })

  it('parseClaudePlanSource：settings env 分流官方 / 智谱网关 / 不支持中转', () => {
    expect(parseClaudePlanSource(null)).toEqual({ kind: 'official' })
    expect(parseClaudePlanSource({})).toEqual({ kind: 'official' })
    expect(parseClaudePlanSource({ ANTHROPIC_BASE_URL: 'https://api.anthropic.com' })).toEqual({
      kind: 'unsupported',
      base: 'https://api.anthropic.com'
    })
    const bigmodel = parseClaudePlanSource({
      ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'k'
    })
    expect(bigmodel).toEqual({ kind: 'bigmodel', origin: 'https://open.bigmodel.cn', token: 'k' })
    expect(
      parseClaudePlanSource({ ANTHROPIC_BASE_URL: 'https://relay.example.com/v1', ANTHROPIC_AUTH_TOKEN: 'k' })
    ).toEqual({ kind: 'unsupported', base: 'https://relay.example.com/v1' })
    // 无 AUTH_TOKEN（如 apiKeyHelper 场景）不能当智谱网关用
    expect(parseClaudePlanSource({ ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic' })).toEqual({
      kind: 'unsupported',
      base: 'https://open.bigmodel.cn/api/anthropic'
    })
  })

  it('remainingFractionOf：1-utilization 截断到 [0,1]，非法返回 null', () => {
    expect(remainingFractionOf(0)).toBe(1)
    expect(remainingFractionOf(0.53)).toBeCloseTo(0.47)
    expect(remainingFractionOf(1.2)).toBe(0)
    expect(remainingFractionOf(null)).toBeNull()
    expect(remainingFractionOf('0.5')).toBeNull()
  })

  it('parseClaudePlanUsage：智谱 BigModel 形态（data.limits[]，2026-12-09 实测结构）', () => {
    const fetchedAt = Date.parse('2026-12-09T00:00:00Z')
    const res = parseClaudePlanUsage(
      {
        code: 200,
        msg: '操作成功',
        data: {
          limits: [
            { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 12, nextResetTime: 1796824199346 },
            { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 17, nextResetTime: 1797220314983 },
            {
              type: 'TIME_LIMIT',
              unit: 5,
              number: 1,
              usage: 1000,
              currentValue: 81,
              remaining: 919,
              percentage: 8,
              nextResetTime: 1798250470983,
              usageDetails: []
            }
          ],
          level: 'pro'
        },
        success: true
      },
      fetchedAt
    )
    expect(res.status).toBe('ok')
    if (res.status === 'ok') expect(res.plan).toBe('pro')
    expect(res.groups[0]?.buckets).toEqual([
      {
        id: 'claude-5h',
        window: '5h',
        remainingFraction: 0.88,
        resetTime: new Date(1796824199346).toISOString()
      },
      {
        id: 'claude-weekly',
        window: 'weekly',
        remainingFraction: 0.83,
        resetTime: new Date(1797220314983).toISOString()
      }
    ])

    // 缺重置时间或百分比的窗口不入桶；全缺 → unavailable
    const partial = parseClaudePlanUsage({ data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, percentage: 10 }] } })
    expect(partial.status).toBe('unavailable')
    const both = parseClaudePlanUsage({
      data: {
        limits: [
          { type: 'TOKENS_LIMIT', unit: 3, percentage: 10, nextResetTime: 1 },
          { type: 'TOKENS_LIMIT', unit: 6, percentage: 20, nextResetTime: 2 },
          { type: 'TOKENS_LIMIT', unit: 6, percentage: 99, nextResetTime: 3 }
        ]
      }
    })
    expect(both.status).toBe('ok')
    expect(both.groups[0]?.buckets.map((b) => b.window)).toEqual(['5h', 'weekly'])
    expect(both.groups[0]?.buckets[1]?.remainingFraction).toBe(0.8)
  })

  it('parseClaudePlanUsage：官方 usage 形态（utilization/resets_at 秒）→ 剩余比例与 ISO 重置时间', () => {
    const fetchedAt = Date.parse('2026-12-09T00:00:00Z')
    const res = parseClaudePlanUsage(
      {
        five_hour: { utilization: 0.42, resets_at: 1_765_268_000 },
        seven_day_oauth_apps: { utilization: 0.12, resets_at: 1_764_336_000 },
        seven_day: { utilization: 0.3, resets_at: 1_764_336_000 },
        account_uuid: 'should-not-leak'
      },
      fetchedAt
    )
    expect(res.status).toBe('ok')
    expect(res.groups[0]?.buckets).toEqual([
      {
        id: 'claude-5h',
        window: '5h',
        remainingFraction: 0.58,
        resetTime: new Date(1_765_268_000_000).toISOString()
      },
      {
        id: 'claude-weekly',
        window: 'weekly',
        remainingFraction: 0.88,
        resetTime: new Date(1_764_336_000_000).toISOString()
      }
    ])
  })

  it('parseClaudePlanUsage：周窗口缺 oauth_apps 时兜底 seven_day；缺重置时间/利用率的窗口不入桶', () => {
    const res = parseClaudePlanUsage({
      five_hour: { utilization: 0.1, resets_at: 1_765_268_000 },
      seven_day: { utilization: 0.2, resets_at: 1_764_336_000 }
    })
    expect(res.status).toBe('ok')
    expect(res.groups[0]?.buckets.map((b) => b.window)).toEqual(['5h', 'weekly'])

    const noReset = parseClaudePlanUsage({ five_hour: { utilization: 0.1 } })
    expect(noReset.status).toBe('unavailable')

    const noUtil = parseClaudePlanUsage({
      five_hour: { utilization: null, resets_at: 1 },
      seven_day: { resets_at: 2 }
    })
    expect(noUtil.status).toBe('unavailable')
    expect(parseClaudePlanUsage('not-json').status).toBe('unavailable')
    expect(parseClaudePlanUsage(null).status).toBe('unavailable')
  })

  it('fetchClaudePlanUsage：智谱网关（settings env）→ 查配额接口；unsupported 中转 → unavailable', async () => {
    const usage = {
      code: 200,
      data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, percentage: 12, nextResetTime: 1796824199346 }], level: 'pro' }
    }
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe('https://open.bigmodel.cn/api/monitor/usage/quota/limit')
      expect((init?.headers as Record<string, string>)['Authorization']).toBe('Bearer sk-zhipu-key')
      return { ok: true, json: async () => usage }
    })
    vi.stubGlobal('fetch', fetchMock)
    const res = await fetchClaudePlanUsage({
      forceRefresh: true,
      settingsEnv: { ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'sk-zhipu-key' }
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(res.status).toBe('ok')
    expect(res.groups[0]?.buckets.map((b) => b.remainingFraction)).toEqual([0.88])
    if (res.status === 'ok') expect(res.plan).toBe('pro')
    expect(JSON.stringify(res)).not.toContain('sk-zhipu-key')

    resetClaudePlanUsageCache()
    const unsupported = await fetchClaudePlanUsage({
      forceRefresh: true,
      settingsEnv: { ANTHROPIC_BASE_URL: 'https://relay.example.com/v1', ANTHROPIC_AUTH_TOKEN: 'k' }
    })
    expect(unsupported.status).toBe('unavailable')
  })

  it('fetchClaudePlanUsage：官方模式（无中转）带凭据调官方接口；无凭据 → need-login；HTTP 失败不泄漏 token', async () => {
    const usage = {
      five_hour: { utilization: 0.42, resets_at: 1_765_268_000 },
      seven_day_oauth_apps: { utilization: 0.12, resets_at: 1_764_336_000 }
    }
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe('https://api.anthropic.com/api/oauth/usage')
      expect((init?.headers as Record<string, string>)['Authorization']).toBe('Bearer secret-token')
      expect((init?.headers as Record<string, string>)['anthropic-beta']).toBe('oauth-2025-04-20')
      return { ok: true, json: async () => usage }
    })
    vi.stubGlobal('fetch', fetchMock)
    const res = await fetchClaudePlanUsage({
      forceRefresh: true,
      settingsEnv: null,
      readToken: async () => 'secret-token'
    })
    expect(res.status).toBe('ok')
    expect(res.groups[0]?.buckets.map((b) => b.remainingFraction)).toEqual([0.58, 0.88])
    expect(JSON.stringify(res)).not.toContain('secret-token')

    resetClaudePlanUsageCache()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })))
    const fail = await fetchClaudePlanUsage({
      forceRefresh: true,
      settingsEnv: null,
      readToken: async () => 'secret-token'
    })
    expect(fail.status).toBe('unavailable')
    if (fail.status === 'unavailable') expect(fail.error).not.toContain('secret-token')

    resetClaudePlanUsageCache()
    const noToken = await fetchClaudePlanUsage({
      forceRefresh: true,
      settingsEnv: null,
      readToken: async () => null
    })
    expect(noToken.status).toBe('need-login')
  })

  it('fetchClaudePlanUsage：远程经 execRemote 取脱敏窗口并解析；needLogin 透传', async () => {
    const usage = {
      data: { limits: [{ type: 'TOKENS_LIMIT', unit: 6, percentage: 60, nextResetTime: 1797220314983 }] }
    }
    const execRemote = vi.fn(async () => ({
      stdout: `remote-noise\n${JSON.stringify({ usage })}\n`
    }))
    const res = await fetchClaudePlanUsage({ connectionId: 'vm1', execRemote, forceRefresh: true })
    // 远程脚本需同时覆盖智谱网关与官方 OAuth 两条链
    expect(execRemote).toHaveBeenCalledWith('vm1', expect.stringContaining('api/monitor/usage/quota/limit'))
    expect(execRemote).toHaveBeenCalledWith('vm1', expect.stringContaining('api/oauth/usage'))
    expect(res.status).toBe('ok')
    expect(res.groups[0]?.buckets.map((b) => b.remainingFraction)).toEqual([0.4])

    resetClaudePlanUsageCache()
    const needLogin = await fetchClaudePlanUsage({
      connectionId: 'vm1',
      execRemote: async () => ({ stdout: '{"needLogin":true}' }),
      forceRefresh: true
    })
    expect(needLogin.status).toBe('need-login')
  })

  it('fetchClaudePlanUsage：60s 缓存内不重复请求；forceRefresh 跳过缓存', async () => {
    const usage = { data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, percentage: 20, nextResetTime: 1796824199346 }] } }
    const execRemote = vi.fn(async () => ({ stdout: JSON.stringify({ usage }) }))
    await fetchClaudePlanUsage({ connectionId: 'vm2', execRemote, forceRefresh: true })
    await fetchClaudePlanUsage({ connectionId: 'vm2', execRemote })
    expect(execRemote).toHaveBeenCalledTimes(1)
    await fetchClaudePlanUsage({ connectionId: 'vm2', execRemote, forceRefresh: true })
    expect(execRemote).toHaveBeenCalledTimes(2)
  })
})

describe('REMOTE_NODE_SCRIPT（远程 node -e 载荷真实执行）', () => {
  /** 在隔离 HOME 下真实执行载荷（不触网：无网关配置 + 无凭据时走 needLogin 短路） */
  async function runPayloadWithHome(prepare?: (home: string) => void): Promise<string> {
    const home = mkdtempSync(join(tmpdir(), 'cwb-remote-home-'))
    try {
      prepare?.(home)
      const { stdout } = await execFileAsync(process.execPath, ['-e', REMOTE_NODE_SCRIPT], {
        env: { ...process.env, HOME: home, USERPROFILE: home },
        timeout: 15_000
      })
      return stdout.trim()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }

  it('结构回归：仅 needLogin 分支允许同步 process.exit；网关识别用 hostname 匹配', () => {
    // 2026-12-09 缺陷：智谱分支 fetch 后同步 process.exit(0) → 远程探测永远无输出。
    // 不变量：全脚本仅一处 process.exit，且必须紧跟 needLogin 同步输出之后。
    const exits = REMOTE_NODE_SCRIPT.match(/process\.exit/g) ?? []
    expect(exits).toHaveLength(1)
    expect(REMOTE_NODE_SCRIPT.indexOf('needLogin:true')).toBeLessThan(
      REMOTE_NODE_SCRIPT.indexOf('process.exit')
    )
    // 与本机 parseClaudePlanSource 同口径：hostname 精确匹配，而非 URL 子串匹配
    expect(REMOTE_NODE_SCRIPT).toContain('u.hostname==="open.bigmodel.cn"')
    expect(REMOTE_NODE_SCRIPT).not.toContain('indexOf("open.bigmodel.cn")')
  })

  it('真实执行：无 settings.json 且无凭据 → 输出 needLogin 并退出', async () => {
    expect(await runPayloadWithHome()).toBe('{"needLogin":true}')
  }, 20_000)

  it('真实执行：非智谱网关 settings.json + 无凭据 → 走官方链输出 needLogin', async () => {
    const out = await runPayloadWithHome((home) => {
      mkdirSync(join(home, '.claude'), { recursive: true })
      writeFileSync(
        join(home, '.claude', 'settings.json'),
        JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://relay.example.com/v1', ANTHROPIC_AUTH_TOKEN: 'k' } })
      )
    })
    expect(out).toBe('{"needLogin":true}')
  }, 20_000)
})
