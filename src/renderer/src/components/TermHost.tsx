/**
 * 第 2 步 W1 / v2.5.0：xterm 宿主（对齐 Task / SSH 终端交互：右键智能复制/粘贴、
 * Shift+右键完整菜单、Ctrl+V / Ctrl+Shift+V / Shift+Insert 粘贴、智能 Ctrl+C /
 * Ctrl+Shift+C / Ctrl+Insert 复制、Ctrl+=/- 字号缩放、应用快捷键白名单透传、
 * Unicode11 / WebLinks / ConPTY 保真）。
 */
import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { loadFontFamily } from '../font-family'
import { loadFontSize } from '../font-size'
import { useI18n } from '../i18n'
import { inTabStripNavigation } from '../hooks/tab-strip-nav'
import { guardRightClickMouseReporting } from '../hooks/term-right-click'
import { dispatchTerminalShortcut } from '../shortcuts'
import { minimumContrastFor, terminalThemeFor, type EffectiveTheme } from '../theme'
import { useAppStore } from '../store'
import { SidebarMenu } from './SidebarMenu'

export interface TermHostHandle {
  write: (data: string) => void
  focus: () => void
  fit: () => void
}

interface TermHostProps {
  onInput: (data: string) => void
  onResize: (cols: number, rows: number) => void
  handleRef?: (h: TermHostHandle | null) => void
  active?: boolean
}

function currentTerminalTheme(): EffectiveTheme {
  const s = useAppStore.getState()
  return s.termFollowsTheme ? s.effectiveTheme : 'dark'
}

function applyTermTheme(term: Terminal, el: HTMLElement): void {
  const theme = currentTerminalTheme()
  const t = terminalThemeFor(theme)
  term.options.theme = t
  // v2.6.1 浅色下不达标前景色自动调深（含 ANSI/24bit；WebGL 同样生效）
  term.options.minimumContrastRatio = minimumContrastFor(theme)
  if (t.background !== undefined && t.foreground !== undefined) {
    el.style.setProperty('--cwb-term-bg', t.background)
    el.style.setProperty('--cwb-term-fg', t.foreground)
  }
}

function readAndPaste(term: Terminal | null, aliveRef: { current: boolean }): void {
  if (term === null) return
  void window.cwb
    .clipboardReadText()
    .then((text) => {
      if (aliveRef.current && text !== '') term.paste(text)
    })
    .catch(() => {})
}

