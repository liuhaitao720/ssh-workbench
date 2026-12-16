/**
 * 左侧文件列表面板：路径过滤 + 紧凑目录树/扁平切换 + 目录级批量暂存 + 悬停操作按钮。
 */
import { useMemo, useState, type ReactNode } from 'react'
import {
  buildCompactFileTree,
  isRecommendedSourcePath,
  type DiffScope,
  type FileTreeNode,
  type WorkbenchFileEntry
} from '../../../shared/git-workbench'

export interface SelectedFileRef {
  path: string
  scope: DiffScope
}

interface FileTreePaneProps {
  files: WorkbenchFileEntry[]
  selected: SelectedFileRef | null
  reviewedPaths: ReadonlySet<string>
  busy: boolean
  onSelect: (ref: SelectedFileRef) => void
  onToggleReviewed: (path: string) => void
  onStage: (paths?: string[]) => void
  onStageRecommendedSources: (paths: string[]) => void
  onUnstage: (paths?: string[]) => void
  onDiscard: (file: WorkbenchFileEntry) => void
}

function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg
      className="gw-dir-ico"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      {open ? (
        <path
          d="M1.5 3.5A1.5 1.5 0 0 1 3 2h3.1a1.5 1.5 0 0 1 1.15.54l.8.96H13A1.5 1.5 0 0 1 14.5 5v1H3.2a1.5 1.5 0 0 0-1.45 1.12L1.5 8V3.5Zm1.7 3.5h11.1a.7.7 0 0 1 .68.87l-1.15 4.5A1.5 1.5 0 0 1 12.38 13.5H2.8a1.3 1.3 0 0 1-1.26-1.62l1.02-4A1.2 1.2 0 0 1 3.2 7Z"
          fill="currentColor"
        />
      ) : (
        <path
          d="M1.5 3.5A1.5 1.5 0 0 1 3 2h3.1a1.5 1.5 0 0 1 1.15.54l.8.96H13A1.5 1.5 0 0 1 14.5 5v7A1.5 1.5 0 0 1 13 13.5H3A1.5 1.5 0 0 1 1.5 12V3.5Z"
          fill="currentColor"
        />
      )}
    </svg>
  )
}

function splitPath(p: string): { name: string; dir: string } {
  const idx = p.lastIndexOf('/')
  return idx < 0 ? { name: p, dir: '' } : { name: p.slice(idx + 1), dir: p.slice(0, idx) }
}

