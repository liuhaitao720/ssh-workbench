import { createElement, Fragment } from 'react'
import type { ReactElement, ReactNode } from 'react'

/** 轻量只读 Markdown 渲染器（纯 React 节点构造，无 dangerouslySetInnerHTML，无网络依赖） */
export interface MarkdownViewProps {
  content: string
  className?: string
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/
const HR_RE = /^\s*(?:-\s*-\s*-+|\*\s*\*\s*\*+|_\s*_\s*_+)[\s\-*_]*$/
const FENCE_RE = /^(\s*)(`{3,}|~{3,})(.*)$/
const UL_RE = /^(\s*)[-*+]\s+(.*)$/
const OL_RE = /^(\s*)(\d+)\.\s+(.*)$/
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/

type Align = 'left' | 'center' | 'right' | undefined

function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase()
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('#')
  )
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  cells.push(cur.trim())
  return cells
}

function parseTableAligns(sepLine: string): Align[] {
  return splitTableRow(sepLine).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return undefined
  })
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx] ?? ''
  if (line.trim() === '') return true
  if (HEADING_RE.test(line)) return true
  if (HR_RE.test(line)) return true
  if (FENCE_RE.test(line)) return true
  if (/^\s*>/.test(line)) return true
  if (UL_RE.test(line) || OL_RE.test(line)) return true
  if (
    line.includes('|') &&
    idx + 1 < lines.length &&
    TABLE_SEP_RE.test(lines[idx + 1]!)
  ) {
    return true
  }
  return false
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = []
  let buf = ''
  let i = 0
  let tokenIdx = 0
  const flush = (): void => {
    if (buf !== '') {
      out.push(buf)
      buf = ''
    }
  }
  const nextKey = (): string => `${keyPrefix}-${tokenIdx++}`

  while (i < text.length) {
    const ch = text[i]!

    // 反斜杠转义标点
    if (ch === '\\' && i + 1 < text.length && /[\\`*_[\]()#+\-.!~|>]/.test(text[i + 1]!)) {
      buf += text[i + 1]
      i += 2
      continue
    }

    // 行内代码
    if (ch === '`') {
      const end = text.indexOf('`', i + 1)
      if (end !== -1) {
        flush()
        out.push(
          <code key={nextKey()} className="md-inline-code">
            {text.slice(i + 1, end)}
          </code>
        )
        i = end + 1
        continue
      }
    }

    // 链接 [label](url)（支持 URL 内成对括号，如 alert(1) 或 Wikipedia_(bar)）
    if (ch === '[') {
      const closeBracket = text.indexOf(']', i + 1)
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        let closeParen = -1
        let depth = 1
        for (let p = closeBracket + 2; p < text.length; p++) {
          const pc = text[p]!
          if (pc === '\\') {
            p += 1
            continue
          }
          if (pc === '(') depth += 1
          else if (pc === ')') {
            depth -= 1
            if (depth === 0) {
              closeParen = p
              break
            }
          }
        }
        if (closeParen !== -1) {
          const label = text.slice(i + 1, closeBracket)
          const url = text.slice(closeBracket + 2, closeParen).trim()
          flush()
          if (isSafeHref(url)) {
            out.push(
              <a key={nextKey()} href={url} target="_blank" rel="noreferrer">
                {renderInline(label, nextKey())}
              </a>
            )
          } else {
            out.push(<Fragment key={nextKey()}>{renderInline(label, nextKey())}</Fragment>)
          }
          i = closeParen + 1
          continue
        }
      }
    }

    // 加粗 **...** 或 __...__
    if (
      (ch === '*' && text[i + 1] === '*') ||
      (ch === '_' && text[i + 1] === '_')
    ) {
      const marker = ch + ch
      const end = text.indexOf(marker, i + 2)
      if (end > i + 2) {
        flush()
        out.push(
          <strong key={nextKey()}>
            {renderInline(text.slice(i + 2, end), nextKey())}
          </strong>
        )
        i = end + 2
        continue
      }
    }

    // 删除线 ~~...~~
    if (ch === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2)
      if (end > i + 2) {
        flush()
        out.push(
          <del key={nextKey()}>
            {renderInline(text.slice(i + 2, end), nextKey())}
          </del>
        )
        i = end + 2
        continue
      }
    }

    // 斜体 *...* 或词边界 _..._
    if (ch === '*' || ch === '_') {
      const prev = i > 0 ? text[i - 1]! : ' '
      const isUnderscoreWord = ch === '_' && /[A-Za-z0-9]/.test(prev)
      if (!isUnderscoreWord && text[i + 1] !== ' ') {
        const end = text.indexOf(ch, i + 1)
        const afterEnd = end !== -1 && end + 1 < text.length ? text[end + 1]! : ' '
        const validEnd = end > i + 1 && text[end - 1] !== ' ' && !(ch === '_' && /[A-Za-z0-9]/.test(afterEnd))
        if (validEnd) {
          flush()
          out.push(
            <em key={nextKey()}>
              {renderInline(text.slice(i + 1, end), nextKey())}
            </em>
          )
          i = end + 1
          continue
        }
      }
    }

    buf += ch
    i += 1
  }

  flush()
  return out
}

