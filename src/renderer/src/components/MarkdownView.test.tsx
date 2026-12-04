import '../test-setup'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MarkdownView } from './MarkdownView'

afterEach(cleanup)

describe('MarkdownView', () => {
  it('渲染标题、加粗、斜体、行内代码、分隔线与引用块', () => {
    const md = [
      '# 使用指南',
      '',
      '这是 **重要** 说明，包含 *斜体*、标识符 `auto_update` 与 [链接](https://example.com)。',
      '',
      '> 工作台不保存令牌。',
      '',
      '---',
      '',
      '## 下一节'
    ].join('\n')

    const { container } = render(<MarkdownView content={md} />)
    expect(screen.getByRole('heading', { level: 1, name: '使用指南' })).toBeDefined()
    expect(screen.getByRole('heading', { level: 2, name: '下一节' })).toBeDefined()
    expect(container.querySelector('strong')?.textContent).toBe('重要')
    expect(container.querySelector('em')?.textContent).toBe('斜体')
    expect(container.querySelector('.md-inline-code')?.textContent).toBe('auto_update')
    expect(container.querySelector('blockquote')?.textContent).toContain('工作台不保存令牌。')
    expect(container.querySelector('hr.md-hr')).not.toBeNull()
    const link = screen.getByRole('link', { name: '链接' }) as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('https://example.com')
  })

  it('过滤危险协议链接并正确渲染嵌套列表、列表内代码块与 GFM 表格', () => {
    const md = [
      '1. 第一步：运行命令',
      '   - 子项 **A**',
      '',
      '- **CodeBuddy**：执行：',
      '',
      '  ```bash',
      '  codebuddy --version',
      '  ```',
      '',
      '| Agent | 状态 |',
      '| :--- | ---: |',
      '| agy | 已就绪 |',
      '',
      '[百科](https://example.com/Foo_(bar))',
      '[恶意](javascript:alert(1))'
    ].join('\n')

    const { container } = render(<MarkdownView content={md} />)
    expect(container.querySelector('ol > li > ul > li > strong')?.textContent).toBe('A')
    expect(container.querySelector('ul > li > pre.md-code-block > code')?.textContent).toBe(
      'codebuddy --version'
    )
    expect(container.querySelector('table.md-table th')?.textContent).toBe('Agent')
    expect(container.querySelector('table.md-table td')?.textContent).toBe('agy')
    expect(screen.getByRole('link', { name: '百科' }).getAttribute('href')).toBe(
      'https://example.com/Foo_(bar)'
    )
    expect(screen.queryByRole('link', { name: '恶意' })).toBeNull()
    expect(screen.getByText('恶意')).toBeDefined()
  })
})
