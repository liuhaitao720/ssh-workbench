// agy 适配器：--project/-c 会话语义、零 provider 注入、注册表接入
import { describe, expect, it } from 'vitest'
import {
  agyAdapter,
  buildAgyEnv,
  isAgyCliToken,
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
})
