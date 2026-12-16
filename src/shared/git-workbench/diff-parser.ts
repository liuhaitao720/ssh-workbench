/**
 * Unified Diff 解析与未跟踪新建文件预览构造（纯 TS）。
 */
import type { DiffScope, WorkbenchDiffDetail, WorkbenchDiffHunk, WorkbenchFileStatus } from './types'

export const WORKBENCH_MAX_DIFF_BYTES = 2 * 1024 * 1024
export const WORKBENCH_MAX_DIFF_LINES = 4_000
export const WORKBENCH_MAX_UNTRACKED_BYTES = 512 * 1024

export function parseWorkbenchUnifiedDiff(out: string): {
  hunks: WorkbenchDiffHunk[]
  binary: boolean
  truncated: boolean
} {
  if (/^Binary files .* differ$/m.test(out) || out.includes('\nBinary files ')) {
    return { hunks: [], binary: true, truncated: false }
  }
  const hunks: WorkbenchDiffHunk[] = []
  let current: WorkbenchDiffHunk | null = null
  let oldNo = 0
  let newNo = 0
  let lineCount = 0
  let truncated = false

  for (const raw of out.split('\n')) {
    if (truncated) break
    if (raw.startsWith('@@')) {
      const m = /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw)
      if (m !== null) {
        const oldStart = Number(m[1])
        const oldLines = m[2] !== undefined ? Number(m[2]) : 1
        const newStart = Number(m[3])
        const newLines = m[4] !== undefined ? Number(m[4]) : 1
        oldNo = oldStart
        newNo = newStart
        current = { header: raw, oldStart, oldLines, newStart, newLines, lines: [] }
        hunks.push(current)
        continue
      }
    }
    if (current === null) continue
    if (raw.startsWith('+')) {
      current.lines.push({ type: 'add', newNo, text: raw.slice(1) })
      newNo += 1
    } else if (raw.startsWith('-')) {
      current.lines.push({ type: 'del', oldNo, text: raw.slice(1) })
      oldNo += 1
    } else if (raw.startsWith('\\')) {
      continue
    } else if (raw.length > 0) {
      current.lines.push({ type: 'ctx', oldNo, newNo, text: raw.slice(1) })
      oldNo += 1
      newNo += 1
    }
    lineCount += 1
    if (lineCount >= WORKBENCH_MAX_DIFF_LINES) truncated = true
  }

  return { hunks, binary: false, truncated }
}

export function buildDiffDetail(
  path: string,
  status: WorkbenchFileStatus,
  scope: DiffScope | 'branch' | 'commit',
  rawDiff: string
): WorkbenchDiffDetail {
  const clipped = rawDiff.length > WORKBENCH_MAX_DIFF_BYTES
  const parsed = parseWorkbenchUnifiedDiff(
    clipped ? rawDiff.slice(0, WORKBENCH_MAX_DIFF_BYTES) : rawDiff
  )
  return {
    path,
    status,
    scope,
    binary: parsed.binary,
    truncated: parsed.truncated || clipped,
    hunks: parsed.hunks
  }
}

/** 将未跟踪文本内容构造成单 Hunk 全新增预览详情 */
export function buildUntrackedPreviewDetail(
  path: string,
  content: string,
  opts?: { binary?: boolean; truncated?: boolean }
): WorkbenchDiffDetail {
  if (opts?.binary === true) {
    return {
      path,
      status: 'U',
      scope: 'untracked',
      binary: true,
      truncated: false,
      hunks: []
    }
  }
  const rawLines = content.replace(/\r\n/g, '\n').split('\n')
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop()
  const truncated = opts?.truncated === true || rawLines.length > WORKBENCH_MAX_DIFF_LINES
  const shown = rawLines.slice(0, WORKBENCH_MAX_DIFF_LINES)
  const hunk: WorkbenchDiffHunk = {
    header: `@@ -0,0 +1,${shown.length} @@ (新文件预览)`,
    oldStart: 0,
    oldLines: 0,
    newStart: 1,
    newLines: shown.length,
    lines: shown.map((text, idx) => ({ type: 'add', newNo: idx + 1, text }))
  }
  return {
    path,
    status: 'U',
    scope: 'untracked',
    binary: false,
    truncated,
    hunks: shown.length > 0 ? [hunk] : []
  }
}
