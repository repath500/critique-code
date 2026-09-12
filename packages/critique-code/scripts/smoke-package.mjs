import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = await mkdtemp(join(tmpdir(), 'critique-package-smoke-'))
const run = (file, args, cwd = root) => execFileSync(file, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 })
try {
  run(process.execPath, ['scripts/build-cli.mjs'], packageRoot)
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', root], packageRoot))[0]
  await writeFile(join(root, 'package.json'), '{"private":true}')
  run('npm', ['install', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund', join(root, packed.filename)])
  const fixture = join(root, 'fixture')
  await mkdir(fixture)
  run('git', ['init', '-q'], fixture)
  run('git', ['config', 'user.email', 'smoke@critique.local'], fixture)
  run('git', ['config', 'user.name', 'Package smoke'], fixture)
  await writeFile(join(fixture, 'package.json'), '{"private":true,"scripts":{"test":"node --test"}}')
  await writeFile(join(fixture, 'index.js'), 'module.exports = true\n')
  await writeFile(join(fixture, 'index.test.js'), 'require("node:test")("fixture", () => {})\n')
  run('git', ['add', '.'], fixture)
  run('git', ['commit', '-qm', 'Fixture'], fixture)
  const binary = join(root, 'node_modules/@critiquedotsh/harness/dist/cli.js')
  // Help is intentionally on stderr; inspect both streams without a source loader.
  const { spawnSync } = await import('node:child_process')
  const help = spawnSync(process.execPath, [binary, 'help'], { cwd: fixture, encoding: 'utf8', timeout: 30_000 })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout + help.stderr, /critique-code capabilities/)
  const capabilities = JSON.parse(run(process.execPath, [binary, 'capabilities', '--cwd', fixture], fixture))
  assert.match(JSON.stringify(capabilities), /test.focused/)
  const installed = JSON.parse(await readFile(join(root, 'node_modules/@critiquedotsh/harness/package.json'), 'utf8'))
  console.log(`Packed install passed: harness ${installed.version}, Node ${process.versions.node}; help and capabilities.`)
} finally {
  await rm(root, { recursive: true, force: true })
}
