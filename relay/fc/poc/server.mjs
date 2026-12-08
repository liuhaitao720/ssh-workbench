/**
 * cwb-relay PoC（F0 阶段）：阿里云 FC 3.0 Web 函数最小无状态中转。
 *
 * - 监听 0.0.0.0:(FC_SERVER_PORT || PORT || 9000)
 * - GET /_cwb/healthz : HMAC 鉴权探活，返回 proto / instanceId / clientIpHint
 * - GET /_cwb/agent   : HMAC 鉴权 WSS 接入，按 agentId 区分同机换连(4001)/双机冲突(4002)
 * - OPTIONS /api/*    : 本地 CORS 预检（不转发）
 * - GET/POST /api/*   : 路由白名单转发给在线 VM，统一注入精确 Origin CORS 头
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { WebSocketServer, WebSocket } from 'ws'

const PORT = Number(process.env.FC_SERVER_PORT || process.env.PORT || 9000)
const SECRET = (process.env.CWB_RELAY_SECRET || '').trim()
const ALLOWED_ORIGINS = new Set(
  (process.env.CWB_PAGE_ORIGIN || 'https://liuhaitao720.github.io')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
)

const PROTO_VERSION = 1
const RELAY_VERSION = '0.1.0-poc'
const INSTANCE_ID = randomBytes(6).toString('hex')
const STARTED_AT = Date.now()
const BODY_MAX_BYTES = 64 * 1024
const URL_MAX_LEN = 2048
const REQ_TIMEOUT_MS = 10_000
const NONCE_TTL_MS = 10 * 60 * 1000
const NONCE_MAX = 2048
const TS_SKEW_SEC = 300
const RATE_WINDOW_MS = 60_000
const RATE_LIMIT_PER_MIN = 120

const API_ROUTES = new Map([
  ['/api/state', 'GET'],
  ['/api/answer', 'POST'],
  ['/api/cancel', 'POST'],
  ['/api/stop', 'POST']
])

/** @type {Map<string, number>} */
const seenNonces = new Map()
/** @type {Map<string, { count: number; resetAt: number }>} */
const rateBuckets = new Map()

/** @type {{ ws: WebSocket; agentId: string; ready: boolean } | null} */
let activeAgent = null
/** @type {Map<string, { timer: NodeJS.Timeout; resolve: (r: any) => void }>} */
const inflight = new Map()

function pruneNonces(now) {
  for (const [k, exp] of seenNonces) {
    if (exp <= now) seenNonces.delete(k)
  }
  while (seenNonces.size > NONCE_MAX) {
    const oldest = seenNonces.keys().next().value
    if (oldest === undefined) break
    seenNonces.delete(oldest)
  }
}

function verifyAgentAuth(req) {
  if (SECRET.length < 16) return { ok: false, status: 503, error: 'secret-not-configured' }
  const tsRaw = String(req.headers['x-cwb-ts'] || '')
  const nonce = String(req.headers['x-cwb-nonce'] || '')
  const agentId = String(req.headers['x-cwb-agent-id'] || '')
  const sigHex = String(req.headers['x-cwb-sig'] || '')
  if (!tsRaw || nonce.length < 16 || !agentId || !sigHex) {
    return { ok: false, status: 401, error: 'missing-auth-headers' }
  }
  const ts = Number(tsRaw)
  const nowSec = Math.floor(Date.now() / 1000)
  if (!Number.isInteger(ts) || Math.abs(nowSec - ts) > TS_SKEW_SEC) {
    return { ok: false, status: 401, error: 'timestamp-skew' }
  }
  const nowMs = Date.now()
  pruneNonces(nowMs)
  if (seenNonces.has(nonce)) {
    return { ok: false, status: 401, error: 'nonce-replayed' }
  }
  const expected = createHmac('sha256', SECRET)
    .update(`agent\n${tsRaw}\n${nonce}\n${agentId}`)
    .digest()
  let got
  try {
    got = Buffer.from(sigHex, 'hex')
  } catch {
    return { ok: false, status: 401, error: 'bad-signature' }
  }
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
    return { ok: false, status: 401, error: 'bad-signature' }
  }
  seenNonces.set(nonce, nowMs + NONCE_TTL_MS)
  return { ok: true, agentId }
}

function extractClientIp(req) {
  const xff = req.headers['x-forwarded-for']
  if (typeof xff === 'string' && xff.trim() !== '') {
    return xff.split(',')[0].trim()
  }
  const xri = req.headers['x-real-ip']
  if (typeof xri === 'string' && xri.trim() !== '') return xri.trim()
  return req.socket.remoteAddress || 'unknown'
}

function checkRateLimit(ip) {
  const now = Date.now()
  let b = rateBuckets.get(ip)
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + RATE_WINDOW_MS }
    rateBuckets.set(ip, b)
  }
  b.count += 1
  if (rateBuckets.size > 4096) {
    for (const [k, v] of rateBuckets) {
      if (v.resetAt <= now) rateBuckets.delete(k)
    }
  }
  return b.count <= RATE_LIMIT_PER_MIN
}

