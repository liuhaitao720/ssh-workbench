/**
 * S7 cwb-server 交付与升级（design-ssh-remote §4-S7 / 6.7=a 首连推送 / O6 ABI 兜底）。
 *
 * 职责（main 侧；确认弹窗 UI=S6，消费 installRemoteServer promise 形态）：
 * - probeServerVersion：经 SSH exec 的回环 HTTP 探测（bash /dev/tcp——零外部依赖、
 *   不依赖 AllowTcpForwarding、不泄漏 forwardOut 监听），供 S2 自检 server 项（S4 接线）
 *   与 ensureServer 复用；
 * - ensureServer：
 *     check 模式（默认）＝只读：版本一致=ok / 旧版=needUpgrade（不自动升级，UI 决策）
 *     / 探活不通且远端目录不存在=needInstall（[cwb:need-server-install] token 约定）
 *     / 探活不通但目录在=notRunning + 启动失败诊断（node 路径/日志尾部）；
 *     install 模式（ServerInstall 通道，用户确认后）＝推送安装/升级全流程：
 *     SFTP 上传 tgz → sha256 校验 → 解压 → nohup 启动（nvm PATH 墙：注入 bash -ic
 *     解析出的 node 绝对路径）→ 轮询探活 → current 指针 + 旧版本清理（保留 2）。
 *
 * 远端布局（home 默认 ~/.cwb-server；opts.serverHome 覆写——测试/多实例）：
 *   versions/<v>/{package.json,dist/main.cjs,node_modules}   版本目录
 *   current        指针文件（内容=版本串）
 *   server.pid     启动命令写入的 PID（优雅停机/诊断用）
 *   server.log     nohup stdout/stderr 追加（server 侧仅元数据日志，8.1=A）
 *
 * 安全口径（enterprise-secure-dev）：
 * - 远端命令的全部路径/参数逐个 POSIX 单引号包裹；远端 HTTP 响应的 version 字段
 *   白名单校验后才可进入命令行（防注入）；进度/诊断文本脱敏截断，不含凭据。
 * - tgz 上传后远端 sha256sum 与 manifest 比对（防传输损坏/篡改）再解压执行。
 * - O6：tgz 绑定构建机 node ABI；启动失败诊断含日志尾部——命中 NODE_MODULE_VERSION
 *   时给出 VM 内 node-gyp rebuild 指引。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SftpSession, SshExecResult } from './ssh/connection-manager'

/** S4 connect 流 needInstall 判定用的错误消息 token（契约 v2.2 约定，S4 接线消费） */
export const NEED_SERVER_INSTALL_TOKEN = '[cwb:need-server-install]'

/** 与客户端约定的 cwb-server 固定口（server/src/cwb-server.ts DEFAULT_PORT 同源） */
export const DEFAULT_SERVER_PORT = 17_717

/** 远端 home 下的固定子目录/文件名 */
const REMOTE_DIR = '.cwb-server'

/** npm ci 产物清单（tools/build-server.mjs 同源常量） */
export interface ServerPackageManifest {
  version: string
  file: string
  sha256: string
  sizeBytes: number
  fileCount: number
  nodeVersion?: string
  nodeAbi?: string
  builtAt?: string
}

export interface LocalServerPackage {
  manifest: ServerPackageManifest
  /** tgz 绝对路径（manifest.file 与其同目录） */
  tgzPath: string
}

/** ensureServer 所需的连接能力（ConnectionManager 结构子集——便于 S4/测试注入） */
export interface ServerInstallTransport {
  exec(connectionId: string, command: string, opts?: { cwd?: string }): Promise<SshExecResult>
  sftp(connectionId: string): Promise<SftpSession>
}

export type ServerInstallStage = 'probe' | 'upload' | 'extract' | 'start' | 'health' | 'done' | 'info' | 'error'

export interface ServerInstallProgressEvent {
  stage: ServerInstallStage
  /** 脱敏文本（路径/版本/字节数级元数据；绝不含凭据/终端内容） */
  message: string
}

export type EnsureServerResult =
  | { ok: true; action: 'none' | 'installed' | 'upgraded' | 'started'; version: string }
  | {
      ok: false
      action: 'none'
      reason:
        | 'needInstall' // check：探活不通且远端无安装目录 → UI 弹安装确认
        | 'needUpgrade' // check：旧版运行中 → UI 决策（不自动升级）
        | 'notRunning' // check：目录在但探活不通 → 诊断信息（启动失败）
        | 'noLocalPackage' // 本机缺交付包 → 先 npm run build:server
        | 'uploadFailed'
        | 'startFailed'
        | 'healthFailed'
      message: string
      /** notRunning/healthFailed 附：node 路径/pid/日志尾部（脱敏） */
      diagnostics?: string
      currentVersion?: string
      expectedVersion?: string
    }

export interface EnsureServerOptions {
  /**
   * check=只读探测（默认）；install=推送/升级全流程（ServerInstall 通道显式触发）；
   * start=v2.2.3 自动拉起：current 指针指向的**已装版本**直接 nohup 启动+探活
   * （零上传零解压——VM 重启后 server 不随开机自起，连接时自动复活，替代弹窗
   * 全量重装；未安装/启动失败 → needInstall/startFailed，调用方回落 UI 弹窗）。
   */
  mode?: 'check' | 'install' | 'start'
  onProgress?: (ev: ServerInstallProgressEvent) => void
  /** 远端安装根目录覆写（默认 <远端HOME>/.cwb-server；测试/多实例）。
   *  同时经 CWB_SERVER_HOME 传给 server 进程（config.json 同目录，不污染真实 HOME）。 */
  serverHome?: string
  port?: number
  /** 健康轮询：次数（默认 12）与间隔 ms（默认 10_000——慢 VM 冷启动余量；测试可注入短周期） */
  healthAttempts?: number
  healthIntervalMs?: number
  /** 测试注入：跳过本机包解析 */
  localPackage?: LocalServerPackage
}

// ── 本机交付包解析 ────────────────────────────────────────────────────

