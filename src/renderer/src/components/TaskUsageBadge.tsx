import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  AgyUsageBucket,
  AgyUsageGroup,
  AgyUsageResult,
  ClaudePlanUsageResult,
  ClaudeTokenBreakdown,
  CodeBuddyCreditPackage,
  CodeBuddyCreditsResult,
  TaskRecord
} from '../../../shared/types'
import { useI18n } from '../i18n'
import { connectionIdOfTask, useAppStore } from '../store'
import { Icon } from './icons'

const CODEBUDDY_CREDITS_URL = 'https://www.codebuddy.cn/home/'
const QUOTA_POLL_INTERVAL_MS = 60_000

/** 将累计 token 数格式化为以 M 为单位的紧凑文本；无数据返回 '—' */
export function formatTokensInM(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens) || tokens < 0) {
    return '—'
  }
  const m = tokens / 1_000_000
  if (m >= 100) return `${m.toFixed(0)}M`
  if (m >= 10) return `${m.toFixed(1)}M`
  return `${m.toFixed(2)}M`
}

/** 将累计 token 数格式化为紧凑文本：≥1M 用 M，<1M 用 k；无数据返回 '—' */
export function formatTokensCompact(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens) || tokens < 0) {
    return '—'
  }
  if (tokens >= 1_000_000) return formatTokensInM(tokens)
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`
  return String(Math.round(tokens))
}

export type ClaudeTokenKind = keyof ClaudeTokenBreakdown

/** 从四项分项中选出占比最高的主要消耗用途 */
export function pickPrimaryClaudeTokenKind(
  breakdown: ClaudeTokenBreakdown
): { kind: ClaudeTokenKind; tokens: number } {
  const entries: Array<[ClaudeTokenKind, number]> = [
    ['cacheRead', breakdown.cacheRead],
    ['input', breakdown.input],
    ['cacheWrite', breakdown.cacheWrite],
    ['output', breakdown.output]
  ]
  let best = entries[0]!
  for (const entry of entries) {
    if (entry[1] > best[1]) best = entry
  }
  return { kind: best[0], tokens: best[1] }
}

/** 格式化重置时间：5h 若与参考时间在同一天则只显示 HH:mm，否则显示 MM-DD HH:mm */
export function formatResetTime(iso: string | undefined, windowKind: string, nowMs = Date.now()): string {
  if (iso === undefined || iso === '') return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (windowKind === '5h') {
    const now = new Date(nowMs)
    if (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    ) {
      return hhmm
    }
  }
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`
}

export type QuotaLevel = 'ok' | 'low' | 'empty' | 'disabled'

interface AgyGroupSummary {
  tag: string
  vals: string
  barPct: number
  level: QuotaLevel
}

function shortAgyGroupTag(name: string): string {
  if (/gemini/i.test(name)) return 'Gem'
  if (/claude|gpt|3p/i.test(name)) return 'C/G'
  return name.slice(0, 3)
}

function orderAgyGroups(groups: readonly AgyUsageGroup[]): AgyUsageGroup[] {
  const gemini = groups.find((g) => /gemini/i.test(g.name))
  const thirdParty = groups.find((g) => /claude|gpt|3p/i.test(g.name))
  const ordered: AgyUsageGroup[] = []
  if (gemini !== undefined) ordered.push(gemini)
  if (thirdParty !== undefined && thirdParty !== gemini) ordered.push(thirdParty)
  for (const g of groups) {
    if (!ordered.includes(g)) ordered.push(g)
  }
  return ordered
}

