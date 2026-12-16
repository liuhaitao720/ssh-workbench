import { exec as execCb } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import {
  ensureServer,
  parsePid,
  parseRuntimeJson,
  probeServer,
  type ServerInstallTransport
} from '../server-installer'
import {
  NEED_SERVER_INSTALL_TOKEN,
  redactToken,
  ServerClient
} from '../server-client'
import { startTaskActivityServer } from '../task-activity'
import type { ConnectionManager } from '../ssh/connection-manager'

const execAsync = promisify(execCb)
const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('v0.3.0 安装器隔离原语：parseRuntimeJson / parsePid / probeServer', () => {
  it('parseRuntimeJson 严格校验字段合法性', () => {
    const valid = JSON.stringify({
      port: 41237,
      token: 'AbCdEf0123456789_-abcdef',
      uid: 1001,
      pid: 23456,
      version: '0.3.0',
      instanceId: 'uuid-1'
    })
    expect(parseRuntimeJson(valid)).toMatchObject({
      port: 41237,
      uid: 1001,
      pid: 23456,
      version: '0.3.0'
    })
    expect(parseRuntimeJson('not-json')).toBeUndefined()
    expect(parseRuntimeJson(JSON.stringify({ port: 0, token: 'AbCdEf0123456789_-', uid: 1, pid: 1, version: '0.3.0' }))).toBeUndefined()
    expect(parseRuntimeJson(JSON.stringify({ port: 41237, token: 'short', uid: 1, pid: 1, version: '0.3.0' }))).toBeUndefined()
    expect(parseRuntimeJson(JSON.stringify({ port: 41237, token: 'bad token with space!!', uid: 1, pid: 1, version: '0.3.0' }))).toBeUndefined()
    expect(parseRuntimeJson(JSON.stringify({ port: 41237, token: 'AbCdEf0123456789_-', uid: -1, pid: 1, version: '0.3.0' }))).toBeUndefined()
    expect(parseRuntimeJson(JSON.stringify({ port: 41237, token: 'AbCdEf0123456789_-', uid: 1, pid: 0, version: '0.3.0' }))).toBeUndefined()
    expect(parseRuntimeJson(JSON.stringify({ port: 41237, token: 'AbCdEf0123456789_-', uid: 1, pid: 1, version: '0.3.0;rm -rf /' }))).toBeUndefined()
  })

  it('parsePid 拒绝版本号与非数字串', () => {
    expect(parsePid('12345\n')).toBe(12345)
    expect(parsePid('0.3.0')).toBeUndefined()
    expect(parsePid('0')).toBeUndefined()
    expect(parsePid('-5')).toBeUndefined()
    expect(parsePid('123; kill 1')).toBeUndefined()
  })

  it('probeServer：远端脚本内读 runtime.json 走 Bearer 头探活，命令行绝不含 token 原文', async () => {
    const secretToken = 'SuperSecretToken_0123456789_ABCDEF'
    const dir = mkTmp('cwb-probe-auth-')
    const rtFile = join(dir, 'runtime.json')

    const srv = createServer((req, res) => {
      if (req.headers['authorization'] !== `Bearer ${secretToken}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end('{"ok":false}\n')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true,"server":"cwb-server","version":"0.3.0","uid":1001,"pid":999,"instanceId":"i1"}\n')
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())))
    const port = (srv.address() as { port: number }).port

    writeFileSync(
      rtFile,
      JSON.stringify({ port, token: secretToken, uid: 1001, pid: 999, version: '0.3.0' }),
      { mode: 0o600 }
    )

    const seenCommands: string[] = []
    const localTransport: ServerInstallTransport = {
      exec: async (_cid, command) => {
        seenCommands.push(command)
        try {
          const { stdout, stderr } = await execAsync(command)
          return { code: 0, stdout, stderr }
        } catch (err) {
          const e = err as { code?: number; stdout?: string; stderr?: string }
          return { code: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
        }
      },
      sftp: async () => {
        throw new Error('unused')
      }
    }

    const ok = await probeServer(localTransport, 'c1', { port, runtimeFile: rtFile })
    expect(ok).toEqual({ ok: true, version: '0.3.0', uid: 1001, pid: 999, instanceId: 'i1' })
    // 安全断言：发往远端 exec 的命令字符串绝对不能包含 token 原文
    expect(seenCommands.join('\n')).not.toContain(secretToken)

    // 错误 token 文件 → 401
    const badRt = join(dir, 'bad-runtime.json')
    writeFileSync(badRt, JSON.stringify({ port, token: 'WrongToken_0123456789_ABCDEF', uid: 1001, pid: 999, version: '0.3.0' }), { mode: 0o600 })
    const bad = await probeServer(localTransport, 'c1', { port, runtimeFile: badRt })
    expect(bad).toMatchObject({ ok: false, status: 401 })
  })
})

describe('v0.3.0 ensureServer：uid 归属判定 + 绝不认领他人 17717 + 诊断脱敏', () => {
  const fakePkg = {
    manifest: { version: '0.3.0', file: 'server-0.3.0.tgz', sha256: 'a'.repeat(64), sizeBytes: 1024, fileCount: 2 },
    tgzPath: '/nonexistent/server-0.3.0.tgz'
  }

  it('无 runtime.json 且 17717 有他人旧版响应：绝不认领，返回 needInstall 且诊断不含 token', async () => {
    const transport: ServerInstallTransport = {
      exec: async (_cid, cmd) => {
        if (cmd === 'printf %s "$HOME"') return { code: 0, stdout: '/home/u2', stderr: '' }
        if (cmd === 'id -u') return { code: 0, stdout: '1002\n', stderr: '' }
        if (cmd.startsWith('cat ') && cmd.includes('runtime.json')) return { code: 1, stdout: '', stderr: '' }
        if (cmd.includes('test -d')) return { code: 1, stdout: '', stderr: '' }
        if (cmd.includes('/dev/tcp/127.0.0.1/17717')) {
          return { code: 0, stdout: 'HTTP/1.0 200 OK\r\n\r\n{"ok":true,"server":"cwb-server","version":"0.3.0"}', stderr: '' }
        }
        return { code: 1, stdout: '', stderr: '' }
      },
      sftp: async () => {
        throw new Error('unused')
      }
    }
    const res = await ensureServer(transport, 'c1', { mode: 'check', localPackage: fakePkg })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.reason).toBe('needInstall')
      expect(res.diagnostics).toContain('not owned by current user')
    }
  })

  it('runtime.json 指向 uid 不一致的实例：绝不认领，返回 notRunning 且诊断不含 token', async () => {
    const token = 'LeakCheckToken_0123456789_XYZ'
    const rt = JSON.stringify({ port: 41237, token, uid: 1001, pid: 555, version: '0.3.0' })
    const transport: ServerInstallTransport = {
      exec: async (_cid, cmd) => {
        if (cmd === 'printf %s "$HOME"') return { code: 0, stdout: '/home/u2', stderr: '' }
        if (cmd === 'id -u') return { code: 0, stdout: '1002\n', stderr: '' }
        if (cmd.startsWith('cat ') && cmd.includes('runtime.json')) return { code: 0, stdout: rt, stderr: '' }
        if (cmd.includes('test -d')) return { code: 0, stdout: 'yes\n', stderr: '' }
        if (cmd.includes('/dev/tcp/127.0.0.1/41237')) {
          return {
            code: 0,
            stdout: 'HTTP/1.0 200 OK\r\n\r\n{"ok":true,"server":"cwb-server","version":"0.3.0","uid":1001,"pid":555}',
            stderr: ''
          }
        }
        return { code: 1, stdout: '', stderr: '' }
      },
      sftp: async () => {
        throw new Error('unused')
      }
    }
    const res = await ensureServer(transport, 'c1', { mode: 'check', localPackage: fakePkg })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.reason).toBe('notRunning')
      expect(res.message).toContain('uid mismatch')
      expect(res.diagnostics ?? '').not.toContain(token)
    }
  })
})

describe('v0.3.0 ServerClient：Bearer 握手 + 401 刷新重试 + 脱敏 + 零回退 17717', () => {
  function startAuthWsServer(expectedToken: string): Promise<{ port: number; close: () => Promise<void> }> {
    const http = createServer()
    const wss = new WebSocketServer({ noServer: true })
    http.on('upgrade', (req, socket, head) => {
      if (req.headers['authorization'] !== `Bearer ${expectedToken}`) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
    })
    return new Promise((resolve) => {
      http.listen(0, '127.0.0.1', () => {
        const port = (http.address() as { port: number }).port
        resolve({
          port,
          close: () =>
            new Promise<void>((r) => {
              for (const c of wss.clients) c.terminate()
              wss.close(() => http.close(() => r()))
            })
        })
      })
    })
  }

  function makeDirectConn(): ConnectionManager {
    return {
      connect: async () => {},
      disconnect: async () => {},
      getState: () => 'connected',
      exec: async () => ({ code: 1, stdout: '', stderr: '' }),
      sftp: async () => {
        throw new Error('unused')
      },
      forwardOut: async (_cid, _host, remotePort) => remotePort,
      forwardIn: async () => {},
      onStateChange: () => () => {},
      onLog: () => () => {}
    }
  }

  it('无 runtime.json（resolveEndpoint 返回 undefined）抛 needInstall，绝不回退 17717', async () => {
    const client = new ServerClient({
      connectionId: 'c1',
      connection: makeDirectConn(),
      resolveEndpoint: async () => undefined,
      onData: () => {},
      onExit: () => {},
      onLog: () => {},
      onClosed: () => {}
    })
    await expect(client.connect()).rejects.toThrow(NEED_SERVER_INSTALL_TOKEN)
  })

  it('缓存旧端点遇 401 → 强制刷新 runtime.json 拿到新端口/新 token 后自动重连成功', async () => {
    const srvOther = await startAuthWsServer('other-user-token-0123456789')
    const srvMine = await startAuthWsServer('my-new-token-0123456789abcd')
    cleanups.push(() => srvOther.close(), () => srvMine.close())

    let calls = 0
    const client = new ServerClient({
      connectionId: 'c1',
      connection: makeDirectConn(),
      resolveEndpoint: async (forceRefresh) => {
        calls += 1
        if (!forceRefresh) return { port: srvOther.port, token: 'my-stale-token-0123456789ab' }
        return { port: srvMine.port, token: 'my-new-token-0123456789abcd' }
      },
      onData: () => {},
      onExit: () => {},
      onLog: () => {},
      onClosed: () => {}
    })
    await client.connect()
    expect(client.connected).toBe(true)
    expect(calls).toBe(2)
    client.close()
  })

  it('刷新后端点仍 401 → 抛鉴权失败且不含 NEED_SERVER_INSTALL_TOKEN（不误弹安装窗）', async () => {
    const srvOther = await startAuthWsServer('other-user-token-0123456789')
    cleanups.push(() => srvOther.close())

    const client = new ServerClient({
      connectionId: 'c1',
      connection: makeDirectConn(),
      resolveEndpoint: async () => ({ port: srvOther.port, token: 'wrong-token-0123456789abcdef' }),
      onData: () => {},
      onExit: () => {},
      onLog: () => {},
      onClosed: () => {}
    })
    try {
      await client.connect()
      expect.unreachable('should reject on 401')
    } catch (err) {
      const msg = (err as Error).message
      expect(msg).toContain('401')
      expect(msg).not.toContain(NEED_SERVER_INSTALL_TOKEN)
      expect(msg).not.toContain('wrong-token-0123456789abcdef')
    }
  })

  it('redactToken 剥离 token 原文与 ?k= 查询参数', () => {
    const tok = 'SecretTok_1234567890'
    expect(redactToken(`failed ws://127.0.0.1:41237?k=${tok} err=${tok}`, tok)).toBe(
      'failed ws://127.0.0.1:41237?k=[REDACTED] err=[REDACTED]'
    )
  })
})

describe('v0.3.0 task-activity buildSettings：authQuery 仅远程附加', () => {
  it('传 authQuery 时所有 hook URL 附带 &k=<token>；本地不传则不含 k', async () => {
    const dir = mkTmp('cwb-act-auth-')
    const act = startTaskActivityServer({ settingsDir: dir, onActivity: () => {} })
    cleanups.push(() => act.dispose())
    await act.ready()

    let remoteContent = ''
    await act.buildSettings('t-remote', {
      urlBase: 'http://127.0.0.1:41237',
      authQuery: '&k=HookTok_0123456789',
      sink: {
        path: '/home/u1/.cwb-server/task-settings/t-remote.json',
        write: async (c: string) => {
          remoteContent = c
        }
      }
    })
    const parsedRemote = JSON.parse(remoteContent) as { hooks: Record<string, Array<{ hooks: Array<{ url: string }> }>> }
    for (const entries of Object.values(parsedRemote.hooks)) {
      for (const e of entries) {
        for (const h of e.hooks) {
          expect(h.url).toContain('http://127.0.0.1:41237/hook/')
          expect(h.url).toContain('&k=HookTok_0123456789')
        }
      }
    }

    const localPath = await act.buildSettings('t-local')
    const localJson = (await import('node:fs')).readFileSync(localPath, 'utf8')
    expect(localJson).not.toContain('&k=')
  })
})
