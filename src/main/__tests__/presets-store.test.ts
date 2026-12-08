import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PresetStore,
  parsePresetState,
  removePresetFromState,
  savePresetToState,
  seedPresetsFrom
} from '../presets-store'
import type { PresetAgentConfig, ProviderRegistryState } from '../../shared/types'

/**
 * v2.6 PresetStore（presets.json）：照 providers-store.test 三件套
 * （默认值/落盘读回/损坏回落）+ 纯函数语义（isDefault 互斥、首拉播种）。
 * gateway.apiKey 属凭据——只验落盘不外泄形态，不打印值。
 */

function makePreset(over: Partial<PresetAgentConfig> = {}): PresetAgentConfig {
  return {
    id: '',
    name: 'GLM 网关',
    cli: 'claude',
    permissionMode: 'default',
    contextWindowTokens: 200_000,
    providerSource: 'custom',
    gateway: { format: 'anthropic', baseUrl: 'https://open.bigmodel.cn/api/anthropic', apiKey: 'sk-test' },
    models: ['glm-4.6', 'glm-4.5-air'],
    ...over
  }
}

describe('PresetStore（presets.json CRUD）', () => {
  let base: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'cwb-presets-'))
  })
  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('默认：无文件 → 空注册表；exists()=false（首拉播种判定依据）', () => {
    const store = new PresetStore(base)
    expect(store.state()).toEqual({ presets: [] })
    expect(store.exists()).toBe(false)
  })

  it('save 新增（id 空串=分配 uuid）+ 落盘读回（新实例=模拟重启）+ 原子写无 .tmp 残留', () => {
    const store = new PresetStore(base)
    const saved = store.save(makePreset())
    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/)

    const file = join(base, 'presets.json')
    expect(existsSync(file)).toBe(true)
    expect(existsSync(`${file}.tmp`)).toBe(false)
    const disk = JSON.parse(readFileSync(file, 'utf8')) as { presets: PresetAgentConfig[] }
    expect(disk.presets).toHaveLength(1)
    expect(disk.presets[0]).toEqual(saved)

    const reopened = new PresetStore(base)
    expect(reopened.exists()).toBe(true)
    expect(reopened.state().presets[0]).toEqual(saved)
  })

  it('save 编辑（同 id 替换）；remove 删除（不存在返回 false）', () => {
    const store = new PresetStore(base)
    const saved = store.save(makePreset())
    const edited = store.save({ ...saved, name: '改名' })
    expect(store.state().presets).toHaveLength(1)
    expect(store.state().presets[0]?.name).toBe('改名')
    expect(edited.id).toBe(saved.id)
    expect(store.remove('nope')).toBe(false)
    expect(store.remove(saved.id)).toBe(true)
    expect(store.state().presets).toHaveLength(0)
  })

  it('isDefault 互斥：新默认档案保存后清其余默认；全库无默认不强制补', () => {
    const store = new PresetStore(base)
    const a = store.save(makePreset({ name: 'A', isDefault: true }))
    const b = store.save(makePreset({ name: 'B', isDefault: true }))
    const all = store.state().presets
    expect(all.find((p) => p.id === a.id)?.isDefault).toBeUndefined()
    expect(all.find((p) => p.id === b.id)?.isDefault).toBe(true)

    // b 取消默认 → 全库无默认（不强制补）
    store.save({ ...b, isDefault: undefined })
    expect(store.state().presets.every((p) => p.isDefault !== true)).toBe(true)
  })

  it('load 容错：损坏 JSON → 空；非法条目（cli 越界/权限越界/gateway 坏形）整条丢弃；窗口越界钳制', () => {
    const file = join(base, 'presets.json')
    writeFileSync(
      file,
      JSON.stringify({
        presets: [
          // 合法条目（窗口超 2M → 钳制）
          { id: 'ok', name: 'OK', cli: 'claude', permissionMode: 'auto', contextWindowTokens: 9_999_999, models: [] },
          // cli 非法
          { id: 'bad-cli', name: 'X', cli: 'gemini', permissionMode: 'default', contextWindowTokens: 1, models: [] },
          // 权限非法
          { id: 'bad-pm', name: 'X', cli: 'claude', permissionMode: 'yolo', contextWindowTokens: 1, models: [] },
          // gateway 形状非法
          { id: 'bad-gw', name: 'X', cli: 'claude', permissionMode: 'default', contextWindowTokens: 1, models: [], gateway: 'https://x' }
        ]
      }),
      'utf8'
    )
    const s = new PresetStore(base).state()
    expect(s.presets).toHaveLength(1)
    expect(s.presets[0]?.id).toBe('ok')
    expect(s.presets[0]?.contextWindowTokens).toBeLessThanOrEqual(2_000_000)

    writeFileSync(file, '{broken', 'utf8')
    expect(new PresetStore(base).state()).toEqual({ presets: [] })
  })

  it('seedIfEmpty：缺库才播种（种子落盘）；已有库原样返回（用户删空不复活）', () => {
    const store = new PresetStore(base)
    const seed = seedPresetsFrom({ providers: [], defaultProviderId: undefined }, undefined, 100_000)
    const state = store.seedIfEmpty(seed)
    expect(state.presets.length).toBeGreaterThan(0)
    // 已有库：空种子不覆盖
    expect(store.seedIfEmpty([]).presets.length).toBe(state.presets.length)
  })
})

