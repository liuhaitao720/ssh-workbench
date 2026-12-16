/**
 * Git 工作台抽象执行端口与本地/远端实现（仅依赖 Node 标准库 + shared/git-workbench）。
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  isSafeWorkbenchPath,
  WORKBENCH_MAX_DIFF_BYTES,
  type GitOperationState
} from '../../shared/git-workbench'

export interface WorkbenchGitRunner {
  run(args: string[], opts?: { stdin?: string }): Promise<string>
  readFile(relPath: string, maxBytes: number): Promise<{ content: string; binary: boolean; truncated: boolean }>
  writeFile(relPath: string, content: string): Promise<void>
  detectOperation(): Promise<GitOperationState | null>
}

export function posixQuoteArg(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`
}

function resolveInside(repoDir: string, relPath: string): string {
  if (!isSafeWorkbenchPath(relPath)) throw new Error(`git-workbench: unsafe path (${relPath})`)
  const root = resolve(repoDir)
  const full = resolve(root, relPath)
  if (full !== root && !full.startsWith(`${root}/`) && !full.startsWith(`${root}\\`)) {
    throw new Error(`git-workbench: path escapes repo (${relPath})`)
  }
  return full
}

function parseOperationFromFlags(flags: string): GitOperationState | null {
  const tokens = new Set(flags.split(/\s+/).filter(Boolean))
  if (tokens.has('MERGE_HEAD')) return { kind: 'merge', branch: null }
  if (tokens.has('REBASE_MERGE') || tokens.has('REBASE_APPLY')) return { kind: 'rebase', branch: null }
  if (tokens.has('CHERRY_PICK_HEAD')) return { kind: 'cherry_pick', branch: null }
  if (tokens.has('REVERT_HEAD')) return { kind: 'revert', branch: null }
  if (tokens.has('BISECT_LOG')) return { kind: 'bisect', branch: null }
  return null
}

/** 本地 Node Runner（使用 spawn 支持 stdin 传入 patch，不经 shell，路径安全） */
export function createLocalWorkbenchRunner(
  repoDir: string,
  env?: Record<string, string>
): WorkbenchGitRunner {
  const run = (args: string[], opts?: { stdin?: string }): Promise<string> =>
    new Promise((resolvePromise, reject) => {
      const child = spawn('git', ['-C', repoDir, '--no-pager', ...args], {
        env: env !== undefined ? env : process.env,
        stdio: ['pipe', 'pipe', 'pipe']
      })
      const outChunks: Buffer[] = []
      const errChunks: Buffer[] = []
      let outLen = 0
      const limit = WORKBENCH_MAX_DIFF_BYTES * 4

      child.stdout.on('data', (chunk: Buffer) => {
        if (outLen < limit) {
          outChunks.push(chunk)
          outLen += chunk.length
        }
      })
      child.stderr.on('data', (chunk: Buffer) => errChunks.push(chunk))
      child.on('error', reject)
      child.on('close', (code) => {
        if (code !== 0) {
          const msg = Buffer.concat(errChunks).toString('utf8').trim()
          reject(new Error(msg !== '' ? msg : `git exit ${code ?? -1}`))
          return
        }
        resolvePromise(Buffer.concat(outChunks).toString('utf8'))
      })
      if (opts?.stdin !== undefined) {
        child.stdin.write(opts.stdin, 'utf8')
      }
      child.stdin.end()
    })

  return {
    run,
    async readFile(relPath, maxBytes) {
      const full = resolveInside(repoDir, relPath)
      const buf = readFileSync(full)
      const truncated = buf.length > maxBytes
      const slice = truncated ? buf.subarray(0, maxBytes) : buf
      const binary = slice.includes(0)
      return { content: binary ? '' : slice.toString('utf8'), binary, truncated }
    },
    async writeFile(relPath, content) {
      const full = resolveInside(repoDir, relPath)
      writeFileSync(full, content, 'utf8')
    },
    async detectOperation() {
      const gitDirRaw = (await run(['rev-parse', '--git-dir']).catch(() => '')).trim()
      if (gitDirRaw === '') return null
      const gitDir = resolve(repoDir, gitDirRaw)
      if (existsSync(join(gitDir, 'MERGE_HEAD'))) return { kind: 'merge', branch: null }
      if (existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'))) {
        return { kind: 'rebase', branch: null }
      }
      if (existsSync(join(gitDir, 'CHERRY_PICK_HEAD'))) return { kind: 'cherry_pick', branch: null }
      if (existsSync(join(gitDir, 'REVERT_HEAD'))) return { kind: 'revert', branch: null }
      if (existsSync(join(gitDir, 'BISECT_LOG'))) return { kind: 'bisect', branch: null }
      return null
    }
  }
}

