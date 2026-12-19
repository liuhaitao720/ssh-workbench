/**
 * 纯逻辑 Git 图谱与路径工具（零 React / Electron 依赖，便于直接移植至 LaiCode）。
 */

export interface CommitRefPill {
  label: string
  kind: 'head' | 'remote' | 'tag' | 'local'
}

/**
 * 解析 git --decorate (%D) 串为语义胶囊。
 * 传入 localBranches 可准确区分带 `/` 的本地分支（如 `feat/login`）与远端分支（如 `origin/main`）。
 */
export function parseCommitRefs(
  refs?: string,
  localBranches?: ReadonlySet<string>,
  remoteNames?: ReadonlySet<string>
): CommitRefPill[] {
  if (refs === undefined || refs.trim() === '') return []
  const out: CommitRefPill[] = []
  for (const raw of refs.split(',')) {
    const part = raw.trim()
    if (part === '') continue
    if (part.startsWith('HEAD -> ')) {
      out.push({ label: 'HEAD', kind: 'head' })
      out.push({ label: part.slice('HEAD -> '.length).trim(), kind: 'local' })
    } else if (part === 'HEAD') {
      out.push({ label: 'HEAD', kind: 'head' })
    } else if (part.startsWith('tag: ')) {
      out.push({ label: part.slice('tag: '.length).trim(), kind: 'tag' })
    } else if (localBranches !== undefined && localBranches.has(part)) {
      out.push({ label: part, kind: 'local' })
    } else if (part.includes('/')) {
      const prefix = part.slice(0, part.indexOf('/'))
      const isKnownRemote =
        remoteNames !== undefined && remoteNames.size > 0
          ? remoteNames.has(prefix)
          : prefix === 'origin' || prefix === 'upstream' || localBranches === undefined
      out.push({ label: part, kind: isKnownRemote ? 'remote' : 'local' })
    } else {
      out.push({ label: part, kind: 'local' })
    }
  }
  return out
}

export interface GraphCurve {
  from: number
  to: number
  dir: 'up' | 'down'
}

export interface CommitGraphLayout {
  starLane: number
  /** 需要画上半截竖线（0..18）的泳道 */
  topLanes: number[]
  /** 需要画下半截竖线（18..36）的泳道 */
  bottomLanes: number[]
  curves: GraphCurve[]
  maxLane: number
}

const MAX_DISPLAY_LANES = 8

/**
 * 将 `git log --graph` 的单条提交 ASCII 块解析为上/下半段泳道与合并/分叉曲线：
 * - 避免把所有出现过的泳道画成贯穿全高的竖线（解决根提交/分支终点穿帮）；
 * - 动态扩展泳道上限至 MAX_DISPLAY_LANES，减少深分支重叠。
 */
export function computeCommitGraphLayout(graph: string): CommitGraphLayout {
  const lines = graph.split(/\r?\n/).filter((l) => l.length > 0)
  const commitIdx = lines.findIndex((l) => l.includes('*'))
  const effCommitIdx = commitIdx >= 0 ? commitIdx : Math.max(0, lines.length - 1)
  const commitLine = lines[effCommitIdx] ?? '* '
  const starIdx = commitLine.indexOf('*')
  const starLane = starIdx >= 0 ? Math.floor(starIdx / 2) : 0

  const topSet = new Set<number>()
  const bottomSet = new Set<number>()
  const curves: GraphCurve[] = []

  const addCurve = (from: number, to: number, dir: 'up' | 'down'): void => {
    curves.push({ from, to, dir })
  }

  for (let li = 0; li < lines.length; li++) {
    const ln = lines[li]!
    const isBefore = li < effCommitIdx
    const isAfter = li > effCommitIdx
    for (let ci = 0; ci < ln.length; ci++) {
      const ch = ln[ci]!
      const lane = Math.floor(ci / 2)
      if (ch === '*') {
        // 提交节点自身默认连上下（如有显式斜线进入/分出则仍保持连续）
        if (commitIdx === 0) topSet.add(lane)
        if (li === lines.length - 1) bottomSet.add(lane)
      } else if (ch === '|') {
        if (isBefore) {
          topSet.add(lane)
        } else if (isAfter) {
          bottomSet.add(lane)
        } else {
          topSet.add(lane)
          bottomSet.add(lane)
        }
      } else if (ch === '\\') {
        const from = Math.floor(Math.max(0, ci - 1) / 2)
        const to = Math.floor((ci + 1) / 2)
        addCurve(from, to, isBefore ? 'up' : 'down')
      } else if (ch === '/') {
        const from = Math.floor((ci + 1) / 2)
        const to = Math.floor(Math.max(0, ci - 1) / 2)
        addCurve(from, to, isBefore ? 'up' : 'down')
      } else if (ch === '_') {
        const from = Math.floor(Math.max(0, ci - 1) / 2)
        const to = Math.floor((ci + 1) / 2)
        addCurve(from, to, isBefore ? 'up' : 'down')
      }
    }
  }

  // 提交行本身若有前导纯曲线行，确保 starLane 有上半段接入；有后续纯曲线行，由曲线/竖线承接下半段
  if (effCommitIdx === 0) topSet.add(starLane)
  if (effCommitIdx === lines.length - 1) bottomSet.add(starLane)
  if (effCommitIdx > 0 && !curves.some((c) => c.dir === 'up' && c.to === starLane)) {
    topSet.add(starLane)
  }
  if (effCommitIdx < lines.length - 1 && !curves.some((c) => c.dir === 'down' && c.from === starLane)) {
    bottomSet.add(starLane)
  }

  const allLanes = [
    starLane,
    ...topSet,
    ...bottomSet,
    ...curves.flatMap((c) => [c.from, c.to])
  ]
  const maxLane = Math.min(MAX_DISPLAY_LANES, Math.max(1, ...allLanes))

  return {
    starLane,
    topLanes: [...topSet],
    bottomLanes: [...bottomSet],
    curves,
    maxLane
  }
}

/** 跨平台路径相等判断（统一斜杠、去尾斜杠；Windows 盘符路径忽略大小写） */
export function samePath(a: string | undefined | null, b: string | undefined | null): boolean {
  if (a === undefined || a === null || b === undefined || b === null) return false
  const isWin = /^[a-zA-Z]:/.test(a) || /^[a-zA-Z]:/.test(b) || a.includes('\\') || b.includes('\\')
  const norm = (p: string): string => {
    const unified = p.trim().replaceAll('\\', '/')
    const stripped = unified.length > 1 ? unified.replace(/\/+$/, '') : unified
    return isWin ? stripped.toLowerCase() : stripped
  }
  return norm(a) === norm(b)
}
