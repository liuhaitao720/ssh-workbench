/**
 * 传输弹窗完整内容（FinalShell 式，v2.1.7 / v2.5.0 UI 审查重构）：
 * - 统一 440px（窄视口自适应）弹窗表面与 4 列等齐栅格（消灭 48px 文件名裁切与非活动行列错位）
 * - 真实累计字节进度（移除失真的 `/4` 假速率）
 * - 全 SVG 图标 + 完整 aria-label 可访问名称
 */
import { useEffect, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import type { TransferItem } from '../../../shared/types'
import { useI18n } from '../i18n'
import { Icon } from './icons'

export const XFER_POP_WIDTH = 440

/**
 * 传输浮窗定位纯函数：锚点可见=贴按钮右下；不可见（零矩形/未挂载）=视口右下固定位。
 */
export function computeTransfersPos(
  rect: { right: number; bottom: number; width: number; height: number } | null,
  vw: number,
  vh: number
): { left: number; top: number; maxHeight: number } {
  const w = Math.min(XFER_POP_WIDTH, vw - 16)
  const visible = rect !== null && rect.width > 0 && rect.height > 0
  const left = visible ? Math.max(8, Math.min(rect.right - w, vw - w - 8)) : Math.max(8, vw - w - 12)
  const top = visible ? Math.min(rect.bottom + 6, Math.max(8, vh - 96)) : Math.max(8, vh - 432)
  const maxHeight = Math.max(160, vh - top - 12)
  return { left, top, maxHeight }
}

export function fmtTransferSize(n: number): string {
  if (n < 1024) return `${n}B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(1)}GB`
}

/** 完整传输浮窗内容——RemoteFilesPanel 按钮与 TaskTermStrip 交付清单共用 */
export function TransfersPopoverContent({
  connectionId,
  items,
  onClose,
  style,
  popRef
}: {
  connectionId: string
  items: TransferItem[]
  onClose: () => void
  style?: CSSProperties
  popRef?: RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useI18n()
  const [saveDir, setSaveDir] = useState('')

  useEffect(() => {
    if (connectionId === '') return
    let alive = true
    void window.cwb
      .getTransfersSaveDir(connectionId)
      .then((dir) => {
        if (alive && dir !== '') setSaveDir(dir)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [connectionId])

  const openSaveDir = async (): Promise<void> => {
    if (saveDir === '') return
    await window.cwb.openLocalPath(saveDir).catch(() => undefined)
  }

  const active = items.filter((i) => i.status === 'active' || i.status === 'queued')
  const finished = items.filter((i) => i.status === 'done' || i.status === 'error' || i.status === 'canceled')
  const totalBytes = active.reduce((n, i) => n + i.totalBytes, 0)
  const doneBytes = active.reduce((n, i) => n + i.transferredBytes, 0)
  const pct = totalBytes > 0 ? Math.round((doneBytes / totalBytes) * 100) : 0

  const title =
    active.length > 0
      ? `${t('files.xferBtn')} · ${t('files.xferBtnActive', { n: String(active.length), pct: String(pct) })}`
      : items.length > 0
        ? `${t('files.xferBtn')}（${items.length}）`
        : t('files.xferBtn')

  return (
    <div
      ref={popRef}
      className="xfer-pop"
      style={style}
      role="dialog"
      aria-label={t('files.xferBtn')}
      data-testid="xfer-pop"
    >
      <div className="xfer-pop-head" title={title}>
        <span className="xfer-pop-title">
          <b>{t('files.xferBtn')}</b>
          {items.length > 0 && <span className="xfer-pop-count">{items.length}</span>}
        </span>
        <span className="xfer-pop-acts">
          {finished.length > 0 && (
            <button
              type="button"
              className="btn small"
              data-testid="btn-xfer-clear"
              onClick={() => void window.cwb.clearFinishedTransfers()}
            >
              {t('files.xferClear')}
            </button>
          )}
          <button
            type="button"
            className="btn small xfer-icon-btn"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={onClose}
          >
            <Icon name="x" size={12} />
          </button>
        </span>
      </div>
      {active.length > 0 && (
        <div className="xfer-pop-aggr">
          <div className="prog" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <i style={{ width: `${pct}%` }} />
          </div>
          <span className="xfer-meta">
            {pct}%
            {totalBytes > 0 ? ` · ${fmtTransferSize(doneBytes)} / ${fmtTransferSize(totalBytes)}` : ''} ·{' '}
            {t('files.transfersActive', { n: String(active.length) })}
          </span>
        </div>
      )}
      <div
        className="xfer-savedir"
        data-testid="xfer-savedir"
        title={saveDir}
        onDoubleClick={() => void openSaveDir()}
      >
        <Icon name="folder" size={12} className="xfer-savedir-ico" />
        <span className="xfer-savedir-label">{t('files.saveDirLabel')}:</span>
        <span className="xfer-savedir-path mono">{saveDir !== '' ? saveDir : t('files.defaultSaveDir')}</span>
        {saveDir !== '' && (
          <button
            type="button"
            className="btn small xfer-open-dir"
            data-testid="btn-open-savedir"
            onClick={() => void openSaveDir()}
          >
            {t('files.openDirBtn')}
          </button>
        )}
      </div>
      <div className="xfer-pop-list" data-testid="xfer-table">
        {items.length === 0 ? (
          <p className="xfer-empty">{t('files.xferEmpty')}</p>
        ) : (
          <>
            <div className="xfer-head">
              <span aria-hidden="true" />
              <span>{t('files.xferColFile')}</span>
              <span className="xfer-col-right">{t('files.xferColProgress')}</span>
              <span aria-hidden="true" />
            </div>
            {items.map((i) => {
              const p = i.totalBytes > 0 ? Math.round((i.transferredBytes / i.totalBytes) * 100) : 0
              const isPending = i.status === 'active' || i.status === 'queued'
              const dirLabel = i.direction === 'upload' ? t('files.xferDirUpload') : t('files.xferDirDownload')
              return (
                <div key={i.id} className="xfer-row" data-transfer-id={i.id}>
                  <span className="xfer-dir" title={dirLabel} aria-label={dirLabel}>
                    <Icon name={i.direction === 'upload' ? 'upload' : 'download'} size={13} />
                  </span>
                  <div className="xfer-file-cell">
                    <span className="xfer-name" title={i.name}>
                      {i.name}
                    </span>
                    {i.status === 'error' && i.error ? (
                      <span className="xfer-sub is-error" title={i.error}>
                        {i.error}
                      </span>
                    ) : isPending && i.totalBytes > 0 ? (
                      <span className="xfer-sub mono">
                        {fmtTransferSize(i.transferredBytes)} / {fmtTransferSize(i.totalBytes)}
                      </span>
                    ) : i.totalBytes > 0 ? (
                      <span className="xfer-sub mono">{fmtTransferSize(i.totalBytes)}</span>
                    ) : null}
                  </div>
                  <div className="xfer-status-cell">
                    {isPending ? (
                      <div className="xfer-prog-inline">
                        <div className="prog" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}>
                          <i style={{ width: `${p}%` }} />
                        </div>
                        <span className="xfer-st">
                          {i.status === 'queued' ? t('files.xferQueued') : `${p}%`}
                        </span>
                      </div>
                    ) : (
                      <span className="xfer-st-pill" data-status={i.status}>
                        {i.status === 'done'
                          ? t('files.xferDone')
                          : i.status === 'canceled'
                            ? t('files.xferCanceled')
                            : t('files.xferError')}
                      </span>
                    )}
                  </div>
                  <div className="xfer-act-cell">
                    {isPending ? (
                      <button
                        type="button"
                        className="btn small danger xfer-icon-btn"
                        aria-label={t('common.cancel')}
                        title={t('common.cancel')}
                        onClick={() => void window.cwb.cancelTransfer(i.id)}
                      >
                        <Icon name="x" size={12} />
                      </button>
                    ) : i.status === 'error' ? (
                      <button
                        type="button"
                        className="btn small xfer-icon-btn"
                        aria-label={t('files.xferRetry')}
                        title={t('files.xferRetry')}
                        onClick={() => void window.cwb.retryTransfer(i.id)}
                      >
                        <Icon name="refresh" size={12} />
                      </button>
                    ) : (
                      <span className="xfer-act-spacer" aria-hidden="true" />
                    )}
                  </div>
                </div>
              )
            })}
          </>
        )}
      </div>
    </div>
  )
}
