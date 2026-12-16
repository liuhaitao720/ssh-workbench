/**
 * AI 生成 Commit Message 服务（宿主无关：接收抽象文本补全器，失败时优雅降级为规则生成）。
 */
import { getStagedSummaryForAi } from './diff-service'
import type { WorkbenchGitRunner } from './runner'

export type AiTextCompleter = (prompt: string) => Promise<string>

export interface GeneratedCommitResult {
  message: string
  staged: boolean
  fallback: boolean
}

function cleanAiOutput(raw: string): string {
  const stripped = raw
    .trim()
    .replace(/^```[a-zA-Z]*\s*\n?/, '')
    .replace(/\n?```\s*$/, '')
    .trim()
  // 取首个非空行（若包含合理解释体也保留前 4 行）
  const lines = stripped.split('\n').map((l) => l.trimEnd())
  return lines.slice(0, 5).join('\n').trim()
}

/** 未配置模型或请求失败时的本地规则降级：根据变更路径生成 Conventional Commit */
export function buildFallbackCommitMessage(stat: string): string {
  const fileLines = stat
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes('|'))
  if (fileLines.length === 0) return 'chore: 更新工作区变更'

  const paths = fileLines.map((l) => l.split('|')[0]!.trim())
  const allDocs = paths.every((p) => p.endsWith('.md') || p.startsWith('docs/'))
  const allTests = paths.every((p) => p.includes('.test.') || p.includes('__tests__'))
  const type = allDocs ? 'docs' : allTests ? 'test' : 'feat'

  const firstSegs = paths
    .map((p) => {
      const parts = p.split('/').filter(Boolean)
      return parts.length >= 2 ? parts[parts.length - 2]! : parts[0]!.replace(/\.[^.]+$/, '')
    })
    .filter(Boolean)
  const scope = firstSegs[0] !== undefined ? `(${firstSegs[0]})` : ''
  const names = paths
    .slice(0, 3)
    .map((p) => p.split('/').pop() ?? p)
    .join('、')
  const suffix = paths.length > 3 ? ` 等 ${paths.length} 个文件` : ''
  return `${type}${scope}: 更新 ${names}${suffix}`
}

export async function generateCommitMessage(
  runner: WorkbenchGitRunner,
  complete?: AiTextCompleter
): Promise<GeneratedCommitResult> {
  const summary = await getStagedSummaryForAi(runner, 8000)
  if (summary.stat === '' && summary.diff === '') {
    throw new Error('当前没有可总结的变更（请先修改或暂存文件）')
  }

  if (complete !== undefined) {
    const prompt = [
      '请根据以下 Git 变更，生成 1 条简洁准确的 Conventional Commit 提交信息（使用中文描述，例如 feat(scope): 简明说明）。',
      '只输出最终提交信息本身，不要包含任何解释、前缀、引号或 Markdown 代码块。',
      '',
      '变更统计：',
      summary.stat,
      '',
      '变更 Diff：',
      summary.diff
    ].join('\n')

    try {
      const raw = await complete(prompt)
      const cleaned = cleanAiOutput(raw)
      if (cleaned !== '') {
        return { message: cleaned, staged: summary.staged, fallback: false }
      }
    } catch {
      // 网络/模型失败自动降级到规则生成
    }
  }

  return {
    message: buildFallbackCommitMessage(summary.stat),
    staged: summary.staged,
    fallback: true
  }
}
