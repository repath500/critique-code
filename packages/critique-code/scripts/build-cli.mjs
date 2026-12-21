import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(root, '..')
const outdir = join(packageRoot, 'dist')
const outfile = join(outdir, 'cli.js')
const repoRoot = join(packageRoot, '../..')
const protocol = join(packageRoot, '../critique-protocol/src/index.ts')
const esbuildBin = [
  join(packageRoot, 'node_modules/esbuild/bin/esbuild'),
  join(repoRoot, 'node_modules/esbuild/bin/esbuild'),
].find((path) => existsSync(path))

if (!esbuildBin) throw new Error('esbuild is not installed. Run pnpm install from the repository root.')

const packageInfo = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
await writeFile(join(repoRoot, 'lib/finish/critique-code-version.ts'), `// Generated from packages/critique-code/package.json by build-cli.mjs.
export const CRITIQUE_CODE_VERSION = ${JSON.stringify(packageInfo.version)}
`)

// Stale chunks from a previous build would ship in the package.
await rm(outdir, { recursive: true, force: true })

const args = [
  join(packageRoot, 'src/cli.ts'),
  '--bundle',
  '--platform=node',
  '--format=esm',
  '--target=node20.19',
  // Each lazily imported command becomes its own chunk, so `--version`,
  // `help`, and `review` parse only the code they run.
  '--splitting',
  `--outdir=${outdir}`,
  '--entry-names=[name]',
  '--chunk-names=chunks/[name]-[hash]',
  '--minify-whitespace',
  '--minify-syntax',
  '--legal-comments=none',
  '--banner:js=import { createRequire as __critiqueCreateRequire } from "node:module"; const require = __critiqueCreateRequire(import.meta.url);',
  '--external:@earendil-works/pi-coding-agent',
  '--external:@earendil-works/pi-tui',
  '--external:@earendil-works/pi-ai',
  '--external:ffmpeg-static',
  '--external:typebox',
  '--external:typescript',
  `--alias:@critique/protocol=${protocol}`,
]

await new Promise((resolve, reject) => {
  const child = spawn(esbuildBin, args, {
    stdio: 'inherit',
    cwd: repoRoot,
    env: { ...process.env, NODE_PATH: join(repoRoot, 'node_modules') },
  })
  child.on('exit', (code) => (code === 0 ? resolve(undefined) : reject(new Error(`esbuild exited ${code}`))))
})

let source = await readFile(outfile, 'utf8')
while (source.startsWith('#!')) {
  source = source.slice(source.indexOf('\n') + 1)
}
await writeFile(outfile, `#!/usr/bin/env node\n${source}`, { mode: 0o755 })
