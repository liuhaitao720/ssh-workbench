import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { CwbServer, VERSION } from '../cwb-server'
import { ConfigStore } from '../config-store'
import type { ServerFrame } from '../shared/remote-protocol'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function openWs(port: number, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, headers ? { headers } : undefined)
    ws.once('open', () => resolve(ws))
    ws.once('error', reject)
  })
}

describe('v0.3.0 同机多用户隔离：runtime.json + 鉴权 + 脱敏', () => {
  it('runtime.json 启动原子落盘（0600 / 目录 0700），停机按 instanceId 清理且不误删新实例文件', async () => {
    const base = mkTmp('cwb-rt-')
    const serverHome = join(base, '.cwb-server')
    const srv = new CwbServer({ port: 0, serverHome, log: () => {} })
    const { port } = await srv.start()
    cleanups.push(() => srv.shutdown())

    const rtPath = join(serverHome, 'runtime.json')
    expect(existsSync(rtPath)).toBe(true)
    const dirMode = statSync(serverHome).mode & 0o777
    const fileMode = statSync(rtPath).mode & 0o777
    expect(dirMode).toBe(0o700)
    expect(fileMode).toBe(0o600)

    const rt = JSON.parse(readFileSync(rtPath, 'utf8')) as Record<string, unknown>
    expect(rt['port']).toBe(port)
    expect(rt['token']).toBe(srv.token)
    expect(rt['uid']).toBe(process.getuid?.() ?? -1)
    expect(rt['pid']).toBe(process.pid)
    expect(rt['version']).toBe(VERSION)
    expect(rt['instanceId']).toBe(srv.instanceId)
    expect(typeof rt['startedAt']).toBe('string')

    // 若被新实例覆写了不同的 instanceId，旧实例 shutdown 不得误删
    const fakeNew = { ...rt, instanceId: 'newer-instance-id' }
    writeFileSync(rtPath, JSON.stringify(fakeNew), { mode: 0o600 })
    await srv.shutdown()
    expect(existsSync(rtPath)).toBe(true)

    // 正常属于自身时 shutdown 删除 runtime.json
    const srv2 = new CwbServer({ port: 0, serverHome, log: () => {} })
    await srv2.start()
    expect(existsSync(rtPath)).toBe(true)
    await srv2.shutdown()
    expect(existsSync(rtPath)).toBe(false)
  })

  it('config-store 写入 config.json 权限为 0600', () => {
    const base = mkTmp('cwb-cfg-')
    const cfgPath = join(base, '.cwb-server', 'config.json')
    const store = new ConfigStore(cfgPath)
    store.set({ proxyUrl: 'http://user:pass@proxy.local:8080' })
    expect(statSync(cfgPath).mode & 0o777).toBe(0o600)
  })

  it('WS upgrade 阶段拦截：无/错 token 返回 401 且不进入 wss.clients、不收广播；Bearer 正常建连', async () => {
    const logs: string[] = []
    const srv = new CwbServer({ port: 0, log: (_l, m) => logs.push(m) })
    const { port } = await srv.start()
    cleanups.push(() => srv.shutdown())

    await expect(openWs(port)).rejects.toThrow(/401/)
    await expect(openWs(port, { Authorization: 'Bearer wrong-token' })).rejects.toThrow(/401/)

    // 确认未鉴权连接未进入 clients
    expect((srv as unknown as { wss: { clients: Set<WebSocket> } }).wss.clients.size).toBe(0)

    const ws = await openWs(port, { Authorization: `Bearer ${srv.token}` })
    cleanups.push(() => ws.close())
    expect((srv as unknown as { wss: { clients: Set<WebSocket> } }).wss.clients.size).toBe(1)

    // 日志中严禁出现 token 原文
    srv.broadcastLog('info', `leak check ${srv.token} and ?k=${srv.token}`)
    expect(logs.join('\n')).not.toContain(srv.token)
  })

  it('GET / 健康检查：匿名/错 token 返回 401 且不含版本信息；带 Bearer 返回元数据', async () => {
    const srv = new CwbServer({ port: 0, log: () => {} })
    const { port } = await srv.start()
    cleanups.push(() => srv.shutdown())

    const r0 = await fetch(`http://127.0.0.1:${port}/`)
    expect(r0.status).toBe(401)
    const body0 = await r0.text()
    expect(body0).not.toContain(VERSION)
    expect(body0).not.toContain(srv.instanceId)

    const rBad = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { Authorization: 'Bearer nope' }
    })
    expect(rBad.status).toBe(401)

    const rOk = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { Authorization: `Bearer ${srv.token}` }
    })
    expect(rOk.status).toBe(200)
    const data = (await rOk.json()) as Record<string, unknown>
    expect(data).toMatchObject({
      ok: true,
      server: 'cwb-server',
      version: VERSION,
      uid: srv.uid,
      pid: process.pid,
      instanceId: srv.instanceId
    })
  })

  it('POST /hook/<Event>：无/错 token 返回 200 但静默丢弃；双实例完全隔离', async () => {
    const srvA = new CwbServer({ port: 0, log: () => {} })
    const srvB = new CwbServer({ port: 0, log: () => {} })
    const { port: portA } = await srvA.start()
    const { port: portB } = await srvB.start()
    cleanups.push(() => srvA.shutdown(), () => srvB.shutdown())

    expect(portA).not.toBe(portB)
    expect(srvA.token).not.toBe(srvB.token)

    // A 的 token 不能连 B
    await expect(openWs(portB, { Authorization: `Bearer ${srvA.token}` })).rejects.toThrow(/401/)

    const wsA = await openWs(portA, { Authorization: `Bearer ${srvA.token}` })
    const wsB = await openWs(portB, { Authorization: `Bearer ${srvB.token}` })
    cleanups.push(() => wsA.close(), () => wsB.close())

    const framesA: ServerFrame[] = []
    const framesB: ServerFrame[] = []
    wsA.on('message', (d) => framesA.push(JSON.parse(String(d)) as ServerFrame))
    wsB.on('message', (d) => framesB.push(JSON.parse(String(d)) as ServerFrame))

    // 无 token 与错 token（含 B 的 token）打向 A：一律 200 空体且不广播
    for (const url of [
      `http://127.0.0.1:${portA}/hook/Stop?t=t-bad-1&e=1`,
      `http://127.0.0.1:${portA}/hook/Stop?t=t-bad-2&e=1&k=${encodeURIComponent(srvB.token)}`
    ]) {
      const r = await fetch(url, { method: 'POST', body: '{}' })
      expect(r.status).toBe(200)
      expect(await r.text()).toBe('')
    }

    // 正确 token 打向 A：只到达 wsA，不到达 wsB
    const rOk = await fetch(
      `http://127.0.0.1:${portA}/hook/Stop?t=t-ok&e=2&k=${encodeURIComponent(srvA.token)}`,
      { method: 'POST', body: '{}' }
    )
    expect(rOk.status).toBe(200)
    await new Promise((r) => setTimeout(r, 150))

    expect(framesA.filter((f) => f.type === 'hook.event')).toEqual([
      { type: 'hook.event', taskId: 't-ok', event: 'Stop', epoch: 2 }
    ])
    expect(framesB.filter((f) => f.type === 'hook.event')).toEqual([])
  })

  it('应答页固定 pagePort 被占用时给出明确提示且 10s 轮询去重不刷屏', async () => {
    const blocker = createServer()
    const busyPort = await new Promise<number>((resolve, reject) => {
      blocker.once('error', reject)
      blocker.listen(0, '127.0.0.1', () => {
        const addr = blocker.address()
        resolve(typeof addr === 'object' && addr !== null ? addr.port : 0)
      })
    })
    cleanups.push(() => new Promise<void>((resolve) => blocker.close(() => resolve())))

    const home = mkTmp('cwb-ap-conflict-')
    mkdirSync(join(home, '.cwb'), { recursive: true })
    writeFileSync(
      join(home, '.cwb', 'notify.json'),
      JSON.stringify({
        url: '',
        enabled: false,
        answer: { enabled: true, ttlSec: 900, presenceMin: 5, pagePort: busyPort }
      }),
      'utf8'
    )

    const logs: string[] = []
    const srv = new CwbServer({ port: 0, notifyHome: home, log: (_l, m) => logs.push(m) })
    await srv.start()
    cleanups.push(() => srv.shutdown())

    srv.startAnswerChannel(20)
    await new Promise((r) => setTimeout(r, 120))

    const conflicts = logs.filter((m) => m.includes(`answer page port ${busyPort} already in use`))
    expect(conflicts).toHaveLength(1)
  })
})
