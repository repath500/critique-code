#!/usr/bin/env node

import { runCritiqueCodeCli } from '../../../lib/finish/critique-code-program.ts'

const code = await runCritiqueCodeCli({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  stdout: process.stdout,
  stderr: process.stderr,
  stdin: process.stdin,
  env: process.env,
})
process.exitCode = code
