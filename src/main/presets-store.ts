import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  PresetAgentConfig,
  PresetRegistryState,
  PermissionMode,
  ProviderConfig,
  ProviderRegistryState
} from '../shared/types'
import { normalizeContextWindowTokens } from '../shared/context-window'

/**
 * v2.6 预置 Agent 档案持久化（设计 design/multi-agent-orchestration-v1.html v4）：
 * baseDir/presets.json。照 ProviderStore 惯例：原子写（.tmp + rename）、load 容错
 * （缺失/损坏 → 空注册表，逐条字段校验防脏数据进内存）、构造注入 baseDir 不碰
 * electron API（可测性）；增删改逻辑抽纯函数（远程 ~/.cwb/presets.json 共用）。
 *
 * gateway.apiKey 属凭据——仅存本机/VM 文件，不入仓库、不上传（红线，照 providers 先例）。
 */
export class PresetStore {
  private readonly file: string

  constructor(baseDir: string) {
    this.file = join(baseDir, 'presets.json')
  }

  /** 文件是否已存在（首拉播种判定：缺库才播种，用户删空不复活） */
  exists(): boolean {
    return existsSync(this.file)
  }

  /** 首拉播种：缺库才写入并返回种子注册表；已有库原样返回（不复活用户删空的库） */
  seedIfEmpty(seed: PresetAgentConfig[]): PresetRegistryState {
    if (this.exists()) return this.load()
    const state: PresetRegistryState = { presets: seed }
    this.persist(state)
    return state
  }

  state(): PresetRegistryState {
    return this.load()
  }

  /**
   * 新增/编辑（id 空串=新增，分配 uuid）；isDefault 互斥归一（savePresetToState）。
   * 返回保存后记录（含分配的 id）。投影 providers.json 由 IPC 层做（Store 不碰 providers）。
   */
  save(input: PresetAgentConfig): PresetAgentConfig {
    const { state, record } = savePresetToState(this.load(), input)
    this.persist(state)
    return record
  }

  /** 删除；不存在返回 false */
  remove(id: string): boolean {
    const next = removePresetFromState(this.load(), id)
    if (next === undefined) return false
    this.persist(next)
    return true
  }

  private load(): PresetRegistryState {
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch {
      return { presets: [] }
    }
    return parsePresetState(text)
  }

  private persist(state: PresetRegistryState): void {
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    renameSync(tmp, this.file)
  }
}

/** 预置合法 CLI 集（AgentId 是 string 宽类型——持久化层收紧到三引擎） */
const PRESET_CLIS: readonly string[] = ['claude', 'codebuddy', 'agy']
const PERMISSION_MODES: readonly PermissionMode[] = ['default', 'auto', 'plan', 'bypass']

/**
 * 注册表文本解析（本地 load 与远程 ~/.cwb/presets.json 读共用）：损坏回空注册表；
 * 逐条字段校验，脏条目丢弃；窗口越界归一（normalizeContextWindowTokens 钳制）。
 */
export function parsePresetState(text: string): PresetRegistryState {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { presets: [] }
  }
  if (typeof parsed !== 'object' || parsed === null) return { presets: [] }
  const obj = parsed as Record<string, unknown>
  const presets = Array.isArray(obj['presets'])
    ? (obj['presets'] as unknown[]).filter(isValidPreset).map(normalizePreset)
    : []
  return { presets }
}

/** 纯新增/编辑（本地 save 与远程 read-modify-write 同语义）；isDefault 互斥归一 */
export function savePresetToState(
  s: PresetRegistryState,
  input: PresetAgentConfig
): { state: PresetRegistryState; record: PresetAgentConfig } {
  const record = normalizePreset(
    input.id === '' ? { ...input, id: randomUUID() } : input
  )
  const idx = s.presets.findIndex((p) => p.id === record.id)
  const replaced = idx >= 0 ? s.presets.map((p, i) => (i === idx ? record : p)) : [...s.presets, record]
  // 「设为新建任务默认预置」互斥：本条为默认时清其余；全库无默认时不强制补（新建任务回退首个）
  const next = record.isDefault === true
    ? replaced.map((p) => (p.id !== record.id && p.isDefault === true ? { ...p, isDefault: undefined } : p))
    : replaced
  return { state: { presets: next }, record }
}

/** 纯删除（返回 undefined=不存在） */
export function removePresetFromState(
  s: PresetRegistryState,
  id: string
): PresetRegistryState | undefined {
  const next = s.presets.filter((p) => p.id !== id)
  if (next.length === s.presets.length) return undefined
  return { presets: next }
}

/** 保存侧归一：窗口钳制、gateway 去空白、无效 providerSource 归 undefined */
function normalizePreset(p: PresetAgentConfig): PresetAgentConfig {
  const gw = p.gateway
  return {
    ...p,
    contextWindowTokens: normalizeContextWindowTokens(p.contextWindowTokens),
    ...(p.providerSource === 'cc-switch' || p.providerSource === 'custom'
      ? { providerSource: p.providerSource }
      : {}),
    ...(gw !== undefined && typeof gw.baseUrl === 'string'
      ? {
          gateway: {
            ...gw,
            baseUrl: gw.baseUrl.trim(),
            apiKey: typeof gw.apiKey === 'string' ? gw.apiKey : '',
            ...(typeof gw.proxyUrl === 'string' && gw.proxyUrl !== '' ? { proxyUrl: gw.proxyUrl.trim() } : {})
          }
        }
      : {}),
    ...(p.models1M !== undefined && p.models1M.length > 0 ? { models1M: p.models1M } : {})
  }
}

