/**
 * Diff、状态聚合、未跟踪预览与 PR 分支聚合对比服务。
 */
import {
  annotateHunkWordDiff,
  branchDiffNameStatusArgs,
  branchDiffNumstatArgs,
  branchFileDiffArgs,
  buildDiffDetail,
  buildUntrackedPreviewDetail,
  fileDiffArgs,
  isSafeWorkbenchPath,
  isSafeWorkbenchRef,
  mergeFileStats,
  numstatArgs,
  parseConflictBlocks,
  parseNumstatZ,
  parsePorcelainZ,
  statusPorcelainZArgs,
  withSafeGitArgs,
  WORKBENCH_MAX_UNTRACKED_BYTES,
  type BranchDiffResult,
  type DiffScope,
  type WorkbenchDiffDetail,
  type WorkbenchFileStatus,
  type WorkbenchStatusSummary
} from '../../shared/git-workbench'
import type { WorkbenchGitRunner } from './runner'

export async function getStatusSummary(runner: WorkbenchGitRunner): Promise<WorkbenchStatusSummary> {
  const [branchRaw, porcelain, unstagedNum, stagedNum, operation, abRaw] = await Promise.all([
    runner.run(withSafeGitArgs(['branch', '--show-current'])).catch(() => ''),
    runner.run(statusPorcelainZArgs()),
    runner.run(numstatArgs(false)).catch(() => ''),
    runner.run(numstatArgs(true)).catch(() => ''),
    runner.detectOperation(),
    runner.run(withSafeGitArgs(['rev-list', '--left-right', '--count', '@{u}...HEAD'])).catch(() => '')
  ])

  let branch = branchRaw.trim()
  let detached = false
  if (branch === '') {
    const short = (await runner.run(withSafeGitArgs(['rev-parse', '--short', 'HEAD'])).catch(() => '')).trim()
    branch = short !== '' ? `HEAD (${short})` : 'HEAD'
    detached = true
  }

  let behind = 0
  let ahead = 0
  const abParts = abRaw.trim().split(/\s+/)
  if (abParts.length >= 2) {
    behind = Number(abParts[0]) || 0
    ahead = Number(abParts[1]) || 0
  }

  const parsedFiles = mergeFileStats(
    parsePorcelainZ(porcelain),
    parseNumstatZ(unstagedNum),
    parseNumstatZ(stagedNum)
  )
  const conflictCount = parsedFiles.filter((f) => f.conflict).length

  return { branch, detached, ahead, behind, operation, conflictCount, files: parsedFiles }
}

/** 读取单文件 Diff（支持 staged / unstaged / untracked，以及冲突块解析与 Word-Diff） */
export async function readFileDiff(
  runner: WorkbenchGitRunner,
  path: string,
  scope: DiffScope,
  status: WorkbenchFileStatus,
  contextLines = 3
): Promise<WorkbenchDiffDetail> {
  if (!isSafeWorkbenchPath(path)) throw new Error('git-workbench: invalid path')

  if (scope === 'untracked' || status === 'U') {
    const file = await runner.readFile(path, WORKBENCH_MAX_UNTRACKED_BYTES)
    return buildUntrackedPreviewDetail(path, file.content, {
      binary: file.binary,
      truncated: file.truncated
    })
  }

  const raw = await runner.run(fileDiffArgs(path, scope === 'staged', contextLines))
  const detail = buildDiffDetail(path, status, scope, raw)
  detail.hunks = detail.hunks.map((h) => ({ ...h, lines: annotateHunkWordDiff(h.lines) }))

  if (status === 'C') {
    const file = await runner.readFile(path, WORKBENCH_MAX_UNTRACKED_BYTES).catch(() => null)
    if (file !== null && !file.binary) {
      detail.conflicts = parseConflictBlocks(file.content)
    }
  }
  return detail
}

