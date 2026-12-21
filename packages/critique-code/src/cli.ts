#!/usr/bin/env node

import module from 'node:module'

// Reuse V8's compiled bytecode across launches (Node >= 22.1). Must run before
// the program chunk is imported, which is why every import below is dynamic.
try {
  (module as { enableCompileCache?: () => unknown }).enableCompileCache?.()
} catch {
  // A read-only cache directory only costs speed.
}

const argv = process.argv.slice(2)
const only = argv.length === 1 ? argv[0] : undefined

if (only === '--version' || only === '-v' || only === 'version') {
  const { CRITIQUE_CODE_VERSION } = await import('../../../lib/finish/critique-code-version.ts')
  process.stdout.write(`${CRITIQUE_CODE_VERSION}\n`)
} else if (only === 'help' || only === '--help' || only === '-h') {
  const [{ critiqueCodeHelpText }, { CRITIQUE_CODE_VERSION }] = await Promise.all([
    import('../../../lib/finish/critique-code-cli-help.ts'),
    import('../../../lib/finish/critique-code-version.ts'),
  ])
  process.stdout.write(critiqueCodeHelpText(CRITIQUE_CODE_VERSION))
} else {
  const { runCritiqueCodeCli } = await import('../../../lib/finish/critique-code-program.ts')
  process.exitCode = await runCritiqueCodeCli({
    argv,
    cwd: process.cwd(),
    stdout: process.stdout,
    stderr: process.stderr,
    stdin: process.stdin,
    env: process.env,
  })
}
