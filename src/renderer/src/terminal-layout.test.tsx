import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function readCss(rel: string): string {
  return readFileSync(resolve(__dirname, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
}

function ruleBodies(css: string, selector: string): string[] {
  const out: string[] = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(css)) !== null) {
    const selectors = m[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (selectors.includes(selector)) out.push(m[2])
  }
  return out
}

function prop(bodies: string[], name: string): string | null {
  let found: string | null = null
  const re = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i')
  for (const b of bodies) {
    const m = re.exec(b)
    if (m !== null) found = m[1].trim()
  }
  return found
}

describe('终端窗口布局不变量（防标题栏被遮挡 & 防输入栏溢出底部）', () => {
  const styles = readCss('styles.css')
  const tabbarShell = readCss('styles/tabbar-shell.css')

  it('外层壳链锁定全高不滚动，.tabbar 不可被压缩', () => {
    expect(prop(ruleBodies(styles, '.app'), 'overflow')).toBe('hidden')
    const mainArea = ruleBodies(styles, '.main-area')
    expect(prop(mainArea, 'min-height')).toBe('0')
    expect(prop(mainArea, 'overflow')).toBe('hidden')
    expect(prop(ruleBodies(styles, '.main-workspace'), 'overflow')).toBe('hidden')
    expect(prop(ruleBodies(styles, '.tabbar'), 'flex')).toBe('none')
    expect(prop(ruleBodies(tabbarShell, '.tabbar'), 'flex')).toBe('none')
  })

  it('.terminal-panel 为纵向 flex 容器，.ctxbar 固定顶部且 .terminal-hosts 精确吃满剩余高度', () => {
    const panel = ruleBodies(styles, '.terminal-panel')
    expect(prop(panel, 'display')).toBe('flex')
    expect(prop(panel, 'flex-direction')).toBe('column')
    expect(prop(panel, 'min-height')).toBe('0')
    expect(prop(panel, 'overflow')).toBe('hidden')
    expect(prop(panel, 'padding')).toBe('0')

    const ctxbar = ruleBodies(styles, '.ctxbar')
    expect(prop(ctxbar, 'flex')).toBe('none')
    expect(prop(ctxbar, 'position')).toBe('relative')
    expect(prop(ctxbar, 'overflow')).not.toBe('hidden')

    const hosts = ruleBodies(styles, '.terminal-hosts')
    expect(prop(hosts, 'flex')).toBe('1 1 0')
    expect(prop(hosts, 'min-height')).toBe('0')
    expect(prop(hosts, 'height')).toBeNull()
    expect(prop(hosts, 'position')).toBe('relative')
    expect(prop(hosts, 'overflow')).toBe('hidden')
  })

  it('SSH 控制台工具栏固定不压缩，上下分栏在独立剩余空间内分配不溢出', () => {
    expect(prop(ruleBodies(styles, '.ssh-toolbar'), 'flex')).toBe('none')
    const splitBody = ruleBodies(styles, '.ssh-split-body')
    expect(prop(splitBody, 'flex')).toBe('1 1 0')
    expect(prop(splitBody, 'min-height')).toBe('0')
    expect(prop(splitBody, 'display')).toBe('flex')
    expect(prop(splitBody, 'flex-direction')).toBe('column')
    expect(prop(splitBody, 'overflow')).toBe('hidden')

    const filesHost = ruleBodies(styles, '.ssh-files-host')
    expect(prop(filesHost, 'flex')).toBe('1 1 0')
    expect(prop(filesHost, 'overflow')).toBe('hidden')
  })

  it('Git / SSH / 本机终端子视图均适配 .terminal-panel 的 flex 列布局', () => {
    for (const sel of ['.git-frame', '.ssh-console-host', '.term-local-host']) {
      const body = ruleBodies(styles, sel)
      expect(prop(body, 'flex'), sel).toBe('1 1 0')
      expect(prop(body, 'min-height'), sel).toBe('0')
      expect(prop(body, 'overflow'), sel).toBe('hidden')
    }
  })
})
