/**
 * 行内词级 Word-Diff 算法（纯 TS，轻量 LCS，带长度上限防大行卡顿）。
 */
import type { WordSpan, WorkbenchDiffLine } from './types'

const MAX_TOKENS = 180

function tokenize(text: string): string[] {
  return text.match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]+/g) ?? []
}

function mergeSpans(tokens: string[], kept: boolean[]): WordSpan[] {
  const out: WordSpan[] = []
  for (let i = 0; i < tokens.length; i++) {
    const changed = !kept[i]
    const prev = out[out.length - 1]
    if (prev !== undefined && prev.changed === changed) {
      prev.text += tokens[i]!
    } else {
      out.push({ text: tokens[i]!, changed })
    }
  }
  return out
}

/** 对比一对删除行与新增行，返回两侧的 WordSpan[] */
export function computeWordDiff(
  oldText: string,
  newText: string
): { oldSpans: WordSpan[]; newSpans: WordSpan[] } {
  const a = tokenize(oldText)
  const b = tokenize(newText)
  if (a.length === 0 || b.length === 0 || a.length > MAX_TOKENS || b.length > MAX_TOKENS) {
    return {
      oldSpans: oldText === '' ? [] : [{ text: oldText, changed: true }],
      newSpans: newText === '' ? [] : [{ text: newText, changed: true }]
    }
  }

  const m = a.length
  const n = b.length
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1))

  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!
    const nextRow = dp[i + 1]!
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1
      } else {
        const down = nextRow[j] ?? 0
        const right = row[j + 1] ?? 0
        row[j] = down >= right ? down : right
      }
    }
  }

  const keptA = new Array<boolean>(m).fill(false)
  const keptB = new Array<boolean>(n).fill(false)
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      keptA[i] = true
      keptB[j] = true
      i++
      j++
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      i++
    } else {
      j++
    }
  }

  return {
    oldSpans: mergeSpans(a, keptA),
    newSpans: mergeSpans(b, keptB)
  }
}

/** 为连续成对的 del/add 行批量注入 spans（不改变原数组顺序） */
export function annotateHunkWordDiff(lines: WorkbenchDiffLine[]): WorkbenchDiffLine[] {
  const out = lines.map((l) => ({ ...l }))
  let i = 0
  while (i < out.length) {
    if (out[i]!.type !== 'del') {
      i++
      continue
    }
    const delStart = i
    while (i < out.length && out[i]!.type === 'del') i++
    const addStart = i
    while (i < out.length && out[i]!.type === 'add') i++
    const pairs = Math.min(addStart - delStart, i - addStart)
    for (let k = 0; k < pairs; k++) {
      const d = out[delStart + k]!
      const a = out[addStart + k]!
      const { oldSpans, newSpans } = computeWordDiff(d.text, a.text)
      d.spans = oldSpans
      a.spans = newSpans
    }
  }
  return out
}
