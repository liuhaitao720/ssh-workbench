/**
 * 紧凑目录树（Compact Folders）纯函数构建器（零依赖，双端可移植）。
 * 单链空目录自动合并为 `a/b/c`，避免窄栏下浪费缩进空间。
 */
import type { WorkbenchFileEntry } from './types'

export interface FileTreeDirNode {
  kind: 'dir'
  /** 节点唯一键（从根到当前目录的完整相对路径） */
  key: string
  /** 紧凑展示名（例如 src/main/git-workbench） */
  label: string
  /** 该目录下所有叶子文件路径（用于目录级批量暂存/取消暂存） */
  filePaths: string[]
  children: FileTreeNode[]
}

export interface FileTreeFileNode {
  kind: 'file'
  key: string
  name: string
  file: WorkbenchFileEntry
}

export type FileTreeNode = FileTreeDirNode | FileTreeFileNode

interface RawDir {
  name: string
  key: string
  dirs: Map<string, RawDir>
  files: FileTreeFileNode[]
}

function makeRawDir(name: string, key: string): RawDir {
  return { name, key, dirs: new Map(), files: [] }
}

function finalizeDir(raw: RawDir): FileTreeDirNode {
  let cur = raw
  const segs: string[] = [cur.name]
  // 紧凑折叠：仅当目录不含直接文件且只有 1 个子目录时合并
  while (cur.files.length === 0 && cur.dirs.size === 1) {
    const only = [...cur.dirs.values()][0]!
    segs.push(only.name)
    cur = only
  }

  const childDirs = [...cur.dirs.values()]
    .map(finalizeDir)
    .sort((a, b) => a.label.localeCompare(b.label))
  const childFiles = [...cur.files].sort((a, b) => a.name.localeCompare(b.name))
  const children: FileTreeNode[] = [...childDirs, ...childFiles]

  const filePaths: string[] = [
    ...childDirs.flatMap((d) => d.filePaths),
    ...childFiles.map((f) => f.file.path)
  ]

  return {
    kind: 'dir',
    key: cur.key,
    label: segs.join('/'),
    filePaths,
    children
  }
}

/**
 * 判断未跟踪文件是否为“推荐跟踪的源码/配置/文档文件”（纯函数，双端可移植）。
 * 过滤构建产物、二进制、日志、压缩包、缓存及敏感密钥文件。
 */
const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'dist-release',
  'build',
  'out',
  'release',
  'target',
  'coverage',
  '.cache',
  '.venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.idea',
  'tmp',
  'temp'
])

const SOURCE_EXTENSIONS = new Set([
  'ts', 'tsx', 'mts', 'cts',
  'js', 'jsx', 'mjs', 'cjs',
  'vue', 'svelte', 'astro',
  'html', 'htm', 'css', 'scss', 'sass', 'less',
  'py', 'go', 'rs', 'java', 'kt', 'kts', 'scala',
  'c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp', 'cs',
  'rb', 'php', 'swift', 'dart', 'lua', 'zig', 'ex', 'exs',
  'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd',
  'sql', 'proto', 'graphql', 'gql',
  'json', 'jsonc', 'yml', 'yaml', 'toml', 'ini', 'xml', 'properties',
  'md', 'mdx', 'txt', 'gitignore', 'editorconfig', 'npmrc', 'nvmrc'
])

const SOURCE_BASENAMES = new Set([
  'dockerfile',
  'makefile',
  'cmakelists.txt',
  'license',
  'readme',
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  '.prettierrc',
  '.eslintrc'
])

export function isRecommendedSourcePath(relPath: string): boolean {
  const norm = relPath.replaceAll('\\', '/').trim()
  if (norm === '') return false
  const segs = norm.split('/').filter(Boolean)
  if (segs.some((s) => IGNORED_PATH_SEGMENTS.has(s.toLowerCase()))) return false

  const base = segs[segs.length - 1]!.toLowerCase()
  if (
    base === '.ds_store' ||
    base === 'thumbs.db' ||
    base.endsWith('.min.js') ||
    base.endsWith('.min.css') ||
    base.endsWith('.map') ||
    base.endsWith('.log') ||
    base.endsWith('.tmp') ||
    base.endsWith('.bak') ||
    base.endsWith('.swp') ||
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.startsWith('.env')
  ) {
    return false
  }
  if (SOURCE_BASENAMES.has(base)) return true
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return false
  const ext = base.slice(dot + 1)
  return SOURCE_EXTENSIONS.has(ext)
}

export function buildCompactFileTree(files: WorkbenchFileEntry[]): FileTreeNode[] {
  const root = makeRawDir('', '')

  for (const file of files) {
    const segs = file.path.split('/').filter((s) => s !== '')
    if (segs.length <= 1) {
      root.files.push({ kind: 'file', key: file.path, name: file.path, file })
      continue
    }
    let cur = root
    let acc = ''
    for (let i = 0; i < segs.length - 1; i++) {
      const seg = segs[i]!
      acc = acc === '' ? seg : `${acc}/${seg}`
      let next = cur.dirs.get(seg)
      if (next === undefined) {
        next = makeRawDir(seg, acc)
        cur.dirs.set(seg, next)
      }
      cur = next
    }
    const fileName = segs[segs.length - 1]!
    cur.files.push({ kind: 'file', key: file.path, name: fileName, file })
  }

  const topDirs = [...root.dirs.values()]
    .map(finalizeDir)
    .sort((a, b) => a.label.localeCompare(b.label))
  const topFiles = [...root.files].sort((a, b) => a.name.localeCompare(b.name))
  return [...topDirs, ...topFiles]
}
