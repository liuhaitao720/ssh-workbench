import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * git-mirror 单测（v2.8 模式 L，§14.2）：execFile 全桩（vi.mock('node:child_process')）
 * ——绝不真跑 git/ssh/plink。fs 用真实 tmpdir（dirExists/.git 存在性检查走真文件系统，
 * 与 ProjectStore/isolation 测试同款口径）。
 * 覆盖：clone 参数与 autocrlf、GIT_SSH_COMMAND 两形态（key/plink）、passphrase 拒绝、
 * plink 缺失、git 非零退出 outcome、ENOENT→gitMissing、pull/push 参数、.git 守卫、输出尾部截断。
 */

const state = vi.hoisted(() => {
  return {
    calls: [] as Array<{ cmd: string; args: readonly string[]; opts: Record<string, unknown> }>,
    /** 每用例注入的 execFile 行为（null=默认成功空输出）；err 注入用带 code/stderr 的 Error */
    impl:
      null as null | ((
        cmd: string,
        args: readonly string[],
        cb: (
          err: (Error & { code?: number | string; stdout?: string; stderr?: string }) | null,
          out?: { stdout: string; stderr: string }
        ) => void
      ) => void)
  }
})

vi.mock('node:child_process', () => ({
  execFile: vi.fn((cmd: string, args: readonly string[], opts: unknown, cb: unknown) => {
    const callback = (typeof opts === 'function' ? opts : cb) as Parameters<
      NonNullable<typeof state.impl>
    >[2]
    state.calls.push({
      cmd,
      args,
      opts: (typeof opts === 'object' && opts !== null ? opts : {}) as Record<string, unknown>
    })
    if (state.impl !== null) {
      state.impl(cmd, args, callback)
      return
    }
    callback(null, { stdout: '', stderr: '' })
  })
}))

import {
  buildGitEnv,
  countPorcelain,
  createMirror,
  defaultMirrorRoot,
  MirrorError,
  mirrorDirFor,
  mirrorRemoteUrl,
  mirrorStatus,
  parseLeftRightCount,
  pushMirror,
  syncMirror,
  type MirrorAuthSpec
} from '../git-mirror'

const specKey: MirrorAuthSpec = {
  host: '100.99.205.96',
  port: 22,
  user: 'lht',
  keyPath: 'C:\\Users\\me\\.ssh\\id_ed25519'
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'cwb-gitmirror-'))
}

beforeEach(() => {
  state.calls.length = 0
  state.impl = null
})

describe('纯函数（目录约定与远端 URL）', () => {
  it('defaultMirrorRoot：win=D:\\WorkWithAI\\mirrors（§14.2 约定）；其余=~/WorkWithAI/mirrors', () => {
    expect(
      defaultMirrorRoot({ platform: () => 'win32', homeDir: () => '/home/lht' })
    ).toBe(join('D:\\', 'WorkWithAI', 'mirrors'))
    expect(
      defaultMirrorRoot({ platform: () => 'linux', homeDir: () => '/home/lht' })
    ).toBe(join('/home/lht', 'WorkWithAI', 'mirrors'))
  })

  it('mirrorDirFor 取远端目录 basename；mirrorRemoteUrl 产 scp 形且反斜杠归一', () => {
    expect(mirrorDirFor('D:\\WorkWithAI\\mirrors', '/srv/stock/demo-repo')).toBe(
      join('D:\\WorkWithAI\\mirrors', 'demo-repo')
    )
    expect(mirrorRemoteUrl(specKey, '\\srv\\stock\\win-ish')).toBe('lht@100.99.205.96:/srv/stock/win-ish')
    expect(mirrorRemoteUrl(specKey, '/srv/stock/demo-repo')).toBe('lht@100.99.205.96:/srv/stock/demo-repo')
  })

  it('mirrorRemoteUrl：IPv6 裸字面量加方括号（scp 形 `user@[v6]:path`——否则首个冒号被当 port 分隔）；IPv4/主机名不加', () => {
    const v6 = mirrorRemoteUrl(
      { ...specKey, host: '2001:db8::1' },
      '/home/lht/workspace/stock'
    )
    expect(v6).toBe('lht@[2001:db8::1]:/home/lht/workspace/stock')
    expect(mirrorRemoteUrl(specKey, '/srv/x')).not.toContain('[')
  })
})