/**
 * 解析本机 cwb-server 交付包（manifest+tgz）。顺序：
 * 1. env CWB_SERVER_TGZ（显式指定 tgz——独占：manifest 取同目录，找不到即报错，
 *    不再回退其他候选——测试/注入的确定性语义）；
 * 2. 打包资源 process.resourcesPath/server/（electron-builder extraResources；
 *    纯 node 环境 process.resourcesPath 未定义 → 跳过）；
 * 3. 开发仓 release/server-dist/（tools/build-server.mjs 默认输出，从本模块位置上溯）。
 */
export function resolveLocalServerPackage(): LocalServerPackage {
  const envTgz = process.env['CWB_SERVER_TGZ']
  if (envTgz !== undefined && envTgz !== '') {
    try {
      return readManifestDir(dirname(envTgz), envTgz)
    } catch (err) {
      throw new Error(
        `CWB_SERVER_TGZ（${envTgz}）解析失败: ${err instanceof Error ? err.message : String(err)}` +
          `——先运行 npm run build:server${NEED_SERVER_INSTALL_TOKEN}`
      )
    }
  }
  const candidates: string[] = []
  const resources = (process as { resourcesPath?: string }).resourcesPath
  if (typeof resources === 'string' && resources !== '') candidates.push(join(resources, 'server'))
  candidates.push(join(repoRoot(), 'release', 'server-dist'))

  for (const dir of candidates) {
    try {
      return readManifestDir(dir)
    } catch (err) {
      if (dir === candidates[candidates.length - 1]) {
        throw new Error(
          'cwb-server 交付包缺失（manifest.json/server-*.tgz）——先运行 npm run build:server' +
            `${NEED_SERVER_INSTALL_TOKEN}`
        )
      }
      void err
    }
  }
  throw new Error('unreachable')
}

function readManifestDir(dir: string, explicitTgz?: string): LocalServerPackage {
  const manifestPath = join(dir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ServerPackageManifest
  if (typeof manifest.version !== 'string' || typeof manifest.file !== 'string') {
    throw new Error(`manifest.json 形状非法: ${manifestPath}`)
  }
  const tgzPath = explicitTgz ?? join(dir, manifest.file)
  if (!existsSync(tgzPath)) throw new Error(`tgz 不存在: ${tgzPath}`)
  return { manifest, tgzPath }
}

/** 本模块所在目录 → 上溯找仓库根（package.json name=ssh-workbench；S9 更名前为 claude-workbench） */
function repoRoot(): string {
  let dir = moduleDir()
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string }
        if (pkg.name === 'ssh-workbench') return dir
      } catch {
        /* continue */
      }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return moduleDir()
}

function moduleDir(): string {
  // vitest（源码 TS，ESM）与 electron-vite 产物（out/main，CJS）双形态兼容：
  // CJS 优先 __dirname（rollup CJS 输出下 import.meta.url 经 shim 亦可用，双保险）
  if (typeof __dirname === 'string' && __dirname !== '') return __dirname
  try {
    return dirname(fileURLToPath(import.meta.url))
  } catch {
    return process.cwd()
  }
}

// ── 版本探测（S2 自检 server 项复用：S4 接线 self-check.ts 时消费）────────

export type ProbeOutcome =
  | { ok: true; version: string; uid?: number; pid?: number; instanceId?: string }
  | { ok: false; detail: string; status?: number }

export interface ProbeOptions {
  port?: number
  /**
   * 远端 runtime.json 路径：探活脚本在远端内部读 0600 文件取 token 并走
   * Authorization: Bearer 头发送，token 绝不出现在命令行 argv 中（防 /proc 泄露）。
   */
  runtimeFile?: string
  /** 单次探测客户端超时（默认 8s——远端挂起防御） */
  timeoutMs?: number
}

/** 远端 runtime.json 形状（v0.3.0 同机多用户隔离） */
export interface RemoteRuntimeInfo {
  port: number
  token: string
  uid: number
  pid: number
  version: string
  instanceId?: string
  startedAt?: string
}

/** 客户端连接端点（由 runtime.json 解析；绝不回退固定口 17717） */
export interface ServerEndpoint {
  port: number
  token: string
  version: string
  uid: number
  pid: number
  runtimeFile: string
}

/** 合法 base64url token 白名单（无引号/空格/换行，可安全用于 HTTP 头） */
export function isSafeToken(t: string): boolean {
  return /^[A-Za-z0-9_-]{16,256}$/.test(t)
}

/** 解析并严格校验 runtime.json（非法/畸形返回 undefined） */
export function parseRuntimeJson(raw: string): RemoteRuntimeInfo | undefined {
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof obj !== 'object' || obj === null) return undefined
  const r = obj as Record<string, unknown>
  const port = r['port']
  const token = r['token']
  const uid = r['uid']
  const pid = r['pid']
  const version = r['version']
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) return undefined
  if (typeof token !== 'string' || !isSafeToken(token)) return undefined
  if (typeof uid !== 'number' || !Number.isInteger(uid) || uid < 0) return undefined
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1) return undefined
  if (typeof version !== 'string' || !isSafeVersion(version)) return undefined
  return {
    port,
    token,
    uid,
    pid,
    version,
    ...(typeof r['instanceId'] === 'string' ? { instanceId: r['instanceId'] } : {}),
    ...(typeof r['startedAt'] === 'string' ? { startedAt: r['startedAt'] } : {})
  }
}

/** 读取远端 runtime.json（缺失或非法返回 undefined） */
export async function readRuntime(
  transport: ServerInstallTransport,
  connectionId: string,
  serverHome?: string
): Promise<{ runtime: RemoteRuntimeInfo; runtimeFile: string } | undefined> {
  let home: string
  try {
    home = await resolveRemoteHome(transport, connectionId, serverHome)
  } catch {
    return undefined
  }
  const runtimeFile = rp(home, 'runtime.json')
  const raw = await readRemoteFile(transport, connectionId, runtimeFile)
  if (raw === undefined) return undefined
  const runtime = parseRuntimeJson(raw)
  if (runtime === undefined) return undefined
  return { runtime, runtimeFile }
}