/** 解析 `git diff --name-status -z base...head` */
function parseBranchNameStatusZ(
  stdout: string
): Array<{ path: string; oldPath?: string; status: WorkbenchFileStatus }> {
  if (stdout === '') return []
  const tokens = stdout.split('\0')
  const out: Array<{ path: string; oldPath?: string; status: WorkbenchFileStatus }> = []
  for (let i = 0; i < tokens.length; i++) {
    const st = tokens[i]
    if (st === undefined || st === '') continue
    const code = st[0]
    if (code === 'R' || code === 'C') {
      const oldPath = tokens[i + 1]
      const newPath = tokens[i + 2]
      i += 2
      if (newPath !== undefined && newPath !== '') {
        out.push({ path: newPath, ...(oldPath !== undefined ? { oldPath } : {}), status: 'R' })
      }
    } else {
      const p = tokens[i + 1]
      i += 1
      if (p !== undefined && p !== '') {
        const mapped: WorkbenchFileStatus =
          code === 'A' ? 'A' : code === 'D' ? 'D' : 'M'
        out.push({ path: p, status: mapped })
      }
    }
  }
  return out
}

/** 分支相对基线分支的 PR 聚合 Diff 清单 */
export async function getBranchDiff(
  runner: WorkbenchGitRunner,
  baseRef: string,
  headRef = 'HEAD'
): Promise<BranchDiffResult> {
  if (!isSafeWorkbenchRef(baseRef) || !isSafeWorkbenchRef(headRef)) {
    throw new Error('git-workbench: invalid branch ref')
  }
  const [nameStatus, numstat, countRaw] = await Promise.all([
    runner.run(branchDiffNameStatusArgs(baseRef, headRef)),
    runner.run(branchDiffNumstatArgs(baseRef, headRef)).catch(() => ''),
    runner.run(withSafeGitArgs(['rev-list', '--count', `${baseRef}..${headRef}`])).catch(() => '0')
  ])
  const stats = parseNumstatZ(numstat)
  const files = parseBranchNameStatusZ(nameStatus).map((f) => {
    const s = stats.get(f.path)
    return s !== undefined ? { ...f, add: s.add, del: s.del } : f
  })
  return { baseRef, headRef, commits: Number(countRaw.trim()) || 0, files }
}

/** 分支聚合对比中的单文件 Diff */
export async function readBranchFileDiff(
  runner: WorkbenchGitRunner,
  baseRef: string,
  path: string,
  headRef = 'HEAD'
): Promise<WorkbenchDiffDetail> {
  if (!isSafeWorkbenchRef(baseRef) || !isSafeWorkbenchRef(headRef) || !isSafeWorkbenchPath(path)) {
    throw new Error('git-workbench: invalid branch file diff args')
  }
  const raw = await runner.run(branchFileDiffArgs(baseRef, path, headRef))
  const detail = buildDiffDetail(path, 'M', 'branch', raw)
  detail.hunks = detail.hunks.map((h) => ({ ...h, lines: annotateHunkWordDiff(h.lines) }))
  return detail
}

/** 提取已暂存（若空则回落工作区）变更摘要，用于与 AI 交互生成 Commit Message */
export async function getStagedSummaryForAi(
  runner: WorkbenchGitRunner,
  maxChars = 6000
): Promise<{ staged: boolean; stat: string; diff: string }> {
  const stagedStat = (await runner.run(withSafeGitArgs(['diff', '--cached', '--stat'])).catch(() => '')).trim()
  const useStaged = stagedStat !== ''
  const stat = useStaged
    ? stagedStat
    : (await runner.run(withSafeGitArgs(['diff', '--stat'])).catch(() => '')).trim()
  const rawDiff = await runner
    .run(withSafeGitArgs(['diff', ...(useStaged ? ['--cached'] : []), '--no-color', '-U2']))
    .catch(() => '')
  const diff = rawDiff.length > maxChars ? `${rawDiff.slice(0, maxChars)}\n... (已截断)` : rawDiff
  return { staged: useStaged, stat, diff }
}
