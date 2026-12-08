/**
 * F0 PoC 模拟 VM 端（不接入 cwb-server）：
 * 1) --gen-secret              生成 32 字节随机密钥
 * 2) --connect <url> --secret <sec> [--push] [--page-base <url>]
 *    - 调 GET /_cwb/healthz 校验 HMAC 与 IP 头
 *    - 建 WSS /_cwb/agent，测冷启动与心跳（每 20s ping/pong）
 *    - 在内存模拟一条待答复权限请求，打印手机验证链接（可选 --push 推送到本机配置群机器人）
 */
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocket } from 'ws'

const args = process.argv.slice(2)
function flag(name) {
  const i = args.indexOf(name)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined
}
const hasFlag = (name) => args.includes(name)

if (hasFlag('--gen-secret')) {
  console.log(randomBytes(32).toString('base64url'))
  process.exit(0)
}

const rawConnect = flag('--connect') || process.env.CWB_RELAY_URL || ''
let relayBase = ''
let secret = flag('--secret') || process.env.CWB_RELAY_SECRET || ''
if (rawConnect.startsWith('cwbrelay://')) {
  const u = new URL('https://' + rawConnect.slice('cwbrelay://'.length))
  relayBase = `${u.protocol}//${u.host}`
  if (!secret && u.hash.length > 1) secret = u.hash.slice(1)
} else if (rawConnect) {
  relayBase = rawConnect.replace(/\/+$/, '')
}

if (!relayBase || !secret) {
  console.error('用法: node relay/fc/poc/sim-agent.mjs --connect https://<fc-host> --secret <secret> [--push]')
  console.error('  或: node relay/fc/poc/sim-agent.mjs --gen-secret')
  process.exit(1)
}

const relayUrlObj = new URL(relayBase)
const pageBase = (flag('--page-base') || 'https://liuhaitao720.github.io/cwb-answer/').replace(/#.*$/, '')
const agentId = flag('--agent-id') || 'poc-sim-vm-1'
const token = randomBytes(32).toString('base64url')
const pendingId = 'poc-pending-1'
let settled = false
let decisionInfo = null

function authHeaders() {
  const ts = String(Math.floor(Date.now() / 1000))
  const nonce = randomBytes(16).toString('hex')
  const sig = createHmac('sha256', secret).update(`agent\n${ts}\n${nonce}\n${agentId}`).digest('hex')
  return {
    'x-cwb-ts': ts,
    'x-cwb-nonce': nonce,
    'x-cwb-agent-id': agentId,
    'x-cwb-sig': sig
  }
}

async function probeHealthz() {
  const t0 = Date.now()
  const resp = await fetch(`${relayBase}/_cwb/healthz`, { headers: authHeaders() })
  const rtt = Date.now() - t0
  const data = await resp.json()
  console.log(`[healthz] status=${resp.status} rtt=${rtt}ms`, JSON.stringify(data))
  if (!resp.ok) process.exit(2)
}

function handleRelayReq(msg) {
  const okTok = (() => {
    try {
      const url = new URL(msg.path + (msg.query || ''), 'http://127.0.0.1')
      if (msg.method === 'GET' && msg.path === '/api/state') {
        return url.searchParams.get('token') === token
      }
      if (msg.method === 'POST') {
        const body = JSON.parse(msg.body || '{}')
        return body.token === token
      }
    } catch {
      return false
    }
    return false
  })()

  if (!okTok) {
    return { status: 410, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ ok: false, error: 'invalid-token' }) }
  }
  if (msg.method === 'GET' && msg.path === '/api/state') {
    const payload = settled
      ? { ok: true, ended: true, now: Date.now(), pendings: [], tasks: [] }
      : {
          ok: true,
          ended: false,
          now: Date.now(),
          minShell: 1,
          pendings: [
            {
              pendingId,
              taskId: 'poc-task-0001',
              event: 'PermissionRequest',
              kind: 'permission',
              taskName: 'PoC 模拟任务',
              projectName: 'ssh-workbench',
              questions: [{ question: '这是一个来自模拟 VM 的 PoC 权限确认，请点「允许」或「拒绝」测试回传。', options: [] }]
            }
          ],
          tasks: [{ taskId: 'poc-task-0001', taskName: 'PoC 模拟任务', projectName: 'ssh-workbench' }]
        }
    return { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(payload) }
  }
  if (msg.method === 'POST' && (msg.path === '/api/answer' || msg.path === '/api/cancel' || msg.path === '/api/stop')) {
    settled = true
    decisionInfo = { path: msg.path, at: new Date().toISOString(), body: JSON.parse(msg.body || '{}') }
    console.log('[phone->vm]', JSON.stringify(decisionInfo))
    return { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ ok: true }) }
  }
  return { status: 404, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ ok: false, error: 'not-found' }) }
}

