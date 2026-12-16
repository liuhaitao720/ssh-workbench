import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type {
  WorkbenchCommitFile,
  WorkbenchDiffFile,
  WorkbenchPushForceMode,
  WorkbenchPushOptions,
  WorkbenchPushPreview,
  WorkbenchPushTagsMode,
  WorkbenchRepoEntry,
  WorkbenchRepoStatus
} from '../../../shared/git-workbench'
import { makeSyncTranslator, type GitSyncBridge } from './sync-bridge'
import './styles.css'

export function isProtectedBranch(branch: string): boolean {
  const b = branch.trim()
  return b === 'main' || b === 'master' || b.startsWith('release/')
}

export function isPushRejectedError(err: string): boolean {
  return /rejected|non-fast-forward|fetch first|cannot lock ref|failed to push some refs/i.test(err)
}

function isSafeRefClient(ref: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(ref) &&
    !ref.includes('..') &&
    !ref.includes(' ') &&
    !ref.startsWith('-')
  )
}

function relTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === now.toDateString()) return hm
  const md = `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`
  if (d.getFullYear() === now.getFullYear()) return md
  return `${d.getFullYear()}-${md}`
}

function splitFilePath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf('/')
  if (idx < 0) return { name: path, dir: '' }
  return { name: path.slice(idx + 1), dir: path.slice(0, idx) }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function pickInitialTarget(
  status: WorkbenchRepoStatus | null,
  preferredBranch?: string
): { localBranch: string; remote: string; remoteBranch: string; detached: boolean } {
  const localBranches = (status?.branches ?? []).filter((b) => !b.isRemote)
  const cur = preferredBranch !== undefined && preferredBranch !== '' ? preferredBranch : (status?.current ?? '')
  const matched = localBranches.find((b) => b.name === cur)
  const detached = status !== null && matched === undefined && (cur === '' || cur.startsWith('HEAD'))
  const localBranch = matched?.name ?? (detached ? '' : cur)
  const upstream = matched?.upstream
  let remote = status?.remotes[0]?.name ?? ''
  let remoteBranch = localBranch
  if (upstream !== undefined && upstream.includes('/')) {
    const slash = upstream.indexOf('/')
    const uRemote = upstream.slice(0, slash)
    const uBranch = upstream.slice(slash + 1)
    if (status?.remotes.some((r) => r.name === uRemote)) remote = uRemote
    if (uBranch !== '') remoteBranch = uBranch
  }
  return { localBranch, remote, remoteBranch, detached }
}

interface RepoPushState {
  repo: WorkbenchRepoEntry
  checked: boolean
  userToggled: boolean
  status: WorkbenchRepoStatus | null
  statusLoading: boolean
  statusError: string
  localBranch: string
  remote: string
  remoteBranch: string
  detached: boolean
  setUpstream: boolean
  upToCommit: string | undefined
  preview: WorkbenchPushPreview | null
  previewLoading: boolean
  previewError: string
  pushState: 'idle' | 'pushing' | 'ok' | 'error'
  pushError: string
  recovering: boolean
}

interface CommitDetailCache {
  hash: string
  repoDir: string
  message: string
  author: string
  date: string
  files: WorkbenchCommitFile[]
}

export interface GitPushDialogProps {
  bridge: GitSyncBridge
  projectDir: string
  repos: WorkbenchRepoEntry[]
  initialRepoDir: string
  initialStatus: WorkbenchRepoStatus | null
  initialBranch?: string
  hasMirror?: boolean
  close: () => void
  onOpenRemotes?: () => void
  onAfterPush: (summary?: string) => void
}