export function summarizeAgyGroup(group: AgyUsageGroup): AgyGroupSummary {
  const b5h = group.buckets.find((b) => b.window === '5h')
  const bWk = group.buckets.find((b) => b.window === 'weekly')
  const pct = (b: AgyUsageBucket | undefined): number | null =>
    b === undefined || b.disabled === true ? null : Math.round(b.remainingFraction * 100)

  const p5 = pct(b5h)
  const pw = pct(bWk)
  let vals: string
  if (p5 !== null && pw !== null) vals = `${p5}/${pw}%`
  else if (p5 !== null) vals = `${p5}%/—`
  else if (pw !== null) vals = `—/${pw}%`
  else vals = '—/—'

  const enabled = [b5h, bWk].filter((b): b is AgyUsageBucket => b !== undefined && b.disabled !== true)
  let barPct = 0
  let level: QuotaLevel = 'disabled'
  if (enabled.length > 0) {
    const minFrac = Math.min(...enabled.map((b) => b.remainingFraction))
    barPct = Math.round(minFrac * 100)
    if (barPct <= 0) level = 'empty'
    else if (minFrac <= 0.2) level = 'low'
    else level = 'ok'
  }

  return {
    tag: shortAgyGroupTag(group.name),
    vals,
    barPct,
    level
  }
}

/** Claude 套餐窗口余量分级：耗尽 / 低余量（≤20%）/ 正常（与 agy 分级口径一致） */
export function claudePlanLevel(pct: number): QuotaLevel {
  if (pct <= 0) return 'empty'
  if (pct <= 20) return 'low'
  return 'ok'
}

function formatAgyBucket(
  bucket: AgyUsageBucket | undefined,
  label: string,
  disabledText: string,
  nowMs?: number
): string {
  if (bucket === undefined) return `${label} —`
  if (bucket.disabled === true) return `${label} ${disabledText}`
  const pct = `${Math.round(bucket.remainingFraction * 100)}%`
  const reset = formatResetTime(bucket.resetTime, bucket.window, nowMs)
  return reset !== '' ? `${label} ${pct}(${reset})` : `${label} ${pct}`
}

/** 积分紧凑格式：整数不带小数，小数最多两位；无数据返回 '—' */
export function formatCredits(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return '—'
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

/** 到期时间：同年只显 MM-DD，跨年带年份；已是过去返回空串 */
export function formatExpiry(ms: number | undefined, nowMs = Date.now()): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= nowMs) return ''
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return d.getFullYear() === new Date(nowMs).getFullYear() ? md : `${d.getFullYear()}-${md}`
}

/** 逐包明细 tooltip：包名 + 剩余积分 + 到期（一律文字，不只靠颜色） */
export function creditLines(packages: readonly CodeBuddyCreditPackage[], nowMs = Date.now()): string[] {
  return packages.map((p) => {
    const label = p.name ?? 'credits'
    const exp = formatExpiry(p.expireAt, nowMs)
    return `${label}: ${formatCredits(p.remaining)}${exp !== '' ? ` (${exp})` : ''}`
  })
}

