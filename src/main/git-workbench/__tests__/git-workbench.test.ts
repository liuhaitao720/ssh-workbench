import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyConflictResolution,
  computeWordDiff,
  parseConflictBlocks,
  parsePorcelainZ,
  type BranchDiffResult,
  type CheckpointInfo,
  type WorkbenchDiffDetail,
  type WorkbenchStatusSummary
} from '../../../shared/git-workbench'
import { createLocalWorkbenchRunner, invokeGitWorkbench } from '../index'

const dirs: string[] = []

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cwb-gw-v3-'))
  dirs.push(dir)
  const git = (args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
  git(['init', '-b', 'main'])
  git(['config', 'user.name', 'Test'])
  git(['config', 'user.email', 'test@example.com'])
  writeFileSync(
    join(dir, 'app.ts'),
    ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7', 'line8', 'line9', 'line10'].join('\n') + '\n'
  )
  git(['add', '-A'])
  git(['commit', '-m', 'init'])
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('git-workbench core pure parsers', () => {
  it('parsePorcelainZ 识别冲突、MM 双态、未跟踪、重命名与中文路径', () => {
    const out = [
      'UU src/conflict.ts',
      'MM src/both.ts',
      '?? docs/使用说明.md',
      'R  src/new name.ts\0src/old name.ts',
      ''
    ].join('\0')
    const files = parsePorcelainZ(out)
    expect(files).toHaveLength(4)
    expect(files[0]).toMatchObject({ path: 'src/conflict.ts', status: 'C', conflict: true })
    expect(files[1]).toMatchObject({ path: 'src/both.ts', status: 'M', staged: true, unstaged: true })
    expect(files[2]).toMatchObject({ path: 'docs/使用说明.md', status: 'U', staged: false, unstaged: true })
    expect(files[3]).toMatchObject({ path: 'src/new name.ts', oldPath: 'src/old name.ts', status: 'R' })
  })

  it('computeWordDiff 精确高亮行内变化词', () => {
    const { oldSpans, newSpans } = computeWordDiff('return null', 'throw new AuthError()')
    expect(oldSpans.some((s) => s.changed && s.text.includes('null'))).toBe(true)
    expect(newSpans.some((s) => s.changed && s.text.includes('AuthError'))).toBe(true)
  })

  it('parseConflictBlocks + applyConflictResolution 支持 ours/theirs/both', () => {
    const text = [
      'top',
      '<<<<<<< HEAD',
      'const a = 1',
      '=======',
      'const a = 2',
      '>>>>>>> main',
      'bottom'
    ].join('\n')
    const blocks = parseConflictBlocks(text)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.oursLines).toEqual(['const a = 1'])
    expect(blocks[0]!.theirsLines).toEqual(['const a = 2'])

    const r = applyConflictResolution(text, 0, 'both')
    expect(r).not.toBeNull()
    expect(r!.remainingConflicts).toBe(0)
    expect(r!.nextContent).toBe(['top', 'const a = 1', 'const a = 2', 'bottom'].join('\n'))
  })
})

