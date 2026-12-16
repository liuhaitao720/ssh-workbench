// agy 适配器：--project/-c 会话语义、零 provider 注入、注册表接入、transcript 用量与会话反查
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  agyAdapter,
  agyManifestPlatform,
  buildAgyEnv,
  checkAgyUpdate,
  fetchLatestAgyVersion,
  isAgyCliToken,
  parseAgyUsageLine,
  parseAgyUsageOutput,
  resolveAgyConversationId,
  sessionFileForAgy
} from './agy'
import { getAdapter, listAgentIds } from './registry'

describe('agy 适配器', () => {
  it('新建：--project <taskId>（可附 --model / --dangerously-skip-permissions）', () => {
    expect(agyAdapter.buildArgs({ sessionId: 'T1', name: '名字' })).toEqual(['--project', 'T1'])
    expect(
      agyAdapter.buildArgs({
        sessionId: 'T1',
        name: '名字',
        model: 'gemini-4-hydrogen-high',
        skipPermissions: true
      })
    ).toEqual([
      '--project',
      'T1',
      '--model',
      'gemini-4-hydrogen-high',
      '--dangerously-skip-permissions'
    ])
  })

  it('恢复：--project <taskId> -c；忽略 settingsPath（不写 Claude hooks）', () => {
    expect(
      agyAdapter.buildArgs({
        sessionId: 'T1',
        name: '名字',
        resume: true,
        settingsPath: '/vm/.cwb-server/task-settings/T1.json'
      })
    ).toEqual(['--project', 'T1', '-c'])
  })

  it('环境不注入 provider；TERM/COLORTERM 保真', () => {
    const prev = process.env['ANTHROPIC_AUTH_TOKEN']
    delete process.env['ANTHROPIC_AUTH_TOKEN']
    try {
      const env = agyAdapter.buildEnv({ ANTHROPIC_AUTH_TOKEN: 'should-not-inject' })
      expect(env['TERM']).toBe('xterm-256color')
      expect(env['COLORTERM']).toBe('truecolor')
      expect(env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined()
      expect(agyAdapter.envDenylist()).toEqual([])
      expect(buildAgyEnv()['TERM']).toBe('xterm-256color')
    } finally {
      if (prev !== undefined) process.env['ANTHROPIC_AUTH_TOKEN'] = prev
    }
  })

  it('agent 元信息与 CLI 口径', () => {
    expect(agyAdapter.sessionIdFlag()).toBe('--project')
    expect(agyAdapter.remoteBin()).toBe('agy')
    expect(agyAdapter.selfCheckId()).toBe('agy')
    expect(agyAdapter.modelSwitchCommand('gemini-4-hydrogen-high')).toBe(
      '/model gemini-4-hydrogen-high\r'
    )
    expect(agyAdapter.compactCommand('保留决策')).toBe('/compact 保留决策\r')
    expect(agyAdapter.autoCompact()).toBe(true)
    expect(agyAdapter.parseUsageLine('{"usage":{}}')).toBeNull()
    expect(sessionFileForAgy('T1')).toContain('antigravity-cli')
    expect(isAgyCliToken('C:\\Users\\x\\AppData\\Local\\agy\\bin\\agy.exe')).toBe(true)
    expect(agyAdapter.validateCliCommand(['agy', 'models'])).toBe(true)
    expect(agyAdapter.validateCliCommand(['agy'])).toBe(false)
    expect(agyAdapter.validateCliCommand(['claude', 'models'])).toBe(false)
  })

  it('注册表可取 agy；缺省仍是 claude', () => {
    expect(getAdapter('agy')).toBe(agyAdapter)
    expect(listAgentIds()).toContain('agy')
    expect(getAdapter()).not.toBe(agyAdapter)
  })

  it('parseAgyUsageLine：解析 PLANNER_RESPONSE（input + cache_read、模型与 step_index 去重键）', () => {
    const line = JSON.stringify({
      step_index: 224,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-08T02:14:26Z',
      model: 'gemini-4-hydrogen-high',
      input_tokens: 2541,
      cache_read_tokens: 396749,
      output_tokens: 600
    })
    expect(parseAgyUsageLine(line)).toEqual({
      tokens: 399290,
      model: 'gemini-4-hydrogen-high',
      sampleKey: 'agy-step-224',
      requestTokens: 2541,
      outputTokens: 600,
      cacheReadTokens: 396749
    })
    expect(agyAdapter.parseUsageLine(line)?.tokens).toBe(399290)
    expect(parseAgyUsageLine(JSON.stringify({ type: 'USER_INPUT', content: 'hi' }))).toBeNull()
    expect(parseAgyUsageLine('not-json')).toBeNull()
  })

  it('parseAgyUsageOutput：解析 agy usage --json 输出（含前置 spinner、need-login、unavailable）', () => {
    const json = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.996, reset_time: '2026-12-09T06:22:45Z' },
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.53, reset_time: '2026-12-14T00:52:06Z' }
              ]
            }
          ]
        }
      }
    })
    const res = parseAgyUsageOutput(`\r⠋ Fetching usage...\r${json}\n`)
    expect(res.status).toBe('ok')
    expect(res.groups).toHaveLength(1)
    expect(res.groups[0]?.buckets[0]).toEqual({
      id: 'gemini-5h',
      window: '5h',
      remainingFraction: 0.996,
      resetTime: '2026-12-09T06:22:45Z'
    })
    expect(parseAgyUsageOutput('Please sign in first', '', 1).status).toBe('need-login')
    expect(parseAgyUsageOutput('unknown error', '', 1).status).toBe('unavailable')
  })

  it('resolveAgyConversationId：按工作区、时间窗与已认领排除反查 conversationId', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cwb-agy-hist-'))
    const hist = join(dir, 'history.jsonl')
    try {
      writeFileSync(
        hist,
        [
          JSON.stringify({ timestamp: 1000, workspace: 'D:\\proj\\a', conversationId: 'old-id' }),
          JSON.stringify({ timestamp: 50_000, workspace: 'D:\\proj\\a', conversationId: 'claimed-id' }),
          JSON.stringify({ timestamp: 60_000, workspace: 'D:\\proj\\a', conversationId: 'target-id' }),
          JSON.stringify({ timestamp: 70_000, workspace: 'D:\\proj\\b', conversationId: 'other-ws' })
        ].join('\n') + '\n',
        'utf8'
      )
      const hit = resolveAgyConversationId({
        cwd: 'd:/proj/a/',
        createdAtMs: 45_000,
        excludeIds: new Set(['claimed-id']),
        historyFile: hist,
        hasTranscript: (id) => id === 'target-id' || id === 'claimed-id',
        caseInsensitive: true
      })
      expect(hit).toBe('target-id')

      // 超过时间窗（createdAtMs 远晚于记录）不误匹配历史旧会话
      expect(
        resolveAgyConversationId({
          cwd: 'D:\\proj\\a',
          createdAtMs: 200_000,
          historyFile: hist,
          hasTranscript: () => true,
          caseInsensitive: true
        })
      ).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('checkAgyUpdate：对比本机版本与官方 manifest，支持可更新 / 已是最新 / 查询降级', async () => {
    expect(agyManifestPlatform('win32', 'x64')).toBe('windows_amd64')
    expect(agyManifestPlatform('darwin', 'arm64')).toBe('darwin_arm64')
    expect(agyManifestPlatform('linux', 'x64')).toBe('linux_amd64')

    const okFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ version: '1.5.27' })
    })) as unknown as typeof fetch

    expect(await fetchLatestAgyVersion('linux_amd64', okFetch)).toBe('1.5.27')
    expect(
      await checkAgyUpdate({
        currentVersion: async () => '1.5.20',
        fetchImpl: okFetch,
        manifestPlatform: 'linux_amd64'
      })
    ).toEqual({ current: '1.5.20', latest: '1.5.27', upToDate: false })

    expect(
      await checkAgyUpdate({
        currentVersion: async () => '1.5.27',
        fetchImpl: okFetch,
        manifestPlatform: 'linux_amd64'
      })
    ).toEqual({ current: '1.5.27', latest: '1.5.27', upToDate: true })

    const failFetch = (async () => {
      throw new Error('network error')
    }) as unknown as typeof fetch
    expect(
      await checkAgyUpdate({
        currentVersion: async () => '1.5.20',
        fetchImpl: failFetch,
        manifestPlatform: 'linux_amd64'
      })
    ).toEqual({ current: '1.5.20', latest: '', upToDate: false, degraded: true })
  })
})
