import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProjectStore } from '../project-store'

describe('ProjectStore.setGit（远程项目离线注册后补跑探测）', () => {
  it('更新已有项目的 isGit；同值幂等；项目不存在返回 false', () => {
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'cwb-projstore-')))
    const p = store.add('/remote/Legrand Cloud/repo-a', false, 'conn-1')
    expect(p.isGit).toBe(false)

    expect(store.setGit(p.id, true)).toBe(true)
    expect(store.get(p.id)?.isGit).toBe(true)

    // 重复写入同值不产生额外副作用
    expect(store.setGit(p.id, true)).toBe(true)
    expect(store.get(p.id)?.isGit).toBe(true)

    expect(store.setGit('missing', true)).toBe(false)
  })

  it('add 既有记录不回退 setGit 已修正的 isGit', () => {
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'cwb-projstore-')))
    const p = store.add('/remote/Legrand Cloud/repo-b', false, 'conn-1')
    store.setGit(p.id, true)

    const again = store.add('/remote/Legrand Cloud/repo-b', false, 'conn-1')
    expect(again.id).toBe(p.id)
    expect(again.isGit).toBe(true)
  })
})

describe('ProjectStore.setMirrorDir（v2.8 模式 L：本地镜像目录落档）', () => {
  it('设置后记录带 mirrorDir 且持久化；undefined 清除该键（键整体消失，非 null 残留）', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'cwb-projstore-'))
    const store = new ProjectStore(baseDir)
    const p = store.add('/srv/stock/demo', false, 'conn-1')

    const withMirror = store.setMirrorDir(p.id, 'D:\\WorkWithAI\\mirrors\\demo')
    expect(withMirror?.mirrorDir).toBe('D:\\WorkWithAI\\mirrors\\demo')

    // 重开同一 store（真实落盘）可读回
    const reopened = new ProjectStore(baseDir)
    expect(reopened.get(p.id)?.mirrorDir).toBe('D:\\WorkWithAI\\mirrors\\demo')

    const cleared = store.setMirrorDir(p.id, undefined)
    expect(cleared?.mirrorDir).toBeUndefined()
    expect(Object.hasOwn(store.get(p.id) as object, 'mirrorDir')).toBe(false)
  })

  it('项目不存在返回 undefined', () => {
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'cwb-projstore-')))
    expect(store.setMirrorDir('missing', 'D:\\x')).toBeUndefined()
  })
})