export function TermHost(props: TermHostProps): React.JSX.Element {
  const tr = useI18n()
  const divRef = useRef<HTMLDivElement | null>(null)
  const nullBtnRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef(props.onInput)
  inputRef.current = props.onInput
  const resizeRef = useRef(props.onResize)
  resizeRef.current = props.onResize
  const handleRefRef = useRef(props.handleRef)
  handleRefRef.current = props.handleRef
  const effectiveTheme = useAppStore((s) => s.effectiveTheme)
  const termFollowsTheme = useAppStore((s) => s.termFollowsTheme)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const aliveRef = useRef(false)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; sel: string } | null>(null)

  useEffect(() => {
    const el = divRef.current
    if (el === null) return
    aliveRef.current = true
    const platform = (window as unknown as { cwb?: { platform?: string } }).cwb?.platform
    const term = new Terminal({
      allowProposedApi: true,
      fontFamily: loadFontFamily(),
      fontSize: loadFontSize(),
      lineHeight: 1.2,
      letterSpacing: 0,
      cursorBlink: true,
      convertEol: false,
      scrollback: 8000,
      rescaleOverlappingGlyphs: true,
      windowsPty: platform === 'win32' ? { backend: 'conpty' } : undefined,
      linkHandler: {
        activate: (_e, uri) => {
          void window.cwb.openExternal(uri)
        }
      },
      theme: terminalThemeFor(currentTerminalTheme())
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(
      new WebLinksAddon((_e, uri) => {
        void window.cwb.openExternal(uri)
      })
    )

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true
      if (dispatchTerminalShortcut(ev)) {
        ev.preventDefault()
        ev.stopPropagation()
        return false
      }
      // 粘贴三键：Ctrl+V / Ctrl+Shift+V / Shift+Insert（同步 preventDefault 防重复粘贴）
      if (
        (ev.ctrlKey && !ev.altKey && !ev.metaKey && ev.key.toLowerCase() === 'v') ||
        (ev.shiftKey && !ev.ctrlKey && !ev.altKey && ev.key === 'Insert')
      ) {
        ev.preventDefault()
        readAndPaste(termRef.current, aliveRef)
        return false
      }
      // 复制：Ctrl+Shift+C / Ctrl+Insert / Ctrl+C（有选中时；无选中放行 ^C 中断）
      const isCopyKey =
        (ev.ctrlKey && ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'c') ||
        (ev.ctrlKey && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'c' && term.hasSelection()) ||
        (ev.ctrlKey && !ev.shiftKey && !ev.altKey && ev.key === 'Insert')
      if (isCopyKey) {
        const sel = term.getSelection()
        if (sel !== '') {
          void window.cwb.clipboardWriteText(sel).catch(() => {})
          return false
        }
        return true
      }
      if (!ev.ctrlKey || ev.metaKey || ev.altKey) return true
      if (ev.key === '=' || ev.key === '+') {
        window.dispatchEvent(new CustomEvent('cwb-term-font-zoom', { detail: { delta: 1 } }))
        return false
      }
      if (ev.key === '-' || ev.key === '_') {
        window.dispatchEvent(new CustomEvent('cwb-term-font-zoom', { detail: { delta: -1 } }))
        return false
      }
      return true
    })

    term.open(el)
    applyTermTheme(term, el)
    const syncFit = (force = false): void => {
      if (el.offsetWidth <= 0 || el.offsetHeight <= 0) return
      const dims = fit.proposeDimensions()
      if (!force && dims && dims.cols === term.cols && dims.rows === term.rows) return
      try {
        fit.fit()
      } catch {
        return
      }
      resizeRef.current(term.cols, term.rows)
    }
    try {
      fit.fit()
    } catch {
      /* 首帧尺寸未定 */
    }
    const rafId = window.requestAnimationFrame(() => syncFit(true))
    term.onData((d) => inputRef.current(d))
    const onResize = (): void => syncFit(false)
    const ro = new ResizeObserver(onResize)
    ro.observe(el)
    window.addEventListener('resize', onResize)

    // 同步来自设置弹窗 / Ctrl+= / Ctrl+- 的全局字号与字体变化
    const onFontSync = (): void => {
      term.options.fontSize = loadFontSize()
      term.options.fontFamily = loadFontFamily()
      syncFit(true)
    }
    window.addEventListener('cwb-term-font-change', onFontSync)

    // Ctrl+滚轮缩放字号
    const onWheel = (ev: WheelEvent): void => {
      if (!ev.ctrlKey) return
      ev.preventDefault()
      if (ev.deltaY === 0) return
      window.dispatchEvent(new CustomEvent('cwb-term-font-zoom', { detail: { delta: ev.deltaY < 0 ? 1 : -1 } }))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    const disposeRightClickGuard = guardRightClickMouseReporting(el, () => term)

    termRef.current = term
    fitRef.current = fit
    handleRefRef.current?.({
      write: (d) => term.write(d),
      focus: () => term.focus(),
      fit: () => syncFit(true)
    })
    return () => {
      aliveRef.current = false
      window.cancelAnimationFrame(rafId)
      window.removeEventListener('resize', onResize)
      el.removeEventListener('wheel', onWheel)
      disposeRightClickGuard()
      window.removeEventListener('cwb-term-font-change', onFontSync)
      ro.disconnect()
      term.dispose()
      termRef.current = null
      fitRef.current = null
      handleRefRef.current?.(null)
    }
  }, [])

  useEffect(() => {
    const el = divRef.current
    const term = termRef.current
    if (el === null || term === null) return
    applyTermTheme(term, el)
  }, [effectiveTheme, termFollowsTheme])

  useEffect(() => {
    if (props.active !== true) return
    const term = termRef.current
    const el = divRef.current
    if (term === null || el === null) return
    if (el.offsetWidth > 0 && el.offsetHeight > 0) {
      try {
        fitRef.current?.fit()
      } catch {
        /* 尺寸未定时跳过 */
      }
      resizeRef.current(term.cols, term.rows)
    }
    const timer = window.setTimeout(() => {
      if (!inTabStripNavigation()) termRef.current?.focus()
    }, 50)
    return () => window.clearTimeout(timer)
  }, [props.active])

  return (
    <div
      className="term-host"
      onMouseDown={() => termRef.current?.focus()}
      onContextMenu={(e) => {
        e.preventDefault()
        const term = termRef.current
        // Windows Terminal 习惯：普通右键有选中=复制并清选中，无选中=快速粘贴；Shift+右键=完整菜单
        if (!e.shiftKey) {
          setCtxMenu(null)
          if (term !== null && term.hasSelection()) {
            const sel = term.getSelection()
            if (sel !== '') void window.cwb.clipboardWriteText(sel).catch(() => {})
            term.clearSelection()
            term.focus()
            return
          }
          term?.focus()
          readAndPaste(term, aliveRef)
          return
        }
        setCtxMenu({ x: e.clientX, y: e.clientY, sel: term?.getSelection() ?? '' })
      }}
    >
      <div ref={divRef} className="term-host-mount" />
      <button ref={nullBtnRef} style={{ display: 'none' }} aria-hidden="true" tabIndex={-1} />
      {ctxMenu !== null && (
        <SidebarMenu
          triggerRef={nullBtnRef}
          anchor={{ x: ctxMenu.x, y: ctxMenu.y }}
          items={[
            ...(ctxMenu.sel !== ''
              ? [
                  {
                    label: tr('term.copy'),
                    onClick: () => void window.cwb.clipboardWriteText(ctxMenu.sel).catch(() => {})
                  }
                ]
              : []),
            {
              label: tr('term.paste'),
              onClick: () => {
                void window.cwb
                  .clipboardReadText()
                  .then((text) => {
                    if (aliveRef.current && text !== '') termRef.current?.paste(text)
                  })
                  .catch(() => {})
                  .finally(() => termRef.current?.focus())
              }
            },
            {
              label: tr('term.selectAll'),
              onClick: () => termRef.current?.selectAll()
            },
            {
              label: tr('term.clear'),
              onClick: () => termRef.current?.clear()
            }
          ]}
          onClose={() => {
            setCtxMenu(null)
            termRef.current?.focus()
          }}
        />
      )}
    </div>
  )
}