describe('buildGitEnv（认证缝）', () => {
  it('key 档案：GIT_SSH_COMMAND 带 -i/-p/BatchMode/accept-new/IdentitiesOnly；终端提示常关', async () => {
    const env = await buildGitEnv(specKey)
    expect(env['GIT_TERMINAL_PROMPT']).toBe('0')
    const cmd = env['GIT_SSH_COMMAND'] ?? ''
    expect(cmd).toContain(`ssh -i 'C:\\Users\\me\\.ssh\\id_ed25519'`)
    expect(cmd).toContain('-p 22')
    expect(cmd).toContain('-o BatchMode=yes')
    expect(cmd).toContain('-o StrictHostKeyChecking=accept-new')
    expect(cmd).toContain('-o IdentitiesOnly=yes')
  })

  it('带 passphrase 的 key 档案直接拒绝（authPassphrase）——无 askpass 通道', async () => {
    await expect(
      buildGitEnv({ ...specKey, passphrase: 'secret' })
    ).rejects.toMatchObject({ code: 'authPassphrase' })
  })

  it('password 档案：plink 在 PATH → GIT_SSH_COMMAND=plink -batch -P <port> -pw <pw>', async () => {
    const env = await buildGitEnv(
      { host: 'h', port: 2202, user: 'u', password: "p'w" },
      { whichPlink: async () => 'C:\\PuTTY\\plink.exe' }
    )
    // 密码含单引号——shq 硬化后可安全过 sh 解析
    expect(env['GIT_SSH_COMMAND']).toBe(`plink -batch -P 2202 -pw 'p'"'"'w'`)
  })

  it('password 档案：plink 不在 PATH → plinkMissing（指引密钥认证）', async () => {
    await expect(
      buildGitEnv({ host: 'h', port: 22, user: 'u', password: 'pw' }, { whichPlink: async () => null })
    ).rejects.toMatchObject({ code: 'plinkMissing' })
  })

  it('故障转移改拨（v2.8.0）：activeHost≠host 追加 HostKeyAlias=<主> HostName=<生效>；activeHost=host/缺省不追加（origin URL 恒主地址——镜像不重克隆）', async () => {
    const env = await buildGitEnv({ ...specKey, activeHost: '2001:db8::1' })
    const cmd = env['GIT_SSH_COMMAND'] ?? ''
    expect(cmd).toContain(`-o HostKeyAlias='${specKey.host}'`)
    expect(cmd).toContain(`-o HostName='2001:db8::1'`)
    // 主地址语义照旧（未故障转移/已回切主链路）——零增量
    expect(await buildGitEnv({ ...specKey, activeHost: specKey.host })).toEqual(await buildGitEnv(specKey))
    expect((await buildGitEnv(specKey))['GIT_SSH_COMMAND']).not.toContain('HostKeyAlias')
  })
})

describe('createMirror（clone）', () => {
  it('clone 参数：-c core.autocrlf=false + scp 形 URL + 目标目录；env 带认证；成功后补持久的 config core.autocrlf false', async () => {
    const root = tempRoot()
    const dir = join(root, 'demo-repo')
    await createMirror({
      remotePath: '/srv/stock/demo-repo',
      spec: specKey,
      dir
    })
    expect(state.calls).toHaveLength(2)
    expect(state.calls[0]!.cmd).toBe('git')
    expect(state.calls[0]!.args).toEqual([
      '-c',
      'core.autocrlf=false',
      'clone',
      '--',
      'lht@100.99.205.96:/srv/stock/demo-repo',
      dir
    ])
    const env = state.calls[0]!.opts['env'] as Record<string, string>
    expect(env['GIT_TERMINAL_PROMPT']).toBe('0')
    expect(env['GIT_SSH_COMMAND']).toContain('ssh -i')
    // 第二条：autocrlf=false 写入镜像仓 .git/config（-c 不落盘，2026-12-13 实测缺口）
    expect(state.calls[1]!.args).toEqual(['-C', dir, 'config', 'core.autocrlf', 'false'])
  })

  it('目标目录已存在 → dirExists，不发起 git（防误吞他人目录）', async () => {
    const root = tempRoot()
    const dir = join(root, 'exists')
    mkdirSync(dir, { recursive: true })
    await expect(createMirror({ remotePath: '/srv/x', spec: specKey, dir })).rejects.toMatchObject({
      code: 'dirExists'
    })
    expect(state.calls).toHaveLength(0)
  })

  it('git 非零退出 → gitFailed，message 带 stderr 诊断', async () => {
    const root = tempRoot()
    state.impl = (_cmd, _args, cb) => {
      const e = new Error('fatal: repository not found') as Error & { code?: number; stderr?: string }
      e.code = 128
      e.stderr = 'fatal: repository not found'
      cb(e)
    }
    await expect(
      createMirror({ remotePath: '/srv/nope', spec: specKey, dir: join(root, 'x') })
    ).rejects.toSatisfy((err: unknown) => {
      return err instanceof MirrorError && err.code === 'gitFailed' && err.message.includes('fatal: repository not found')
    })
  })

  it('git 不在 PATH（spawn ENOENT）→ gitMissing', async () => {
    const root = tempRoot()
    state.impl = (_cmd, _args, cb) => {
      const e = new Error('spawn git ENOENT') as Error & { code?: string }
      e.code = 'ENOENT'
      cb(e)
    }
    await expect(
      createMirror({ remotePath: '/srv/x', spec: specKey, dir: join(root, 'x') })
    ).rejects.toMatchObject({ code: 'gitMissing' })
  })
})