/** 解析当前 SSH 用户的服务端端点（供 remote-pty / ipc / self-check 复用；无 runtime.json 返回 undefined） */
export async function resolveServerEndpoint(
  transport: ServerInstallTransport,
  connectionId: string,
  serverHome?: string
): Promise<ServerEndpoint | undefined> {
  const found = await readRuntime(transport, connectionId, serverHome)
  if (found === undefined) return undefined
  return {
    port: found.runtime.port,
    token: found.runtime.token,
    version: found.runtime.version,
    uid: found.runtime.uid,
    pid: found.runtime.pid,
    runtimeFile: found.runtimeFile
  }
}

/**
 * 探活当前 SSH 用户拥有的 cwb-server 实例（self-check 与安装器复用）：
 * 读 runtime.json → 远端脚本内读 token 走 Bearer 探活 → 校验 uid === id -u。
 * 绝不认领匿名 17717 或其他用户的实例。
 */
export async function probeOwnedServer(
  transport: ServerInstallTransport,
  connectionId: string,
  opts: { serverHome?: string; timeoutMs?: number } = {}
): Promise<ProbeOutcome> {
  const found = await readRuntime(transport, connectionId, opts.serverHome)
  if (found === undefined) {
    return { ok: false, detail: 'runtime.json missing or invalid' }
  }
  const probe = await probeServer(transport, connectionId, {
    port: found.runtime.port,
    runtimeFile: found.runtimeFile,
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {})
  })
  if (!probe.ok) return probe
  const currentUid = await resolveRemoteUid(transport, connectionId)
  if (currentUid !== undefined) {
    if (found.runtime.uid !== currentUid || (probe.uid !== undefined && probe.uid !== currentUid)) {
      return {
        ok: false,
        detail: `instance uid mismatch (expected ${currentUid}, got ${probe.uid ?? found.runtime.uid})`
      }
    }
  }
  return probe
}

/**
 * 回环 HTTP 探测远端 cwb-server：GET http://127.0.0.1:<port>/ → {ok,version,uid?,pid?,instanceId?}。
 * 实现=bash /dev/tcp（零外部依赖、不依赖 AllowTcpForwarding）。
 * 指定 runtimeFile 时，远端脚本在内部读 0600 runtime.json 取 token 并经 Authorization: Bearer
 * 发送，token 绝不进入命令行 argv（防 /proc/<pid>/cmdline 泄露）。
 */
export async function probeServer(
  transport: ServerInstallTransport,
  connectionId: string,
  opts: ProbeOptions = {}
): Promise<ProbeOutcome> {
  const port = opts.port ?? DEFAULT_SERVER_PORT
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return { ok: false, detail: `invalid probe port: ${String(port)}` }
  }
  const timeoutMs = opts.timeoutMs ?? 8_000
  const script =
    opts.runtimeFile !== undefined
      ? `tok=$(sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\\([A-Za-z0-9_-]*\\)".*/\\1/p' ${posixQuote(opts.runtimeFile)} 2>/dev/null | head -n 1); ` +
        `[ -n "$tok" ] || exit 21; ` +
        `exec 3<>/dev/tcp/127.0.0.1/${port} && ` +
        `printf 'GET / HTTP/1.0\\r\\nHost: cwb\\r\\nAuthorization: Bearer %s\\r\\nConnection: close\\r\\n\\r\\n' "$tok" >&3 && cat <&3`
      : `exec 3<>/dev/tcp/127.0.0.1/${port} && ` +
        `printf 'GET / HTTP/1.0\\r\\nHost: cwb\\r\\nConnection: close\\r\\n\\r\\n' >&3 && cat <&3`
  const command = `bash -c ${posixQuote(script)}`
  let r: SshExecResult
  try {
    r = await withTimeout(transport.exec(connectionId, command), timeoutMs, `probe timeout (${timeoutMs}ms)`)
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) }
  }
  if (r.code === 21) return { ok: false, detail: 'runtime token unavailable' }
  if (r.code !== 0) return { ok: false, detail: `connect refused (exit ${r.code})` }
  const statusMatch = /^HTTP\/\d+\.\d+\s+(\d{3})/.exec(r.stdout)
  const httpStatus = statusMatch?.[1] !== undefined ? Number(statusMatch[1]) : undefined
  if (httpStatus === 401) {
    return { ok: false, status: 401, detail: 'unauthorized (HTTP 401)' }
  }
  const parsed = parseHealthPayload(r.stdout)
  if (parsed === null) {
    return {
      ok: false,
      ...(httpStatus !== undefined ? { status: httpStatus } : {}),
      detail: `unexpected health response: ${truncate(r.stdout, 120)}`
    }
  }
  return { ok: true, ...parsed }
}

/** 兼容导出：等价于 probeServer（旧调用方与单测共用） */
export async function probeServerVersion(
  transport: ServerInstallTransport,
  connectionId: string,
  opts: ProbeOptions = {}
): Promise<ProbeOutcome> {
  return probeServer(transport, connectionId, opts)
}

/** HTTP 原始应答 → 健康载荷（ok===true 且 version 过白名单） */
export function parseHealthPayload(
  raw: string
): { version: string; uid?: number; pid?: number; instanceId?: string } | null {
  const body = raw.includes('\r\n\r\n') ? raw.slice(raw.indexOf('\r\n\r\n') + 4) : raw
  try {
    const parsed = JSON.parse(body.trim()) as {
      ok?: unknown
      version?: unknown
      uid?: unknown
      pid?: unknown
      instanceId?: unknown
    }
    if (parsed.ok === false) return null
    const v = parsed.version
    if (typeof v !== 'string' || !isSafeVersion(v)) return null
    return {
      version: v,
      ...(typeof parsed.uid === 'number' && Number.isInteger(parsed.uid) ? { uid: parsed.uid } : {}),
      ...(typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) ? { pid: parsed.pid } : {}),
      ...(typeof parsed.instanceId === 'string' ? { instanceId: parsed.instanceId } : {})
    }
  } catch {
    return null
  }
}

/** HTTP 原始应答 → version（body 为 {"ok":true,"server":"cwb-server","version":...}） */
export function parseHealthResponse(raw: string): string | null {
  return parseHealthPayload(raw)?.version ?? null
}

/** version 白名单（进入远端命令行/路径前必须过此校验——防注入） */
export function isSafeVersion(v: string): boolean {
  return /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.+-]+)?$/.test(v) && v.length <= 64
}