function parseList(
  lines: string[],
  startIdx: number,
  ordered: boolean,
  keyPrefix: string
): { node: ReactElement; nextIdx: number } {
  const firstMatch = (ordered ? OL_RE : UL_RE).exec(lines[startIdx]!)
  const baseIndent = firstMatch ? firstMatch[1]!.length : 0
  const startNum = ordered && firstMatch ? Number(firstMatch[2]) : undefined
  const items: ReactElement[] = []
  let i = startIdx
  let itemIdx = 0

  while (i < lines.length) {
    const line = lines[i]!
    const m = (ordered ? OL_RE : UL_RE).exec(line)
    if (!m || m[1]!.length !== baseIndent) break

    const contentIndent = baseIndent + m[0]!.length - m[1]!.length - m[ordered ? 3 : 2]!.length
    const itemLines: string[] = [m[ordered ? 3 : 2]!]
    i += 1

    while (i < lines.length) {
      const next = lines[i]!
      if (next.trim() === '') {
        let look = i + 1
        while (look < lines.length && lines[look]!.trim() === '') look += 1
        if (look >= lines.length) break
        const afterBlank = lines[look]!
        const leading = afterBlank.length - afterBlank.trimStart().length
        const sameLevelItem = (ordered ? OL_RE : UL_RE).exec(afterBlank)
        if (leading < contentIndent && !(sameLevelItem && sameLevelItem[1]!.length > baseIndent)) {
          break
        }
        itemLines.push('')
        i += 1
        continue
      }

      const leading = next.length - next.trimStart().length
      const nestedUl = UL_RE.exec(next)
      const nestedOl = OL_RE.exec(next)
      if ((nestedUl && nestedUl[1]!.length > baseIndent) || (nestedOl && nestedOl[1]!.length > baseIndent)) {
        itemLines.push(next.slice(Math.min(leading, contentIndent)))
        i += 1
        continue
      }
      if ((nestedUl && nestedUl[1]!.length <= baseIndent) || (nestedOl && nestedOl[1]!.length <= baseIndent)) {
        break
      }
      if (leading >= contentIndent) {
        itemLines.push(next.slice(contentIndent))
        i += 1
        continue
      }
      // 懒续行（紧跟在列表项文本后的非空、非新块起始行）
      if (!isBlockStart(lines, i) && itemLines[itemLines.length - 1] !== '') {
        itemLines.push(next.trimStart())
        i += 1
        continue
      }
      break
    }

    const itemNodes = parseBlocks(itemLines, `${keyPrefix}-li-${itemIdx}`)
    // 单段落列表项直接展开，避免多余 <p> 外边距撑开紧致列表
    const compact =
      itemNodes.length === 1 && itemNodes[0]!.type === 'p'
        ? (itemNodes[0]!.props as { children?: ReactNode }).children
        : itemNodes

    items.push(<li key={`${keyPrefix}-item-${itemIdx++}`}>{compact}</li>)

    // 跳过同级列表项之间的单个空行
    if (i < lines.length && lines[i]!.trim() === '') {
      let look = i + 1
      while (look < lines.length && lines[look]!.trim() === '') look += 1
      const nextSame = look < lines.length ? (ordered ? OL_RE : UL_RE).exec(lines[look]!) : null
      if (nextSame && nextSame[1]!.length === baseIndent) {
        i = look
      }
    }
  }

  const listTag = ordered ? 'ol' : 'ul'
  const props = ordered && startNum !== undefined && startNum !== 1
    ? { key: keyPrefix, start: startNum }
    : { key: keyPrefix }
  return {
    node: createElement(listTag, props, items),
    nextIdx: i
  }
}

