#!/usr/bin/env node

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(here, '..')
const dist = join(packageRoot, 'dist/cli.js')
if (existsSync(dist)) {
  const child = spawn(process.execPath, [dist, ...process.argv.slice(2)], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: process.env,
  })
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal)
    process.exit(code ?? 1)
  })
} else {
  const repoRoot = join(packageRoot, '../..')
  const cli = join(packageRoot, 'src/cli.ts')
  const loader = join(repoRoot, 'scripts/register-test-path-alias.mjs')
  const child = spawn(process.execPath, [
    '--import',
    loader,
    '--experimental-strip-types',
    cli,
    ...process.argv.slice(2),
  ], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: process.env,
  })
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal)
    process.exit(code ?? 1)
  })
}