/** semver 数值段比较（a<b 负 / 相等 0 / a>b 正；缺段=0，非数值段退化字符串比较） */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.')
  const pb = b.split('.')
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0'
    const y = pb[i] ?? '0'
    const xn = /^\d+$/.test(x) ? Number(x) : undefined
    const yn = /^\d+$/.test(y) ? Number(y) : undefined
    if (xn !== undefined && yn !== undefined) {
      if (xn !== yn) return xn - yn
    } else {
      const c = x.localeCompare(y)
      if (c !== 0) return c < 0 ? -1 : 1
    }
  }
  return 0
}

// ── ensureServer：check / install 全流程 ──────────────────────────────

/** 远端 POSIX 路径拼接（node:path.join 在 Windows 客户端产反斜杠——远端命令禁用；
 * 仅本机路径可用 join） */
function rp(...parts: string[]): string {
  return parts.join('/').replace(/\/{2,}/g, '/')
}

interface RemoteLayout {
  home: string
  versionsDir: string
  versionDir(v: string): string
  currentFile: string
  pidFile: string
  logFile: string
  runtimeFile: string
  tgzFile(v: string): string
}

export async function ensureServer(
  transport: ServerInstallTransport,
  connectionId: string,
  opts: EnsureServerOptions = {}
): Promise<EnsureServerResult> {
  const mode = opts.mode ?? 'check'
  // v0.3.0 同机多用户隔离：默认 --port 0 动态分配端口，不再默认占用固定 17717
  const listenPort = opts.port ?? 0
  const progress = opts.onProgress ?? (() => {})
  const home = await resolveRemoteHome(transport, connectionId, opts.serverHome)
  const L: RemoteLayout = {
    home,
    versionsDir: rp(home, 'versions'),
    versionDir: (v) => rp(home, 'versions', v),
    currentFile: rp(home, 'current'),
    pidFile: rp(home, 'server.pid'),
    logFile: rp(home, 'server.log'),
    runtimeFile: rp(home, 'runtime.json'),
    tgzFile: (v) => rp(home, 'versions', v, `server-${v}.tgz`)
  }

  // v2.2.3：start 模式拉起远端已装版本，不需要本机交付包——懒解析（缺包不阻断复活）
  let local: LocalServerPackage | undefined
  let expected: string | undefined
  if (mode !== 'start') {
    try {
      local = opts.localPackage ?? resolveLocalServerPackage()
    } catch (err) {
      return fail('noLocalPackage', err instanceof Error ? err.message : String(err))
    }
    expected = local.manifest.version
    if (!isSafeVersion(expected)) return fail('noLocalPackage', `manifest 版本非法: ${expected}`)
  }

  const currentUid = await resolveRemoteUid(transport, connectionId)
  const rtRaw = await readRemoteFile(transport, connectionId, L.runtimeFile)
  const initialRt = rtRaw !== undefined ? parseRuntimeJson(rtRaw) : undefined

  let probe: ProbeOutcome = { ok: false, detail: 'runtime.json missing' }
  let runtimeStale = false
  let legacyDiagNote: string | undefined

  if (initialRt !== undefined) {
    progress({ stage: 'probe', message: `probing cwb-server on 127.0.0.1:${initialRt.port} …` })
    const p = await probeServer(transport, connectionId, {
      port: initialRt.port,
      runtimeFile: L.runtimeFile
    })
    if (p.ok) {
      const uidMismatch =
        currentUid !== undefined &&
        (initialRt.uid !== currentUid || (p.uid !== undefined && p.uid !== currentUid))
      if (uidMismatch) {
        runtimeStale = true
        probe = {
          ok: false,
          detail: `instance uid mismatch (expected ${currentUid}, got ${p.uid ?? initialRt.uid})`
        }
      } else {
        probe = p
      }
    } else {
      runtimeStale = true
      probe = p
    }
  } else if (rtRaw !== undefined) {
    runtimeStale = true
    probe = { ok: false, detail: 'runtime.json malformed' }
  }

  const dirExists = await remoteTestDir(transport, connectionId, L.versionsDir)
  const currentPointer = dirExists ? await readRemoteFile(transport, connectionId, L.currentFile) : undefined

  // 无 runtime.json 时的旧版 17717 严格归属判定：
  // 仅当本用户 versions/ 存在、且本用户 server.pid 属主+cmdline 匹配并存活、且 17717 探活成功时，
  // 才识别为「本用户旧版运行中」（触发 needUpgrade）；他人 17717 绝不认领、绝不触发升级。
  let legacyOwnedVersion: string | undefined
  if (!probe.ok && initialRt === undefined) {
    const legacyPort = opts.port && opts.port > 0 ? opts.port : DEFAULT_SERVER_PORT
    progress({ stage: 'probe', message: `probing legacy cwb-server on 127.0.0.1:${legacyPort} …` })
    const legacyProbe = await probeServer(transport, connectionId, { port: legacyPort })
    if (legacyProbe.ok) {
      const ownedLegacyPid = dirExists
        ? await checkOwnedLegacyPid(transport, connectionId, L.pidFile, currentUid)
        : false
      if (ownedLegacyPid) {
        legacyOwnedVersion = legacyProbe.version
      } else {
        legacyDiagNote = `legacy fixed-port instance on ${legacyPort} (v${legacyProbe.version}) is not owned by current user — ignored`
        progress({ stage: 'info', message: legacyDiagNote })
      }
    }
  }

  const runningVersion = probe.ok
    ? probe.version
    : (legacyOwnedVersion ?? sanitizeVersion(currentPointer))

  /**
   * 健康轮询（等待新实例写 runtime.json → 远端脚本内读 token 探活 → 校验 uid）
   * ——install 与 start 模式共用节奏（首拍 2s，其后 intervalMs）。
   */
  const pollHealth = async (
    attempts: number,
    intervalMs: number
  ): Promise<{ ok: true; port: number; version: string } | { ok: false }> => {
    for (let i = 1; i <= attempts; i++) {
      await sleep(i === 1 ? Math.min(intervalMs, 2_000) : intervalMs)
      const raw = await readRemoteFile(transport, connectionId, L.runtimeFile)
      const rt = raw !== undefined ? parseRuntimeJson(raw) : undefined
      if (rt === undefined) {
        if (i < attempts) {
          progress({ stage: 'health', message: `health attempt ${i}/${attempts} failed (waiting for runtime.json)` })
        }
        continue
      }
      const p = await probeServer(transport, connectionId, {
        port: rt.port,
        runtimeFile: L.runtimeFile,
        timeoutMs: Math.min(8_000, intervalMs + 2_000)
      })
      if (p.ok) {
        const uidOk =
          currentUid === undefined ||
          (rt.uid === currentUid && (p.uid === undefined || p.uid === currentUid))
        if (uidOk) {
          progress({ stage: 'health', message: `healthy after ${i} attempt(s): version ${p.version} (port ${rt.port})` })
          return { ok: true, port: rt.port, version: p.version }
        }
        if (i < attempts) {
          progress({ stage: 'health', message: `health attempt ${i}/${attempts} failed (uid mismatch)` })
        }
        continue
      }
      if (i < attempts) {
        progress({ stage: 'health', message: `health attempt ${i}/${attempts} failed (${truncate(p.detail, 80)})` })
      }
    }
    return { ok: false }
  }

  // ── start 模式（v2.2.3）：已装即拉起，零上传零解压 ──
  if (mode === 'start') {
    if (probe.ok) {
      progress({ stage: 'done', message: `cwb-server ${probe.version} already running — nothing to start` })
      return { ok: true, action: 'none', version: probe.version }
    }
    const current = sanitizeVersion(currentPointer)
    const entryOk =
      current !== undefined &&
      (await remoteTestFile(transport, connectionId, rp(L.versionDir(current), 'dist', 'main.cjs')))
    if (!entryOk) {
      // 与 check 模式 needInstall 同语义：无可拉起安装 → UI 弹安装确认
      return fail(
        'needInstall',
        `远端无可拉起的 cwb-server（current 指针缺失或入口文件不存在）——需推送安装 ${NEED_SERVER_INSTALL_TOKEN}`
      )
    }
    const nodeBin = await resolveNodeBin(transport, connectionId)
    if (nodeBin === '') {
      const diagnostics = await collectDiagnostics(transport, connectionId, L, currentUid, legacyDiagNote)
      return fail('startFailed', '远端 node 不可解析（bash -ic/command -v 均失败）', diagnostics)
    }
    if (runtimeStale) {
      await transport.exec(connectionId, `rm -f ${q(L.runtimeFile)}`)
    }
    await transport.exec(connectionId, `mkdir -p ${q(home)} && chmod 700 ${q(home)}`)
    const vdir = L.versionDir(current)
    progress({ stage: 'start', message: `starting installed cwb-server ${current} on port ${listenPort}（no upload）` })
    const startCmd =
      `nohup env CWB_SERVER_HOME=${q(home)} ${q(nodeBin)} ${q(rp(vdir, 'dist', 'main.cjs'))} --port ${listenPort} ` +
      `>>${q(L.logFile)} 2>&1 < /dev/null & echo $! > ${q(L.pidFile)}`
    const start = await transport.exec(connectionId, startCmd)
    if (start.code !== 0) {
      const diagnostics = await collectDiagnostics(transport, connectionId, L, currentUid, legacyDiagNote)
      return fail('startFailed', `启动命令失败: ${truncate(start.stderr, 160)}`, diagnostics)
    }
    progress({ stage: 'health', message: 'waiting for runtime.json & health endpoint …' })
    const healthy = await pollHealth(opts.healthAttempts ?? 12, opts.healthIntervalMs ?? 10_000)
    if (!healthy.ok) {
      const diagnostics = await collectDiagnostics(transport, connectionId, L, currentUid, legacyDiagNote)
      return fail('healthFailed', `探活 ${opts.healthAttempts ?? 12} 次失败——server 未就绪（见诊断）`, diagnostics)
    }
    progress({ stage: 'done', message: `cwb-server ${current} started at ${home} (port ${healthy.port})` })
    return { ok: true, action: 'started', version: current }
  }

  // 此后 mode ∈ {check, install}：交付包必已解析（start 分支全量 return）
  if (local === undefined || expected === undefined) {
    return fail('noLocalPackage', 'unreachable：check/install 模式缺交付包')
  }

  if (probe.ok && probe.version === expected) {
    progress({ stage: 'done', message: `cwb-server ${expected} already healthy — nothing to do` })
    return { ok: true, action: 'none', version: expected }
  }

  if (mode === 'check') {
    if (probe.ok) {
      const rel = compareVersions(probe.version, expected)
      return {
        ok: false,
        action: 'none',
        reason: 'needUpgrade',
        message:
          `远端 cwb-server ${probe.version} ${rel < 0 ? '旧于' : '新于'} 本机交付 ${expected}` +
          `——需${rel < 0 ? '升级' : '降级重装'}（UI 确认后触发，不自动执行）`,
        currentVersion: probe.version,
        expectedVersion: expected
      }
    }
    if (legacyOwnedVersion !== undefined) {
      return {
        ok: false,
        action: 'none',
        reason: 'needUpgrade',
        message:
          `检测到当前用户的旧版固定口 cwb-server ${legacyOwnedVersion}——需升级至 ${expected}（动态端口 + 鉴权隔离）`,
        currentVersion: legacyOwnedVersion,
        expectedVersion: expected
      }
    }
    if (!dirExists) {
      return {
        ok: false,
        action: 'none',
        reason: 'needInstall',
        message: `远端未安装 cwb-server（${home} 不存在）——需首连推送安装 ${NEED_SERVER_INSTALL_TOKEN}`,
        ...(legacyDiagNote !== undefined ? { diagnostics: legacyDiagNote } : {}),
        expectedVersion: expected
      }
    }
    const diagnostics = await collectDiagnostics(transport, connectionId, L, currentUid, legacyDiagNote)
    return {
      ok: false,
      action: 'none',
      reason: 'notRunning',
      message: `远端 ${home} 已安装但探活不通（${truncate(probe.detail ?? 'no response', 160)}）`,
      diagnostics,
      currentVersion: runningVersion,
      expectedVersion: expected
    }
  }

  // ── install 模式：推送/升级全流程 ──
  if (probe.ok) {
    progress({ stage: 'info', message: `upgrading: remote ${probe.version} → ${expected}` })
    await gracefulStop(transport, connectionId, L, progress)
  } else if (legacyOwnedVersion !== undefined) {
    progress({ stage: 'info', message: `upgrading legacy owned server ${legacyOwnedVersion} → ${expected}` })
    await gracefulStop(transport, connectionId, L, progress)
  } else if (dirExists) {
    progress({ stage: 'info', message: 'server not responding; reinstalling (stale stop first)' })
    await gracefulStop(transport, connectionId, L, progress)
  } else {
    progress({ stage: 'info', message: `fresh install ${expected} → ${home}` })
  }
  // 清理旧/陈旧 runtime.json，确保健康轮询只认新启动实例写入的 runtime.json
  await transport.exec(connectionId, `rm -f ${q(L.runtimeFile)}`)

  const nodeBin = await resolveNodeBin(transport, connectionId)
  if (nodeBin === '') {
    const diagnostics = await collectDiagnostics(transport, connectionId, L, currentUid, legacyDiagNote)
    return fail('startFailed', '远端 node 不可解析（bash -ic/command -v 均失败）', diagnostics)
  }
  progress({ stage: 'info', message: `remote node: ${nodeBin}` })

  // 1) 上传（确保 ~/.cwb-server 目录 0700；版本目录净空重建——含 dotfile，防陈旧残留混入）
  const vdir = L.versionDir(expected)
  progress({ stage: 'upload', message: `uploading ${local.manifest.file} (${fmtBytes(local.manifest.sizeBytes)})` })
  const mkdir = await transport.exec(
    connectionId,
    `mkdir -p ${q(L.versionsDir)} && chmod 700 ${q(home)} && rm -rf ${q(vdir)} && mkdir -p ${q(vdir)}`
  )
  if (mkdir.code !== 0) return fail('uploadFailed', `mkdir 远端目录失败: ${truncate(mkdir.stderr, 160)}`)
  try {
    const sftp = await transport.sftp(connectionId)
    await sftp.writeFile(L.tgzFile(expected), readFileSync(local.tgzPath))
  } catch (err) {
    return fail('uploadFailed', `SFTP 上传失败: ${err instanceof Error ? err.message : String(err)}`)
  }

  // 2) sha256 校验（防传输损坏/篡改）
  const sum = await transport.exec(connectionId, `sha256sum ${q(L.tgzFile(expected))}`)
  const remoteSum = sum.stdout.trim().split(/\s+/)[0] ?? ''
  if (remoteSum !== local.manifest.sha256) {
    return fail(
      'uploadFailed',
      `sha256 不一致（远端 ${remoteSum.slice(0, 16)}… ≠ 本机 ${local.manifest.sha256.slice(0, 16)}…）——重试或重新 build:server`
    )
  }
  progress({ stage: 'upload', message: `sha256 verified: ${remoteSum.slice(0, 16)}…` })

  // 3) 解压
  progress({ stage: 'extract', message: `extracting → ${vdir}` })
  const extract = await transport.exec(
    connectionId,
    `tar -xzf ${q(L.tgzFile(expected))} -C ${q(vdir)} && rm -f ${q(L.tgzFile(expected))} && test -s ${q(rp(vdir, 'dist', 'main.cjs'))}`
  )
  if (extract.code !== 0) {
    return fail('startFailed', `解压失败: ${truncate(extract.stderr, 200)}`)
  }

  // 4) 启动（nvm PATH 墙：node 绝对路径；nohup 全重定向——ssh 通道即刻返回；--port 0 动态口）
  progress({ stage: 'start', message: `starting cwb-server ${expected} on port ${listenPort}` })
  const startCmd =
    `nohup env CWB_SERVER_HOME=${q(home)} ${q(nodeBin)} ${q(rp(vdir, 'dist', 'main.cjs'))} --port ${listenPort} ` +
    `>>${q(L.logFile)} 2>&1 < /dev/null & echo $! > ${q(L.pidFile)}`
  const start = await transport.exec(connectionId, startCmd)
  if (start.code !== 0) {
    const diagnostics = await collectDiagnostics(transport, connectionId, L, currentUid, legacyDiagNote)
    return fail('startFailed', `启动命令失败: ${truncate(start.stderr, 160)}`, diagnostics)
  }

  // 5) 健康轮询（等待 runtime.json 出现 → 带 token 探活 → 校验 uid）
  progress({ stage: 'health', message: 'waiting for runtime.json & health endpoint …' })
  const healthy = await pollHealth(opts.healthAttempts ?? 12, opts.healthIntervalMs ?? 10_000)
  if (!healthy.ok) {
    const diagnostics = await collectDiagnostics(transport, connectionId, L, currentUid, legacyDiagNote)
    return fail('healthFailed', `探活 ${opts.healthAttempts ?? 12} 次失败——server 未就绪（见诊断）`, diagnostics)
  }

  // 6) current 指针 + 旧版本清理（保留最近 2 个）
  await writeRemoteFile(transport, connectionId, L.currentFile, `${expected}\n`)
  await cleanupOldVersions(transport, connectionId, L, expected, progress)

  const action = runningVersion !== undefined && runningVersion !== expected ? 'upgraded' : 'installed'
  progress({ stage: 'done', message: `cwb-server ${expected} ${action} at ${home} (port ${healthy.port})` })
  return { ok: true, action, version: expected }

  function fail(
    reason: Extract<EnsureServerResult, { ok: false }>['reason'],
    message: string,
    diagnostics?: string
  ): EnsureServerResult {
    progress({ stage: 'error', message: `${reason}: ${message}${diagnostics !== undefined ? ' | ' + diagnostics : ''}` })
    return { ok: false, action: 'none', reason, message, ...(diagnostics !== undefined ? { diagnostics } : {}) }
  }
}