function corsHeadersFor(req) {
  const origin = req.headers.origin
  if (typeof origin === 'string' && ALLOWED_ORIGINS.has(origin)) {
    return {
      'access-control-allow-origin': origin,
      vary: 'Origin',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '600'
    }
  }
  return { vary: 'Origin' }
}

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.headersSent) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders
  })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > BODY_MAX_BYTES) {
        reject(new Error('payload-too-large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function rejectAllInflight(reason) {
  for (const [id, entry] of inflight) {
    clearTimeout(entry.timer)
    inflight.delete(id)
    entry.resolve({ status: 503, headers: {}, body: JSON.stringify({ ok: false, error: reason }) })
  }
}

const wss = new WebSocketServer({ noServer: true, maxPayload: BODY_MAX_BYTES * 2 })

wss.on('connection', (ws, _req, agentId) => {
  if (activeAgent && activeAgent.ws !== ws) {
    const prev = activeAgent
    const sameAgent = prev.agentId === agentId
    rejectAllInflight('agent-replaced')
    try {
      prev.ws.close(sameAgent ? 4001 : 4002, sameAgent ? 'replaced' : 'replaced-by-other-agent')
    } catch {
      /* ignore */
    }
  }

  const slot = { ws, agentId, ready: false }
  activeAgent = slot

  ws.send(JSON.stringify({ t: 'hello', proto: PROTO_VERSION, relayVersion: RELAY_VERSION, instanceId: INSTANCE_ID }))

  ws.on('message', (raw) => {
    let msg
    try {
      msg = JSON.parse(raw.toString('utf8'))
    } catch {
      return
    }
    if (!msg || typeof msg.t !== 'string') return
    if (msg.t === 'hello.ack') {
      if (msg.proto === PROTO_VERSION) slot.ready = true
      return
    }
    if (msg.t === 'ping') {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ t: 'pong', ts: typeof msg.ts === 'number' ? msg.ts : Date.now() }))
      }
      return
    }
    if (msg.t === 'res' && typeof msg.id === 'string') {
      const entry = inflight.get(msg.id)
      if (!entry) return
      clearTimeout(entry.timer)
      inflight.delete(msg.id)
      entry.resolve(msg)
    }
  })

  ws.on('close', () => {
    if (activeAgent === slot) {
      activeAgent = null
      rejectAllInflight('agent-offline')
    }
  })
})

const server = createServer(async (req, res) => {
  const rawUrl = req.url || '/'
  if (rawUrl.length > URL_MAX_LEN) {
    return sendJson(res, 414, { ok: false, error: 'uri-too-long' }, corsHeadersFor(req))
  }
  const url = new URL(rawUrl, 'http://127.0.0.1')
  const path = url.pathname

  if (req.method === 'GET' && path === '/_cwb/healthz') {
    const auth = verifyAgentAuth(req)
    if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.error })
    return sendJson(res, 200, {
      ok: true,
      proto: PROTO_VERSION,
      relayVersion: RELAY_VERSION,
      instanceId: INSTANCE_ID,
      uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
      agentOnline: Boolean(activeAgent && activeAgent.ready && activeAgent.ws.readyState === WebSocket.OPEN),
      clientIpHint: extractClientIp(req),
      hasXff: Boolean(req.headers['x-forwarded-for'])
    })
  }

  if (path.startsWith('/api/')) {
    const cors = corsHeadersFor(req)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      res.end()
      return
    }
    const allowedMethod = API_ROUTES.get(path)
    if (!allowedMethod || req.method !== allowedMethod) {
      return sendJson(res, 404, { ok: false, error: 'not-found' }, cors)
    }
    const ip = extractClientIp(req)
    if (!checkRateLimit(ip)) {
      return sendJson(res, 429, { ok: false, error: 'rate-limited' }, cors)
    }
    const agent = activeAgent
    if (!agent || !agent.ready || agent.ws.readyState !== WebSocket.OPEN) {
      return sendJson(res, 503, { ok: false, error: 'agent-offline', instanceId: INSTANCE_ID }, cors)
    }

    let body = ''
    if (req.method === 'POST') {
      try {
        body = await readBody(req)
      } catch {
        return sendJson(res, 413, { ok: false, error: 'payload-too-large' }, cors)
      }
    }

    const reqId = randomBytes(12).toString('base64url')
    const fwdHeaders = {}
    if (typeof req.headers['content-type'] === 'string') fwdHeaders['content-type'] = req.headers['content-type']
    if (typeof req.headers['accept'] === 'string') fwdHeaders['accept'] = req.headers['accept']

    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        inflight.delete(reqId)
        resolve({ status: 504, headers: {}, body: JSON.stringify({ ok: false, error: 'agent-timeout' }) })
      }, REQ_TIMEOUT_MS)
      inflight.set(reqId, { timer, resolve })
      try {
        agent.ws.send(
          JSON.stringify({
            t: 'req',
            id: reqId,
            method: req.method,
            path,
            query: url.search,
            headers: fwdHeaders,
            body
          })
        )
      } catch {
        clearTimeout(timer)
        inflight.delete(reqId)
        resolve({ status: 503, headers: {}, body: JSON.stringify({ ok: false, error: 'agent-send-failed' }) })
      }
    })

    const status = typeof result.status === 'number' ? result.status : 502
    const ct =
      result.headers && typeof result.headers['content-type'] === 'string'
        ? result.headers['content-type']
        : 'application/json; charset=utf-8'
    res.writeHead(status, {
      'content-type': ct,
      'cache-control': 'no-store',
      'x-cwb-instance': INSTANCE_ID,
      ...cors
    })
    res.end(typeof result.body === 'string' ? result.body : '')
    return
  }

  sendJson(res, 404, { ok: false, error: 'not-found' })
})

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (url.pathname !== '/_cwb/agent') {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return
  }
  const auth = verifyAgentAuth(req)
  if (!auth.ok) {
    socket.write(`HTTP/1.1 ${auth.status} Unauthorized\r\nConnection: close\r\n\r\n`)
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, auth.agentId)
  })
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[cwb-relay-poc] listening on 0.0.0.0:${PORT} (instance=${INSTANCE_ID})`)
})
