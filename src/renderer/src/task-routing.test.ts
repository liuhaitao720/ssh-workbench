import { describe, expect, it } from 'vitest'
import { connectionIdOfTask, connectionStateOfTask } from './store'
import type { ConnectionStateEntry } from './store'
import { makeConnection, makeProject, makeTask } from './test-helpers'

/**
 * v2.8 模式 L：渲染进程「任务是否在远端跑」唯一判定 connectionIdOfTask——
 * 与 main 侧同名函数同构（镜像项目 + routeMode!=='remote' → 本地，返回 undefined）。
 * 消费方：TerminalPanel 用量胶囊通道（activeTaskRemote→remoteTaskUsageGet vs 本机
 * fetchUsage）、TerminalView 连接 cid、connectionStateOfTask（状态点着色 + 输入冻结层）。
 * 2026-12-13 用户报告「模式 L 任务用量胶囊显示远端 VM 用量」——根因即旧判定只看
 * project.connectionId；本矩阵锁死四种组合，防回退。
 */
describe('connectionIdOfTask / connectionStateOfTask（模式 L 路由判定矩阵）', () => {
  // 本地项目：无 connectionId → 恒 undefined
  const localProject = makeProject({ id: 'p-loc', name: 'Local', dir: 'D:\\loc', isGit: true })
  // 远程项目：有连接无镜像
  const remoteProject = makeProject({
    id: 'p-rem',
    name: 'Remote',
    dir: '/srv/stock/remote',
    connectionId: 'conn-1'
  })
  // 镜像项目：模式 L 主场
  const mirrorProject = makeProject({
    id: 'p-mir',
    name: 'Mirror',
    dir: '/srv/stock/mirror',
    connectionId: 'conn-1',
    mirrorDir: 'D:\\WorkWithAI\\mirrors\\mirror'
  })
  const projects = [localProject, remoteProject, mirrorProject]
  const connections = [makeConnection({ id: 'conn-1', localMirrorEnabled: true })]
  const connectionsDisabled = [makeConnection({ id: 'conn-1' })]
  const connStates: Record<string, ConnectionStateEntry> = { 'conn-1': { state: 'connected' } }

  it('本地项目任务 → undefined（不连远端）', () => {
    const t = makeTask({ id: 'tl', projectId: 'p-loc' })
    expect(connectionIdOfTask({ projects, connections }, t)).toBeUndefined()
    expect(connectionStateOfTask({ projects, connections, connectionStates: connStates }, t)).toBeUndefined()
  })

  it('远程项目任务 → connectionId（远端语义完整保留）', () => {
    const t = makeTask({ id: 'tr', projectId: 'p-rem' })
    expect(connectionIdOfTask({ projects, connections }, t)).toBe('conn-1')
    expect(connectionStateOfTask({ projects, connections, connectionStates: connStates }, t)).toEqual({
      state: 'connected'
    })
  })

  it('镜像项目任务（默认模式 L，routeMode 缺省）→ undefined——用量走本机、无冻结层、状态点不取连接色', () => {
    const tL = makeTask({ id: 'tml', projectId: 'p-mir' })
    expect(connectionIdOfTask({ projects, connections }, tL)).toBeUndefined()
    expect(connectionStateOfTask({ projects, connections, connectionStates: connStates }, tL)).toBeUndefined()
    // 连接未开启本地镜像模式（默认关闭）时，即使项目带 mirrorDir 仍走远端
    expect(connectionIdOfTask({ projects, connections: connectionsDisabled }, tL)).toBe('conn-1')
  })

  it('镜像项目 + routeMode="remote"（模式 R）→ connectionId——显式回远端不误伤', () => {
    const tR = makeTask({ id: 'tmr', projectId: 'p-mir', routeMode: 'remote' })
    expect(connectionIdOfTask({ projects, connections }, tR)).toBe('conn-1')
    expect(connectionStateOfTask({ projects, connections, connectionStates: connStates }, tR)).toEqual({
      state: 'connected'
    })
  })

  it('防御：空串 connectionId / 空串 mirrorDir 与缺失同判', () => {
    const blankConn = makeProject({ id: 'p-bc', dir: 'D:\\bc', connectionId: '' })
    const blankMirror = makeProject({
      id: 'p-bm',
      dir: '/srv/bm',
      connectionId: 'conn-1',
      mirrorDir: ''
    })
    const ps = [blankConn, blankMirror]
    expect(connectionIdOfTask({ projects: ps, connections }, makeTask({ projectId: 'p-bc' }))).toBeUndefined()
    // 空串 mirrorDir=非镜像项目 → 远端语义（缺省与显式 remote 同判）
    expect(connectionIdOfTask({ projects: ps, connections }, makeTask({ projectId: 'p-bm' }))).toBe('conn-1')
    expect(
      connectionIdOfTask({ projects: ps, connections }, makeTask({ projectId: 'p-bm', routeMode: 'remote' }))
    ).toBe('conn-1')
  })
})