export function GitPushDialog(props: GitPushDialogProps): ReactElement {
  const {
    bridge,
    projectDir,
    repos,
    initialRepoDir,
    initialStatus,
    initialBranch,
    hasMirror,
    close,
    onOpenRemotes,
    onAfterPush
  } = props
  const t = useMemo(() => makeSyncTranslator(bridge.t), [bridge.t])
  const cardRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)
  const multiRepo = repos.length > 1

  const repoArgOf = useCallback(
    (dir: string): string | undefined => (dir !== projectDir ? dir : undefined),
    [projectDir]
  )

  const [entries, setEntries] = useState<RepoPushState[]>(() => {
    const list =
      repos.length > 0
        ? repos
        : [{ name: projectDir.split('/').pop() || 'repo', relPath: '.', dir: initialRepoDir }]
    return list.map((repo) => {
      const isInit = repo.dir === initialRepoDir
      const st = isInit ? initialStatus : null
      const tgt = pickInitialTarget(st, isInit ? initialBranch : undefined)
      return {
        repo,
        checked: isInit,
        userToggled: false,
        status: st,
        statusLoading: !isInit || st === null,
        statusError: '',
        localBranch: tgt.localBranch,
        remote: tgt.remote,
        remoteBranch: tgt.remoteBranch,
        detached: tgt.detached,
        setUpstream: false,
        upToCommit: undefined,
        preview: null,
        previewLoading: false,
        previewError: '',
        pushState: 'idle',
        pushError: '',
        recovering: false
      }
    })
  })

  const [activeRepoDir, setActiveRepoDir] = useState(initialRepoDir)
  const [repoFilter, setRepoFilter] = useState<string>('__all__')
  const [selectedCommit, setSelectedCommit] = useState<{ repoDir: string; hash: string } | null>(null)
  const [detailCache, setDetailCache] = useState<Record<string, CommitDetailCache>>({})
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [fileDiff, setFileDiff] = useState<{ hash: string; path: string; detail: WorkbenchDiffFile } | null>(null)

  const [tags, setTags] = useState<WorkbenchPushTagsMode>('none')
  const [noVerify, setNoVerify] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [pendingForce, setPendingForce] = useState<WorkbenchPushForceMode | null>(null)
  const [confirmBranchInput, setConfirmBranchInput] = useState('')
  const [pushing, setPushing] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [copiedErr, setCopiedErr] = useState<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    const card = cardRef.current
    if (card !== null && !card.contains(document.activeElement)) card.focus()
    return () => {
      mountedRef.current = false
    }
  }, [])

  const updateEntry = useCallback((dir: string, patch: Partial<RepoPushState> | ((prev: RepoPushState) => RepoPushState)) => {
    setEntries((prev) =>
      prev.map((e) => (e.repo.dir !== dir ? e : typeof patch === 'function' ? patch(e) : { ...e, ...patch }))
    )
  }, [])

  const loadPreview = useCallback(
    async (dir: string, localBranch: string, remote: string, remoteBranch: string) => {
      if (localBranch === '' || remote === '' || remoteBranch === '' || !isSafeRefClient(remoteBranch)) {
        updateEntry(dir, { preview: null, previewLoading: false, previewError: '' })
        return
      }
      updateEntry(dir, { previewLoading: true, previewError: '' })
      try {
        const rArg = repoArgOf(dir)
        const opts = { localBranch, remote, remoteBranch, limit: 100 }
        const r = await bridge.getPushPreview(opts, rArg)
        if (!mountedRef.current) return
        if (r.ok) {
          const pv = r.preview
          updateEntry(dir, (prev) => {
            if (prev.localBranch !== localBranch || prev.remote !== remote || prev.remoteBranch !== remoteBranch) {
              return prev
            }
            const shouldCheck = !prev.userToggled && (dir === initialRepoDir || pv.ahead > 0)
            const targetDiffersFromUpstream = pv.upstream !== `${remote}/${remoteBranch}`
            return {
              ...prev,
              preview: pv,
              previewLoading: false,
              previewError: '',
              checked: multiRepo ? shouldCheck : true,
              setUpstream: !pv.hasUpstream || (pv.isNewBranch && targetDiffersFromUpstream),
              ...(prev.upToCommit !== undefined && !pv.commits.some((c) => c.hash === prev.upToCommit)
                ? { upToCommit: undefined }
                : {})
            }
          })
          // Auto-select first outgoing commit for initial repo if none selected
          if (dir === initialRepoDir && pv.commits.length > 0) {
            setSelectedCommit((cur) => cur ?? { repoDir: dir, hash: pv.commits[0]!.hash })
          }
        } else {
          updateEntry(dir, { preview: null, previewLoading: false, previewError: r.error })
        }
      } catch (err) {
        if (!mountedRef.current) return
        updateEntry(dir, { preview: null, previewLoading: false, previewError: errMsg(err) })
      }
    },
    [bridge, initialRepoDir, multiRepo, repoArgOf, updateEntry]
  )

  const loadRepoStatus = useCallback(
    async (dir: string, preferredBranch?: string) => {
      updateEntry(dir, { statusLoading: true, statusError: '' })
      try {
        const rArg = repoArgOf(dir)
        const r = await bridge.getRepoStatus(rArg)
        if (!mountedRef.current) return
        if (r.ok) {
          const tgt = pickInitialTarget(r.status, preferredBranch)
          updateEntry(dir, {
            status: r.status,
            statusLoading: false,
            statusError: '',
            localBranch: tgt.localBranch,
            remote: tgt.remote,
            remoteBranch: tgt.remoteBranch,
            detached: tgt.detached
          })
          void loadPreview(dir, tgt.localBranch, tgt.remote, tgt.remoteBranch)
        } else {
          updateEntry(dir, { statusLoading: false, statusError: r.error })
        }
      } catch (err) {
        if (!mountedRef.current) return
        updateEntry(dir, { statusLoading: false, statusError: errMsg(err) })
      }
    },
    [bridge, loadPreview, repoArgOf, updateEntry]
  )

  // Initial load of previews and (for other repos or null initialStatus) statuses
  const didInitRef = useRef(false)
  useEffect(() => {
    if (didInitRef.current) return
    didInitRef.current = true
    for (const e of entries) {
      if (e.status !== null) {
        void loadPreview(e.repo.dir, e.localBranch, e.remote, e.remoteBranch)
      } else {
        void loadRepoStatus(e.repo.dir, e.repo.dir === initialRepoDir ? initialBranch : undefined)
      }
    }
  }, [entries, initialBranch, initialRepoDir, loadPreview, loadRepoStatus])

  // Load selected commit detail
  useEffect(() => {
    if (selectedCommit === null) {
      setDetailError('')
      return
    }
    const key = `${selectedCommit.repoDir}:${selectedCommit.hash}`
    if (detailCache[key] !== undefined) {
      setDetailError('')
      return
    }
    let cancelled = false
    setDetailLoading(true)
    setDetailError('')
    const rArg = repoArgOf(selectedCommit.repoDir)
    void bridge
      .getCommitDetail(selectedCommit.hash, rArg)
      .then((r) => {
        if (cancelled) return
        if (r.ok) {
          setDetailCache((prev) => ({
            ...prev,
            [key]: {
              hash: selectedCommit.hash,
              repoDir: selectedCommit.repoDir,
              message: r.detail.message,
              author: r.detail.author,
              date: r.detail.date,
              files: r.detail.files
            }
          }))
        } else {
          setDetailError(r.error)
        }
      })
      .catch((err) => {
        if (!cancelled) setDetailError(errMsg(err))
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [bridge, detailCache, repoArgOf, selectedCommit])

  const openFileDiff = (repoDir: string, hash: string, path: string): void => {
    const rArg = repoArgOf(repoDir)
    void bridge.getCommitFileDiff(hash, path, rArg).then((r) => {
      if (r.ok && mountedRef.current) setFileDiff({ hash, path, detail: r.detail })
    })
  }

  const handleFetchRefresh = async (): Promise<void> => {
    if (fetching || pushing) return
    setFetching(true)
    try {
      const target = entries.find((e) => e.repo.dir === activeRepoDir) ?? entries[0]
      if (target !== undefined) {
        const rArg = repoArgOf(target.repo.dir)
        await bridge.fetch(true, rArg).catch(() => {})
        await loadRepoStatus(target.repo.dir, target.localBranch || undefined)
      }
    } finally {
      if (mountedRef.current) setFetching(false)
    }
  }

  const visibleEntries = useMemo(
    () => (multiRepo && repoFilter !== '__all__' ? entries.filter((e) => e.repo.dir === repoFilter) : entries),
    [entries, multiRepo, repoFilter]
  )
  const activeEntry = entries.find((e) => e.repo.dir === activeRepoDir) ?? visibleEntries[0] ?? entries[0]
  const checkedEntries = useMemo(
    () => (multiRepo && repoFilter !== '__all__' ? visibleEntries : entries.filter((e) => e.checked)),
    [entries, multiRepo, repoFilter, visibleEntries]
  )
  const validCheckedEntries = useMemo(
    () =>
      checkedEntries.filter(
        (e) =>
          !e.detached &&
          e.localBranch !== '' &&
          e.remote !== '' &&
          e.remoteBranch.trim() !== '' &&
          isSafeRefClient(e.remoteBranch.trim()) &&
          (e.status?.remotes.length ?? 0) > 0
      ),
    [checkedEntries]
  )

  const protectedTargets = useMemo(
    () => validCheckedEntries.filter((e) => isProtectedBranch(e.remoteBranch.trim())).map((e) => e.remoteBranch.trim()),
    [validCheckedEntries]
  )
  const needsBranchConfirm = pendingForce !== null && protectedTargets.length > 0
  const requiredBranchName = protectedTargets[0] ?? ''

  const executePush = async (forceMode: WorkbenchPushForceMode): Promise<void> => {
    if (pushing || validCheckedEntries.length === 0) return
    setPendingForce(null)
    setConfirmBranchInput('')
    setMenuOpen(false)
    setPushing(true)
    let okCount = 0
    let failCount = 0
    for (const e of validCheckedEntries) {
      updateEntry(e.repo.dir, { pushState: 'pushing', pushError: '' })
      const remoteBranch = e.remoteBranch.trim()
      const payload: WorkbenchPushOptions = {
        remote: e.remote,
        localBranch: e.localBranch,
        remoteBranch,
        ...(e.upToCommit !== undefined ? { upToCommit: e.upToCommit } : {}),
        ...(e.setUpstream && e.upToCommit === undefined ? { setUpstream: true } : {}),
        ...(forceMode !== 'none' ? { forceMode, force: forceMode === 'force' } : {}),
        ...(tags !== 'none' ? { tags } : {}),
        ...(noVerify ? { noVerify: true } : {})
      }
      try {
        const rArg = repoArgOf(e.repo.dir)
        const r = await bridge.push(payload, rArg)
        if (!mountedRef.current) return
        if (r.ok) {
          okCount++
          updateEntry(e.repo.dir, { pushState: 'ok', pushError: '' })
        } else {
          failCount++
          updateEntry(e.repo.dir, { pushState: 'error', pushError: r.error ?? t('git.actionFailed') })
        }
      } catch (err) {
        if (!mountedRef.current) return
        failCount++
        updateEntry(e.repo.dir, { pushState: 'error', pushError: errMsg(err) })
      }
    }
    setPushing(false)
    if (failCount === 0 && okCount > 0) {
      onAfterPush(multiRepo ? t('git.pushMultiOk', { n: String(okCount) }) : undefined)
      close()
    } else if (okCount > 0) {
      onAfterPush(t('git.pushPartial', { ok: String(okCount), fail: String(failCount) }))
    }
  }

  const requestPush = (forceMode: WorkbenchPushForceMode): void => {
    setMenuOpen(false)
    if (validCheckedEntries.length === 0 || pushing) return
    if (forceMode === 'none') {
      void executePush('none')
    } else {
      setPendingForce(forceMode)
      setConfirmBranchInput('')
    }
  }

  const handleRecoverPull = async (dir: string, mode: 'default' | 'rebase'): Promise<void> => {
    const entry = entries.find((e) => e.repo.dir === dir)
    if (entry === undefined || entry.recovering || pushing) return
    updateEntry(dir, { recovering: true })
    try {
      const rArg = repoArgOf(dir)
      const r = await bridge.pull({ mode }, rArg)
      if (!mountedRef.current) return
      if (r.ok) {
        updateEntry(dir, { pushState: 'idle', pushError: '', recovering: false })
        await loadRepoStatus(dir, entry.localBranch || undefined)
      } else {
        updateEntry(dir, { pushError: r.error ?? t('git.actionFailed'), recovering: false })
      }
    } catch (err) {
      if (!mountedRef.current) return
      updateEntry(dir, { pushError: errMsg(err), recovering: false })
    }
  }

  const activeDetail =
    selectedCommit !== null ? detailCache[`${selectedCommit.repoDir}:${selectedCommit.hash}`] : undefined

  const canPush = validCheckedEntries.length > 0 && !pushing && !fetching
  const failedEntries = entries.filter((e) => e.pushState === 'error' && e.pushError !== '')

  return (
    <div
      className="git-dialog-overlay"
      role="dialog"
      aria-label={t('git.pushTitle')}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !pushing) {
          if (fileDiff !== null) setFileDiff(null)
          else if (menuOpen) setMenuOpen(false)
          else if (pendingForce !== null) setPendingForce(null)
          else close()
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !pushing) close()
      }}
    >
      <div className="git-dialog-card git-push-card" ref={cardRef} tabIndex={-1} data-testid="git-push-dialog">
        <button
          type="button"
          className="git-dialog-close"
          aria-label={t('common.close')}
          disabled={pushing}
          onClick={close}
        >
          ×
        </button>

        {/* 顶栏 */}
        <div className="git-push-header">
          <p className="git-dialog-title">{t('git.pushTitle')}</p>
          <select
            className="git-push-select repo mono"
            aria-label={t('git.repoSelect')}
            value={multiRepo ? repoFilter : (entries[0]?.repo.dir ?? initialRepoDir)}
            disabled={pushing || !multiRepo}
            data-testid="git-push-repo-select"
            onChange={(ev) => {
              const val = ev.target.value
              setRepoFilter(val)
              if (val !== '__all__') {
                setActiveRepoDir(val)
                updateEntry(val, { checked: true, userToggled: true })
              }
            }}
          >
            {multiRepo && (
              <option value="__all__">{t('git.pushAllRepos', { n: String(entries.length) })}</option>
            )}
            {entries.map((e) => (
              <option key={e.repo.dir} value={e.repo.dir}>
                {e.repo.name}
              </option>
            ))}
          </select>
          {hasMirror && (
            <span className="git-push-badge mirror" title={t('git.pushMirrorHint')}>
              {t('git.pushMirrorTag')}
            </span>
          )}
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="btn small"
            disabled={fetching || pushing}
            onClick={() => void handleFetchRefresh()}
            data-testid="git-push-fetch"
          >
            ⟳ {fetching ? t('git.busy') : t('git.pushFetchRefresh')}
          </button>
        </div>

        {/* 主体双栏 */}
        <div className="git-push-body">
          {/* 左栏：仓库/分支映射 + 待推 commits */}
          <div className="git-push-left">
            {visibleEntries.map((entry) => {
              const localBranches = (entry.status?.branches ?? []).filter((b) => !b.isRemote)
              const remotes = entry.status?.remotes ?? []
              const remoteBranches = (entry.status?.branches ?? [])
                .filter((b) => b.isRemote && b.name.startsWith(`${entry.remote}/`))
                .map((b) => b.name.slice(entry.remote.length + 1))
                .filter((n) => n !== 'HEAD')
              const pv = entry.preview
              const datalistId = `git-push-rb-${entry.repo.relPath.replace(/[^a-zA-Z0-9_-]/g, '_')}`
              const upToIdx =
                entry.upToCommit !== undefined && pv !== null
                  ? pv.commits.findIndex((c) => c.hash === entry.upToCommit)
                  : -1
              const isActive = entry.repo.dir === activeRepoDir
              const invalidRemoteBranch = entry.remoteBranch.trim() !== '' && !isSafeRefClient(entry.remoteBranch.trim())

              return (
                <div
                  key={entry.repo.dir}
                  className={`git-push-repo${isActive ? ' active' : ''}`}
                  onClick={() => setActiveRepoDir(entry.repo.dir)}
                  data-testid="git-push-repo"
                  data-repo={entry.repo.relPath}
                >
                  <div className="git-push-target">
                    {multiRepo && repoFilter === '__all__' && (
                      <input
                        type="checkbox"
                        checked={entry.checked}
                        disabled={pushing}
                        aria-label={entry.repo.name}
                        onChange={(ev) =>
                          updateEntry(entry.repo.dir, { checked: ev.target.checked, userToggled: true })
                        }
                      />
                    )}
                    {multiRepo && repoFilter === '__all__' && (
                      <span className="git-push-reponame mono" title={entry.repo.name}>
                        {entry.repo.name}
                      </span>
                    )}

                    {entry.statusLoading ? (
                      <span className="muted git-push-meta">{t('common.loading')}</span>
                    ) : entry.statusError !== '' ? (
                      <span className="inline-error git-push-meta">{entry.statusError}</span>
                    ) : (
                      <>
                        {/* 本地分支 */}
                        <select
                          className="git-push-select branch mono"
                          aria-label={t('git.pushLocalBranch')}
                          title={entry.localBranch || t('git.pushLocalBranch')}
                          value={entry.localBranch}
                          disabled={pushing}
                          data-testid="git-push-local-branch"
                          onChange={(ev) => {
                            const nextLocal = ev.target.value
                            const matched = localBranches.find((b) => b.name === nextLocal)
                            const up = matched?.upstream
                            let nextRemote = entry.remote
                            let nextRemoteBranch = nextLocal
                            if (up !== undefined && up.includes('/')) {
                              const s = up.indexOf('/')
                              const ur = up.slice(0, s)
                              const ub = up.slice(s + 1)
                              if (remotes.some((r) => r.name === ur)) nextRemote = ur
                              if (ub !== '') nextRemoteBranch = ub
                            }
                            updateEntry(entry.repo.dir, {
                              localBranch: nextLocal,
                              remote: nextRemote,
                              remoteBranch: nextRemoteBranch,
                              detached: nextLocal === '',
                              upToCommit: undefined
                            })
                            void loadPreview(entry.repo.dir, nextLocal, nextRemote, nextRemoteBranch)
                          }}
                        >
                          {entry.detached && <option value="">{entry.status?.current ?? 'HEAD (detached)'}</option>}
                          {localBranches.map((b) => (
                            <option key={b.name} value={b.name}>
                              {b.name}
                            </option>
                          ))}
                        </select>

                        <span className="git-push-arrow mono">→</span>

                        {remotes.length === 0 ? (
                          onOpenRemotes !== undefined ? (
                            <button
                              type="button"
                              className="btn small"
                              onClick={(ev) => {
                                ev.stopPropagation()
                                close()
                                onOpenRemotes()
                              }}
                              data-testid="git-push-define-remote"
                            >
                              {t('git.pushDefineRemote')}
                            </button>
                          ) : (
                            <span className="muted git-push-meta">{t('git.pushDefineRemote')}</span>
                          )
                        ) : (
                          <>
                            <select
                              className="git-push-select remote mono"
                              aria-label={t('git.pushRemote')}
                              title={entry.remote || t('git.pushRemote')}
                              value={entry.remote}
                              disabled={pushing}
                              data-testid="git-push-remote"
                              onChange={(ev) => {
                                const nextRemote = ev.target.value
                                updateEntry(entry.repo.dir, { remote: nextRemote, upToCommit: undefined })
                                void loadPreview(entry.repo.dir, entry.localBranch, nextRemote, entry.remoteBranch.trim())
                              }}
                            >
                              {remotes.map((r) => (
                                <option key={r.name} value={r.name}>
                                  {r.name}
                                </option>
                              ))}
                            </select>
                            <span className="git-push-slash mono">/</span>
                            <input
                              className={`git-push-input remote-branch mono${invalidRemoteBranch ? ' invalid' : ''}`}
                              aria-label={t('git.pushRemoteBranch')}
                              title={t('git.pushRemoteBranchHint')}
                              placeholder={t('git.pushRemoteBranchPh')}
                              list={datalistId}
                              value={entry.remoteBranch}
                              disabled={pushing}
                              data-testid="git-push-remote-branch"
                              onChange={(ev) => {
                                const nextRb = ev.target.value
                                updateEntry(entry.repo.dir, { remoteBranch: nextRb, upToCommit: undefined })
                                void loadPreview(entry.repo.dir, entry.localBranch, entry.remote, nextRb.trim())
                              }}
                            />
                            <datalist id={datalistId}>
                              {remoteBranches.map((rb) => (
                                <option key={rb} value={rb} />
                              ))}
                            </datalist>
                          </>
                        )}

                        {pv?.isNewBranch && (
                          <span className="git-push-badge new" data-testid="git-push-new-badge">
                            New
                          </span>
                        )}
                        {pv !== null && pv.ahead > 0 && <span className="git-push-badge ahead mono">↑{pv.ahead}</span>}
                        {pv !== null && pv.behind > 0 && (
                          <span className="git-push-badge behind mono" title={t('git.pushBehindWarn')}>
                            ↓{pv.behind}
                          </span>
                        )}
                        {entry.pushState === 'ok' && <span className="git-push-badge ok">✓</span>}
                        {entry.pushState === 'pushing' && <span className="muted git-push-meta">{t('git.busy')}</span>}
                      </>
                    )}
                  </div>

                  {/* 状态提示：detached / behind / upToCommit */}
                  {entry.detached && <p className="git-push-warn">{t('git.pushDetachedWarn')}</p>}
                  {!entry.detached && pv !== null && pv.behind > 0 && (
                    <p className="git-push-warn">{t('git.pushBehindWarn')}</p>
                  )}
                  {entry.upToCommit !== undefined && (
                    <div className="git-push-upto-chip" data-testid="git-push-upto-chip">
                      <span>{t('git.pushUpToLabel', { short: entry.upToCommit.slice(0, 7) })}</span>
                      <button
                        type="button"
                        className="git-push-chip-x"
                        onClick={(ev) => {
                          ev.stopPropagation()
                          updateEntry(entry.repo.dir, { upToCommit: undefined })
                        }}
                      >
                        ×
                      </button>
                    </div>
                  )}

                  {/* 待推 commits 列表 */}
                  {!entry.statusLoading && remotes.length > 0 && !entry.detached && (
                    <div className="git-push-commits">
                      {entry.previewLoading ? (
                        <p className="muted git-push-empty">{t('common.loading')}</p>
                      ) : entry.previewError !== '' ? (
                        <p className="muted git-push-empty">{entry.previewError}</p>
                      ) : pv === null || pv.commits.length === 0 ? (
                        <p className="muted git-push-empty" data-testid="git-push-empty">
                          {pv?.isNewBranch ? t('git.pushNewBranchEmpty') : t('git.pushNoCommits')}
                        </p>
                      ) : (
                        <>
                          {pv.commits.map((c, idx) => {
                            const selected =
                              selectedCommit?.repoDir === entry.repo.dir && selectedCommit.hash === c.hash
                            const skipped = upToIdx >= 0 && idx < upToIdx
                            return (
                              <div
                                key={c.hash}
                                className={`git-push-commit${selected ? ' selected' : ''}${skipped ? ' skipped' : ''}`}
                                data-testid="git-push-commit"
                                data-hash={c.hash}
                                onClick={(ev) => {
                                  ev.stopPropagation()
                                  setActiveRepoDir(entry.repo.dir)
                                  setSelectedCommit({ repoDir: entry.repo.dir, hash: c.hash })
                                }}
                                onContextMenu={(ev) => {
                                  ev.preventDefault()
                                  ev.stopPropagation()
                                  updateEntry(entry.repo.dir, { upToCommit: c.hash })
                                }}
                              >
                                <span className="git-push-hash mono">{c.short}</span>
                                <span className="git-push-subj" title={c.subject}>
                                  {c.subject}
                                </span>
                                <span className="git-push-author">{c.author}</span>
                                <span className="git-push-date mono">{relTime(c.date)}</span>
                                <button
                                  type="button"
                                  className="git-push-upto-btn"
                                  title={t('git.pushUpToHere')}
                                  onClick={(ev) => {
                                    ev.stopPropagation()
                                    updateEntry(entry.repo.dir, { upToCommit: c.hash })
                                  }}
                                >
                                  ⇡
                                </button>
                              </div>
                            )
                          })}
                          {pv.truncated && (
                            <p className="muted git-push-empty">
                              {t('git.pushTruncated', { shown: String(pv.commits.length), total: String(pv.ahead) })}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* 右栏：选中 commit 的变更文件与详情 */}
          <div className="git-push-right" data-testid="git-push-detail">
            {selectedCommit === null ? (
              <p className="muted git-hint">{t('git.detailHint')}</p>
            ) : detailLoading && activeDetail === undefined ? (
              <p className="muted git-hint">{t('common.loading')}</p>
            ) : detailError !== '' ? (
              <p className="inline-error" role="alert">
                {detailError}
              </p>
            ) : activeDetail === undefined ? null : (
              <>
                <div className="git-push-detail-head">
                  <div className="git-push-detail-msg">{activeDetail.message || t('git.noMessage')}</div>
                  <div className="git-push-detail-meta mono">
                    {activeDetail.hash.slice(0, 8)} · {activeDetail.author} · {relTime(activeDetail.date)}
                  </div>
                </div>
                <div className="git-push-detail-files">
                  {activeDetail.files.length === 0 ? (
                    <p className="muted git-hint">{t('git.noFiles')}</p>
                  ) : (
                    activeDetail.files.map((f) => {
                      const { name, dir } = splitFilePath(f.path)
                      return (
                        <button
                          type="button"
                          key={`${f.status}-${f.path}`}
                          className="git-file-row"
                          title={f.oldPath !== undefined ? `${f.oldPath} → ${f.path}` : f.path}
                          onClick={() => openFileDiff(activeDetail.repoDir, activeDetail.hash, f.path)}
                        >
                          <span className={`git-st-badge ${f.status}`}>{f.status}</span>
                          <span className="git-file-name mono">{name}</span>
                          {dir !== '' && <span className="git-file-dir mono">{dir}</span>}
                          <span className="git-file-num mono">
                            {f.add !== undefined && <span className="add">+{f.add}</span>}{' '}
                            {f.del !== undefined && <span className="del">-{f.del}</span>}
                          </span>
                        </button>
                      )
                    })
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* 失败详情与 non-fast-forward 恢复区 */}
        {failedEntries.length > 0 && (
          <div className="git-push-errors" role="alert" data-testid="git-push-errors">
            {failedEntries.map((fe) => {
              const rejected = isPushRejectedError(fe.pushError)
              return (
                <div key={fe.repo.dir} className="git-push-err-item">
                  <div className="git-push-err-head">
                    <strong>
                      {multiRepo ? `${fe.repo.name}: ` : ''}
                      {t('git.pushFailedTitle')}
                    </strong>
                    <span style={{ flex: 1 }} />
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => {
                        void bridge.copyText(fe.pushError).catch(() => {})
                        setCopiedErr(fe.repo.dir)
                        window.setTimeout(() => setCopiedErr((c) => (c === fe.repo.dir ? null : c)), 1500)
                      }}
                    >
                      {copiedErr === fe.repo.dir ? t('git.pushCopied') : t('git.pushCopyErr')}
                    </button>
                  </div>
                  <pre className="git-push-err-pre mono">{fe.pushError}</pre>
                  {rejected && (
                    <div className="git-push-recover" data-testid="git-push-recover">
                      <span className="muted">{t('git.pushRejectedHint')}</span>
                      <button
                        type="button"
                        className="btn small"
                        disabled={fe.recovering || pushing}
                        onClick={() => void handleRecoverPull(fe.repo.dir, 'default')}
                      >
                        {fe.recovering ? t('git.busy') : t('git.pushRecoverMerge')}
                      </button>
                      <button
                        type="button"
                        className="btn small"
                        disabled={fe.recovering || pushing}
                        onClick={() => void handleRecoverPull(fe.repo.dir, 'rebase')}
                      >
                        {fe.recovering ? t('git.busy') : t('git.pushRecoverRebase')}
                      </button>
                      {!isProtectedBranch(fe.remoteBranch.trim()) && (
                        <button
                          type="button"
                          className="btn small danger"
                          disabled={fe.recovering || pushing}
                          onClick={() => requestPush('with-lease')}
                        >
                          {t('git.pushForceLease')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* 内联强推/受保护分支二次确认 */}
        {pendingForce !== null && (
          <div className="git-push-confirm" role="alert" data-testid="git-push-force-confirm">
            <p className="git-push-confirm-text">
              {pendingForce === 'with-lease' ? t('git.pushForceLeaseWarn') : t('git.pushForceWarn')}
              {needsBranchConfirm && (
                <>
                  {' '}
                  <strong>{t('git.pushProtectedWarn', { branch: requiredBranchName })}</strong>
                </>
              )}
            </p>
            <div className="git-push-confirm-row">
              {needsBranchConfirm && (
                <input
                  className="git-dialog-input mono"
                  style={{ maxWidth: 220 }}
                  placeholder={t('git.pushProtectedPh', { branch: requiredBranchName })}
                  value={confirmBranchInput}
                  autoFocus
                  data-testid="git-push-protected-input"
                  onChange={(ev) => setConfirmBranchInput(ev.target.value)}
                />
              )}
              <span style={{ flex: 1 }} />
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setPendingForce(null)
                  setConfirmBranchInput('')
                }}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn small danger"
                disabled={needsBranchConfirm && confirmBranchInput.trim() !== requiredBranchName}
                data-testid="git-push-force-submit"
                onClick={() => void executePush(pendingForce)}
              >
                {pendingForce === 'with-lease' ? t('git.pushForceLease') : t('git.pushForceBtn')}
              </button>
            </div>
          </div>
        )}

        {/* 底栏选项 + Split Push 按钮 */}
        <div className="git-push-footer">
          <div className="git-push-opts">
            {activeEntry !== undefined && (
              <label className="git-check">
                <input
                  type="checkbox"
                  checked={activeEntry.setUpstream}
                  disabled={pushing || activeEntry.upToCommit !== undefined}
                  onChange={(ev) => updateEntry(activeEntry.repo.dir, { setUpstream: ev.target.checked })}
                />
                {t('git.pushSetUpstream')}
              </label>
            )}
            <label className="git-push-opt-select">
              <span>{t('git.pushTagsLabel')}</span>
              <select
                className="git-push-select"
                value={tags}
                disabled={pushing}
                aria-label={t('git.pushTagsLabel')}
                onChange={(ev) => setTags(ev.target.value as WorkbenchPushTagsMode)}
              >
                <option value="none">{t('git.pushTagsNone')}</option>
                <option value="follow">{t('git.pushTagsFollow')}</option>
                <option value="all">{t('git.pushTagsAll')}</option>
              </select>
            </label>
            <label className="git-check" title={t('git.pushNoVerifyHint')}>
              <input
                type="checkbox"
                checked={noVerify}
                disabled={pushing}
                onChange={(ev) => setNoVerify(ev.target.checked)}
              />
              {t('git.pushNoVerify')}
            </label>
          </div>

          <div className="git-dialog-actions">
            <button type="button" className="btn" disabled={pushing} onClick={close}>
              {t('common.cancel')}
            </button>
            <div className="git-push-split">
              <button
                type="button"
                className="btn primary git-push-split-main"
                disabled={!canPush}
                data-testid="git-push-submit"
                onClick={() => requestPush('none')}
              >
                {pushing
                  ? t('git.busy')
                  : multiRepo && validCheckedEntries.length > 1
                    ? `${t('git.pushConfirm')} (${validCheckedEntries.length})`
                    : t('git.pushConfirm')}
              </button>
              <button
                type="button"
                className="btn primary git-push-split-caret"
                disabled={!canPush}
                aria-label={t('git.pushMoreOptions')}
                aria-expanded={menuOpen}
                data-testid="git-push-menu-btn"
                onClick={() => setMenuOpen((v) => !v)}
              >
                ▾
              </button>
              {menuOpen && (
                <div className="git-push-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="git-push-menu-item"
                    data-testid="git-push-opt-lease"
                    onClick={() => requestPush('with-lease')}
                  >
                    {t('git.pushForceLease')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="git-push-menu-item danger"
                    data-testid="git-push-opt-force"
                    onClick={() => requestPush('force')}
                  >
                    {t('git.pushForceBtn')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 单文件 Diff 弹窗 */}
      {fileDiff !== null && (
        <div
          className="git-dialog-overlay"
          role="dialog"
          aria-label={fileDiff.path}
          onClick={(e) => {
            if (e.target === e.currentTarget) setFileDiff(null)
          }}
        >
          <div className="git-dialog-card git-filediff-card">
            <p className="git-dialog-title">
              <code>{fileDiff.hash.slice(0, 8)}</code> · {fileDiff.path}
            </p>
            <div className="git-filediff-body">
              {fileDiff.detail.binary ? (
                <p className="muted git-hint">{t('review.binary')}</p>
              ) : fileDiff.detail.hunks.length === 0 ? (
                <p className="muted git-hint">{t('git.noDiff')}</p>
              ) : (
                fileDiff.detail.hunks.map((h, i) => (
                  <pre key={i} className="git-hunk">
                    <span className="dl-hunk">
                      {h.header}
                      {'\n'}
                    </span>
                    {h.lines.map((l, j) => (
                      <span key={j} className={l.type === 'add' ? 'dl-add' : l.type === 'del' ? 'dl-del' : 'dl-ctx'}>
                        {l.text}
                        {'\n'}
                      </span>
                    ))}
                  </pre>
                ))
              )}
            </div>
            <div className="git-dialog-actions">
              <button type="button" className="btn" onClick={() => setFileDiff(null)}>
                {t('common.close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
