import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { MirrorSyncStatus } from '../shared/types'

/**
 * v2.8 模式 L（设计_异地开发调试部署方案 §14，决议⑦⑧）：远程项目本地 git 镜像桥。
 *
 * 系统级 git（execFile，args 数组——无 shell 注入面）+ SSH 认证缝：
 * - key 档案 → GIT_SSH_COMMAND（`ssh -i <key>`；D0-a 密钥认证是推荐前置）
 * - password 档案 → plink `-pw` 暂替（OpenSSH 设计上不收非交互密码；plink 未装报错
 *   指引密钥认证）。host key 首连经 `-batch` 拒绝交互——首次需手动 `plink host` 落缓存，
 *   错误文案照抄 git 输出（照§3.1 TOFU 语义，密钥档案走 accept-new 无此问题）。
 * - 带 passphrase 的私钥暂不支持（无 askpass 通道）——报错指引无口令密钥或 ssh-agent。
 *
 * 凭据经依赖注入（ipc 组合根取自 ConnectionsStore.revealSecret）：只在本机进程内存
 * 使用，不落盘不进日志（决议⑦红线）。home 仓 `receive.denyCurrentBranch=updateInstead`
 * 在 push 侧机器强制单写者纪律（脏工作区拒收——退出码非 0，output 带 reject 诊断）。
 *
 * 大文件红线沿决议⑤：镜像只承载 git 追踪内容，数据集/模型/产物不进镜像。
 */

const execFileAsync = promisify(execFile)

/** 镜像 git 动作的稳定错误分类（ipc 层映射 i18n 文案） */
export type MirrorErrorCode =
  | 'gitMissing'
  | 'plinkMissing'
  | 'authPassphrase'
  | 'dirExists'
  | 'gitFailed'

export class MirrorError extends Error {
  constructor(
    readonly code: MirrorErrorCode,
    message: string
  ) {
    super(message)
  }
}

/** SSH 认证材料（ipc 组合根从 ConnectionRecord + revealSecret 装配；均可选） */
export interface MirrorAuthSpec {
  host: string
  port: number
  user: string
  /** 私钥路径（authMethod='key'） */
  keyPath?: string
  /** 私钥 passphrase（key 档案可选——非空即 authPassphrase，见头注） */
  passphrase?: string
  /** SSH 密码（authMethod='password'——plink 暂替通道） */
  password?: string
  /**
   * v2.8.0 故障转移生效地址（2026-12-13 用户需求：主链路不通切 IPv6 时镜像
   * 不得重获取）：RealConnectionManager.getActiveHost 的值。present 时 key 通道
   * GIT_SSH_COMMAND 追加 `-o HostKeyAlias=<host> -o HostName=<activeHost>`——
   * known_hosts 身份按主地址别名锁定，实际拨号透明改到可用端点；origin URL
   * 保持烧死主地址 → 镜像永不重克隆。undefined（含 Stub 连接管理器）=照旧。
   */
  activeHost?: string
}

export interface MirrorDeps {
  /** plink 探测（password 暂替通道；可注入桩测试）。返回可执行路径或 null */
  whichPlink?: (name: string) => Promise<string | null>
  /** home 目录（defaultMirrorRoot 用；测试注入桩） */
  homeDir?: () => string
  /** 进程平台（可注入桩测试） */
  platform?: () => NodeJS.Platform
  /** 盘符存在性检查（Windows 无 D 盘回退 homeDir；测试注入桩） */
  hasDrive?: (root: string) => boolean
}

/** 输出尾部上限（sync/push 动作反馈；面板流式回显属 L2） */
const OUTPUT_TAIL = 4000

/** 镜像根目录：win 有 D:\ 则 D:\WorkWithAI\mirrors（§14.2），无 D:\ 回退 ~/WorkWithAI/mirrors */
export function defaultMirrorRoot(deps: MirrorDeps = {}): string {
  const home = deps.homeDir ?? homedir
  const platform = deps.platform ?? (() => process.platform)
  const hasDrive = deps.hasDrive ?? ((r: string) => existsSync(r))
  return platform() === 'win32' && hasDrive('D:\\')
    ? join('D:\\', 'WorkWithAI', 'mirrors')
    : join(home(), 'WorkWithAI', 'mirrors')
}

/**
 * 镜像目录 = <root>/<远端项目目录 basename[-suffix]>（§14.2）。
 * 严禁 `.` / `..` / 空段 / 路径分隔符逃逸出 root；同名项目可由调用方传入 suffix 消歧。
 */