// ── 远端原语（全部经 exec/SFTP；路径一律 posixQuote）──────────────────

async function resolveRemoteHome(
  transport: ServerInstallTransport,
  connectionId: string,
  override?: string
): Promise<string> {
  if (override !== undefined && override !== '') {
    if (!override.startsWith('/')) throw new Error(`serverHome 覆写必须为绝对路径: ${override}`)
    return override.replace(/\/+$/, '')
  }
  const r = await withTimeout(
    transport.exec(connectionId, 'printf %s "$HOME"'),
    8_000,
    'resolve $HOME timeout'
  )
  const home = r.stdout.trim()
  if (home === '' || !home.startsWith('/')) throw new Error(`远端 $HOME 解析失败: ${truncate(r.stdout, 80)}`)
  return rp(home, REMOTE_DIR)
}

async function remoteTestDir(
  transport: ServerInstallTransport,
  connectionId: string,
  dir: string
): Promise<boolean> {
  try {
    const r = await withTimeout(transport.exec(connectionId, `test -d ${q(dir)} && echo yes`), 8_000, 'test -d timeout')
    return r.stdout.trim() === 'yes'
  } catch {
    return false
  }
}

/** 远端文件存在且非空（start 模式：current 指向版本目录的 dist/main.cjs 前置检查） */
async function remoteTestFile(
  transport: ServerInstallTransport,
  connectionId: string,
  path: string
): Promise<boolean> {
  try {
    const r = await withTimeout(transport.exec(connectionId, `test -s ${q(path)} && echo yes`), 8_000, 'test -s timeout')
    return r.stdout.trim() === 'yes'
  } catch {
    return false
  }
}

