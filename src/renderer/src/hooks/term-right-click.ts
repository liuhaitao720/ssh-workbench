import type { Terminal } from '@xterm/xterm'

/**
 * 阻断开启鼠标上报的 TUI（如 Claude Code）收到右键按放序列（\x1b[<2;col;rowM/m）。
 *
 * 根因：工作台三类终端均在宿主 onContextMenu 实现 Windows Terminal 语义的「无选中右键即粘贴」
 * （经 clipboardReadText → term.paste）。Claude Code 默认开启 SGR 鼠标上报，并在收到右键
 * 序列时自身再读剪贴板粘贴一次，导致 Ctrl+V 正常而右键连续粘贴两份（CodeBuddy / agy
 * 未开启鼠标上报，故不触发）。
 *
 * 在宿主容器捕获阶段拦截右键 mousedown/mouseup（仅 mouseTrackingMode !== 'none' 时
 * stopPropagation 并保持聚焦），不调用 preventDefault 以保留浏览器 contextmenu 派发——
 * 由上层 onContextMenu 作为右键复制/粘贴的唯一入口。
 */
export function guardRightClickMouseReporting(
  el: HTMLElement,
  getTerm: () => Terminal | null | undefined
): () => void {
  const onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 2) return
    const term = getTerm()
    if (!term || term.modes.mouseTrackingMode === 'none') return
    term.focus()
    e.stopPropagation()
  }
  const onMouseUp = (e: MouseEvent): void => {
    if (e.button !== 2) return
    const term = getTerm()
    if (!term || term.modes.mouseTrackingMode === 'none') return
    e.stopPropagation()
  }
  el.addEventListener('mousedown', onMouseDown, { capture: true })
  el.addEventListener('mouseup', onMouseUp, { capture: true })
  return () => {
    el.removeEventListener('mousedown', onMouseDown, { capture: true })
    el.removeEventListener('mouseup', onMouseUp, { capture: true })
  }
}
