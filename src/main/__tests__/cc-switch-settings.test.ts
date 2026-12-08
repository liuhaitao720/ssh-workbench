import { describe, expect, it } from 'vitest'
import { parseCcSwitchSettings } from '../cc-switch-settings'

/**
 * v2.6「使用 cc-switch 配置」只读视图解析（纯函数）：
 * env 段 ANTHROPIC_* 提取 + **不回传密钥明文**（凭据红线）。
 */

describe('parseCcSwitchSettings（~/.claude/settings.json → 只读视图）', () => {
  it('完整 env 段：端点/auth_token 形态/主模型/四档映射全部读出', () => {
    const v = parseCcSwitchSettings(
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic',
          ANTHROPIC_AUTH_TOKEN: 'sk-secret-value',
          ANTHROPIC_MODEL: 'glm-5.0',
          ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.0',
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.0',
          ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-4.5-air'
        }
      })
    )
    expect(v.ok).toBe(true)
    expect(v.baseUrl).toBe('https://open.bigmodel.cn/api/anthropic')
    expect(v.authType).toBe('auth_token')
    expect(v.model).toBe('glm-5.0')
    expect(v.slots).toEqual({ sonnet: 'glm-5.0', opus: 'glm-5.0', haiku: 'glm-4.5-air' })
    // 凭据红线：视图不含密钥明文字段
    expect(JSON.stringify(v)).not.toContain('sk-secret-value')
  })

  it('x-api-key 形态：authType=api_key；双写时 auth_token 优先', () => {
    expect(
      parseCcSwitchSettings(JSON.stringify({ env: { ANTHROPIC_API_KEY: 'ak-1' } })).authType
    ).toBe('api_key')
    expect(
      parseCcSwitchSettings(
        JSON.stringify({ env: { ANTHROPIC_API_KEY: 'ak-1', ANTHROPIC_AUTH_TOKEN: 'tk-1' } })
      ).authType
    ).toBe('auth_token')
    expect(JSON.stringify(parseCcSwitchSettings(JSON.stringify({ env: { ANTHROPIC_API_KEY: 'ak-1' } })))).not.toContain('ak-1')
  })

  it('缺失/损坏：坏 JSON、无 env、空 env → ok:false（或空视图）', () => {
    expect(parseCcSwitchSettings('not-json').ok).toBe(false)
    expect(parseCcSwitchSettings('"string"').ok).toBe(false)
    expect(parseCcSwitchSettings('{}').ok).toBe(false)
    const empty = parseCcSwitchSettings(JSON.stringify({ env: {} }))
    expect(empty.ok).toBe(true)
    expect(empty.baseUrl).toBeUndefined()
    expect(empty.authType).toBeUndefined()
  })
})