async function readRemoteFile(
  transport: ServerInstallTransport,
  connectionId: string,
  path: string
): Promise<string | undefined> {
  try {
    const r = await withTimeout(
      transport.exec(connectionId, `cat ${q(path)} 2>/dev/null`),
      8_000,
      'read timeout'
    )
    return r.code === 0 ? r.stdout.trim() : undefined
  } catch {
    return undefined
  }
}

async function writeRemoteFile(
  transport: ServerInstallTransport,
  connectionId: string,
  path: string,
  content: string
): Promise<void> {
  const sftp = await transport.sftp(connectionId)
  await sftp.writeFile(path, content)
}

/**
 * 解析远端 node 绝对路径（nvm PATH 墙：非交互 ssh 不 source ~/.bashrc 的 nvm 段）。
 * 顺序：bash -ic 'command -v node'（交互式加载 nvm）→ 直接 command -v node。
 * stdout 取最后一行（bash -ic 的作业控制告警走 stderr，不影响）。
 */
async function resolveNodeBin(transport: ServerInstallTransport, connectionId: string): Promise<string> {
  for (const cmd of [`bash -ic ${posixQuote('command -v node')}`, 'command -v node']) {
    try {
      const r = await withTimeout(transport.exec(connectionId, cmd), 10_000, 'node resolve timeout')
      const line = r.stdout
        .split('\n')
        .map((s) => s.trim())
        .filter((s) => s !== '')
        .pop()
      if (r.code === 0 && line !== undefined && line.startsWith('/') && !line.includes(' ')) return line
    } catch {
      /* 尝试下一策略 */
    }
  }
  return ''
}

