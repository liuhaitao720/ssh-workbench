import { describe, expect, it } from 'vitest'
import type { ConnectionManager } from '../ssh/connection-manager'
import type { PresetAgentConfig } from '../../shared/types'
import { readRemotePresets, removeRemotePreset, saveRemotePreset } from '../remote-presets'

/**
 * v2.6 远程预置 Agent（~/.cwb/presets.json 经 SSH read-modify-write）：
 * fake ConnectionManager（exec+SFTP 内存文件系统）验证读写链与语义——
 * 纯函数（savePresetToState/parsePresetState）与本地 PresetStore 共用，
 * 本文件只锚定远程链路：容错、uuid 分配、删除报错、凭据只落 VM 文件。
 */

interface FakeEnv {
  mgr: ConnectionManager
  files: Map<string, string>
  execLog: string[]
}

function makeFake(): FakeEnv {
  const files = new Map<string, string>()
  const execLog: string[] = []
  const mgr = {
    exec: async (_cid: string, cmd: string) => {
      execLog.push(cmd)
      if (cmd.includes('mkdir -p "$HOME/.cwb"')) return { code: 0, stdout: 'ok', stderr: '' }
      if (cmd === 'h=$(printf %s "$HOME"); printf %s "$h"') return { code: 0, stdout: '/home/vm', stderr: '' }
      return { code: 127, stdout: '', stderr: `unexpected command: ${cmd}` }
    },
    sftp: async () => ({
      readFile: async (p: string) => {
        const c = files.get(p)
        if (c === undefined) throw new Error('no such file')
        return Buffer.from(c, 'utf8')
      },
      writeFile: async (p: string, d: string | Buffer) => {
        files.set(p, String(d))
      },
      list: async () => []
    })
  } as unknown as ConnectionManager
  return { mgr, files, execLog }
}

const REGISTRY_PATH = '/home/vm/.cwb/presets.json'

function preset(over: Partial<PresetAgentConfig> = {}): PresetAgentConfig {
  return {
    id: '',
    name: 'GLM 网关',
    cli: 'claude',
    permissionMode: 'default',
    contextWindowTokens: 200_000,
    providerSource: 'custom',
    gateway: { format: 'anthropic', baseUrl: 'https://gw.example.com', apiKey: 'sk-vm-only' },
    models: ['glm-4.6'],
    ...over
  }
}

describe('v2.6 远程预置 Agent（~/.cwb/presets.json 经 SSH read-modify-write）', () => {
  it('文件缺失/损坏 → 空注册表（与本地 load 容错同语义）', async () => {
    const { mgr, files } = makeFake()
    expect(await readRemotePresets(mgr, 'c1')).toEqual({ presets: [] })
    files.set(REGISTRY_PATH, '{corrupt')
    expect(await readRemotePresets(mgr, 'c1')).toEqual({ presets: [] })
  })

  it('save 新增分配 uuid → 读回一致（disabledModels/1M 保留）→ 编辑同名同 id', async () => {
    const { mgr, files } = makeFake()
    const saved = await saveRemotePreset(mgr, 'c1', preset({ models1M: ['glm-4.6'], disabledModels: [] }))
    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(files.get(REGISTRY_PATH)).toBeDefined()
    const back = await readRemotePresets(mgr, 'c1')
    expect(back.presets[0]?.models1M).toEqual(['glm-4.6'])
    const edited = await saveRemotePreset(mgr, 'c1', { ...saved, name: '改名' })
    expect(edited.id).toBe(saved.id)
    expect((await readRemotePresets(mgr, 'c1')).presets).toHaveLength(1)
  })

  it('remove 命中删除；不存在 → Error（与本地 errNotFound 同消费面）', async () => {
    const { mgr } = makeFake()
    const saved = await saveRemotePreset(mgr, 'c1', preset())
    await expect(removeRemotePreset(mgr, 'c1', 'nope')).rejects.toThrow('not found')
    await removeRemotePreset(mgr, 'c1', saved.id)
    expect(await readRemotePresets(mgr, 'c1')).toEqual({ presets: [] })
  })

  it('凭据红线：apiKey 只落 VM 文件（单程写入），exec 命令流不含密钥明文', async () => {
    const { mgr, files, execLog } = makeFake()
    await saveRemotePreset(mgr, 'c1', preset())
    const disk = JSON.parse(files.get(REGISTRY_PATH) ?? '{}') as { presets: PresetAgentConfig[] }
    expect(disk.presets[0]?.gateway?.apiKey).toBe('sk-vm-only')
    expect(execLog.join('\n')).not.toContain('sk-vm-only')
  })
})
