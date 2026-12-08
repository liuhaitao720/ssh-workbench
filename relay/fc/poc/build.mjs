/**
 * 打包 relay/fc/poc/server.mjs 为零外部依赖的单文件产物 dist/index.js + cwb-relay-poc.zip。
 * 用法：node relay/fc/poc/build.mjs
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..', '..', '..')
const distDir = join(__dirname, 'dist')
const require = createRequire(join(repoRoot, 'package.json'))
const esbuild = require('esbuild')

rmSync(distDir, { recursive: true, force: true })
mkdirSync(distDir, { recursive: true })

await esbuild.build({
  entryPoints: [join(__dirname, 'server.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: join(distDir, 'index.js')
})

writeFileSync(
  join(distDir, 'package.json'),
  JSON.stringify(
    {
      name: 'cwb-relay-poc',
      version: '0.1.0-poc',
      private: true,
      main: 'index.js',
      scripts: { start: 'node index.js' }
    },
    null,
    2
  ) + '\n',
  'utf8'
)

const zipPath = join(__dirname, 'cwb-relay-poc.zip')
rmSync(zipPath, { force: true })
if (process.platform === 'win32') {
  const escapedSrc = join(distDir, '*').replace(/'/g, "''")
  const escapedDst = zipPath.replace(/'/g, "''")
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${escapedSrc}' -DestinationPath '${escapedDst}' -Force`
    ],
    { stdio: 'inherit' }
  )
} else {
  execFileSync('zip', ['-j', zipPath, join(distDir, 'index.js'), join(distDir, 'package.json')], {
    stdio: 'inherit'
  })
}

console.log(`Built ${join(distDir, 'index.js')} and ${zipPath}`)
