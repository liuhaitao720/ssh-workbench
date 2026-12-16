/**
 * `git status --porcelain=v1 -z` 与 `git diff --numstat -z` 纯函数解析器。
 * 完整识别冲突状态（UU/AA/DD/AU/UA/DU/UD）、MM 双态、未跟踪（??）、重命名（R）及中文路径。
 */
import type { WorkbenchFileEntry, WorkbenchFileStatus } from './types'

const CONFLICT_XY = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

export function isConflictXY(xy: string): boolean {
  return CONFLICT_XY.has(xy)
}

export function statusFromXY(xy: string): WorkbenchFileStatus {
  if (isConflictXY(xy)) return 'C'
  if (xy === '??') return 'U'
  if (xy.includes('R')) return 'R'
  if (xy.includes('A')) return 'A'
  if (xy.includes('D')) return 'D'
  return 'M'
}

/**
 * 解析 `git status --porcelain=v1 -z`（NUL 分隔，路径无引号转义，支持中文与空格）。
 * 重命名/复制条目在 -z 下格式为：`XY newPath\0oldPath\0`。
 */
export function parsePorcelainZ(stdout: string): WorkbenchFileEntry[] {
  if (stdout === '') return []
  const tokens = stdout.split('\0')
  const entries: WorkbenchFileEntry[] = []

  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i]
    if (rec === undefined || rec.length < 4) continue
    const xy = rec.slice(0, 2)
    const path = rec.slice(3)
    if (path === '') continue

    const x = xy[0]!
    const y = xy[1]!
    let oldPath: string | undefined
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const next = tokens[i + 1]
      if (next !== undefined && next !== '') {
        oldPath = next
        i += 1
      }
    }

    const conflict = isConflictXY(xy)
    const isUntracked = xy === '??'
    entries.push({
      path,
      ...(oldPath !== undefined ? { oldPath } : {}),
      status: statusFromXY(xy),
      xy,
      conflict,
      staged: !isUntracked && !conflict && x !== ' ',
      unstaged: isUntracked || conflict || y !== ' '
    })
  }
  return entries
}

/** 解析 `git diff --numstat -z` 输出为 path -> { add, del } 累加映射 */
export function parseNumstatZ(stdout: string): Map<string, { add: number; del: number }> {
  const map = new Map<string, { add: number; del: number }>()
  if (stdout === '') return map
  const tokens = stdout.split('\0')

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok === undefined || tok === '') continue
    const tab1 = tok.indexOf('\t')
    const tab2 = tab1 >= 0 ? tok.indexOf('\t', tab1 + 1) : -1
    if (tab1 < 0 || tab2 < 0) continue

    const aStr = tok.slice(0, tab1)
    const dStr = tok.slice(tab1 + 1, tab2)
    let path = tok.slice(tab2 + 1)

    // -z 下重命名条目 path 为空，紧跟两个 NUL token：oldPath、newPath
    if (path === '') {
      const newPath = tokens[i + 2]
      i += 2
      if (newPath === undefined || newPath === '') continue
      path = newPath
    }

    const add = aStr === '-' ? 0 : Number(aStr) || 0
    const del = dStr === '-' ? 0 : Number(dStr) || 0
    const prev = map.get(path)
    if (prev !== undefined) {
      prev.add += add
      prev.del += del
    } else {
      map.set(path, { add, del })
    }
  }
  return map
}

/** 将 staged + unstaged numstat 合并进文件清单 */
export function mergeFileStats(
  files: WorkbenchFileEntry[],
  unstagedStat: Map<string, { add: number; del: number }>,
  stagedStat: Map<string, { add: number; del: number }>
): WorkbenchFileEntry[] {
  return files.map((f) => {
    const u = unstagedStat.get(f.path)
    const s = stagedStat.get(f.path)
    if (u === undefined && s === undefined) return f
    return {
      ...f,
      add: (u?.add ?? 0) + (s?.add ?? 0),
      del: (u?.del ?? 0) + (s?.del ?? 0)
    }
  })
}
