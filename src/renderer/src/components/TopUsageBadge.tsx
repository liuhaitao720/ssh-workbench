import { useCallback, useEffect, useState } from 'react'
import type {
  AgyUsageBucket,
  AgyUsageGroup,
  AgyUsageResult,
  ClaudeTokenBreakdown,
  CodeBuddyCreditPackage,
  CodeBuddyCreditsResult,
  TaskRecord
} from '../../../shared/types'
import { useI18n } from '../i18n'
import { useAppStore } from '../store'

const CODEBUDDY_CREDITS_URL = 'https://www.codebuddy.cn/home/'
const AGY_POLL_INTERVAL_MS = 60_000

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

type AgyQuotaLevel = 'ok' | 'low' | 'empty' | 'disabled'

interface AgyGroupSummary {
  tag: string
  vals: string
  barPct: number
  level: AgyQuotaLevel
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
  let level: AgyQuotaLevel = 'disabled'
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

/**
 * 右上角 CLI 用量显示（胶囊区）：
 * - agy：当前账号 5 小时剩余用量与周剩余用量及重置时间（点击可刷新）
 * - claude：当前任务累计消耗 token（以 M 为单位）
 * - codebuddy：当前账号积分余额与最近到期时间（cc-switch 同款只读查询，点击可刷新）
 */
export function TopUsageBadge({ task }: { task: TaskRecord }): React.JSX.Element {
  const tr = useI18n()
  const agentId = task.agentId ?? 'claude'
  const taskUsage = useAppStore((s) => s.usageByTask[task.id])
  const connectionId = useAppStore((s) => s.projects.find((p) => p.id === task.projectId)?.connectionId)

  const [agyUsage, setAgyUsage] = useState<AgyUsageResult | null>(null)
  const [agyLoading, setAgyLoading] = useState(false)
  const [credits, setCredits] = useState<CodeBuddyCreditsResult | null>(null)
  const [creditsLoading, setCreditsLoading] = useState(false)

  const loadAgyUsage = useCallback(
    async (forceRefresh = false): Promise<void> => {
      setAgyLoading(true)
      try {
        const res = await window.cwb.agyUsageGet(connectionId, forceRefresh)
        setAgyUsage(res)
      } catch {
        setAgyUsage({ status: 'unavailable', groups: [], fetchedAt: Date.now() })
      } finally {
        setAgyLoading(false)
      }
    },
    [connectionId]
  )

  useEffect(() => {
    if (agentId !== 'agy') return
    let alive = true
    const run = async (force = false): Promise<void> => {
      setAgyLoading(true)
      try {
        const res = await window.cwb.agyUsageGet(connectionId, force)
        if (alive) setAgyUsage(res)
      } catch {
        if (alive) setAgyUsage({ status: 'unavailable', groups: [], fetchedAt: Date.now() })
      } finally {
        if (alive) setAgyLoading(false)
      }
    }
    void run(false)
    const timer = setInterval(() => void run(false), AGY_POLL_INTERVAL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [agentId, connectionId])

  const loadCredits = useCallback(
    async (forceRefresh = false): Promise<void> => {
      setCreditsLoading(true)
      try {
        setCredits(await window.cwb.codebuddyCreditsGet(connectionId, forceRefresh))
      } catch {
        setCredits({ status: 'unavailable', remaining: null, total: null, packages: [], fetchedAt: Date.now() })
      } finally {
        setCreditsLoading(false)
      }
    },
    [connectionId]
  )

  useEffect(() => {
    if (agentId !== 'codebuddy') return
    let alive = true
    const run = async (force = false): Promise<void> => {
      setCreditsLoading(true)
      try {
        const res = await window.cwb.codebuddyCreditsGet(connectionId, force)
        if (alive) setCredits(res)
      } catch {
        if (alive) setCredits({ status: 'unavailable', remaining: null, total: null, packages: [], fetchedAt: Date.now() })
      } finally {
        if (alive) setCreditsLoading(false)
      }
    }
    void run(false)
    const timer = setInterval(() => void run(false), AGY_POLL_INTERVAL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [agentId, connectionId])

  if (agentId === 'agy') {
    const label5h = tr('tab.usage.agy5h')
    const labelWk = tr('tab.usage.agyWeekly')
    const disabledText = tr('tab.usage.agyDisabled')
    let fallbackText = tr('tab.usage.agyLoading')
    let title = tr('tab.usage.agyClickRefresh')
    let summaries: AgyGroupSummary[] | null = null
    let statusAttr: 'ok' | 'need-login' | 'unavailable' | 'loading' = 'loading'

    if (agyUsage !== null) {
      if (agyUsage.status === 'need-login') {
        statusAttr = 'need-login'
        fallbackText = tr('tab.usage.agyNeedLogin')
        title = `${fallbackText}\n${tr('tab.usage.agyClickRefresh')}`
      } else if (agyUsage.status === 'ok' && agyUsage.groups.length > 0) {
        statusAttr = 'ok'
        const ordered = orderAgyGroups(agyUsage.groups)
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
          agyUsage.error !== undefined && agyUsage.error !== ''
            ? `${fallbackText} (${agyUsage.error})\n${tr('tab.usage.agyClickRefresh')}`
            : `${fallbackText}\n${tr('tab.usage.agyClickRefresh')}`
      }
    }

    return (
      <button
        type="button"
        className="tab-cap-btn tab-cap-usage"
        data-testid="tab-usage"
        data-agent="agy"
        data-status={statusAttr}
        data-loading={agyLoading ? 'true' : undefined}
        title={title}
        onClick={() => void loadAgyUsage(true)}
      >
        {summaries !== null ? (
          <span className="tab-cap-agy-grid">
            {summaries.map((s) => (
              <span key={s.tag} className="tab-cap-agy-group" data-level={s.level}>
                <span className="tab-cap-agy-row">
                  <span className="tab-cap-agy-tag">{s.tag}</span>
                  <span className="tab-cap-agy-vals">{s.vals}</span>
                </span>
                <span className="tab-cap-agy-bar" aria-hidden="true">
                  <span className="tab-cap-agy-fill" style={{ width: `${s.barPct}%` }} />
                </span>
              </span>
            ))}
          </span>
        ) : (
          <span className="tab-cap-usage-text">{fallbackText}</span>
        )}
      </button>
    )
  }

  if (agentId === 'codebuddy') {
    let text = tr('tab.usage.codebuddyLoading')
    let expireText = ''
    let title = tr('tab.usage.codebuddyClickRefresh')
    let statusAttr: 'ok' | 'need-login' | 'unavailable' | 'loading' = 'loading'
    if (credits !== null) {
      if (credits.status === 'need-login') {
        statusAttr = 'need-login'
        text = tr('tab.usage.codebuddyNeedLogin')
        title = `${text}\n${tr('tab.usage.codebuddyClickRefresh')}`
      } else if (credits.status === 'ok') {
        statusAttr = 'ok'
        const exp = formatExpiry(credits.expireAt)
        expireText = exp === '' ? '' : tr('tab.usage.codebuddyExpire', { value: exp }).replace(/^\s*·\s*/, '')
        text = tr('tab.usage.codebuddyLabel', { value: formatCredits(credits.remaining), expire: '' })
        const lines = creditLines(credits.packages)
        title = `${tr('tab.usage.codebuddyAccount', { value: formatCredits(credits.remaining) })}\n${lines.join('\n')}\n${tr('tab.usage.codebuddyClickRefresh')}\n${CODEBUDDY_CREDITS_URL}`
      } else {
        statusAttr = 'unavailable'
        text = tr('tab.usage.codebuddyUnavailable')
        title = `${text}${credits.error !== undefined && credits.error !== '' ? ` (${credits.error})` : ''}\n${tr('tab.usage.codebuddyClickRefresh')}\n${CODEBUDDY_CREDITS_URL}`
      }
    }
    return (
      <button
        type="button"
        className="tab-cap-btn tab-cap-usage"
        data-testid="tab-usage"
        data-agent="codebuddy"
        data-status={statusAttr}
        data-loading={creditsLoading ? 'true' : undefined}
        title={title}
        onClick={() => void loadCredits(true)}
      >
        {expireText !== '' ? (
          <span className="tab-cap-cb-row">
            <span className="tab-cap-usage-text">{text}</span>
            <span className="tab-cap-cb-exp">{` ${expireText}`}</span>
          </span>
        ) : (
          <span className="tab-cap-usage-text">{text}</span>
        )}
      </button>
    )
  }

  // 默认 Claude CLI：总消耗 + 主要消耗（含用途标签，如 读缓存 / 新输入 / 写缓存 / 输出）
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
      <span className="tab-cap-usage" data-testid="tab-usage" data-agent="claude" title={title}>
        <span className="tab-cap-agy-grid">
          <span className="tab-cap-agy-group tab-cap-claude-total">
            <span className="tab-cap-agy-row">
              <span className="tab-cap-agy-tag">{tr('tab.usage.claudeTotalShort')}</span>
              <span className="tab-cap-agy-vals">{formatTokensCompact(total)}</span>
            </span>
            <span className="tab-cap-agy-bar" aria-hidden="true">
              <span className="tab-cap-agy-fill tab-cap-claude-fill-muted" style={{ width: '100%' }} />
            </span>
          </span>
          <span className="tab-cap-agy-group tab-cap-claude-primary">
            <span className="tab-cap-agy-row">
              <span className="tab-cap-agy-tag">{primaryLabel}</span>
              <span className="tab-cap-agy-vals">{formatTokensCompact(primary.tokens)}</span>
            </span>
            <span className="tab-cap-agy-bar" aria-hidden="true">
              <span className="tab-cap-agy-fill tab-cap-claude-fill" style={{ width: `${primaryPct}%` }} />
            </span>
          </span>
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
    <span className="tab-cap-usage" data-testid="tab-usage" data-agent="claude" title={title}>
      <span className="tab-cap-usage-text">{tr('tab.usage.claudeLabel', { value: formatted })}</span>
    </span>
  )
}
