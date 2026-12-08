import type { PresetAgentConfig, PresetRegistryState } from '../shared/types'
import type { ConnectionManager } from './ssh/connection-manager'
import {
  parsePresetState,
  removePresetFromState,
  savePresetToState
} from './presets-store'

/**
 * v2.6 远程预置 Agent（照 remote-providers v1.6.0 同款口径：读取与修改源同在远程）：
 * 注册表落 VM `~/.cwb/presets.json`，客户端经 SSH（exec+SFTP）read-modify-write；
 * 格式与本地 userData/presets.json 完全同形（parsePresetState/savePresetToState
 * 等纯函数共用，行为零分叉）。
 *
 * 安全口径（沿 1.4 红线）：gateway.apiKey 属凭据，只经 SSH 加密通道单程写 VM 文件，
 * 不进客户端日志/仓库。
 */

/** 远端注册表目录/文件（相对 $HOME——与远端 HOME 解析解耦） */
const REMOTE_DIR_REL = '.cwb'
const REMOTE_FILE_REL = '.cwb/presets.json'

/** 远端 HOME（exec printf——remote-providers 同法） */
async function remoteHome(mgr: ConnectionManager, cid: string): Promise<string> {
  const r = await mgr.exec(cid, `h=$(printf %s "$HOME"); printf %s "$h"`)
  if (r.code !== 0) throw new Error(`remote HOME unavailable (exit ${r.code})`)
  const home = r.stdout.trim()
  if (home === '') throw new Error('remote HOME unavailable')
  return home
}

/** 读远端注册表：文件缺失/损坏 → 空注册表（与本地 load 容错同语义） */
export async function readRemotePresets(
  mgr: ConnectionManager,
  cid: string
): Promise<PresetRegistryState> {
  const home = await remoteHome(mgr, cid)
  const sftp = await mgr.sftp(cid)
  let text: string
  try {
    text = (await sftp.readFile(`${home}/${REMOTE_FILE_REL}`)).toString('utf8')
  } catch {
    return { presets: [] }
  }
  return parsePresetState(text)
}

/** 写远端注册表：mkdir -p ~/.cwb（0700——含 apiKey 的文件同目录收紧）后覆写 */
export async function writeRemotePresets(
  mgr: ConnectionManager,
  cid: string,
  state: PresetRegistryState
): Promise<void> {
  const home = await remoteHome(mgr, cid)
  const prep = await mgr.exec(
    cid,
    `mkdir -p "$HOME/${REMOTE_DIR_REL}" && chmod 700 "$HOME/${REMOTE_DIR_REL}" && printf ok`
  )
  if (prep.code !== 0 || !prep.stdout.includes('ok')) {
    throw new Error(`remote presets dir prepare failed (exit ${prep.code})`)
  }
  const sftp = await mgr.sftp(cid)
  await sftp.writeFile(`${home}/${REMOTE_FILE_REL}`, JSON.stringify(state, null, 2))
}

/** 新增/编辑（远程 read-modify-write；语义与本地 PresetStore.save 一致） */
export async function saveRemotePreset(
  mgr: ConnectionManager,
  cid: string,
  input: PresetAgentConfig
): Promise<PresetAgentConfig> {
  const cur = await readRemotePresets(mgr, cid)
  const { state, record } = savePresetToState(cur, input)
  await writeRemotePresets(mgr, cid, state)
  return record
}

/** 删除（不存在 → Error，与本地 IPC 的 preset.errNotFound 同消费面） */
export async function removeRemotePreset(
  mgr: ConnectionManager,
  cid: string,
  id: string
): Promise<void> {
  const cur = await readRemotePresets(mgr, cid)
  const next = removePresetFromState(cur, id)
  if (next === undefined) throw new Error(`preset not found: ${id}`)
  await writeRemotePresets(mgr, cid, next)
}