describe('syncMirror / pushMirror', () => {
  function makeMirrorDir(root: string, name: string): string {
    const dir = join(root, name)
    mkdirSync(join(dir, '.git'), { recursive: true })
    return dir
  }

  it('syncMirror 参数：git -C <dir> pull --rebase；成功返回 code=0', async () => {
    const dir = makeMirrorDir(tempRoot(), 'm1')
    const r = await syncMirror(dir, specKey)
    expect(r.code).toBe(0)
    expect(state.calls[0]!.cmd).toBe('git')
    expect(state.calls[0]!.args).toEqual(['-C', dir, 'pull', '--rebase'])
    expect((state.calls[0]!.opts['env'] as Record<string, string>)['GIT_SSH_COMMAND']).toContain('ssh -i')
  })

  it('pushMirror 参数：git -C <dir> push origin HEAD；非零退出不抛——原样返回 code+output', async () => {
    const dir = makeMirrorDir(tempRoot(), 'm2')
    state.impl = (_cmd, _args, cb) => {
      // updateInstead 单写者纪律：home 工作区脏 → 拒收（exit 1 + reject 诊断）
      const e = new Error('reject diagnostics') as Error & {
        code?: number
        stdout?: string
        stderr?: string
      }
      e.code = 1
      e.stdout = 'To lht@host:/srv/stock/demo\n ! [remote rejected] main -> main (working tree not clean)'
      cb(e)
    }
    const r = await pushMirror(dir, specKey)
    expect(state.calls[0]!.args).toEqual(['-C', dir, 'push', 'origin', 'HEAD'])
    expect(r.code).toBe(1)
    expect(r.output).toContain('[remote rejected]')
  })

  it('.git 缺失 → gitFailed（镜像目录被误删/换目录的手动恢复指引）', async () => {
    const root = tempRoot()
    const dir = join(root, 'not-a-repo')
    mkdirSync(dir, { recursive: true })
    await expect(syncMirror(dir, specKey)).rejects.toMatchObject({ code: 'gitFailed' })
    await expect(pushMirror(dir, specKey)).rejects.toMatchObject({ code: 'gitFailed' })
    expect(state.calls).toHaveLength(0)
  })

  it('输出超过 4000 字符 → 截尾保留（OUTPUT_TAIL）', async () => {
    const dir = makeMirrorDir(tempRoot(), 'm3')
    const big = 'x'.repeat(5000) + 'THE-END'
    state.impl = (_cmd, _args, cb) => cb(null, { stdout: big, stderr: '' })
    const r = await syncMirror(dir, specKey)
    expect(r.output.length).toBe(4000)
    expect(r.output.endsWith('THE-END')).toBe(true)
  })

  it('目录存在性守卫走真实 fs（existsSync 可见临时目录）', () => {
    const dir = makeMirrorDir(tempRoot(), 'm4')
    expect(existsSync(join(dir, '.git'))).toBe(true)
    writeFileSync(join(dir, 'marker'), 'ok')
    expect(existsSync(join(dir, 'marker'))).toBe(true)
  })
})

