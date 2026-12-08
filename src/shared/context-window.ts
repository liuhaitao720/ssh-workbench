/**
 * 上下文窗口 token 数（v2.4.0 可配置）：占用条百分比与 Token 治理阈值共用同一值。
 * 缺省 200k 保持既有行为；合法区间 10k–2M，脏值一律回落缺省。
 */
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 200_000
export const AGY_DEFAULT_CONTEXT_WINDOW_TOKENS = 1_000_000
export const MIN_CONTEXT_WINDOW_TOKENS = 10_000
export const MAX_CONTEXT_WINDOW_TOKENS = 2_000_000

export function normalizeContextWindowTokens(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= MIN_CONTEXT_WINDOW_TOKENS && v <= MAX_CONTEXT_WINDOW_TOKENS
    ? Math.round(v)
    : DEFAULT_CONTEXT_WINDOW_TOKENS
}

/** 任务生效上下文窗口：任务级（预置带出）> agy 默认 1M > 全局设置 > 200k */
export function effectiveContextWindowOf(
  task: { agentId?: string; contextWindowTokens?: number } | undefined,
  globalWindowTokens?: number
): number {
  if (
    task?.contextWindowTokens !== undefined &&
    Number.isFinite(task.contextWindowTokens) &&
    task.contextWindowTokens >= MIN_CONTEXT_WINDOW_TOKENS &&
    task.contextWindowTokens <= MAX_CONTEXT_WINDOW_TOKENS
  ) {
    return Math.round(task.contextWindowTokens)
  }
  if (task?.agentId === 'agy') {
    return globalWindowTokens !== undefined && globalWindowTokens > DEFAULT_CONTEXT_WINDOW_TOKENS
      ? normalizeContextWindowTokens(globalWindowTokens)
      : AGY_DEFAULT_CONTEXT_WINDOW_TOKENS
  }
  return normalizeContextWindowTokens(globalWindowTokens)
}