describe('git-workbench service real repo integration', () => {
  it('未跟踪中文文件预览 + MM 状态 Staged/Unstaged 真分离', async () => {
    const dir = makeRepo()
    const runner = createLocalWorkbenchRunner(dir)

    writeFileSync(join(dir, '中文说明.md'), '# 标题\n内容行\n', 'utf8')
    const lines = readFileSync(join(dir, 'app.ts'), 'utf8').split('\n')
    lines[0] = 'line1-staged'
    writeFileSync(join(dir, 'app.ts'), lines.join('\n'))
    execFileSync('git', ['-C', dir, 'add', 'app.ts'])
    lines[9] = 'line10-unstaged'
    writeFileSync(join(dir, 'app.ts'), lines.join('\n'))

    const sumRes = await invokeGitWorkbench(runner, 'statusSummary')
    expect(sumRes.ok).toBe(true)
    const sum = sumRes.data as WorkbenchStatusSummary
    expect(sum.files.find((f) => f.path === '中文说明.md')?.status).toBe('U')
    expect(sum.files.find((f) => f.path === 'app.ts')).toMatchObject({ staged: true, unstaged: true })

    const uRes = await invokeGitWorkbench(runner, 'readFileDiff', {
      path: '中文说明.md',
      scope: 'untracked',
      status: 'U'
    })
    expect(uRes.ok).toBe(true)
    const uDetail = uRes.data as WorkbenchDiffDetail
    expect(uDetail.hunks[0]!.lines.map((l) => l.text)).toEqual(['# 标题', '内容行'])

    const sRes = await invokeGitWorkbench(runner, 'readFileDiff', {
      path: 'app.ts',
      scope: 'staged',
      status: 'M'
    })
    const wRes = await invokeGitWorkbench(runner, 'readFileDiff', {
      path: 'app.ts',
      scope: 'unstaged',
      status: 'M'
    })
    const sText = (sRes.data as WorkbenchDiffDetail).hunks.flatMap((h) => h.lines.map((l) => l.text)).join('\n')
    const wText = (wRes.data as WorkbenchDiffDetail).hunks.flatMap((h) => h.lines.map((l) => l.text)).join('\n')
    expect(sText).toContain('line1-staged')
    expect(sText).not.toContain('line10-unstaged')
    expect(wText).toContain('line10-unstaged')
    expect(wText).not.toContain('line1-staged')
  })

  it('Hunk 级 Stage 与 Revert 精确作用于单个 Hunk', async () => {
    const dir = makeRepo()
    const runner = createLocalWorkbenchRunner(dir)
    const lines = readFileSync(join(dir, 'app.ts'), 'utf8').split('\n')
    lines[0] = 'line1-edited'
    lines[9] = 'line10-edited'
    writeFileSync(join(dir, 'app.ts'), lines.join('\n'))

    const dRes = await invokeGitWorkbench(runner, 'readFileDiff', {
      path: 'app.ts',
      scope: 'unstaged',
      status: 'M'
    })
    const detail = dRes.data as WorkbenchDiffDetail
    expect(detail.hunks.length).toBe(2)

    const stRes = await invokeGitWorkbench(runner, 'stageHunk', {
      path: 'app.ts',
      hunk: detail.hunks[0]
    })
    expect(stRes.ok).toBe(true)

    const rvRes = await invokeGitWorkbench(runner, 'revertHunk', {
      path: 'app.ts',
      hunk: detail.hunks[1]
    })
    expect(rvRes.ok).toBe(true)

    const after = readFileSync(join(dir, 'app.ts'), 'utf8')
    expect(after).toContain('line1-edited')
    expect(after).toContain('line10')
    expect(after).not.toContain('line10-edited')
  })

  it('真实合并冲突检测、块级解决与 Continue', async () => {
    const dir = makeRepo()
    const runner = createLocalWorkbenchRunner(dir)
    const git = (args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })

    git(['switch', '-c', 'feat'])
    writeFileSync(join(dir, 'app.ts'), 'from-feat\n')
    git(['commit', '-am', 'feat change'])

    git(['switch', 'main'])
    writeFileSync(join(dir, 'app.ts'), 'from-main\n')
    git(['commit', '-am', 'main change'])

    expect(() => git(['merge', 'feat'])).toThrow()

    const sum = (await invokeGitWorkbench(runner, 'statusSummary')).data as WorkbenchStatusSummary
    expect(sum.operation?.kind).toBe('merge')
    expect(sum.conflictCount).toBe(1)

    const diff = (
      await invokeGitWorkbench(runner, 'readFileDiff', { path: 'app.ts', scope: 'unstaged', status: 'C' })
    ).data as WorkbenchDiffDetail
    expect(diff.conflicts).toHaveLength(1)

    const resolved = await invokeGitWorkbench(runner, 'resolveConflict', {
      path: 'app.ts',
      blockIndex: 0,
      choice: 'theirs'
    })
    expect(resolved).toMatchObject({ ok: true, data: { remainingConflicts: 0, autoStaged: true } })

    const cont = await invokeGitWorkbench(runner, 'operationContinue')
    expect(cont.ok).toBe(true)
    expect(readFileSync(join(dir, 'app.ts'), 'utf8').trim()).toBe('from-feat')
  })

  it('PR 分支聚合 Diff + 无侵入 Checkpoint + Reset --soft', async () => {
    const dir = makeRepo()
    const runner = createLocalWorkbenchRunner(dir)
    const git = (args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })

    git(['switch', '-c', 'feat/pr'])
    writeFileSync(join(dir, 'app.ts'), 'v2\n')
    git(['commit', '-am', 'c1'])
    writeFileSync(join(dir, 'extra.ts'), 'export const x = 1\n')
    git(['add', 'extra.ts'])
    git(['commit', '-m', 'c2'])

    const pr = (await invokeGitWorkbench(runner, 'branchDiff', { baseRef: 'main' })).data as BranchDiffResult
    expect(pr.commits).toBe(2)
    expect(pr.files.map((f) => f.path).sort()).toEqual(['app.ts', 'extra.ts'])

    writeFileSync(join(dir, 'app.ts'), 'good-state\n')
    const cp = (await invokeGitWorkbench(runner, 'createCheckpoint', { label: '第1轮前' })).data as CheckpointInfo
    expect(cp.ref.startsWith('refs/cwb/checkpoints/')).toBe(true)
    expect(execFileSync('git', ['-C', dir, 'stash', 'list']).toString().trim()).toBe('')

    writeFileSync(join(dir, 'app.ts'), 'broken-state\n')
    const rst = await invokeGitWorkbench(runner, 'restoreCheckpoint', { ref: cp.ref })
    expect(rst.ok).toBe(true)
    expect(readFileSync(join(dir, 'app.ts'), 'utf8')).toBe('good-state\n')

    const soft = await invokeGitWorkbench(runner, 'resetSoft', { target: 'HEAD~1' })
    expect(soft.ok).toBe(true)
    const logCount = execFileSync('git', ['-C', dir, 'rev-list', '--count', 'main..HEAD']).toString().trim()
    expect(logCount).toBe('1')
  })
})