// ── v2.8 镜像同步状态检测（§14 胶囊数据源）────────────────────────────────
describe('mirrorStatus（状态检测）', () => {
  function makeMirrorDir(root: string, name: string): string {
    const dir = join(root, name)
    mkdirSync(join(dir, '.git'), { recursive: true })
    return dir
  }
  /** 按 git 子命令分派桩输出（args 顺序：rev-parse → status → fetch → rev-list） */
  function implByArgs(map: {
    revParse?: { stdout?: string; errCode?: number; stderr?: string }
    status?: { stdout?: string; errCode?: number; stderr?: string }
    fetch?: { errCode?: number; stderr?: string }
    revList?: { stdout?: string; errCode?: number; stderr?: string }
  }): void {
    state.impl = (_cmd, args, cb) => {
      const ok = (stdout: string): void => cb(null, { stdout, stderr: '' })
      const fail = (stderr: string, code = 128): void => {
        const e = new Error(stderr) as Error & { code?: number; stderr?: string }
        e.code = code
        e.stderr = stderr
        cb(e)
      }
      const a = args.join(' ')
      if (a.includes('rev-parse')) {
        const m = map.revParse
        if (m === undefined) return ok('master\n')
        if (m.errCode !== undefined) return fail(m.stderr ?? '', m.errCode)
        return ok(m.stdout ?? 'master\n')
      }
      if (a.includes('status')) {
        const m = map.status
        if (m === undefined) return ok('')
        if (m.errCode !== undefined) return fail(m.stderr ?? '', m.errCode)
        return ok(m.stdout ?? '')
      }
      if (a.includes('fetch')) {
        const m = map.fetch
        if (m !== undefined && m.errCode !== undefined) return fail(m.stderr ?? '', m.errCode)
        return ok('')
      }
      if (a.includes('rev-list')) {
        const m = map.revList
        if (m === undefined) return ok('0\t0\n')
        if (m.errCode !== undefined) return fail(m.stderr ?? '', m.errCode)
        return ok(m.stdout ?? '0\t0\n')
      }
      cb(null, { stdout: '', stderr: '' })
    }
  }

  it('纯函数：parseLeftRightCount 解析 "ahead<TAB>behind"；countPorcelain 数非空行', () => {
    expect(parseLeftRightCount('2\t1\n')).toEqual({ ahead: 2, behind: 1 })
    expect(parseLeftRightCount('0\t0')).toEqual({ ahead: 0, behind: 0 })
    expect(parseLeftRightCount('garbage')).toEqual({ ahead: 0, behind: 0 })
    expect(countPorcelain('?? a\n M b\n\n')).toBe(2)
    expect(countPorcelain('')).toBe(0)
  })

  it('对齐态：rev-parse/status/fetch/rev-list 四步全绿 → ahead=behind=dirty=0 且非离线', async () => {
    const dir = makeMirrorDir(tempRoot(), 's1')
    implByArgs({ revParse: { stdout: 'feature/x\n' } })
    const s = await mirrorStatus(dir, specKey)
    expect(s).toEqual({
      branch: 'feature/x',
      dirtyCount: 0,
      ahead: 0,
      behind: 0,
      newBranch: false,
      offline: false
    })
    // 四步调用顺序与参数形态
    expect(state.calls).toHaveLength(4)
    expect(state.calls[0]!.args).toEqual(['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'])
    expect(state.calls[1]!.args).toEqual(['-C', dir, 'status', '--porcelain'])
    expect(state.calls[2]!.args).toEqual(['-C', dir, 'fetch', 'origin'])
    expect(state.calls[3]!.args).toEqual([
      '-C',
      dir,
      'rev-list',
      '--left-right',
      '--count',
      'HEAD...origin/feature/x'
    ])
    expect((state.calls[2]!.opts['env'] as Record<string, string>)['GIT_SSH_COMMAND']).toContain('ssh -i')
  })

  it('分叉+脏工作区：rev-list "3\\t2"、porcelain 两行 → ahead/behind/dirtyCount 如实', async () => {
    const dir = makeMirrorDir(tempRoot(), 's2')
    implByArgs({ status: { stdout: '?? junk\n M src/a.java\n' }, revList: { stdout: '3\t2\n' } })
    const s = await mirrorStatus(dir, specKey)
    expect(s.branch).toBe('master')
    expect(s.dirtyCount).toBe(2)
    expect(s.ahead).toBe(3)
    expect(s.behind).toBe(2)
    expect(s.offline).toBe(false)
    expect(s.newBranch).toBe(false)
  })

  it('fetch 失败（断网）→ offline=true + 诊断尾部；本地层（branch/dirty）照常返回', async () => {
    const dir = makeMirrorDir(tempRoot(), 's3')
    implByArgs({
      status: { stdout: ' M x\n' },
      fetch: { errCode: 128, stderr: 'ssh: connect to host 100.99.205.96 port 22: Connection timed out' }
    })
    const s = await mirrorStatus(dir, specKey)
    expect(s.branch).toBe('master')
    expect(s.dirtyCount).toBe(1)
    expect(s.offline).toBe(true)
    expect(s.message).toContain('Connection timed out')
    expect(s.ahead).toBeNull()
    expect(s.behind).toBeNull()
  })

  it('fetch 成功而 rev-list 失败（远端无同名分支）→ newBranch=true，不算离线', async () => {
    const dir = makeMirrorDir(tempRoot(), 's4')
    implByArgs({
      revList: { errCode: 128, stderr: "fatal: ambiguous argument 'HEAD...origin/wip': unknown revision" }
    })
    const s = await mirrorStatus(dir, specKey)
    expect(s.newBranch).toBe(true)
    expect(s.offline).toBe(false)
    expect(s.ahead).toBeNull()
    expect(s.behind).toBeNull()
  })

  it('.git 缺失 → gitFailed（与 sync/push 同守卫），不发起任何 git', async () => {
    const root = tempRoot()
    const dir = join(root, 'not-a-repo')
    mkdirSync(dir, { recursive: true })
    await expect(mirrorStatus(dir, specKey)).rejects.toMatchObject({ code: 'gitFailed' })
    expect(state.calls).toHaveLength(0)
  })

  it('detached HEAD：不与 origin/HEAD 比较，返回 ahead=behind=null 且 newBranch=false', async () => {
    const dir = makeMirrorDir(tempRoot(), 's5')
    implByArgs({ revParse: { stdout: 'HEAD\n' } })
    const s = await mirrorStatus(dir, specKey)
    expect(s).toEqual({
      branch: 'HEAD',
      dirtyCount: 0,
      ahead: null,
      behind: null,
      newBranch: false,
      offline: false
    })
    expect(state.calls).toHaveLength(3) // rev-parse, status, fetch；不调用 rev-list
  })
})