export type RemoteExecFn = (
  cmd: string
) => Promise<{ code: number; stdout: string; stderr: string }>

/** 远端 SSH Runner（支持 base64 stdin 传 patch 与单次复合命令检测操作态） */
export function createRemoteWorkbenchRunner(
  repoDir: string,
  exec: RemoteExecFn
): WorkbenchGitRunner {
  const run = async (args: string[], opts?: { stdin?: string }): Promise<string> => {
    const gitCmd = `git -C ${posixQuoteArg(repoDir)} --no-pager ${args.map(posixQuoteArg).join(' ')}`
    let full = gitCmd
    if (opts?.stdin !== undefined) {
      const b64 = Buffer.from(opts.stdin, 'utf8').toString('base64')
      full = `printf %s ${posixQuoteArg(b64)} | base64 -d | ${gitCmd}`
    }
    const r = await exec(`bash -lc ${posixQuoteArg(full)}`)
    if (r.code !== 0) {
      throw new Error(r.stderr.trim() !== '' ? r.stderr.trim() : `git exit ${r.code}`)
    }
    return r.stdout
  }

  return {
    run,
    async readFile(relPath, maxBytes) {
      if (!isSafeWorkbenchPath(relPath)) throw new Error(`git-workbench: unsafe path (${relPath})`)
      const target = `${repoDir.replace(/\/+$/, '')}/${relPath}`
      const script = `if [ ! -f ${posixQuoteArg(target)} ]; then exit 2; fi; head -c ${maxBytes + 1} ${posixQuoteArg(target)} | base64`
      const r = await exec(`bash -lc ${posixQuoteArg(script)}`)
      if (r.code !== 0) throw new Error(r.stderr.trim() || `read remote file failed (${relPath})`)
      const buf = Buffer.from(r.stdout.replace(/\s+/g, ''), 'base64')
      const truncated = buf.length > maxBytes
      const slice = truncated ? buf.subarray(0, maxBytes) : buf
      const binary = slice.includes(0)
      return { content: binary ? '' : slice.toString('utf8'), binary, truncated }
    },
    async writeFile(relPath, content) {
      if (!isSafeWorkbenchPath(relPath)) throw new Error(`git-workbench: unsafe path (${relPath})`)
      const target = `${repoDir.replace(/\/+$/, '')}/${relPath}`
      const b64 = Buffer.from(content, 'utf8').toString('base64')
      const script = `printf %s ${posixQuoteArg(b64)} | base64 -d > ${posixQuoteArg(target)}`
      const r = await exec(`bash -lc ${posixQuoteArg(script)}`)
      if (r.code !== 0) throw new Error(r.stderr.trim() || `write remote file failed (${relPath})`)
    },
    async detectOperation() {
      const script = [
        `gd=$(git -C ${posixQuoteArg(repoDir)} rev-parse --git-dir 2>/dev/null) || exit 0`,
        `case "$gd" in /*) ;; *) gd=${posixQuoteArg(repoDir)}/"$gd" ;; esac`,
        `for f in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do [ -e "$gd/$f" ] && printf '%s ' "$f"; done`,
        `[ -d "$gd/rebase-merge" ] && printf 'REBASE_MERGE '`,
        `[ -d "$gd/rebase-apply" ] && printf 'REBASE_APPLY '`
      ].join('; ')
      const r = await exec(`bash -lc ${posixQuoteArg(script)}`)
      return r.code === 0 ? parseOperationFromFlags(r.stdout) : null
    }
  }
}
