import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type {
  WorkbenchMergeMode,
  WorkbenchPullMode,
  WorkbenchRepoEntry,
  WorkbenchRepoStatus
} from '../../../shared/git-workbench'
import { makeSyncTranslator, type GitSyncBridge } from './sync-bridge'
import './styles.css'

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isSafeRefClient(ref: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(ref) &&
    !ref.includes('..') &&
    !ref.includes(' ') &&
    !ref.startsWith('-')
  )
}

function resolvePullTarget(
  status: WorkbenchRepoStatus | null,
  initialBranch?: string,
  initialIsRemote?: boolean
): { remote: string; branch: string } {
  const remotes = status?.remotes ?? []
  const defaultRemote = remotes[0]?.name ?? ''
  if (initialBranch !== undefined && initialBranch !== '') {
    if (initialIsRemote === true && initialBranch.includes('/')) {
      const slash = initialBranch.indexOf('/')
      const r = initialBranch.slice(0, slash)
      const b = initialBranch.slice(slash + 1)
      return {
        remote: remotes.some((x) => x.name === r) ? r : defaultRemote,
        branch: b
      }
    }
    const localInfo = status?.branches.find((b) => !b.isRemote && b.name === initialBranch)
    if (localInfo?.upstream !== undefined && localInfo.upstream.includes('/')) {
      const slash = localInfo.upstream.indexOf('/')
      const r = localInfo.upstream.slice(0, slash)
      const b = localInfo.upstream.slice(slash + 1)
      return {
        remote: remotes.some((x) => x.name === r) ? r : defaultRemote,
        branch: b
      }
    }
    return { remote: defaultRemote, branch: initialBranch }
  }
  const cur = status?.current ?? ''
  const curInfo = status?.branches.find((b) => !b.isRemote && b.name === cur)
  if (curInfo?.upstream !== undefined && curInfo.upstream.includes('/')) {
    const slash = curInfo.upstream.indexOf('/')
    const r = curInfo.upstream.slice(0, slash)
    const b = curInfo.upstream.slice(slash + 1)
    return {
      remote: remotes.some((x) => x.name === r) ? r : defaultRemote,
      branch: b
    }
  }
  return { remote: defaultRemote, branch: cur.startsWith('HEAD') ? '' : cur }
}

export interface GitPullDialogProps {
  bridge: GitSyncBridge
  projectDir: string
  repos: WorkbenchRepoEntry[]
  initialRepoDir: string
  initialStatus: WorkbenchRepoStatus | null
  initialBranch?: string
  initialIsRemote?: boolean
  close: () => void
  onOpenRemotes?: () => void
  onAfterPull: (repoDir: string) => void
}