export function mirrorDirFor(root: string, remoteDir: string, suffix?: string): string {
  const normalized = remoteDir.replaceAll('\\', '/').replace(/\/+$/, '')
  const seg = normalized.split('/').pop() ?? ''
  if (seg === '' || seg === '.' || seg === '..' || /[\x00-\x1f\x7f\\/]/.test(seg)) {
    throw new MirrorError('gitFailed', `invalid remote dir name for mirror: ${remoteDir}`)
  }
  const leaf = suffix !== undefined && suffix !== '' ? `${seg}-${suffix}` : seg
  const out = join(root, leaf)
  const rel = relative(resolve(root), resolve(out))
  if (rel === '' || rel.startsWith('..') || rel.includes('/') || rel.includes('\\')) {
    throw new MirrorError('gitFailed', `mirror dir escapes mirror root: ${remoteDir}`)
  }
  return out
}

function scpHostPart(host: string): string {
  return host.includes(':') ? `[${host}]` : host
}

/**
 * 远端 git 位置（scp 形——端口由 GIT_SSH_COMMAND 携带，URL 不带端口）。
 * IPv6 裸字面量必须加方括号（scp 形 URL 的 `user@[v6]:path`——git connect.c
 * 与 OpenSSH 同解析；不加括号首个 `:` 会被当 port 分隔符截断）。
 */
export function mirrorRemoteUrl(spec: MirrorAuthSpec, remotePath: string): string {
  const p = remotePath.replaceAll('\\', '/')
  return `${spec.user}@${scpHostPart(spec.host)}:${p}`
}

/**
 * 非 key 通道（如 plink 密码认证）不支持 OpenSSH `-o HostName=...`，故障转移时通过
 * git 命令行瞬态 `-c url.<active>.insteadOf=<primary>` 透明改拨，origin URL 保持主地址不变。
 */
export function failoverGitArgs(spec: MirrorAuthSpec): string[] {
  const hasKey = spec.keyPath !== undefined && spec.keyPath !== ''
  if (hasKey || spec.activeHost === undefined || spec.activeHost === '' || spec.activeHost === spec.host) {
    return []
  }
  const primaryPrefix = `${spec.user}@${scpHostPart(spec.host)}:`
  const activePrefix = `${spec.user}@${scpHostPart(spec.activeHost)}:`
  return ['-c', `url.${activePrefix}.insteadOf=${primaryPrefix}`]
}

export function secretsOf(spec: MirrorAuthSpec): string[] {
  const out: string[] = []
  if (spec.password !== undefined && spec.password !== '') out.push(spec.password)
  if (spec.passphrase !== undefined && spec.passphrase !== '') out.push(spec.passphrase)
  return out
}

/** 脱敏 git/ssh 输出：屏蔽已知密码字面量及 plink `-pw` 参数，严禁凭据进日志/UI */
export function redactMirrorOutput(text: string, secrets: readonly string[] = []): string {
  let out = text.replace(/(-pw\s+)(?:'(?:[^']|'"'"')*'|"[^"]*"|\S+)/g, '$1***')
  for (const s of secrets) {
    if (s !== '') out = out.replaceAll(s, '***')
  }
  return out
}