/** 解析远端当前 SSH 用户的数字 UID（id -u） */
async function resolveRemoteUid(
  transport: ServerInstallTransport,
  connectionId: string
): Promise<number | undefined> {
  try {
    const r = await withTimeout(transport.exec(connectionId, 'id -u'), 8_000, 'id -u timeout')
    const s = r.stdout.trim()
    if (r.code === 0 && /^\d+$/.test(s)) return Number(s)
  } catch {
    /* ignore */
  }
  return undefined
}

/** 校验旧版 server.pid 是否属于当前用户且为 cwb-server 存活进程 */
async function checkOwnedLegacyPid(
  transport: ServerInstallTransport,
  connectionId: string,
  pidFile: string,
  currentUid: number | undefined
): Promise<boolean> {
  const pid = parsePid(await readRemoteFile(transport, connectionId, pidFile))
  if (pid === undefined) return false
  const cmd = buildOwnedPidCheckScript(pid, currentUid, 'echo owned')
  try {
    const r = await withTimeout(transport.exec(connectionId, cmd), 8_000, 'pid check timeout')
    return r.stdout.trim() === 'owned'
  } catch {
    return false
  }
}

/** 构造单次远端原子校验 pid 属主 + cmdline 并执行动作的 shell 命令 */
function buildOwnedPidCheckScript(pid: number, currentUid: number | undefined, onOwned: string): string {
  const uidExpr = currentUid !== undefined ? String(currentUid) : '$(id -u)'
  const script =
    `uid=${uidExpr}; ` +
    `info=$(ps -o uid=,args= -p ${pid} 2>/dev/null); ` +
    `[ -n "$info" ] || { echo gone; exit 0; }; ` +
    `puid=$(printf '%s' "$info" | awk '{print $1}'); ` +
    `case "$info" in *cwb-server*|*dist/main.cjs*) cmd_ok=1 ;; *) cmd_ok=0 ;; esac; ` +
    `if [ "$puid" = "$uid" ] && [ "$cmd_ok" = "1" ]; then ${onOwned}; else echo skipped; fi`
  return `bash -c ${posixQuote(script)}`
}

