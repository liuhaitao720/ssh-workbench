/**
 * Git 合并冲突标记（<<<<<<< / ======= / >>>>>>>）解析与块级解决（纯 TS）。
 */
import type { ConflictBlock, ConflictChoice } from './types'

const MARK_START = /^<{7}(?: (.*))?$/
const MARK_MID = /^={7}$/
const MARK_END = /^>{7}(?: (.*))?$/

/** 解析文件内容中的所有冲突块（行号均为 1-based） */
export function parseConflictBlocks(content: string): ConflictBlock[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const blocks: ConflictBlock[] = []
  let i = 0

  while (i < lines.length) {
    const startMatch = MARK_START.exec(lines[i]!)
    if (startMatch === null) {
      i++
      continue
    }
    const startLine = i + 1
    const oursLabel = (startMatch[1] ?? 'HEAD').trim()
    const oursLines: string[] = []
    const theirsLines: string[] = []
    let theirsLabel = 'INCOMING'
    let phase: 'ours' | 'theirs' = 'ours'
    let closed = false

    i++
    while (i < lines.length) {
      const ln = lines[i]!
      if (phase === 'ours' && MARK_MID.test(ln)) {
        phase = 'theirs'
        i++
        continue
      }
      const endMatch = phase === 'theirs' ? MARK_END.exec(ln) : null
      if (endMatch !== null) {
        theirsLabel = (endMatch[1] ?? 'INCOMING').trim()
        blocks.push({
          index: blocks.length,
          startLine,
          endLine: i + 1,
          oursLabel,
          theirsLabel,
          oursLines,
          theirsLines
        })
        closed = true
        i++
        break
      }
      if (phase === 'ours') oursLines.push(ln)
      else theirsLines.push(ln)
      i++
    }
    if (!closed) break
  }

  return blocks
}

/**
 * 将文件内容中指定索引的冲突块替换为 ours / theirs / both，返回新文本与剩余冲突数。
 */
export function applyConflictResolution(
  content: string,
  blockIndex: number,
  choice: ConflictChoice
): { nextContent: string; remainingConflicts: number } | null {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const blocks = parseConflictBlocks(content)
  const target = blocks[blockIndex]
  if (target === undefined) return null

  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const replacement =
    choice === 'ours'
      ? target.oursLines
      : choice === 'theirs'
        ? target.theirsLines
        : [...target.oursLines, ...target.theirsLines]

  const before = lines.slice(0, target.startLine - 1)
  const after = lines.slice(target.endLine)
  const merged = [...before, ...replacement, ...after].join(eol)
  const remainingConflicts = parseConflictBlocks(merged).length
  return { nextContent: merged, remainingConflicts }
}