async function maybePush(testUrl) {
  if (!hasFlag('--push')) return
  const candidates = [
    process.env.APPDATA ? join(process.env.APPDATA, 'SSH Workbench', 'notify.json') : '',
    process.env.HOME ? join(process.env.HOME, '.cwb', 'notify.json') : ''
  ].filter(Boolean)
  const file = candidates.find((p) => existsSync(p))
  if (!file) {
    console.warn('[push] 未找到 notify.json，跳过推送')
    return
  }
  const cfg = JSON.parse(readFileSync(file, 'utf8'))
  if (!cfg.url) {
    console.warn('[push] notify.json 未配置 url，跳过推送')
    return
  }
  const channel = cfg.channel || 'wecom'
  const text = `【SSH Workbench】F0 PoC 手机应答联通测试\n> 手机答复：${testUrl}\n> 请在企业微信内点开并测试「下拉刷新」与点击「允许」`
  const payload =
    channel === 'dingtalk'
      ? { msgtype: 'markdown', markdown: { title: 'SSH Workbench PoC', content: text } }
      : channel === 'wecom'
        ? { msgtype: 'markdown', markdown: { content: text } }
        : { text }
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload)
  })
  console.log(`[push] status=${res.status}`, await res.text())
}

await probeHealthz()

const wsProto = relayUrlObj.protocol === 'https:' ? 'wss:' : 'ws:'
const wsUrl = `${wsProto}//${relayUrlObj.host}/_cwb/agent`
const tWs0 = Date.now()
const ws = new WebSocket(wsUrl, { headers: authHeaders() })
let pingTimer = null

ws.on('open', () => {
  console.log(`[ws] open in ${Date.now() - tWs0}ms`)
})

ws.on('message', async (raw) => {
  const msg = JSON.parse(raw.toString('utf8'))
  if (msg.t === 'hello') {
    console.log(`[ws] hello received in ${Date.now() - tWs0}ms:`, JSON.stringify(msg))
    ws.send(JSON.stringify({ t: 'hello.ack', proto: 1, serverVersion: '0.2.2-poc' }))
    const testUrl = `${pageBase}#r=${relayUrlObj.host}&t=${token}`
    console.log('\n=== 手机 PoC 测试链接 ===')
    console.log(testUrl)
    console.log('=========================\n')
    await maybePush(testUrl)
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ t: 'ping', ts: Date.now() }))
      }
    }, 20_000)
    return
  }
  if (msg.t === 'pong') {
    console.log(`[ws] pong rtt=${Date.now() - msg.ts}ms`)
    return
  }
  if (msg.t === 'req') {
    const out = handleRelayReq(msg)
    console.log(`[req] ${msg.method} ${msg.path} -> ${out.status}`)
    ws.send(JSON.stringify({ t: 'res', id: msg.id, ...out }))
  }
})

ws.on('close', (code, reason) => {
  if (pingTimer) clearInterval(pingTimer)
  console.log(`[ws] closed code=${code} reason=${reason.toString()}`)
})

ws.on('error', (err) => {
  console.error('[ws] error:', err.message)
})