/** 优雅停机（升级/重装前）：严格校验 pid 属主与 cmdline 后 SIGTERM → 等退（≤5s）→ 再校验后 SIGKILL */
async function gracefulStop(
  transport: ServerInstallTransport,
  connectionId: string,
  L: RemoteLayout,
  progress: (ev: ServerInstallProgressEvent) => void
): Promise<void> {
  const rtRaw = await readRemoteFile(transport, connectionId, L.runtimeFile)
  const rt = rtRaw !== undefined ? parseRuntimeJson(rtRaw) : undefined
  const pid = rt?.pid ?? parsePid(await readRemoteFile(transport, connectionId, L.pidFile))
  if (pid === undefined) {
    progress({ stage: 'info', message: 'no valid pid — nothing to stop' })
    return
  }
  const term = await transport.exec(
    connectionId,
    buildOwnedPidCheckScript(pid, undefined, `kill ${pid} 2>/dev/null && echo killed`)
  )
  const termOut = term.stdout.trim()
  if (termOut === 'skipped') {
    progress({ stage: 'info', message: `pid ${pid} does not belong to current user or is not cwb-server — skipped` })
    return
  }
  if (termOut === 'gone') {
    progress({ stage: 'info', message: `old server (pid ${pid}) already exited` })
    if (rt?.pid === pid) await transport.exec(connectionId, `rm -f ${q(L.runtimeFile)}`)
    return
  }
  for (let i = 0; i < 10; i++) {
    await sleep(500)
    const alive = await transport.exec(connectionId, `kill -0 ${pid} 2>/dev/null && echo yes`)
    if (alive.stdout.trim() !== 'yes') {
      progress({ stage: 'info', message: `old server (pid ${pid}) stopped` })
      if (rt?.pid === pid) await transport.exec(connectionId, `rm -f ${q(L.runtimeFile)}`)
      return
    }
  }
  const force = await transport.exec(
    connectionId,
    buildOwnedPidCheckScript(pid, undefined, `kill -9 ${pid} 2>/dev/null && echo killed`)
  )
  if (force.stdout.trim() === 'killed') {
    progress({ stage: 'info', message: `old server (pid ${pid}) SIGKILLed after graceful timeout` })
  } else {
    progress({ stage: 'info', message: `old server (pid ${pid}) SIGKILL skipped (ownership changed or exited)` })
  }
  if (rt?.pid === pid) await transport.exec(connectionId, `rm -f ${q(L.runtimeFile)}`)
}

/** 旧版本清理：按版本排序保留最近 2 个（含 current）；其余 rm -rf */
async function cleanupOldVersions(
  transport: ServerInstallTransport,
  connectionId: string,
  L: RemoteLayout,
  current: string,
  progress: (ev: ServerInstallProgressEvent) => void
): Promise<void> {
  let names: Array<{ name: string; isDir: boolean }>
  try {
    const sftp = await transport.sftp(connectionId)
    names = await sftp.list(L.versionsDir)
  } catch {
    return
  }
  const versions = names
    .filter((e) => e.isDir && isSafeVersion(e.name))
    .map((e) => e.name)
    .sort((a, b) => compareVersions(b, a))
  const keep = new Set([current, ...versions.slice(0, 2)])
  for (const v of versions) {
    if (keep.has(v)) continue
    await transport.exec(connectionId, `rm -rf ${q(L.versionDir(v))}`)
    progress({ stage: 'info', message: `removed old version dir ${v}` })
  }
}

/** 启动失败/探活失败诊断：current 版本/node 路径/runtime 归属/pid 存活/server.log 尾部 + ABI 提示（绝不含 token） */
async function collectDiagnostics(
  transport: ServerInstallTransport,
  connectionId: string,
  L: RemoteLayout,
  currentUid?: number,
  extraNote?: string
): Promise<string> {
  const parts: string[] = []
  const current = sanitizeVersion(await readRemoteFile(transport, connectionId, L.currentFile))
  if (current !== undefined) parts.push(`current=${current}`)
  const nodeBin = await resolveNodeBin(transport, connectionId)
  parts.push(`node=${nodeBin !== '' ? nodeBin : 'UNRESOLVED'}`)
  const rtRaw = await readRemoteFile(transport, connectionId, L.runtimeFile)
  const rt = rtRaw !== undefined ? parseRuntimeJson(rtRaw) : undefined
  if (rt !== undefined) {
    const uidOk = currentUid === undefined || rt.uid === currentUid
    parts.push(`runtime=port:${rt.port},uid:${rt.uid}(${uidOk ? 'ok' : `expect:${currentUid}`}),pid:${rt.pid}`)
  } else {
    parts.push(`runtime=${rtRaw !== undefined ? 'malformed' : 'missing'}`)
  }
  const pid = rt?.pid ?? parsePid(await readRemoteFile(transport, connectionId, L.pidFile))
  if (pid !== undefined) {
    const alive = await transport.exec(connectionId, `kill -0 ${pid} 2>/dev/null && echo yes`)
    parts.push(`pid=${pid}(${alive.stdout.trim() === 'yes' ? 'alive' : 'dead'})`)
  }
  if (extraNote !== undefined && extraNote !== '') parts.push(extraNote)
  try {
    const log = await withTimeout(
      transport.exec(connectionId, `tail -n 40 ${q(L.logFile)} 2>/dev/null`),
      8_000,
      'tail timeout'
    )
    const logTail = truncate(
      log.stdout
        .replace(/([?&]k=)[^\s&'"]+/gi, '$1[REDACTED]')
        .replace(/\s+/g, ' ')
        .trim(),
      600
    )
    if (logTail !== '') parts.push(`log tail: ${logTail}`)
    if (/NODE_MODULE_VERSION|was compiled against a different Node|pty\.node/i.test(log.stdout)) {
      parts.push(
        'HINT: node-pty ABI 与远端 node 不匹配——在 VM 内执行 ' +
          (current !== undefined
            ? `'cd ${L.versionDir(current)}/node_modules/node-pty && npm rebuild'`
            : "'cd <cwb-server>/versions/<v>/node_modules/node-pty && npm rebuild'") +
          '（或安装与构建机一致的 node 大版本）后重试'
      )
    }
  } catch {
    /* 日志不可读不阻塞诊断 */
  }
  return truncate(parts.join(' | '), 2_000)
}

// ── 纯工具 ───────────────────────────────────────────────────────────

/** POSIX 单引号包裹（远端 Linux；防路径空格/元字符注入——manager.ts 同式） */
export function posixQuote(p: string): string {
  return `'${p.replace(/'/g, `'\\''`)}'`
}

function q(p: string): string {
  return posixQuote(p)
}

/** 严格 PID 解析（仅接受正整数，防版本号或注入串误入 kill） */
export function parsePid(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const t = raw.trim()
  if (!/^\d+$/.test(t)) return undefined
  const n = Number(t)
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined
}

/** 版本受控串：白名单外的值一律丢弃（不进命令行） */
function sanitizeVersion(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const t = raw.trim()
  return isSafeVersion(t) ? t : undefined
}

function fmtBytes(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(onTimeout)), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}
