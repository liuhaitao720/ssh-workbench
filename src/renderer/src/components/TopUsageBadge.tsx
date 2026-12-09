import { useCallback, useEffect, useState } from 'react'
import type {
  AgyUsageBucket,
  AgyUsageGroup,
  AgyUsageResult,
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

function pickAgyGroup(groups: readonly AgyUsageGroup[], model: string | null | undefined): AgyUsageGroup | undefined {
  if (groups.length === 0) return undefined
  if (typeof model === 'string' && /claude|gpt/i.test(model)) {
    const thirdParty = groups.find((g) => /claude|gpt/i.test(g.name))
    if (thirdParty !== undefined) return thirdParty
  }
  return groups.find((g) => /gemini/i.test(g.name)) ?? groups[0]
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
    let text = tr('tab.usage.agyLoading')
    let title = tr('tab.usage.agyClickRefresh')

    if (agyUsage !== null) {
      if (agyUsage.status === 'need-login') {
        text = tr('tab.usage.agyNeedLogin')
        title = `${text}\n${tr('tab.usage.agyClickRefresh')}`
      } else if (agyUsage.status === 'ok' && agyUsage.groups.length > 0) {
        const primary = pickAgyGroup(agyUsage.groups, taskUsage?.model)
        const b5h = primary?.buckets.find((b) => b.window === '5h')
        const bWk = primary?.buckets.find((b) => b.window === 'weekly')
        text = `${formatAgyBucket(b5h, label5h, disabledText)} · ${formatAgyBucket(bWk, labelWk, disabledText)}`
        const lines = agyUsage.groups.map((g) => {
          const g5 = formatAgyBucket(g.buckets.find((b) => b.window === '5h'), label5h, disabledText)
          const gw = formatAgyBucket(g.buckets.find((b) => b.window === 'weekly'), labelWk, disabledText)
          return `${g.name}: ${g5} · ${gw}`
        })
        title = `${lines.join('\n')}\n${tr('tab.usage.agyClickRefresh')}`
      } else {
        text = tr('tab.usage.agyUnavailable')
        title =
          agyUsage.error !== undefined && agyUsage.error !== ''
            ? `${text} (${agyUsage.error})\n${tr('tab.usage.agyClickRefresh')}`
            : `${text}\n${tr('tab.usage.agyClickRefresh')}`
      }
    }

    return (
      <button
        type="button"
        className="tab-cap-btn tab-cap-usage"
        data-testid="tab-usage"
        data-agent="agy"
        data-loading={agyLoading ? 'true' : undefined}
        title={title}
        onClick={() => void loadAgyUsage(true)}
      >
        <span className="tab-cap-usage-text">{text}</span>
      </button>
    )
  }

  if (agentId === 'codebuddy') {
    let text = tr('tab.usage.codebuddyLoading')
    let title = tr('tab.usage.codebuddyClickRefresh')
    if (credits !== null) {
      if (credits.status === 'need-login') {
        text = tr('tab.usage.codebuddyNeedLogin')
        title = `${text}\n${tr('tab.usage.codebuddyClickRefresh')}`
      } else if (credits.status === 'ok') {
        const exp = formatExpiry(credits.expireAt)
        const expire = exp === '' ? '' : tr('tab.usage.codebuddyExpire', { value: exp })
        text = tr('tab.usage.codebuddyLabel', { value: formatCredits(credits.remaining), expire })
        const lines = creditLines(credits.packages)
        title = `${tr('tab.usage.codebuddyAccount', { value: formatCredits(credits.remaining) })}\n${lines.join('\n')}\n${tr('tab.usage.codebuddyClickRefresh')}\n${CODEBUDDY_CREDITS_URL}`
      } else {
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
        data-loading={creditsLoading ? 'true' : undefined}
        title={title}
        onClick={() => void loadCredits(true)}
      >
        <span className="tab-cap-usage-text">{text}</span>
      </button>
    )
  }

  // 默认 Claude CLI：统计当前任务消耗 token 数量（以 M 为单位）
  const total = taskUsage?.totalTokens ?? null
  const formatted = formatTokensInM(total)
  const title =
    total !== null && total !== undefined
      ? tr('tab.usage.claudeTitle', { raw: total.toLocaleString() })
      : tr('tab.usage.claudeEmptyTitle')

  return (
    <span
      className="tab-cap-usage"
      data-testid="tab-usage"
      data-agent="claude"
      title={title}
    >
      <span className="tab-cap-usage-text">{tr('tab.usage.claudeLabel', { value: formatted })}</span>
    </span>
  )
}
