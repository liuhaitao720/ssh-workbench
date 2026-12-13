import { useEffect, useState } from 'react'
import type { RemoteProxyStatus } from '../../../shared/types'
import { useAppStore } from '../store'
import { useI18n } from '../i18n'

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * cwb-server 进程探活（经 server 内代理协议；server 未装/未跑 → 快速失败）。
 * ServerSection 状态卡与 SettingsDialog 左栏摘要共用同一数据源——口径必须一致：
 * 此前左栏摘要写死 SSH 连接态，SSH 通而 server 未跑时（如模式 L 的 home，
 * 按设计不装 cwb-server）两处显示相反（2026-12-13 用户报告）。
 * 轻量轮询（server 状态非推送语义）。
 */
export function useRemoteProxyStatus(
  cid: string | undefined,
  intervalMs = 10_000
): { status: RemoteProxyStatus | null; error: string } {
  const [status, setStatus] = useState<RemoteProxyStatus | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    // 切换连接或切回本机作用域时先清空上一连接状态，防止短暂展示错误连接的「已连接」
    setStatus(null)
    setError('')
    if (cid === undefined) return
    let alive = true
    let seq = 0
    const load = (): void => {
      const mySeq = ++seq
      window.cwb
        .getRemoteProxyStatus(cid)
        .then((s) => {
          if (alive && mySeq === seq) {
            setStatus(s)
            setError('')
          }
        })
        .catch((err: unknown) => {
          if (alive && mySeq === seq) {
            setStatus(null)
            setError(errMsg(err))
          }
        })
    }
    load()
    const timer = window.setInterval(load, intervalMs)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [cid, intervalMs])
  return { status, error }
}

/**
 * v1.7.0 cwb-server 分类（远程作用域专属——原型确认的新增页面）：
 * - 状态卡：经 proxy.status 帧探活（**请求成功返回即 server 存活且协议可达**；
 *   running 字段只是 VM 侧可选代理子系统态，2026-12-13 语义纠偏），显示监听
 *   端口/请求统计（代理未启动时轻提示，不误判 server 离线）
 * - 日志尾部：serverLogs 环形缓冲（安装弹窗同源数据，脱敏元数据）
 * - 「安装/升级/重装」：复用 ServerInstallDialog 全流程（SFTP 推送→sha256→
 *   健康探测→保版本回退），按钮只负责唤起确认弹窗
 * - 版本展示：安装/升级完成的日志行含版本号（无独立版本通道——不展示无据数据）
 */
export function ServerSection({ cid }: { cid: string }) {
  const t = useI18n()
  const connections = useAppStore((s) => s.connections)
  const serverLogs = useAppStore((s) => s.serverLogs)
  const requestServerInstall = useAppStore((s) => s.requestServerInstall)
  const { status, error } = useRemoteProxyStatus(cid)

  // 协议请求成功返回 = cwb-server 健康可达（能应答 proxy.status 帧 = 进程活着且协议通）。
  // status.running 只是 VM 侧**可选出站代理子系统**的开关态（默认 stopped，见 server
  // l3-proxy.test「proxy.status 初始 stopped」）——此前误把它当 server 进程态：
  // home 0.2.2 明明健康（安装检查「already healthy」），状态卡却显示「未运行或不可达」
  // （2026-12-13 用户报告：设置页状态与安装日志自相矛盾）。
  const up = status !== null

  const name = connections.find((c) => c.id === cid)?.name ?? ''
  const logs = serverLogs.filter((e) => e.connectionId === cid).slice(-30)

  return (
    <div className="dialog-section" data-testid="server-section">
      <p className="section-title">
        {t('settings.sectionServer')}
        <span className="scope-suffix">{t('settings.scopeSuffixRemote')}</span>
      </p>
      <div className={up ? 'proxy-card' : 'proxy-card off'}>
        <span className="proxy-dot" />
        <div className="proxy-info">
          <b>cwb-server{name !== '' ? ` · ${name}` : ''}</b>
          <span className="proxy-meta">
            {!up
              ? error !== ''
                ? t('settings.serverDown')
                : t('common.detecting')
              : `127.0.0.1:17717 · ${t('conn.state.connected')}`}
          </span>
          {up && status.running === true && (
            <span className="proxy-meta soft">{t('settings.proxyRequests', { n: status.stats.total })}</span>
          )}
          {up && status.running !== true && (
            <span className="proxy-meta soft">{t('settings.proxySubsystemIdle')}</span>
          )}
        </div>
        <button
          type="button"
          className={up ? 'btn' : 'btn primary'}
          onClick={() => requestServerInstall(cid)}
        >
          {up ? t('settings.serverReinstall') : t('settings.serverInstall')}
        </button>
      </div>
      {error !== '' && <p className="inline-error">{error}</p>}
      {logs.length > 0 && (
        <div className="install-log" role="log">
          {logs.map((e, i) => (
            <div key={i} className={`install-log-line ${e.level}`}>
              {e.message}
            </div>
          ))}
        </div>
      )}
      <p className="hint-small">{t('settings.serverHint')}</p>
    </div>
  )
}