/** 通用轮询 + 手动强刷 hook（消除 agy / codebuddy / claude 套餐三段重复逻辑） */
function useQuotaPoll<T>(
  enabled: boolean,
  fetcher: (forceRefresh: boolean) => Promise<T>,
  fallback: () => T
): { data: T | null; loading: boolean; refresh: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      setData(await fetcher(true))
    } catch {
      setData(fallback())
    } finally {
      setLoading(false)
    }
  }, [fetcher, fallback])

  useEffect(() => {
    if (!enabled) return
    let alive = true
    setData(null)
    const run = async (): Promise<void> => {
      setLoading(true)
      try {
        const res = await fetcher(false)
        if (alive) setData(res)
      } catch {
        if (alive) setData(fallback())
      } finally {
        if (alive) setLoading(false)
      }
    }
    void run()
    const timer = setInterval(() => void run(), QUOTA_POLL_INTERVAL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [enabled, fetcher, fallback])

  return { data, loading, refresh }
}

type QuotaStatus = 'ok' | 'need-login' | 'unavailable' | 'loading'

function QuotaRefreshButton({
  agent,
  status,
  loading,
  title,
  onRefresh,
  children
}: {
  agent: string
  status: QuotaStatus
  loading: boolean
  title: string
  onRefresh: () => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="ctx-usage ctx-usage-btn"
      data-testid="task-usage"
      data-agent={agent}
      data-status={status}
      data-loading={loading ? 'true' : undefined}
      title={title}
      aria-label={title.split('\n')[0]}
      onClick={onRefresh}
    >
      {children}
      <span className="ctx-usage-refresh" aria-hidden="true">
        <Icon name="refresh" size={11} />
      </span>
    </button>
  )
}

function UsageMeterSegment({
  tag,
  val,
  barPct,
  level,
  toneClass
}: {
  tag: string
  val: string
  barPct: number
  level?: QuotaLevel
  toneClass?: string
}): React.JSX.Element {
  return (
    <span className={toneClass !== undefined ? `ctx-usage-seg ${toneClass}` : 'ctx-usage-seg'} data-level={level}>
      <span className="ctx-usage-tag">{tag}</span>
      <span className="ctx-usage-val">{val}</span>
      <span className="ctx-usage-bar" aria-hidden="true">
        <span className="ctx-usage-fill" style={{ width: `${barPct}%` }} />
      </span>
    </span>
  )
}

/**
 * 任务终端标题栏（.ctxbar）内嵌 CLI 用量显示（位于「文件」按钮之后、「缓冲区」之前）：
 * - 单行水平胶囊设计（与 20px `.ctx-btn` 同高对齐），支持暗/浅双主题令牌
 * - agy：当前账号 Gemini + Claude/GPT 双组配额与微型进度条（点击可刷新）
 * - claude：探测到订阅套餐 5h/周剩余用量时优先展示（点击可刷新）；
 *   探测不到时静默回退为当前任务累计消耗 token（总消耗 + 主要消耗）
 * - codebuddy：当前账号积分余额与最近到期时间（点击可刷新）
 */
export function TaskUsageBadge({ task }: { task: TaskRecord }): React.JSX.Element {
  const tr = useI18n()
  const agentId = task.agentId ?? 'claude'
  const taskUsage = useAppStore((s) => s.usageByTask[task.id])
  // 用量通道与终端同源一判（connectionIdOfTask）：模式 L（镜像项目+未显式回远端）
  // → undefined=读本机 CLI 登录态；此前裸取 project.connectionId 把镜像项目积分
  // 查询路由到远端 VM——VM 未登录 codebuddy → 胶囊误报「未登录」（2026-12-13 用户报告）
  const connectionId = useAppStore((s) => connectionIdOfTask(s, task))

  const fetchAgy = useCallback(
    (force: boolean) => window.cwb.agyUsageGet(connectionId, force),
    [connectionId]
  )
  const fallbackAgy = useCallback(
    (): AgyUsageResult => ({ status: 'unavailable', groups: [], fetchedAt: Date.now() }),
    []
  )
  const agy = useQuotaPoll(agentId === 'agy', fetchAgy, fallbackAgy)

  const fetchCredits = useCallback(
    (force: boolean) => window.cwb.codebuddyCreditsGet(connectionId, force),
    [connectionId]
  )
  const fallbackCredits = useCallback(
    (): CodeBuddyCreditsResult => ({
      status: 'unavailable',
      remaining: null,
      total: null,
      packages: [],
      fetchedAt: Date.now()
    }),
    []
  )
  const cb = useQuotaPoll(agentId === 'codebuddy', fetchCredits, fallbackCredits)

  const fetchPlan = useCallback(
    (force: boolean) => window.cwb.claudePlanUsageGet(connectionId, force),
    [connectionId]
  )
  const fallbackPlan = useCallback(
    (): ClaudePlanUsageResult => ({ status: 'unavailable', groups: [], fetchedAt: Date.now() }),
    []
  )
  const plan = useQuotaPoll(agentId === 'claude', fetchPlan, fallbackPlan)

  if (agentId === 'agy') {
    const label5h = tr('tab.usage.agy5h')
    const labelWk = tr('tab.usage.agyWeekly')
    const disabledText = tr('tab.usage.agyDisabled')
    let fallbackText = tr('tab.usage.agyLoading')
    let title = tr('tab.usage.agyClickRefresh')
    let summaries: AgyGroupSummary[] | null = null
    let statusAttr: QuotaStatus = 'loading'

    if (agy.data !== null) {
      if (agy.data.status === 'need-login') {
        statusAttr = 'need-login'
        fallbackText = tr('tab.usage.agyNeedLogin')
        title = `${fallbackText}\n${tr('tab.usage.agyClickRefresh')}`
      } else if (agy.data.status === 'ok' && agy.data.groups.length > 0) {
        statusAttr = 'ok'
        const ordered = orderAgyGroups(agy.data.groups)
        summaries = ordered.slice(0, 2).map(summarizeAgyGroup)
        const lines = ordered.map((g) => {
          const g5 = formatAgyBucket(g.buckets.find((b) => b.window === '5h'), label5h, disabledText)
          const gw = formatAgyBucket(g.buckets.find((b) => b.window === 'weekly'), labelWk, disabledText)
          return `${g.name}: ${g5} · ${gw}`
        })
        title = `${lines.join('\n')}\n${tr('tab.usage.agyClickRefresh')}`
      } else {
        statusAttr = 'unavailable'
        fallbackText = tr('tab.usage.agyUnavailable')
        title =
          agy.data.error !== undefined && agy.data.error !== ''
            ? `${fallbackText} (${agy.data.error})\n${tr('tab.usage.agyClickRefresh')}`
            : `${fallbackText}\n${tr('tab.usage.agyClickRefresh')}`
      }
    }

    return (
      <QuotaRefreshButton
        agent="agy"
        status={statusAttr}
        loading={agy.loading}
        title={title}
        onRefresh={() => void agy.refresh()}
      >
        {summaries !== null ? (
          <span className="ctx-usage-segs">
            {summaries.map((s) => (
              <UsageMeterSegment
                key={s.tag}
                tag={s.tag}
                val={s.vals}
                barPct={s.barPct}
                level={s.level}
              />
            ))}
          </span>
        ) : (
          <span className="ctx-usage-text">
            {statusAttr === 'need-login' && <Icon name="warn" size={11} className="ctx-usage-warn-icon" />}
            <span>{fallbackText}</span>
          </span>
        )}
      </QuotaRefreshButton>
    )
  }

  if (agentId === 'codebuddy') {
    let text = tr('tab.usage.codebuddyLoading')
    let expireText = ''
    let title = tr('tab.usage.codebuddyClickRefresh')
    let statusAttr: QuotaStatus = 'loading'
    if (cb.data !== null) {
      if (cb.data.status === 'need-login') {
        statusAttr = 'need-login'
        text = tr('tab.usage.codebuddyNeedLogin')
        title = `${text}\n${tr('tab.usage.codebuddyClickRefresh')}`
      } else if (cb.data.status === 'ok') {
        statusAttr = 'ok'
        const exp = formatExpiry(cb.data.expireAt)
        expireText = exp === '' ? '' : tr('tab.usage.codebuddyExpire', { value: exp }).replace(/^\s*·\s*/, '')
        text = tr('tab.usage.codebuddyLabel', { value: formatCredits(cb.data.remaining), expire: '' })
        const lines = creditLines(cb.data.packages)
        title = `${tr('tab.usage.codebuddyAccount', { value: formatCredits(cb.data.remaining) })}\n${lines.join('\n')}\n${tr('tab.usage.codebuddyClickRefresh')}\n${CODEBUDDY_CREDITS_URL}`
      } else {
        statusAttr = 'unavailable'
        text = tr('tab.usage.codebuddyUnavailable')
        title = `${text}${cb.data.error !== undefined && cb.data.error !== '' ? ` (${cb.data.error})` : ''}\n${tr('tab.usage.codebuddyClickRefresh')}\n${CODEBUDDY_CREDITS_URL}`
      }
    }

    return (
      <QuotaRefreshButton
        agent="codebuddy"
        status={statusAttr}
        loading={cb.loading}
        title={title}
        onRefresh={() => void cb.refresh()}
      >
        {expireText !== '' ? (
          <span className="ctx-usage-segs">
            <span className="ctx-usage-val">{text}</span>
            <span className="ctx-usage-seg ctx-usage-exp">{expireText}</span>
          </span>
        ) : (
          <span className="ctx-usage-text">
            {statusAttr === 'need-login' && <Icon name="warn" size={11} className="ctx-usage-warn-icon" />}
            <span>{text}</span>
          </span>
        )}
      </QuotaRefreshButton>
    )
  }

  // 默认 Claude CLI：探测到套餐剩余用量时展示双窗口微型仪表条；否则静默回退累计 token
  const planGroup = plan.data?.status === 'ok' ? (plan.data.groups[0] ?? null) : null
  const planBuckets = (planGroup?.buckets ?? []).filter(
    (b) => b.window === '5h' || b.window === 'weekly'
  )

  if (planBuckets.length > 0) {
    const label5h = tr('tab.usage.agy5h')
    const labelWk = tr('tab.usage.agyWeekly')
    const lines = planBuckets.map((b) =>
      formatAgyBucket(b, b.window === '5h' ? label5h : labelWk, tr('tab.usage.agyDisabled'))
    )
    const planRaw = plan.data?.status === 'ok' ? plan.data.plan : undefined
    const planName = typeof planRaw === 'string' && planRaw !== '' ? planRaw : undefined
    const title = `${
      planName !== undefined ? `${tr('tab.usage.claudePlanTag')}: ${planName}\n` : ''
    }${lines.join(' · ')}\n${tr('tab.usage.agyClickRefresh')}`

    return (
      <QuotaRefreshButton
        agent="claude"
        status="ok"
        loading={plan.loading}
        title={title}
        onRefresh={() => void plan.refresh()}
      >
        <span className="ctx-usage-segs">
          {planBuckets.map((b) => {
            const pct = Math.round(b.remainingFraction * 100)
            return (
              <UsageMeterSegment
                key={b.window}
                tag={b.window === '5h' ? label5h : labelWk}
                val={`${pct}%`}
                barPct={pct}
                level={claudePlanLevel(pct)}
              />
            )
          })}
        </span>
      </QuotaRefreshButton>
    )
  }

  const total = taskUsage?.totalTokens ?? null
  const breakdown = taskUsage?.tokenBreakdown ?? null

  if (total !== null && total !== undefined && breakdown !== null && total > 0) {
    const primary = pickPrimaryClaudeTokenKind(breakdown)
    const primaryLabel = tr(`tab.usage.claudeKind.${primary.kind}`)
    const primaryPct = Math.min(100, Math.round((primary.tokens / total) * 100))
    const title = tr('tab.usage.claudeDetailTitle', {
      total: total.toLocaleString(),
      primary: `${primaryLabel} ${primary.tokens.toLocaleString()}`,
      pct: String(primaryPct),
      input: breakdown.input.toLocaleString(),
      cacheWrite: breakdown.cacheWrite.toLocaleString(),
      cacheRead: breakdown.cacheRead.toLocaleString(),
      output: breakdown.output.toLocaleString()
    })

    return (
      <span
        className="ctx-usage ctx-usage-readonly"
        data-testid="task-usage"
        data-agent="claude"
        title={title}
      >
        <span className="ctx-usage-segs">
          <span className="ctx-usage-seg ctx-usage-claude-total">
            <span className="ctx-usage-tag">{tr('tab.usage.claudeTotalShort')}</span>
            <span className="ctx-usage-val">{formatTokensCompact(total)}</span>
          </span>
          <UsageMeterSegment
            tag={primaryLabel}
            val={formatTokensCompact(primary.tokens)}
            barPct={primaryPct}
            toneClass="ctx-usage-claude-primary"
          />
        </span>
      </span>
    )
  }

  const formatted = formatTokensInM(total)
  const title =
    total !== null && total !== undefined
      ? tr('tab.usage.claudeTitle', { raw: total.toLocaleString() })
      : tr('tab.usage.claudeEmptyTitle')

  return (
    <span
      className="ctx-usage ctx-usage-readonly"
      data-testid="task-usage"
      data-agent="claude"
      title={title}
    >
      <span className="ctx-usage-text">{tr('tab.usage.claudeLabel', { value: formatted })}</span>
    </span>
  )
}