/** POSIX sh 单引号硬化（GIT_SSH_COMMAND 经 sh 解析——keyPath/password 的唯一通道） */
function shq(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`
}

/** 组装 git 子进程环境（GIT_SSH_COMMAND 按认证形态；终端提示常关——防交互挂死） */
export async function buildGitEnv(spec: MirrorAuthSpec, deps: MirrorDeps = {}): Promise<Record<string, string>> {
  let sshCommand: string | undefined
  if (spec.keyPath !== undefined && spec.keyPath !== '') {
    if (spec.passphrase !== undefined && spec.passphrase !== '') {
      throw new MirrorError('authPassphrase', 'passphrase-protected key is not supported')
    }
    // v2.8.0 故障转移改拨（activeHost present 时）：known_hosts 身份按主地址
    // 别名（HostKeyAlias）锁定——accept-new/TOFU 缓存不因换端点而失效；实际
    // TCP 拨号透明改到 HostName=<生效端点>。仅在与主地址不同时追加（常态零增量）。
    const redirect =
      spec.activeHost !== undefined && spec.activeHost !== spec.host
        ? ` -o HostKeyAlias=${shq(spec.host)} -o HostName=${shq(spec.activeHost)}`
        : ''
    sshCommand =
      `ssh -i ${shq(spec.keyPath)} -p ${spec.port} ` +
      `-o BatchMode=yes -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes` +
      redirect
  } else if (spec.password !== undefined && spec.password !== '') {
    const plink = (deps.whichPlink ?? defaultWhichPlink)('plink')
    const found = await plink
    if (found === null || found === '') {
      throw new MirrorError('plinkMissing', 'plink not found on PATH')
    }
    sshCommand = `plink -batch -P ${spec.port} -pw ${shq(spec.password)}`
  }
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    ...(sshCommand !== undefined ? { GIT_SSH_COMMAND: sshCommand } : {})
  }
}

async function defaultWhichPlink(name: string): Promise<string | null> {
  try {
    const r = await execFileAsync(process.platform === 'win32' ? 'where' : 'which', [name])
    const first = r.stdout.split(/\r?\n/).find((l) => l.trim() !== '')
    return first?.trim() ?? null
  } catch {
    return null
  }
}

interface GitOutcome {
  code: number
  output: string
}

function tailOf(text: string): string {
  const t = text.trim()
  return t.length > OUTPUT_TAIL ? t.slice(-OUTPUT_TAIL) : t
}

function isEnoent(err: unknown): boolean {
  return err instanceof Error && 'code' in err && (err as { code?: unknown }).code === 'ENOENT'
}

/** execFile 拒绝（非零退出/spawn 失败）→ 统一出口；spawn 失败映射 gitMissing，输出脱敏 */
function outcomeFromRejection(err: unknown, secrets: readonly string[] = []): GitOutcome {
  if (isEnoent(err)) throw new MirrorError('gitMissing', 'git not found on PATH')
  const e = err as { code?: unknown; stdout?: unknown; stderr?: unknown; message?: unknown }
  const code = typeof e.code === 'number' ? e.code : 1
  const output = tailOf(redactMirrorOutput(`${String(e.stdout ?? '')}\n${String(e.stderr ?? e.message ?? '')}`, secrets))
  return { code, output }
}

async function runGit(
  args: string[],
  env: Record<string, string>,
  timeoutMs: number,
  secrets: readonly string[] = []
): Promise<GitOutcome> {
  try {
    const r = await execFileAsync('git', args, { env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 })
    return { code: 0, output: tailOf(redactMirrorOutput(`${r.stdout}\n${r.stderr}`, secrets)) }
  } catch (err) {
    return outcomeFromRejection(err, secrets)
  }
}

export interface CreateMirrorArgs {
  /** 远端项目目录（Linux 绝对路径——URL 由 mirrorRemoteUrl 组装） */
  remotePath: string
  spec: MirrorAuthSpec
  /** 镜像目标目录（调用方 mirrorDirFor 产出；已存在即 dirExists——防误吞他人目录） */
  dir: string
  deps?: MirrorDeps
}

/**
 * 创建本地镜像：`git -c core.autocrlf=false clone <user@host:remotePath> <dir>`，
 * 成功后补一条持久的 `git -C <dir> config core.autocrlf false`（§14.2——命令行 -c
 * 只作用于 clone 自身，不落盘；镜像后续 pull/push 若继承全局 autocrlf=true 会做
 * CRLF 转换，违背镜像约定。2026-12-13 实测确认该缺口后修复）。
 * 目标目录已存在 → dirExists（不自动复用——归属判定交给用户手动清理）。
 * 非零退出/spawn 失败 → MirrorError（message 带 git 诊断尾部）。
 */
export async function createMirror(args: CreateMirrorArgs): Promise<void> {
  if (existsSync(args.dir)) {
    throw new MirrorError('dirExists', `mirror dir already exists: ${args.dir}`)
  }
  const env = await buildGitEnv(args.spec, args.deps)
  const secrets = secretsOf(args.spec)
  const cleanupPartial = (): void => {
    try {
      if (existsSync(args.dir)) rmSync(args.dir, { recursive: true, force: true })
    } catch {
      /* best-effort：避免半成品目录阻断后续重试 */
    }
  }
  mkdirSync(dirname(args.dir), { recursive: true })
  const outcome = await runGit(
    [
      '-c',
      'core.autocrlf=false',
      ...failoverGitArgs(args.spec),
      'clone',
      '--',
      mirrorRemoteUrl(args.spec, args.remotePath),
      args.dir
    ],
    env,
    300_000,
    secrets
  )
  if (outcome.code !== 0) {
    cleanupPartial()
    throw new MirrorError('gitFailed', outcome.output)
  }
  // autocrlf=false 落进 .git/config（后续 pull/push 的转换行为锚定）
  const cfg = await runGit(['-C', args.dir, 'config', 'core.autocrlf', 'false'], env, 30_000, secrets)
  if (cfg.code !== 0) {
    cleanupPartial()
    throw new MirrorError('gitFailed', cfg.output)
  }
}

/** 镜像同步：`git -C <dir> pull --rebase`（§14.2 开工纪律）。返回退出码+输出尾部 */
export async function syncMirror(
  dir: string,
  spec: MirrorAuthSpec,
  deps: MirrorDeps = {}
): Promise<GitOutcome> {
  if (!existsSync(join(dir, '.git'))) {
    throw new MirrorError('gitFailed', `not a git mirror: ${dir}`)
  }
  return runGit(
    [...failoverGitArgs(spec), '-C', dir, 'pull', '--rebase'],
    await buildGitEnv(spec, deps),
    120_000,
    secretsOf(spec)
  )
}

/**
 * 推送镜像当前分支：`git -C <dir> push origin HEAD`（home 无同名分支则建）。
 * home 仓 updateInstead 下推送到其检出分支且工作区脏 → git 退出非 0（拒收）——
 * 结果原样返回（code/output），由 renderer 就近展示。
 */
export async function pushMirror(
  dir: string,
  spec: MirrorAuthSpec,
  deps: MirrorDeps = {}
): Promise<GitOutcome> {
  if (!existsSync(join(dir, '.git'))) {
    throw new MirrorError('gitFailed', `not a git mirror: ${dir}`)
  }
  return runGit(
    [...failoverGitArgs(spec), '-C', dir, 'push', 'origin', 'HEAD'],
    await buildGitEnv(spec, deps),
    120_000,
    secretsOf(spec)
  )
}

// ── v2.8 镜像同步状态检测（设计 §14 胶囊数据源）────────────────────────────
// 分层：本地层（branch/dirty）零网络随时可给；网络层（fetch + rev-list）给
// ahead/behind——fetch 失败降级 offline 态（本地层照常返回，胶囊显示离线）。

/** rev-list --left-right --count 输出 "ahead<TAB>behind"（HEAD...origin/x 顺序） */
export function parseLeftRightCount(output: string): { ahead: number; behind: number } {
  const m = output.trim().match(/^(\d+)\s+(\d+)$/)
  if (m === null) return { ahead: 0, behind: 0 }
  return { ahead: Number(m[1]), behind: Number(m[2]) }
}

/** status --porcelain 非空行数（含未跟踪 `??`；CRLF 由 autocrlf=false 镜像约定排除） */
export function countPorcelain(output: string): number {
  return output.split(/\r?\n/).filter((l) => l.trim() !== '').length
}

/**
 * 镜像同步状态：本地层 `rev-parse --abbrev-ref HEAD` + `status --porcelain`；
 * 网络层 `fetch origin` → `rev-list --left-right --count HEAD...origin/<branch>`。
 * origin/<branch> 不存在（本地新分支未推送）→ newBranch=true 且 ahead/behind=null。
 * fetch 非零退出（断网/认证拒/远端不可达）→ offline=true + message 诊断尾部——
 * ahead/behind 置 null（stale 不可信），本地层照常返回。.git 守卫沿 sync/push。
 */
export async function mirrorStatus(
  dir: string,
  spec: MirrorAuthSpec,
  deps: MirrorDeps = {}
): Promise<MirrorSyncStatus> {
  if (!existsSync(join(dir, '.git'))) {
    throw new MirrorError('gitFailed', `not a git mirror: ${dir}`)
  }
  const env = await buildGitEnv(spec, deps)
  const secrets = secretsOf(spec)
  const branch = await runGit(['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], env, 30_000, secrets)
  if (branch.code !== 0) {
    throw new MirrorError('gitFailed', branch.output)
  }
  const st = await runGit(['-C', dir, 'status', '--porcelain'], env, 30_000, secrets)
  if (st.code !== 0) {
    throw new MirrorError('gitFailed', st.output)
  }
  const base: MirrorSyncStatus = {
    branch: branch.output.trim(),
    dirtyCount: countPorcelain(st.output),
    ahead: null,
    behind: null,
    newBranch: false,
    offline: false
  }
  const fetch = await runGit([...failoverGitArgs(spec), '-C', dir, 'fetch', 'origin'], env, 60_000, secrets)
  if (fetch.code !== 0) {
    return { ...base, offline: true, message: fetch.output }
  }
  // detached HEAD 时 rev-parse --abbrev-ref HEAD 返回 'HEAD'——不与 origin/HEAD 比较
  if (base.branch === '' || base.branch === 'HEAD') {
    return base
  }
  const upstream = `origin/${base.branch}`
  const rl = await runGit(
    ['-C', dir, 'rev-list', '--left-right', '--count', `HEAD...${upstream}`],
    env,
    30_000,
    secrets
  )
  if (rl.code !== 0) {
    // fetch 已成功（连通性无虞）而引用比较失败——主因是远端无同名分支（本地新分支
    // 未推送，fatal: ambiguous argument）；归 newBranch 而非 offline（展示语义不同）
    return { ...base, newBranch: true }
  }
  const { ahead, behind } = parseLeftRightCount(rl.output)
  return { ...base, ahead, behind }
}