function parseBlocks(lines: string[], keyPrefix: string): ReactElement[] {
  const nodes: ReactElement[] = []
  let i = 0
  let blockIdx = 0

  while (i < lines.length) {
    const line = lines[i]!
    if (line.trim() === '') {
      i += 1
      continue
    }

    const key = `${keyPrefix}-${blockIdx++}`

    // 围栏代码块
    const fence = FENCE_RE.exec(line)
    if (fence) {
      const markerChar = fence[2]![0]!
      const markerLen = fence[2]!.length
      const lang = fence[3]!.trim()
      const codeLines: string[] = []
      i += 1
      while (i < lines.length) {
        const closeLine = lines[i]!.trim()
        if (
          closeLine.startsWith(markerChar.repeat(markerLen)) &&
          closeLine.replaceAll(markerChar, '') === ''
        ) {
          i += 1
          break
        }
        codeLines.push(lines[i]!)
        i += 1
      }
      nodes.push(
        <pre key={key} className="md-code-block">
          <code data-lang={lang !== '' ? lang : undefined}>{codeLines.join('\n')}</code>
        </pre>
      )
      continue
    }

    // 分隔线
    if (HR_RE.test(line)) {
      nodes.push(<hr key={key} className="md-hr" />)
      i += 1
      continue
    }

    // 标题
    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1]!.length
      const tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      nodes.push(createElement(tag, { key }, renderInline(heading[2]!, key)))
      i += 1
      continue
    }

    // 引用块
    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ''))
        i += 1
      }
      nodes.push(
        <blockquote key={key} className="md-blockquote">
          {parseBlocks(quoteLines, `${key}-q`)}
        </blockquote>
      )
      continue
    }

    // GFM 表格
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      TABLE_SEP_RE.test(lines[i + 1]!)
    ) {
      const headers = splitTableRow(line)
      const aligns = parseTableAligns(lines[i + 1]!)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i]!.trim() !== '' && lines[i]!.includes('|')) {
        rows.push(splitTableRow(lines[i]!))
        i += 1
      }
      nodes.push(
        <div key={key} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((cell, ci) => (
                  <th key={ci} style={aligns[ci] ? { textAlign: aligns[ci] } : undefined}>
                    {renderInline(cell, `${key}-th-${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            {rows.length > 0 && (
              <tbody>
                {rows.map((row, ri) => (
                  <tr key={ri}>
                    {headers.map((_, ci) => (
                      <td key={ci} style={aligns[ci] ? { textAlign: aligns[ci] } : undefined}>
                        {renderInline(row[ci] ?? '', `${key}-td-${ri}-${ci}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      )
      continue
    }

    // 无序 / 有序列表
    if (UL_RE.test(line)) {
      const res = parseList(lines, i, false, key)
      nodes.push(res.node)
      i = res.nextIdx
      continue
    }
    if (OL_RE.test(line)) {
      const res = parseList(lines, i, true, key)
      nodes.push(res.node)
      i = res.nextIdx
      continue
    }

    // 普通段落
    const paraLines: string[] = []
    while (i < lines.length && lines[i]!.trim() !== '' && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]!.trim())
      i += 1
    }
    if (paraLines.length === 0) {
      paraLines.push(line.trim())
      i += 1
    }
    nodes.push(<p key={key}>{renderInline(paraLines.join(' '), key)}</p>)
  }

  return nodes
}

export function MarkdownView({ content, className }: MarkdownViewProps): ReactElement {
  const normalized = content.replace(/\r\n?/g, '\n')
  const blocks = parseBlocks(normalized.split('\n'), 'md')
  return (
    <div className={className ? `md-doc ${className}` : 'md-doc'}>
      {blocks}
    </div>
  )
}