export function FileTreePane(props: FileTreePaneProps) {
  const {
    files,
    selected,
    reviewedPaths,
    busy,
    onSelect,
    onToggleReviewed,
    onStage,
    onStageRecommendedSources,
    onUnstage,
    onDiscard
  } = props
  const [filter, setFilter] = useState('')
  const [viewMode, setViewMode] = useState<'tree' | 'flat'>('tree')
  const [trackFilter, setTrackFilter] = useState<'tracked' | 'untracked' | 'all'>('tracked')
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set())

  const trackedTotal = useMemo(() => files.filter((f) => f.status !== 'U').length, [files])
  const untrackedTotal = files.length - trackedTotal
  const recommendedUntrackedPaths = useMemo(
    () => files.filter((f) => f.status === 'U' && isRecommendedSourcePath(f.path)).map((f) => f.path),
    [files]
  )

  const kw = filter.trim().toLowerCase()
  const filtered = useMemo(
    () =>
      files.filter((f) => {
        if (trackFilter === 'tracked' && f.status === 'U') return false
        if (trackFilter === 'untracked' && f.status !== 'U') return false
        return kw === '' || f.path.toLowerCase().includes(kw)
      }),
    [files, trackFilter, kw]
  )

  const conflictFiles = filtered.filter((f) => f.conflict)
  const stagedFiles = filtered.filter((f) => !f.conflict && f.staged)
  const unstagedFiles = filtered.filter((f) => !f.conflict && f.unstaged)

  const reviewedCount = files.filter((f) => reviewedPaths.has(f.path)).length
  const pct = files.length > 0 ? Math.round((reviewedCount / files.length) * 100) : 0

  const toggleDir = (dirKey: string): void => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(dirKey)) next.delete(dirKey)
      else next.add(dirKey)
      return next
    })
  }

  const renderFileRow = (
    f: WorkbenchFileEntry,
    scope: DiffScope,
    depth: number,
    showInlineDir: boolean
  ): ReactNode => {
    const isSel = selected?.path === f.path && selected.scope === scope
    const isRev = reviewedPaths.has(f.path)
    const { name, dir } = splitPath(f.path)
    const padLeft = 8 + Math.min(depth, 5) * 12

    return (
      <div
        key={`${scope}:${f.path}`}
        className={`gw-file-item${isSel ? ' sel' : ''}${isRev ? ' reviewed' : ''}`}
        style={{ paddingLeft: padLeft }}
        data-testid={`gw-file-${scope}`}
        data-path={f.path}
        onClick={() => onSelect({ path: f.path, scope })}
      >
        <input
          type="checkbox"
          checked={scope === 'staged'}
          disabled={busy || f.conflict}
          title={f.conflict ? '请先解决冲突' : scope === 'staged' ? '取消暂存' : '勾选暂存（纳入本次提交）'}
          aria-label={`${scope === 'staged' ? '取消暂存' : '暂存'} ${f.path}`}
          onClick={(e) => e.stopPropagation()}
          onChange={() => {
            if (scope === 'staged') onUnstage([f.path])
            else onStage([f.path])
          }}
        />
        <span className={`gw-badge ${f.status}`}>{f.status === 'U' ? '?' : f.status}</span>
        <span className="gw-fname mono" title={f.oldPath !== undefined ? `${f.oldPath} → ${f.path}` : f.path}>
          {name}
          {showInlineDir && dir !== '' && <span className="gw-fdir">{dir}</span>}
        </span>
        {f.status === 'U' && isRecommendedSourcePath(f.path) && (
          <span className="gw-rec-tag" data-testid="gw-rec-tag" title="推荐纳入 Git 跟踪的源码/文档文件">
            推荐
          </span>
        )}
        {(f.add !== undefined || f.del !== undefined) && (
          <span className="gw-stat mono">
            {f.add !== undefined && f.add > 0 && <span className="gw-add">+{f.add}</span>}{' '}
            {f.del !== undefined && f.del > 0 && <span className="gw-del">-{f.del}</span>}
          </span>
        )}
        <span className="gw-row-acts">
          <button
            type="button"
            className={`gw-btn${isRev ? ' active' : ''}`}
            title={isRev ? '取消已审查标记' : '标记为已审查'}
            aria-label={`已审查 ${f.path}`}
            onClick={(e) => {
              e.stopPropagation()
              onToggleReviewed(f.path)
            }}
          >
            {isRev ? '✓审' : '审'}
          </button>
          {scope !== 'staged' && !f.conflict && (
            <button
              type="button"
              className="gw-btn danger"
              disabled={busy}
              title="放弃修改"
              onClick={(e) => {
                e.stopPropagation()
                onDiscard(f)
              }}
            >
              ↩
            </button>
          )}
        </span>
      </div>
    )
  }

  const renderTreeNodes = (
    nodes: FileTreeNode[],
    groupKey: string,
    defaultScope: (f: WorkbenchFileEntry) => DiffScope,
    isConflictGroup: boolean,
    depth = 0
  ): ReactNode =>
    nodes.map((node) => {
      if (node.kind === 'file') {
        return renderFileRow(node.file, defaultScope(node.file), depth, false)
      }
      const fullKey = `${groupKey}:${node.key}`
      const collapsed = kw === '' && collapsedDirs.has(fullKey)
      const isStagedGroup = groupKey === 'staged'
      const padLeft = 8 + Math.min(depth, 5) * 12

      return (
        <div key={fullKey}>
          <div
            className="gw-dir-item"
            style={{ paddingLeft: padLeft }}
            data-testid="gw-tree-dir"
            data-dir={node.key}
            onClick={() => toggleDir(fullKey)}
          >
            <span className="gw-dir-caret" aria-hidden="true">
              {collapsed ? '▸' : '▾'}
            </span>
            {!isConflictGroup && (
              <input
                type="checkbox"
                checked={isStagedGroup}
                disabled={busy}
                title={isStagedGroup ? `取消暂存目录 ${node.label}` : `暂存整个目录 ${node.label}`}
                aria-label={`${isStagedGroup ? '取消暂存目录' : '暂存目录'} ${node.label}`}
                onClick={(e) => e.stopPropagation()}
                onChange={() => {
                  if (isStagedGroup) onUnstage(node.filePaths)
                  else onStage(node.filePaths)
                }}
              />
            )}
            <FolderIcon open={!collapsed} />
            <span className="gw-dir-name mono" title={node.key}>
              {node.label}
            </span>
            <span className="gw-dir-cnt mono">{node.filePaths.length}</span>
          </div>
          {!collapsed &&
            renderTreeNodes(node.children, groupKey, defaultScope, isConflictGroup, depth + 1)}
        </div>
      )
    })

  const renderGroupItems = (
    groupFiles: WorkbenchFileEntry[],
    groupKey: string,
    defaultScope: (f: WorkbenchFileEntry) => DiffScope,
    isConflictGroup = false
  ): ReactNode => {
    if (viewMode === 'flat') {
      return groupFiles.map((f) => renderFileRow(f, defaultScope(f), 0, true))
    }
    const tree = buildCompactFileTree(groupFiles)
    return renderTreeNodes(tree, groupKey, defaultScope, isConflictGroup, 0)
  }

  return (
    <>
      <div className="gw-tools">
        <div className="gw-row">
          <input
            className="gw-input"
            placeholder="过滤文件路径…"
            aria-label="过滤文件路径"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <button
            type="button"
            className="gw-btn"
            data-testid="gw-toggle-tree"
            title="切换紧凑目录树 / 扁平列表"
            onClick={() => setViewMode((v) => (v === 'tree' ? 'flat' : 'tree'))}
          >
            {viewMode === 'tree' ? '🌲 树' : '☰ 列表'}
          </button>
        </div>
        <div className="gw-row" role="tablist" aria-label="文件跟踪状态筛选">
          <button
            type="button"
            role="tab"
            aria-selected={trackFilter === 'tracked'}
            className={`gw-btn${trackFilter === 'tracked' ? ' active' : ''}`}
            data-testid="gw-filter-tracked"
            onClick={() => setTrackFilter('tracked')}
          >
            已跟踪 ({trackedTotal})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={trackFilter === 'untracked'}
            className={`gw-btn${trackFilter === 'untracked' ? ' active' : ''}`}
            data-testid="gw-filter-untracked"
            onClick={() => setTrackFilter('untracked')}
          >
            未跟踪 ({untrackedTotal})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={trackFilter === 'all'}
            className={`gw-btn${trackFilter === 'all' ? ' active' : ''}`}
            data-testid="gw-filter-all"
            onClick={() => setTrackFilter('all')}
          >
            全部 ({files.length})
          </button>
        </div>
        {files.length > 0 && (
          <div className="gw-progress" data-testid="gw-review-progress">
            <span>
              已审查 {reviewedCount}/{files.length}
            </span>
            <div className="gw-progress-track">
              <div className="gw-progress-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}
      </div>

      <div className="gw-list" role="listbox" aria-label="变更文件列表">
        {files.length === 0 && <div className="gw-empty">工作区干净，暂无变更</div>}
        {files.length > 0 && filtered.length === 0 && (
          <div className="gw-empty">
            <div>
              {trackFilter === 'tracked'
                ? '暂无已跟踪文件变更'
                : trackFilter === 'untracked'
                  ? '暂无未跟踪文件'
                  : '无匹配文件'}
            </div>
            {trackFilter === 'tracked' && untrackedTotal > 0 && (
              <button
                type="button"
                className="gw-btn"
                style={{ marginTop: 8 }}
                onClick={() => setTrackFilter('untracked')}
              >
                查看未跟踪文件 ({untrackedTotal})
              </button>
            )}
          </div>
        )}
        {conflictFiles.length > 0 && (
          <div>
            <div className="gw-group-head">
              <span>合并冲突 ({conflictFiles.length})</span>
            </div>
            {renderGroupItems(conflictFiles, 'conflict', () => 'unstaged', true)}
          </div>
        )}
        {stagedFiles.length > 0 && (
          <div>
            <div className="gw-group-head">
              <span>已暂存 --cached ({stagedFiles.length})</span>
              <span className="gw-spacer" />
              <button
                type="button"
                className="gw-btn"
                disabled={busy}
                data-testid="gw-unstage-all"
                onClick={() => onUnstage()}
              >
                全部取消
              </button>
            </div>
            {renderGroupItems(stagedFiles, 'staged', () => 'staged')}
          </div>
        )}
        {unstagedFiles.length > 0 && (
          <div>
            <div className="gw-group-head">
              <span>未暂存 / 新建 ({unstagedFiles.length})</span>
              <span className="gw-spacer" />
              {trackFilter !== 'tracked' && recommendedUntrackedPaths.length > 0 && (
                <button
                  type="button"
                  className="gw-btn ai"
                  disabled={busy}
                  data-testid="gw-stage-rec-sources"
                  title="一键暂存所有推荐跟踪的未跟踪源码/文档文件（执行前确认）"
                  onClick={() => onStageRecommendedSources(recommendedUntrackedPaths)}
                >
                  ✦ 暂存源码 ({recommendedUntrackedPaths.length})
                </button>
              )}
              <button
                type="button"
                className="gw-btn"
                disabled={busy}
                data-testid="gw-stage-all"
                onClick={() => onStage()}
              >
                全部暂存
              </button>
            </div>
            {renderGroupItems(unstagedFiles, 'unstaged', (f) =>
              f.status === 'U' ? 'untracked' : 'unstaged'
            )}
          </div>
        )}
      </div>
    </>
  )
}