/** 单条档案结构校验（load 侧防御；与 IPC 层校验同口径但只保结构不拒空值） */
function isValidPreset(v: unknown): v is PresetAgentConfig {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  if (
    typeof o['id'] !== 'string' ||
    typeof o['name'] !== 'string' ||
    typeof o['cli'] !== 'string' ||
    !PRESET_CLIS.includes(o['cli']) ||
    typeof o['permissionMode'] !== 'string' ||
    !PERMISSION_MODES.includes(o['permissionMode'] as PermissionMode) ||
    typeof o['contextWindowTokens'] !== 'number' ||
    !Number.isFinite(o['contextWindowTokens']) ||
    !Array.isArray(o['models']) ||
    !o['models'].every((m) => typeof m === 'string')
  ) {
    return false
  }
  const src = o['providerSource']
  if (src !== undefined && src !== 'cc-switch' && src !== 'custom') return false
  const gw = o['gateway']
  if (gw !== undefined) {
    if (typeof gw !== 'object' || gw === null) return false
    const g = gw as Record<string, unknown>
    if (
      (g['format'] !== 'anthropic' && g['format'] !== 'openai') ||
      typeof g['baseUrl'] !== 'string' ||
      typeof g['apiKey'] !== 'string'
    ) {
      return false
    }
    const kt = g['apiKeyType']
    if (kt !== undefined && kt !== 'auth_token' && kt !== 'api_key') return false
    const slots = g['slotModels']
    if (slots !== undefined && (typeof slots !== 'object' || slots === null)) return false
    if (slots !== undefined) {
      const so = slots as Record<string, unknown>
      const ok = (['sonnet', 'opus', 'fable', 'haiku'] as const).every(
        (k) => so[k] === undefined || typeof so[k] === 'string'
      )
      if (!ok) return false
    }
  }
  const m1m = o['models1M']
  if (m1m !== undefined && (!Array.isArray(m1m) || !m1m.every((m) => typeof m === 'string'))) return false
  const dis = o['disabledModels']
  if (dis !== undefined && (!Array.isArray(dis) || !dis.every((m) => typeof m === 'string'))) return false
  const def = o['defaultModel']
  if (def !== undefined && typeof def !== 'string') return false
  return true
}

/**
 * 首拉播种（presets.json 缺失时一次性生成，行为对齐设计稿默认观感）：
 * ① claude+cc-switch 档案（跟随 ~/.claude/settings.json，零录入）；
 * ② 每个既有 provider → 一个 claude+custom 档案（网关原样带入，默认 provider → 默认预置）；
 * ③ CodeBuddy / AGY 平台 Auth 档案。
 * 全库恰好一个 isDefault：provider 默认 > defaultAgentId 对应档案 > cc-switch 档案。
 */
export function seedPresetsFrom(
  providers: ProviderRegistryState,
  defaultAgentId: string | undefined,
  contextWindowTokens: number
): PresetAgentConfig[] {
  const win = normalizeContextWindowTokens(contextWindowTokens)
  const presets: PresetAgentConfig[] = [
    {
      id: 'preset-cc-switch',
      name: 'Claude (跟随 cc-switch)',
      cli: 'claude',
      permissionMode: 'default',
      contextWindowTokens: win,
      providerSource: 'cc-switch',
      models: []
    },
    ...providers.providers.map((p: ProviderConfig) => toPresetFromProvider(p, win)),
    {
      id: 'preset-codebuddy',
      name: 'CodeBuddy 编码主力',
      cli: 'codebuddy',
      permissionMode: 'default',
      contextWindowTokens: win,
      models: []
    },
    {
      id: 'preset-agy',
      name: 'Antigravity (AGY)',
      cli: 'agy',
      permissionMode: 'default',
      contextWindowTokens: win,
      models: []
    }
  ]
  // 默认裁定：显式 provider 默认优先（它本就是旧版新建任务的实际缺省链），否则按 defaultAgentId
  const defProvider = providers.defaultProviderId
  const presetForProvider = defProvider !== undefined
    ? presets.find((p) => p.id === defProvider)
    : undefined
  const fallbackId =
    defaultAgentId === 'codebuddy' ? 'preset-codebuddy' : defaultAgentId === 'agy' ? 'preset-agy' : 'preset-cc-switch'
  const def = presetForProvider ?? presets.find((p) => p.id === fallbackId)
  return presets.map((p) => (p.id === def?.id ? { ...p, isDefault: true } : p))
}

/** provider → claude+custom 预置（id 直接沿用 provider id——投影链同 id 对齐，零重复档案） */
function toPresetFromProvider(p: ProviderConfig, win: number): PresetAgentConfig {
  return {
    id: p.id,
    name: p.name,
    cli: 'claude',
    permissionMode: 'default',
    contextWindowTokens: win,
    providerSource: 'custom',
    gateway: {
      format: p.format,
      ...(p.apiKeyType !== undefined ? { apiKeyType: p.apiKeyType } : {}),
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      ...(p.proxyUrl !== undefined ? { proxyUrl: p.proxyUrl } : {}),
      ...(p.slotModels !== undefined ? { slotModels: p.slotModels } : {})
    },
    ...(p.defaultModel !== undefined ? { defaultModel: p.defaultModel } : {}),
    models: p.models,
    ...(p.models1M !== undefined ? { models1M: p.models1M } : {})
  }
}