describe('纯函数：savePresetToState / removePresetFromState / parsePresetState', () => {
  it('savePresetToState：新 id 追加、同 id 替换、isDefault 互斥（纯函数不改入参）', () => {
    const a = makePreset({ id: 'a', name: 'A', isDefault: true })
    const s0 = { presets: [a] }
    const { state, record } = savePresetToState(s0, makePreset({ id: 'b', name: 'B', isDefault: true }))
    expect(state.presets).toHaveLength(2)
    expect(state.presets.find((p) => p.id === 'a')?.isDefault).toBeUndefined()
    expect(record.id).toBe('b')
    expect(s0.presets[0]?.isDefault).toBe(true) // 入参未被改写

    const r1 = savePresetToState(state, makePreset({ id: 'a', name: 'A2' }))
    expect(r1.state.presets).toHaveLength(2)
    expect(r1.state.presets.find((p) => p.id === 'a')?.name).toBe('A2')
  })

  it('removePresetFromState：命中返回新表、未命中返回 undefined', () => {
    const s = { presets: [makePreset({ id: 'a' }), makePreset({ id: 'b' })] }
    expect(removePresetFromState(s, 'a')).toEqual({ presets: [s.presets[1]] })
    expect(removePresetFromState(s, 'zz')).toBeUndefined()
  })

  it('parsePresetState：合法/非法混排——normalizePreset 保留 disabledModels 与 1M 表', () => {
    const text = JSON.stringify({
      presets: [
        {
          id: 'p1',
          name: 'P1',
          cli: 'claude',
          permissionMode: 'plan',
          contextWindowTokens: 500_000,
          providerSource: 'custom',
          gateway: { format: 'openai', baseUrl: 'https://oai', apiKey: 'k' },
          models: ['m1', 'm2', 'm3'],
          disabledModels: ['m3'],
          models1M: ['m1']
        }
      ]
    })
    const s = parsePresetState(text)
    expect(s.presets).toHaveLength(1)
    expect(s.presets[0]?.disabledModels).toEqual(['m3'])
    expect(s.presets[0]?.models1M).toEqual(['m1'])
  })
})

describe('seedPresetsFrom（首拉播种：providers + 默认 agent → 预置档案）', () => {
  const providers: ProviderRegistryState = {
    providers: [
      {
        id: 'pv-glm',
        name: 'GLM',
        format: 'anthropic',
        baseUrl: 'https://open.bigmodel.cn/api/anthropic',
        apiKey: 'sk',
        models: ['glm-4.6'],
        defaultModel: 'glm-4.6'
      }
    ],
    defaultProviderId: 'pv-glm'
  }

  it('结构：cc-switch 档案 + 每 provider 一档案（id 沿用 provider id）+ codebuddy/agy 平台档案', () => {
    const presets = seedPresetsFrom(providers, 'claude', 200_000)
    expect(presets.map((p) => p.id)).toEqual(['preset-cc-switch', 'pv-glm', 'preset-codebuddy', 'preset-agy'])
    const glm = presets.find((p) => p.id === 'pv-glm')
    expect(glm?.providerSource).toBe('custom')
    expect(glm?.gateway?.baseUrl).toBe('https://open.bigmodel.cn/api/anthropic')
    expect(glm?.defaultModel).toBe('glm-4.6')
  })

  it('默认裁定：provider 默认 > defaultAgentId 对应档案 > cc-switch 档案；恰好一个 isDefault', () => {
    const presets = seedPresetsFrom(providers, 'codebuddy', 200_000)
    expect(presets.filter((p) => p.isDefault === true)).toHaveLength(1)
    expect(presets.find((p) => p.isDefault === true)?.id).toBe('pv-glm') // provider 默认优先

    const noDef = seedPresetsFrom({ providers: providers.providers, defaultProviderId: undefined }, 'agy', 200_000)
    expect(noDef.find((p) => p.isDefault === true)?.id).toBe('preset-agy')

    const none = seedPresetsFrom({ providers: [], defaultProviderId: undefined }, undefined, 200_000)
    expect(none.find((p) => p.isDefault === true)?.id).toBe('preset-cc-switch')
  })
})
