import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  CRITIQUE_CLI_MISSING_HINT,
  createPiCritiqueCliProjectedTool,
  formatCritiqueCliSidecarReport,
  planCritiqueCliArgv,
  resolveCritiqueCliBinary,
  runCritiqueCliSidecar,
  tokenizeCliArgv,
} from './critique-code-cli-sidecar.ts'

const FIXTURE = `#!/usr/bin/env node
process.stderr.write('sidecar-progress\\n')
process.stdout.write(JSON.stringify({
  schema_version: 'finish.v1',
  run_id: 'fin_test',
  state: 'completed',
  outcome: 'verified',
  summary: 'sidecar ok',
  argv: process.argv.slice(2),
}))
process.exit(Number(process.env.CRITIQUE_CLI_FIXTURE_EXIT || '0'))
`

async function fixtureBinary(): Promise<{ root: string; binary: string }> {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-cli-'))
  const binary = join(root, 'critique')
  await writeFile(binary, FIXTURE, { encoding: 'utf8', mode: 0o755 })
  await chmod(binary, 0o755)
  return { root, binary }
}

test('tokenizeCliArgv keeps quoted intent as one token', () => {
  assert.deepEqual(tokenizeCliArgv('review "add retries and cover them" --json'), [
    'review', 'add retries and cover them', '--json',
  ])
  assert.deepEqual(tokenizeCliArgv("findings fin_abc"), ['findings', 'fin_abc'])
})

test('planCritiqueCliArgv defaults to review, injects json, and blocks apply on the tool', () => {
  const review = planCritiqueCliArgv({
    argv: [],
    default_intent: 'Add retries.',
    allow_apply: false,
  })
  assert.equal(review.ok, true)
  if (review.ok) {
    assert.deepEqual(review.argv, ['review', 'Add retries.', '--json'])
    assert.equal(review.command, 'review')
  }
  const intentLine = planCritiqueCliArgv({
    argv: ['add', 'retries'],
    default_intent: 'unused',
    allow_apply: false,
  })
  assert.equal(intentLine.ok, true)
  if (intentLine.ok) assert.deepEqual(intentLine.argv, ['review', 'add', 'retries', '--json'])
  const apply = planCritiqueCliArgv({
    argv: ['finish', '--repair', 'apply'],
    default_intent: 'Fix auth.',
    allow_apply: false,
  })
  assert.equal(apply.ok, false)
  if (!apply.ok) assert.match(apply.limitation, /slash-only/)
  const slashApply = planCritiqueCliArgv({
    argv: ['finish', '--repair', 'apply'],
    default_intent: 'Fix auth.',
    allow_apply: true,
  })
  assert.equal(slashApply.ok, true)
  if (slashApply.ok) assert.ok(slashApply.argv.includes('apply'))
  const cyber = planCritiqueCliArgv({
    argv: ['cyber'],
    default_intent: 'Auth change.',
    allow_apply: false,
  })
  assert.equal(cyber.ok, false)
  const integrate = planCritiqueCliArgv({
    argv: ['integrate', '--agent', 'all'],
    default_intent: 'x',
    allow_apply: true,
  })
  assert.equal(integrate.ok, false)
  if (!integrate.ok) assert.match(integrate.limitation, /integrate/)
})

test('runCritiqueCliSidecar spawns CRITIQUE_CLI, streams stderr, and blocks re-entry', async (context) => {
  const { root, binary } = await fixtureBinary()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stderr: string[] = []
  const ran = await runCritiqueCliSidecar({
    cwd: root,
    env: { PATH: process.env.PATH, CRITIQUE_CLI: binary },
    argv: ['review', 'Check the working tree.'],
    default_intent: 'Check the working tree.',
    on_stderr: (chunk) => { stderr.push(chunk) },
  })
  assert.equal(ran.status, 'completed')
  assert.equal(ran.exit_code, 0)
  assert.deepEqual(stderr, ['sidecar-progress\n'])
  assert.equal((ran.result as { outcome?: string }).outcome, 'verified')
  assert.match(ran.preview, /critique review/)
  assert.match(formatCritiqueCliSidecarReport(ran), /fin_test/)
  assert.match(formatCritiqueCliSidecarReport(ran), /not CritiqueCode Evidence/)

  const nested = await runCritiqueCliSidecar({
    cwd: root,
    env: { PATH: process.env.PATH, CRITIQUE_CLI: binary, CRITIQUE_DISABLE_REENTRY: '1' },
    argv: ['review'],
  })
  assert.equal(nested.status, 'denied')
  assert.match(nested.limitation, /CRITIQUE_DISABLE_REENTRY/)

  const child = await runCritiqueCliSidecar({
    cwd: root,
    env: { PATH: process.env.PATH, CRITIQUE_CLI: binary, CRITIQUE_CHILD_RUN: 'fin_x:critic' },
    argv: ['review'],
  })
  assert.equal(child.status, 'denied')
  assert.match(child.limitation, /CRITIQUE_CHILD_RUN/)
})

test('missing Critique CLI binary stays unavailable with an install hint', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'critique-code-cli-empty-'))
  try {
    await mkdir(join(empty, 'bin'), { recursive: true })
    assert.equal(resolveCritiqueCliBinary({ PATH: join(empty, 'bin') }), undefined)
    const ran = await runCritiqueCliSidecar({
      cwd: empty,
      env: { PATH: join(empty, 'bin') },
      argv: ['doctor'],
    })
    assert.equal(ran.status, 'unavailable')
    assert.equal(ran.limitation, CRITIQUE_CLI_MISSING_HINT)
  } finally {
    await rm(empty, { recursive: true, force: true })
  }
})

test('critique_cli tool rejects apply and returns sidecar JSON for review', async (context) => {
  const { root, binary } = await fixtureBinary()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const tool = createPiCritiqueCliProjectedTool({
    execute: (input) => runCritiqueCliSidecar({
      cwd: root,
      env: { PATH: process.env.PATH, CRITIQUE_CLI: binary },
      argv: input.argv,
      allow_apply: false,
      default_intent: 'Review the current working tree.',
    }),
  })
  assert.equal(tool.name, 'critique_cli')
  const denied = await tool.execute({ argv: ['finish', '--repair', 'apply'], purpose: 'apply a repair' }) as { status: string; limitation: string }
  assert.equal(denied.status, 'denied')
  assert.match(denied.limitation, /slash-only/)
  const ok = await tool.execute({ purpose: 'independent sidecar review' }) as { status: string; result: { run_id?: string } }
  assert.equal(ok.status, 'completed')
  assert.equal(ok.result.run_id, 'fin_test')
})
