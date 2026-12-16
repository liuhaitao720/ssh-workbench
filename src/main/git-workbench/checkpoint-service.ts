/**
 * 无侵入轮次安全点（Checkpoint）服务：
 * 使用 `git stash create` + 私有 ref（refs/cwb/checkpoints/*），不污染用户 stash 栈与提交历史。
 */
import {
  withSafeGitArgs,
  type CheckpointInfo
} from '../../shared/git-workbench'
import type { WorkbenchGitRunner } from './runner'

const DEFAULT_REF_PREFIX = 'refs/cwb/checkpoints/'
const MAX_CHECKPOINTS = 20

function normalizePrefix(refPrefix?: string): string {
  if (refPrefix === undefined || refPrefix.trim() === '') return DEFAULT_REF_PREFIX
  const p = refPrefix.trim()
  return p.startsWith('refs/') && p.endsWith('/') && !p.includes('..') && !p.includes(' ')
    ? p
    : DEFAULT_REF_PREFIX
}

function isSafeCheckpointRef(ref: string, prefix: string): boolean {
  return ref.startsWith(prefix) && /^[A-Za-z0-9._/-]{10,120}$/.test(ref) && !ref.includes('..')
}

export async function createCheckpoint(
  runner: WorkbenchGitRunner,
  label = 'AI Checkpoint',
  refPrefix?: string
): Promise<CheckpointInfo> {
  const prefix = normalizePrefix(refPrefix)
  const safeLabel = label.replace(/[\r\n\0]/g, ' ').trim().slice(0, 80) || 'AI Checkpoint'
  let sha = (await runner.run(withSafeGitArgs(['stash', 'create', safeLabel])).catch(() => '')).trim()
  if (sha === '') {
    sha = (await runner.run(withSafeGitArgs(['rev-parse', 'HEAD']))).trim()
  }
  const now = Date.now()
  const id = `${now}-${Math.random().toString(36).slice(2, 6)}`
  const ref = `${prefix}${id}`
  await runner.run(withSafeGitArgs(['update-ref', '-m', safeLabel, ref, sha]))
  await pruneOldCheckpoints(runner, prefix)
  return { id, ref, commit: sha.slice(0, 8), createdAt: now, label: safeLabel }
}

export async function listCheckpoints(runner: WorkbenchGitRunner, refPrefix?: string): Promise<CheckpointInfo[]> {
  const prefix = normalizePrefix(refPrefix)
  const out = await runner
    .run(
      withSafeGitArgs([
        'for-each-ref',
        '--sort=-creatordate',
        '--format=%(refname)%09%(objectname:short)%09%(creatordate:unix)%09%(subject)',
        prefix
      ])
    )
    .catch(() => '')

  const list: CheckpointInfo[] = []
  for (const raw of out.split('\n')) {
    if (raw.trim() === '') continue
    const [ref, commit, unixStr, ...subjParts] = raw.split('\t')
    if (ref === undefined || !ref.startsWith(prefix)) continue
    const id = ref.slice(prefix.length)
    const tsFromId = Number(id.split('-')[0])
    const createdAt =
      Number.isFinite(tsFromId) && tsFromId > 1_000_000_000_000
        ? tsFromId
        : (Number(unixStr) || 0) * 1000
    list.push({
      id,
      ref,
      commit: commit ?? '',
      createdAt,
      label: subjParts.join('\t').trim() || id
    })
  }
  return list
}

export async function diffFromCheckpoint(
  runner: WorkbenchGitRunner,
  ref: string,
  refPrefix?: string
): Promise<{ stat: string; diff: string }> {
  if (!isSafeCheckpointRef(ref, normalizePrefix(refPrefix))) throw new Error('git-workbench: invalid checkpoint ref')
  const [stat, diff] = await Promise.all([
    runner.run(withSafeGitArgs(['diff', '--stat', ref])).catch(() => ''),
    runner.run(withSafeGitArgs(['diff', '--no-color', '-U3', ref])).catch(() => '')
  ])
  return { stat: stat.trim(), diff }
}

/** 恢复到指定安全点（恢复前自动为当前状态打一份备份点，防止误操作丢代码） */
export async function restoreCheckpoint(
  runner: WorkbenchGitRunner,
  ref: string,
  refPrefix?: string
): Promise<{ backup: CheckpointInfo }> {
  const prefix = normalizePrefix(refPrefix)
  if (!isSafeCheckpointRef(ref, prefix)) throw new Error('git-workbench: invalid checkpoint ref')
  const backup = await createCheckpoint(runner, '恢复前自动备份', prefix)
  await runner.run(withSafeGitArgs(['checkout', ref, '--', '.']))
  return { backup }
}

async function pruneOldCheckpoints(runner: WorkbenchGitRunner, prefix: string): Promise<void> {
  const list = await listCheckpoints(runner, prefix)
  if (list.length <= MAX_CHECKPOINTS) return
  for (const old of list.slice(MAX_CHECKPOINTS)) {
    await runner.run(withSafeGitArgs(['update-ref', '-d', old.ref])).catch(() => {})
  }
}
