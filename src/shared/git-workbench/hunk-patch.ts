/**
 * 单 Hunk Patch 构造器（供 `git apply --cached` / `git apply -R` 实现 Hunk 级暂存与回退）。
 */
import type { WorkbenchDiffHunk } from './types'

/**
 * 将单个 WorkbenchDiffHunk 构造成标准 unified diff patch 字符串。
 * 调用方可直接通过 stdin 传给 `git apply --unidiff-zero [--cached] [-R]`。
 */
export function buildHunkPatch(path: string, hunk: WorkbenchDiffHunk): string {
  const bodyLines = hunk.lines.map((l) => {
    if (l.type === 'add') return `+${l.text}`
    if (l.type === 'del') return `-${l.text}`
    return ` ${l.text}`
  })

  const headerLine = hunk.header.startsWith('@@')
    ? hunk.header
    : `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`

  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    headerLine,
    ...bodyLines,
    ''
  ].join('\n')
}