export function GitPullDialog(props: GitPullDialogProps): ReactElement {
  const {
    bridge,
    projectDir,
    repos,
    initialRepoDir,
    initialStatus,
    initialBranch,
    initialIsRemote,
    close,
    onOpenRemotes,
    onAfterPull
  } = props
  const t = useMemo(() => makeSyncTranslator(bridge.t), [bridge.t])
  const cardRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)

  const repoList = useMemo(
    () =>
      repos.length > 0
        ? repos
        : [{ name: projectDir.split('/').pop() || 'repo', relPath: '.', dir: initialRepoDir }],
    [initialRepoDir, projectDir, repos]
  )
  const repoArgOf = useCallback(
    (dir: string): string | undefined => (dir !== projectDir ? dir : undefined),
    [projectDir]
  )

  const [repoDir, setRepoDir] = useState(initialRepoDir)
  const [status, setStatus] = useState<WorkbenchRepoStatus | null>(initialStatus)
  const [loadingStatus, setLoadingStatus] = useState(initialStatus === null)
  const initTgt = resolvePullTarget(initialStatus, initialBranch, initialIsRemote)
  const [remote, setRemote] = useState(initTgt.remote)
  const [branch, setBranch] = useState(initTgt.branch)
  const [mode, setMode] = useState<WorkbenchPullMode>('default')
  const [busy, setBusy] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    const card = cardRef.current
    if (card !== null && !card.contains(document.activeElement)) card.focus()
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadStatusFor = useCallback(
    async (dir: string, keepBranch?: string, keepIsRemote?: boolean) => {
      setLoadingStatus(true)
      setError('')
      try {
        const rArg = repoArgOf(dir)
        const r = await bridge.getRepoStatus(rArg)
        if (!mountedRef.current) return
        if (r.ok) {
          setStatus(r.status)
          const tgt = resolvePullTarget(r.status, keepBranch, keepIsRemote)
          setRemote(tgt.remote)
          setBranch(tgt.branch)
        } else {
          setError(r.error)
        }
      } catch (err) {
        if (mountedRef.current) setError(errMsg(err))
      } finally {
        if (mountedRef.current) setLoadingStatus(false)
      }
    },
    [bridge, repoArgOf]
  )

  const didInitRef = useRef(false)
  useEffect(() => {
    if (didInitRef.current) return
    didInitRef.current = true
    if (initialStatus === null) {
      void loadStatusFor(initialRepoDir, initialBranch, initialIsRemote)
    }
  }, [initialBranch, initialIsRemote, initialRepoDir, initialStatus, loadStatusFor])

  const remotes = status?.remotes ?? []
  const remoteBranches = useMemo(
    () =>
      (status?.branches ?? [])
        .filter((b) => b.isRemote && b.name.startsWith(`${remote}/`))
        .map((b) => b.name.slice(remote.length + 1))
        .filter((n) => n !== 'HEAD'),
    [remote, status]
  )
  const currentBranch = status?.current ?? ''
  const trimmedBranch = branch.trim()
  const invalidBranch = trimmedBranch !== '' && !isSafeRefClient(trimmedBranch)
  const canPull = !busy && !fetching && !loadingStatus && remotes.length > 0 && remote !== '' && !invalidBranch

  const handleFetch = async (): Promise<void> => {
    if (fetching || busy) return
    setFetching(true)
    setError('')
    try {
      const rArg = repoArgOf(repoDir)
      await bridge.fetch(true, rArg)
      await loadStatusFor(repoDir, trimmedBranch || undefined, false)
    } catch (err) {
      if (mountedRef.current) setError(errMsg(err))
    } finally {
      if (mountedRef.current) setFetching(false)
    }
  }

  const handlePull = async (): Promise<void> => {
    if (!canPull) return
    setBusy(true)
    setError('')
    try {
      const rArg = repoArgOf(repoDir)
      const r = await bridge.pull(
        {
          mode,
          ...(remote !== '' && trimmedBranch !== '' ? { remote, branch: trimmedBranch } : {})
        },
        rArg
      )
      if (!mountedRef.current) return
      if (r.ok) {
        onAfterPull(repoDir)
        close()
      } else {
        setError(r.error ?? t('git.actionFailed'))
      }
    } catch (err) {
      if (mountedRef.current) setError(errMsg(err))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <div
      className="git-dialog-overlay"
      role="dialog"
      aria-label={t('git.pullTitle')}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close()
      }}
    >
      <div className="git-dialog-card git-pm-card" ref={cardRef} tabIndex={-1} data-testid="git-pull-dialog">
        <button type="button" className="git-dialog-close" aria-label={t('common.close')} disabled={busy} onClick={close}>
          ×
        </button>

        <div className="git-push-header">
          <p className="git-dialog-title">{t('git.pullTitle')}</p>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="btn small"
            disabled={fetching || busy || remotes.length === 0}
            onClick={() => void handleFetch()}
            data-testid="git-pull-fetch"
          >
            ⟳ {fetching ? t('git.busy') : t('git.pushFetchRefresh')}
          </button>
        </div>

        {/* 仓库选择 */}
        <div className="git-pm-row">
          <span className="git-pm-label">{t('git.pmRepoLabel')}</span>
          <select
            className="git-push-select git-pm-flex mono"
            aria-label={t('git.repoSelect')}
            value={repoDir}
            disabled={busy || fetching || repoList.length <= 1}
            data-testid="git-pull-repo"
            onChange={(ev) => {
              const next = ev.target.value
              setRepoDir(next)
              void loadStatusFor(next)
            }}
          >
            {repoList.map((r) => (
              <option key={r.dir} value={r.dir}>
                {r.name}
              </option>
            ))}
          </select>
        </div>

        {/* 来源 remote/branch → 当前分支（单行不换行） */}
        <div className="git-pm-row">
          <span className="git-pm-label">{t('git.pmFromLabel')}</span>
          {loadingStatus ? (
            <span className="muted git-push-meta">{t('common.loading')}</span>
          ) : remotes.length === 0 ? (
            onOpenRemotes !== undefined ? (
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  close()
                  onOpenRemotes()
                }}
                data-testid="git-pull-define-remote"
              >
                {t('git.pushDefineRemote')}
              </button>
            ) : (
              <span className="muted git-push-meta">{t('git.pushDefineRemote')}</span>
            )
          ) : (
            <div className="git-pm-mapping">
              <select
                className="git-push-select remote mono"
                aria-label={t('git.pushRemote')}
                value={remote}
                disabled={busy}
                data-testid="git-pull-remote"
                onChange={(ev) => setRemote(ev.target.value)}
              >
                {remotes.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.name}
                  </option>
                ))}
              </select>
              <span className="git-push-slash mono">/</span>
              <input
                className={`git-push-input remote-branch mono${invalidBranch ? ' invalid' : ''}`}
                aria-label={t('git.pullBranchLabel')}
                list="git-pull-remote-branches"
                value={branch}
                disabled={busy}
                data-testid="git-pull-branch"
                placeholder={t('git.pullBranchPh')}
                onChange={(ev) => setBranch(ev.target.value)}
              />
              <datalist id="git-pull-remote-branches">
                {remoteBranches.map((rb) => (
                  <option key={rb} value={rb} />
                ))}
              </datalist>
              <span className="git-push-arrow mono">→</span>
              <span className="git-pm-cur mono" title={currentBranch}>
                {currentBranch || 'HEAD'}
              </span>
            </div>
          )}
        </div>

        {/* 拉取模式 */}
        <div className="git-radio" role="radiogroup" aria-label={t('git.pullModeLabel')}>
          {(['default', 'rebase', 'ff-only'] as const).map((m) => (
            <label key={m}>
              <input type="radio" name="pull-mode" checked={mode === m} onChange={() => setMode(m)} />
              {t(`git.pullMode.${m}`)}
            </label>
          ))}
        </div>

        {error !== '' && (
          <div className="git-push-errors" role="alert" data-testid="git-pull-error">
            <div className="git-push-err-head">
              <strong>{t('git.actionFailed')}</strong>
              <span style={{ flex: 1 }} />
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  void bridge.copyText(error).catch(() => {})
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1500)
                }}
              >
                {copied ? t('git.pushCopied') : t('git.pushCopyErr')}
              </button>
            </div>
            <pre className="git-push-err-pre mono">{error}</pre>
          </div>
        )}

        <div className="git-dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!canPull}
            data-testid="git-pull-submit"
            onClick={() => void handlePull()}
          >
            {busy ? t('git.busy') : t('git.pullConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface GitMergeDialogProps {
  bridge: GitSyncBridge
  projectDir: string
  repos: WorkbenchRepoEntry[]
  initialRepoDir: string
  initialStatus: WorkbenchRepoStatus | null
  initialBranch: string
  close: () => void
  onAfterMerge: (repoDir: string) => void
}

export function GitMergeDialog(props: GitMergeDialogProps): ReactElement {
  const { bridge, projectDir, repos, initialRepoDir, initialStatus, initialBranch, close, onAfterMerge } = props
  const t = useMemo(() => makeSyncTranslator(bridge.t), [bridge.t])
  const cardRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)

  const repoList = useMemo(
    () =>
      repos.length > 0
        ? repos
        : [{ name: projectDir.split('/').pop() || 'repo', relPath: '.', dir: initialRepoDir }],
    [initialRepoDir, projectDir, repos]
  )
  const repoArgOf = useCallback(
    (dir: string): string | undefined => (dir !== projectDir ? dir : undefined),
    [projectDir]
  )

  const [repoDir, setRepoDir] = useState(initialRepoDir)
  const [status, setStatus] = useState<WorkbenchRepoStatus | null>(initialStatus)
  const [sourceBranch, setSourceBranch] = useState(initialBranch)
  const [mode, setMode] = useState<WorkbenchMergeMode>('default')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    const card = cardRef.current
    if (card !== null && !card.contains(document.activeElement)) card.focus()
    return () => {
      mountedRef.current = false
    }
  }, [])

  const currentBranch = status?.current ?? ''
  const mergeableBranches = useMemo(
    () =>
      (status?.branches ?? [])
        .filter((b) => b.name !== currentBranch && !b.name.endsWith('/HEAD'))
        .map((b) => b.name),
    [currentBranch, status]
  )

  const handleRepoChange = async (nextDir: string): Promise<void> => {
    setRepoDir(nextDir)
    setError('')
    try {
      const rArg = repoArgOf(nextDir)
      const r = await bridge.getRepoStatus(rArg)
      if (!mountedRef.current) return
      if (r.ok) {
        setStatus(r.status)
        const nextList = r.status.branches
          .filter((b) => b.name !== r.status.current && !b.name.endsWith('/HEAD'))
          .map((b) => b.name)
        setSourceBranch(nextList.includes(sourceBranch) ? sourceBranch : (nextList[0] ?? ''))
      } else {
        setError(r.error)
      }
    } catch (err) {
      if (mountedRef.current) setError(errMsg(err))
    }
  }

  const canMerge = !busy && sourceBranch.trim() !== '' && sourceBranch !== currentBranch

  const handleMerge = async (): Promise<void> => {
    if (!canMerge) return
    setBusy(true)
    setError('')
    try {
      const rArg = repoArgOf(repoDir)
      const r = await bridge.merge({ branch: sourceBranch.trim(), mode }, rArg)
      if (!mountedRef.current) return
      if (r.ok) {
        onAfterMerge(repoDir)
        close()
      } else {
        setError(r.error ?? t('git.actionFailed'))
      }
    } catch (err) {
      if (mountedRef.current) setError(errMsg(err))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const dialogLabel = t('git.mergeTitle', { name: sourceBranch || initialBranch })

  return (
    <div
      className="git-dialog-overlay"
      role="dialog"
      aria-label={dialogLabel}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close()
      }}
    >
      <div className="git-dialog-card git-pm-card" ref={cardRef} tabIndex={-1} data-testid="git-merge-dialog">
        <button type="button" className="git-dialog-close" aria-label={t('common.close')} disabled={busy} onClick={close}>
          ×
        </button>

        <p className="git-dialog-title">{dialogLabel}</p>

        {repoList.length > 1 && (
          <div className="git-pm-row">
            <span className="git-pm-label">{t('git.pmRepoLabel')}</span>
            <select
              className="git-push-select git-pm-flex mono"
              aria-label={t('git.repoSelect')}
              value={repoDir}
              disabled={busy}
              data-testid="git-merge-repo"
              onChange={(ev) => void handleRepoChange(ev.target.value)}
            >
              {repoList.map((r) => (
                <option key={r.dir} value={r.dir}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* sourceBranch → currentBranch（单行不换行） */}
        <div className="git-pm-row">
          <span className="git-pm-label">{t('git.pmFromLabel')}</span>
          <div className="git-pm-mapping">
            <select
              className="git-push-select branch mono"
              aria-label={t('git.mergeSourceLabel')}
              value={sourceBranch}
              disabled={busy}
              data-testid="git-merge-source"
              onChange={(ev) => setSourceBranch(ev.target.value)}
            >
              {!mergeableBranches.includes(sourceBranch) && sourceBranch !== '' && (
                <option value={sourceBranch}>{sourceBranch}</option>
              )}
              {mergeableBranches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
            <span className="git-push-arrow mono">→</span>
            <span className="git-pm-cur mono" title={currentBranch}>
              {currentBranch || 'HEAD'}
            </span>
          </div>
        </div>

        <div className="git-radio" role="radiogroup" aria-label={t('git.mergeModeLabel')}>
          {(['default', 'ff-only', 'no-ff', 'squash'] as const).map((m) => (
            <label key={m}>
              <input
                type="radio"
                name="merge-mode"
                checked={mode === m}
                onChange={() => setMode(m)}
                data-testid={`git-merge-${m}`}
              />
              {t(`git.mergeMode.${m}`)}
            </label>
          ))}
        </div>

        {error !== '' && (
          <div className="git-push-errors" role="alert" data-testid="git-merge-error">
            <div className="git-push-err-head">
              <strong>{t('git.actionFailed')}</strong>
              <span style={{ flex: 1 }} />
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  void bridge.copyText(error).catch(() => {})
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1500)
                }}
              >
                {copied ? t('git.pushCopied') : t('git.pushCopyErr')}
              </button>
            </div>
            <pre className="git-push-err-pre mono">{error}</pre>
          </div>
        )}

        <div className="git-dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!canMerge}
            data-testid="git-merge-submit"
            onClick={() => void handleMerge()}
          >
            {busy ? t('git.busy') : t('git.mergeConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
