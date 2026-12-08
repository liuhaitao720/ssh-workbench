import type { ITheme } from '@xterm/xterm'

/**
 * 主题（v0.5.3 三态切换 + FOUC 防护）：
 * - 三态偏好：'system' | 'dark' | 'light'，localStorage 键 'cwb-theme' 持久化，
 *   缺失/坏值回 'dark'（骨架先例：暗色为既有视觉行为，system 为可选项）
 * - 生效解析：resolveTheme 经 matchMedia('(prefers-color-scheme: dark)') 解析
 *   system；matchMedia 不可用（异常）回 dark
 * - DOM：document.documentElement.dataset.theme（CSS [data-theme='light'] 覆盖）；
 *   首帧前的 FOUC 防护由 index.html 内联脚本完成（同语义的 vanilla 副本）
 * - 终端与 UI 主题解耦（评审④-1 → v2.6 修订）：claude TUI 的 ANSI 彩色在浅底上
 *   对比不足是老默认关的理由；v2.6 用户反馈「浅色模式终端仍是黑底」当 bug——
 *   改为**默认跟随**（键 'cwb-term-theme-follow' 缺失=true），显式写过 '0' 的
 *   老用户保持关（偏好不丢）；设置里开关保留可随时切回
 * - load/persist 对齐 font-size.ts 先例：try/catch，localStorage 不可用静默回默认
 */

export type Theme = 'system' | 'dark' | 'light'
export type EffectiveTheme = 'dark' | 'light'

const THEME_KEY = 'cwb-theme'
const TERM_FOLLOW_KEY = 'cwb-term-theme-follow'

export function loadTheme(): Theme {
  try {
    const raw = window.localStorage.getItem(THEME_KEY)
    return raw === 'system' || raw === 'dark' || raw === 'light' ? raw : 'dark'
  } catch {
    return 'dark'
  }
}

export function persistTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme)
  } catch {
    // 隐私模式等不可写场景静默——主题会话内可用即可
  }
}

export function loadTermFollowsTheme(): boolean {
  try {
    const raw = window.localStorage.getItem(TERM_FOLLOW_KEY)
    return raw === null ? true : raw === '1'
  } catch {
    return true
  }
}

export function persistTermFollowsTheme(on: boolean): void {
  try {
    window.localStorage.setItem(TERM_FOLLOW_KEY, on ? '1' : '0')
  } catch {
    // 同上：不可写静默
  }
}

/** 解析生效主题：显式 dark/light 原样；system 经 matchMedia 判定（异常回 dark） */
export function resolveTheme(pref: Theme): EffectiveTheme {
  if (pref === 'dark' || pref === 'light') return pref
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  } catch {
    return 'dark'
  }
}

/** 订阅系统主题切换（theme='system' 时 store 据此重算 effectiveTheme）；返回退订 */
export function onSystemThemeChange(cb: () => void): () => void {
  let mq: MediaQueryList | null = null
  try {
    mq = window.matchMedia('(prefers-color-scheme: dark)')
  } catch {
    return () => {}
  }
  const onChange = () => cb()
  mq.addEventListener('change', onChange)
  return () => mq.removeEventListener('change', onChange)
}

export function applyDomTheme(effective: EffectiveTheme): void {
  document.documentElement.dataset.theme = effective
}

/**
 * xterm 主题配色：dark 保持既有观感（含 cursor）。
 * v1.0.9：选择高亮改经典反转块（用户指定）——深色主题选中区恒白底黑字、浅色主题
 * 黑底白字（终端惯例的 invert 语义，取消选择即恢复原色）；inactive（未聚焦 tab）
 * 同族降一档保留焦点态区分。此前 v1.0.5 只设 selectionBackground 不设前景
 * （保留 ANSI 原字色），与用户期望的高对比反转不符。
 */
const TERMINAL_DARK: ITheme = {
  background: '#14151a',
  foreground: '#d7d7db',
  cursor: '#d7d7db',
  selectionBackground: '#ffffff',
  selectionForeground: '#000000',
  selectionInactiveBackground: '#c9c9c9'
}

/**
 * v2.6.1 浅色终端全面重调（用户实机：浅色下大量文本看不清、选区反转块不可读）：
 * - 此前只设 5 个基础色，16 色 ANSI 回落 xterm 默认**深底**调色板（暗黄/暗绿/亮白
 *   在白底上糊成一片）——改用 GitHub Light Default 全 16 色（为白底设计的成熟方案）
 * - minimumContrastFor：xterm 对不达 3.0（WCAG AA 大字/UI 占位灰）的前景色自动调深，
 *   覆盖 ANSI 256 色与 CLI 直发的 24bit 色（WebGL 渲染器 0.19 同样生效）；不用 4.5 是因为
 *   4.5 会把 agy 等 CLI 的 \x1b[90m 占位提示与 24bit 浅灰强行拉深成 #767676，与黑字正文难分——
 *   深色保持缺省 1
 * - 选区改半透明蓝（GitHub/VS Code Light 惯例）且**不设 selectionForeground**：
   透出原字色，ANSI 彩色文本在选区内仍可辨；反转块语义（黑底白字）在浅色编辑器
   语境下反而吞掉字色
 * 注意：CLI 自绘的深色背景块（claude TUI 面板/diff 着色按深底设计）不受 ITheme
 * 管辖，浅色下仍显示深块——完全适配需关「终端跟随界面主题」保持深色终端
 */
const TERMINAL_LIGHT: ITheme = {
  background: '#ffffff',
  foreground: '#1f2328',
  cursor: '#1f2328',
  cursorAccent: '#ffffff',
  // GitHub Light Default ANSI 16 色
  black: '#24292e',
  red: '#cf222e',
  green: '#116329',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#57606a',
  // 占位提示/次级分隔符（\x1b[90m，如 agy 输入框提示）：GitHub Primer fg.subtle（CR 3.04），与正文 #1f2328 清晰区分
  brightBlack: '#8c959f',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#bf8700',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#6e7781',
  // 半透明选区：不设 selectionForeground 透出原字色
  selectionBackground: 'rgba(9, 105, 218, 0.28)',
  selectionInactiveBackground: 'rgba(9, 105, 218, 0.16)'
}

/** 返回副本防共享对象被 xterm 内部改写串色 */
export function terminalThemeFor(effective: EffectiveTheme): ITheme {
  return { ...(effective === 'light' ? TERMINAL_LIGHT : TERMINAL_DARK) }
}

/** v2.6.1 浅色终端最小对比度（xterm minimumContrastRatio，3.0 兼顾可读兜底与 \x1b[90m 占位浅灰不被拉黑） */
export function minimumContrastFor(effective: EffectiveTheme): number {
  return effective === 'light' ? 3 : 1
}