describe('review-gate 回归（路径穿越/无D盘/故障转移密码/脱敏/失败清理）', () => {
  it('defaultMirrorRoot：Windows 无 D 盘时回退 homeDir', () => {
    expect(
      defaultMirrorRoot({ platform: () => 'win32', homeDir: () => 'C:\\Users\\me', hasDrive: () => false })
    ).toBe(join('C:\\Users\\me', 'WorkWithAI', 'mirrors'))
  })

  it('mirrorDirFor：拒绝 . / .. / 根目录路径穿越，并支持 suffix 消歧', () => {
    expect(() => mirrorDirFor('D:\\mirrors', '..')).toThrow(MirrorError)
    expect(() => mirrorDirFor('D:\\mirrors', '/a/b/..')).toThrow(MirrorError)
    expect(() => mirrorDirFor('D:\\mirrors', '/')).toThrow(MirrorError)
    expect(mirrorDirFor('D:\\mirrors', '/srv/app', 'abc12345')).toBe(join('D:\\mirrors', 'app-abc12345'))
  })

  it('密码认证故障转移：通过 -c url.<active>.insteadOf=<primary> 透明改拨，且输出脱敏密码', async () => {
    const dir = join(tempRoot(), 'pw-failover')
    mkdirSync(join(dir, '.git'), { recursive: true })
    state.impl = (_cmd, _args, cb) => {
      const e = new Error("plink -batch -P 22 -pw 's3cr3t' failed: s3cr3t") as Error & {
        code?: number
        stderr?: string
      }
      e.code = 1
      e.stderr = "plink -batch -P 22 -pw 's3cr3t' failed: s3cr3t"
      cb(e)
    }
    const r = await syncMirror(
      dir,
      { host: '100.99.205.96', port: 22, user: 'lht', password: 's3cr3t', activeHost: '2001:db8::1' },
      { whichPlink: async () => 'plink' }
    )
    expect(state.calls[0]!.args).toEqual([
      '-c',
      'url.lht@[2001:db8::1]:.insteadOf=lht@100.99.205.96:',
      '-C',
      dir,
      'pull',
      '--rebase'
    ])
    expect(r.output).not.toContain('s3cr3t')
    expect(r.output).toContain('-pw ***')
  })

  it('createMirror：clone 失败或 config 失败时清理半成品目录，允许重试', async () => {
    const root = tempRoot()
    const dir = join(root, 'partial')
    let callIdx = 0
    state.impl = (_cmd, _args, cb) => {
      callIdx++
      if (callIdx === 1) {
        mkdirSync(join(dir, '.git'), { recursive: true })
        cb(null, { stdout: '', stderr: '' })
      } else {
        const e = new Error('config failed') as Error & { code?: number; stderr?: string }
        e.code = 1
        e.stderr = 'config failed'
        cb(e)
      }
    }
    await expect(createMirror({ remotePath: '/srv/partial', spec: specKey, dir })).rejects.toMatchObject({
      code: 'gitFailed'
    })
    expect(existsSync(dir)).toBe(false)
  })
})
