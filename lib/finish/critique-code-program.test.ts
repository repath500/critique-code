import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { CRITIQUE_CODE_EXIT, runCritiqueCodeCli } from './critique-code-program.ts'
import { DEFAULT_OPENROUTER_MODEL } from './critique-code-model-defaults.ts'

function io(argv: string[]) {
  let stdout = ''
  let stderr = ''
  return {
    argv,
    cwd: '/repo',
    env: { CRITIQUE_CODE_PI_DRIVER: 'off' } as NodeJS.ProcessEnv,
    stdout: { write(chunk: string) { stdout += chunk } },
    stderr: { write(chunk: string) { stderr += chunk } },
    captured: () => ({ stdout, stderr }),
  }
}

test('critique-code help and unknown commands stay off the Critique CLI surface', async () => {
  assert.equal(CRITIQUE_CODE_EXIT.kernel_required, 3)
  assert.equal(CRITIQUE_CODE_EXIT.blocked, 4)
  const help = io(['help'])
  assert.equal(await runCritiqueCodeCli(help), CRITIQUE_CODE_EXIT.ok)
  assert.match(help.captured().stdout, /not the Critique CLI/)
  assert.match(help.captured().stdout, /@critiquedotsh\/harness/)
  assert.match(help.captured().stdout, /pi-coding-agent/)
  assert.match(help.captured().stdout, /OPENROUTER_API_KEY/)
  assert.match(help.captured().stdout, /CRITIQUE_API_KEY/)
  assert.match(help.captured().stdout, /~\/\.critique\/code\/auth\.json/)
  assert.match(help.captured().stdout, /\/settings/)
  assert.match(help.captured().stdout, /\/login/)
  assert.match(help.captured().stdout, /\/voice/)
  assert.match(help.captured().stdout, /Critique Inference/)
  assert.match(help.captured().stdout, /\/review \[since\]/)
  assert.match(help.captured().stdout, /\/help/)
  assert.match(help.captured().stdout, /--json/)
  assert.match(help.captured().stdout, /REVIEW_GUIDELINES\.md/)
  assert.match(help.captured().stdout, /import-skills/)
  assert.match(help.captured().stdout, /\/skills/)
  assert.match(help.captured().stdout, /critique-code critique/)
  assert.match(help.captured().stdout, /\/critique/)
  assert.match(help.captured().stdout, /127\.0\.0\.1/)
  assert.match(help.captured().stdout, /critique-code remote/)
  assert.match(help.captured().stdout, /critique-code connect/)
  assert.match(help.captured().stdout, /critique-code connections/)
  assert.match(help.captured().stdout, /\/connect linear/)
  assert.match(help.captured().stdout, /\/connect sentry/)
  assert.match(help.captured().stdout, /\/connect vercel/)
  assert.match(help.captured().stdout, /connections map sentry/)
  const unknown = io(['finish'])
  assert.equal(await runCritiqueCodeCli(unknown), CRITIQUE_CODE_EXIT.usage)
  assert.match(unknown.captured().stderr, /Unknown command finish/)
  assert.doesNotMatch(unknown.captured().stderr, /Interactive author commands|Session commands/, 'usage errors stay short instead of dumping the full help')
  const repairFlag = io(['review', '--repair', 'apply'])
  assert.equal(await runCritiqueCodeCli(repairFlag), CRITIQUE_CODE_EXIT.usage)
  assert.match(repairFlag.captured().stderr, /critique-code repair/)
  const empty = io([])
  assert.equal(await runCritiqueCodeCli(empty), CRITIQUE_CODE_EXIT.kernel_required)
  const body = JSON.parse(empty.captured().stdout) as { command: string; kind: string }
  assert.equal(body.command, 'chat')
  assert.equal(body.kind, 'kernel_required')
  assert.match(empty.captured().stderr, /none_promoted is not a correctness proof/)
  const models = io(['review', '--models', 'not-a-model'])
  assert.equal(await runCritiqueCodeCli(models), CRITIQUE_CODE_EXIT.usage)
  assert.match(models.captured().stderr, /provider:family:model_id/)
})

test('critique-code review prints a protocol Outcome envelope', async () => {
  const stream = io(['review', '--depth', 'quick', '--intent', 'Check the candidate.'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async review() {
      return {
        kind: 'outcome',
        outcome: {
          schema_version: 'critique.code-review-outcome.v1',
          status: 'deterministic_complete',
          completed_at: '2026-08-14T12:00:00.000Z',
          route: { reasons: ['no_change'] },
          preflight: { status: 'deterministic_complete', model_spend_allowed: false },
        } as never,
      }
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stream.captured().stdout) as { schema_version: string; kind: string; command: string }
  assert.equal(body.schema_version, 'critique.code-cli.v1')
  assert.equal(body.command, 'review')
  assert.equal(body.kind, 'outcome')
})

test('critique-code connections lists status or searches Linear', async () => {
  for (const [argv, expected] of [
    [['connections'], { action: 'status', query: undefined }],
    [['connections', 'checkout', 'regression'], { action: 'linear_search', query: 'checkout regression' }],
    [['connections', 'doctor', 'linear'], { action: 'doctor', query: undefined }],
    [['connections', 'doctor', 'sentry'], { action: 'doctor', query: undefined }],
    [['connections', 'map', 'linear', '--team', 'ENG', '--repository', 'acme/app'], { action: 'map', query: undefined }],
    [['connections', 'map', 'vercel', 'marketing', '--repository', 'acme/app'], { action: 'map', query: undefined }],
  ] as const) {
    const stream = io([...argv])
    let request: { action: string; query?: string } | undefined
    const code = await runCritiqueCodeCli({
      ...stream,
      async connections(input) {
        request = { action: input.action, query: input.query }
        return { capabilities: [] }
      },
    })
    assert.equal(code, CRITIQUE_CODE_EXIT.ok)
    assert.deepEqual(request, expected)
    const body = JSON.parse(stream.captured().stdout) as { command: string }
    assert.equal(body.command, 'connections')
  }
})

test('critique-code connections execute requires --yes', async () => {
  const stream = io(['connections', 'execute', 'slack_post', '--preview-hash', 'abc'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async connections() {
      throw new Error('should not execute without --yes')
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.usage)
  assert.match(stream.captured().stderr, /--yes/)
})

test('critique-code LIN-482 starts chat with that Linear issue as the intent', async () => {
  const stream = io(['LIN-482'])
  let intent: string | undefined
  const code = await runCritiqueCodeCli({
    ...stream,
    async chat(input) {
      intent = input.intent
      return { kind: 'session_ended', reason: 'exit' } as never
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  assert.equal(intent, 'LIN-482')
})

test('critique-code review preserves partial and failed report status in its exit path', async () => {
  for (const [reportStatus, expectedExit] of [
    ['partial', CRITIQUE_CODE_EXIT.blocked],
    ['failed', CRITIQUE_CODE_EXIT.infrastructure_error],
  ] as const) {
    const stream = io(['review', '--depth', 'quick'])
    const code = await runCritiqueCodeCli({
      ...stream,
      async review() {
        return {
          kind: 'outcome',
          outcome: {
            status: 'reviewed',
            report: { status: reportStatus },
          } as never,
        }
      },
    })
    assert.equal(code, expectedExit)
    const body = JSON.parse(stream.captured().stdout) as { outcome: { report: { status: string } } }
    assert.equal(body.outcome.report.status, reportStatus)
  }
})

test('critique-code author exits non-zero when finalization is incomplete or stale', async () => {
  for (const finalization of ['incomplete', 'stale'] as const) {
    const stream = io(['chat'])
    const code = await runCritiqueCodeCli({
      ...stream,
      async chat() {
        return { kind: 'session_ended', reason: 'exit', finalization } as never
      },
    })
    assert.equal(code, CRITIQUE_CODE_EXIT.blocked)
  }
})

test('critique-code skills lists built-in review skills', async () => {
  const stream = io(['skills'])
  const code = await runCritiqueCodeCli({
    ...stream,
    cwd: tmpdir(),
    env: { CRITIQUE_CODE_PI_DRIVER: 'off', CRITIQUE_CODE_HOME: join(tmpdir(), 'missing-critique-code-home') },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  assert.match(stream.captured().stderr, /code-review/)
  const body = JSON.parse(stream.captured().stdout) as { command: string; skills: Array<{ id: string }> }
  assert.equal(body.command, 'skills')
  assert.ok(body.skills.some((skill) => skill.id === 'critique-review'))
})

test('critique-code capabilities prints the discovered manifest', async () => {
  const stream = io(['capabilities'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async capabilities() {
      return {
        repository_root: '/repo',
        manifest: { schema_version: 'critique.capability-manifest.v1', available_capabilities: [] } as never,
      }
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stream.captured().stdout) as { command: string; repository_root: string }
  assert.equal(body.command, 'capabilities')
  assert.equal(body.repository_root, '/repo')
})

test('critique-code repair loads a stored run through the injected repair entry', async () => {
  const missing = io(['repair'])
  assert.equal(await runCritiqueCodeCli(missing), CRITIQUE_CODE_EXIT.usage)
  const stream = io(['repair', 'review_stored_run', '--store', '/tmp/store'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async repair(input) {
      assert.equal(input.review_run_id, 'review_stored_run')
      assert.equal(input.store_root, '/tmp/store')
      return {
        kind: 'no_repairable_findings',
        review_run_id: input.review_run_id,
        outcome: { status: 'reviewed' } as never,
        limitation: 'none_promoted is not a correctness proof; there is no Repair Portfolio work on this Outcome.',
      }
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stream.captured().stdout) as { command: string; kind: string; limitation: string }
  assert.equal(body.command, 'repair')
  assert.equal(body.kind, 'no_repairable_findings')
  assert.match(body.limitation, /not a correctness proof/)
})

test('interactive TTY chat does not dump the session envelope on stdout', async () => {
  const quiet = io([])
  const quietCode = await runCritiqueCodeCli({
    ...quiet,
    stdin: { isTTY: true } as NodeJS.ReadableStream & { isTTY?: boolean },
    async chat() {
      return {
        kind: 'session_ended',
        reason: 'exit',
        last_handoff: {
          schema_version: 'critique.author-review-handoff.v1',
          intent: 'Create hello.ts that exports function hello() returning "hello"',
        } as never,
      }
    },
  })
  assert.equal(quietCode, CRITIQUE_CODE_EXIT.ok)
  assert.equal(quiet.captured().stdout, '')

  const forced = io(['--json'])
  const forcedCode = await runCritiqueCodeCli({
    ...forced,
    stdin: { isTTY: true } as NodeJS.ReadableStream & { isTTY?: boolean },
    async chat() {
      return { kind: 'session_ended', reason: 'exit' }
    },
  })
  assert.equal(forcedCode, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(forced.captured().stdout) as { command: string; kind: string }
  assert.equal(body.command, 'chat')
  assert.equal(body.kind, 'session_ended')
})

test('critique-code chat uses the injected author runner', async () => {
  const stream = io(['chat', '--intent', 'Add health.', '--models', 'test:family:test/model'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async chat(input) {
      assert.equal(input.intent, 'Add health.')
      assert.equal(input.specialist_models?.[0]?.provider, 'test')
      return { kind: 'kernel_required', limitation: 'not a fake chat' }
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.kernel_required)
  const body = JSON.parse(stream.captured().stdout) as { command: string; kind: string }
  assert.equal(body.command, 'chat')
  assert.equal(body.kind, 'kernel_required')
})

test('critique-code keys stores an OpenRouter key and defaults to DeepSeek V4.1 Flash', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-cli-keys-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  let stdout = ''
  let stderr = ''
  const lines = ['3', 'sk-or-test-openrouter-cli-key']
  const code = await runCritiqueCodeCli({
    argv: ['keys'],
    cwd: '/repo',
    env: { CRITIQUE_CODE_HOME: home, CRITIQUE_CODE_PI_DRIVER: 'off' },
    stdin: { isTTY: false } as NodeJS.ReadableStream & { isTTY?: boolean },
    lines,
    stdout: { write(chunk: string) { stdout += chunk } },
    stderr: { write(chunk: string) { stderr += chunk } },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stdout) as {
    command: string
    route?: string
    author_model?: { model_id: string }
    credentials?: Array<{ kind: string }>
  }
  assert.equal(body.command, 'settings')
  assert.equal(body.route, 'openrouter')
  assert.equal(body.author_model?.model_id, DEFAULT_OPENROUTER_MODEL.model_id)
  assert.equal(body.credentials?.[0]?.kind, 'openrouter')
  assert.equal(stderr.includes('sk-or-test-openrouter-cli-key'), false)
})

test('critique-code web uses the injected loopback server', async () => {
  const stream = io(['web', '--port', '0'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async web(input) {
      assert.equal(input.port, 0)
      assert.equal(input.open, false)
      assert.equal(input.access, 'loopback')
      return {
        url: 'http://127.0.0.1:7734',
        token: 'test-token',
        access: 'loopback' as const,
        async close() {},
      }
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stream.captured().stdout) as { command: string; url: string; bind: string }
  assert.equal(body.command, 'web')
  assert.equal(body.url, 'http://127.0.0.1:7734')
  assert.equal(body.bind, '127.0.0.1')
})

test('critique-code remote uses Critique Relay on this host and stays loopback', async () => {
  const stream = io(['remote', '--port', '0'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async web(input) {
      assert.equal(input.access, 'loopback')
      assert.equal(input.site, true)
      assert.equal(input.open, false)
      return {
        url: 'http://127.0.0.1:7734',
        token: 'test-token',
        access: 'loopback' as const,
        site: { agentId: 'cag_1', origin: 'https://critique.sh', url: 'https://critique.sh/connect' },
        async close() {},
      }
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stream.captured().stdout) as {
    command: string
    bind: string
    access: string
    site?: { url: string }
  }
  assert.equal(body.command, 'remote')
  assert.equal(body.bind, '127.0.0.1')
  assert.equal(body.access, 'loopback')
  assert.equal(body.site?.url, 'https://critique.sh/connect')
})

test('critique-code remote --lan pairs on Wi-Fi without opening the cloud relay', async () => {
  const stream = io(['remote', '--lan', '--slack', '--anywhere', '--port', '0'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async web(input) {
      assert.equal(input.access, 'pair')
      assert.equal(input.anywhere, true)
      assert.equal(input.site, undefined)
      assert.deepEqual(input.portals, ['slack'])
      assert.equal(input.open, false)
      return {
        url: 'http://192.168.1.12:7734/?token=test-token',
        token: 'test-token',
        access: 'pair' as const,
        pin: '482191',
        lan_urls: ['http://192.168.1.12:7734/?token=test-token'],
        async close() {},
      }
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stream.captured().stdout) as {
    command: string
    bind: string
    access: string
    pin?: string
  }
  assert.equal(body.command, 'remote')
  assert.equal(body.bind, '0.0.0.0')
  assert.equal(body.access, 'pair')
  assert.equal(body.pin, '482191')
})

test('critique-code connect claims the website offer and stays loopback', async () => {
  const stream = io(['connect', 'K7M2-9QWX', '--port', '0'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async web(input) {
      assert.equal(input.access, 'loopback')
      assert.deepEqual(input.site, { offerCode: 'K7M2-9QWX' })
      assert.equal(input.open, false)
      return {
        url: 'http://127.0.0.1:7734',
        token: 'test-token',
        access: 'loopback' as const,
        site: { agentId: 'cag_1', origin: 'https://critique.sh' },
        async close() {},
      }
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stream.captured().stdout) as { command: string; site?: { agentId: string } }
  assert.equal(body.command, 'connect')
  assert.equal(body.site?.agentId, 'cag_1')
})

test('critique-code slack keeps the kernel on this process', async () => {
  const stream = io(['slack', '--port', '0'])
  const code = await runCritiqueCodeCli({
    ...stream,
    async web(input) {
      assert.equal(input.access, 'loopback')
      assert.deepEqual(input.portals, ['slack'])
      return {
        url: 'http://127.0.0.1:7734',
        token: 'test-token',
        access: 'loopback' as const,
        portals: ['slack'] as const,
        async close() {},
      }
    },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stream.captured().stdout) as { command: string; portals?: string[] }
  assert.equal(body.command, 'slack')
  assert.deepEqual(body.portals, ['slack'])
})

test('critique-code critique spawns the sidecar and keeps finish off the author argv', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-program-cli-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const binary = join(root, 'critique')
  await writeFile(binary, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({
  schema_version: 'finish.v1',
  run_id: 'fin_program',
  state: 'completed',
  outcome: 'no_proven_defect',
  summary: 'program sidecar',
  argv: process.argv.slice(2),
}))
`, { encoding: 'utf8', mode: 0o755 })
  await chmod(binary, 0o755)
  const stream = io(['critique', 'review', 'Check the working tree.'])
  stream.env.PATH = process.env.PATH
  stream.env.CRITIQUE_CLI = binary
  stream.cwd = root
  const code = await runCritiqueCodeCli(stream)
  assert.equal(code, CRITIQUE_CODE_EXIT.ok)
  const body = JSON.parse(stream.captured().stdout) as {
    command: string
    status: string
    argv: string[]
    result: { run_id?: string }
  }
  assert.equal(body.command, 'critique')
  assert.equal(body.status, 'completed')
  assert.equal(body.result.run_id, 'fin_program')
  assert.ok(body.argv.includes('--json'))
  assert.match(stream.captured().stderr, /Critique CLI sidecar/)
})

test('critique-code --version, -v and version print only the version', async () => {
  for (const argv of [['--version'], ['-v'], ['version']]) {
    const stream = io(argv)
    assert.equal(await runCritiqueCodeCli(stream), CRITIQUE_CODE_EXIT.ok)
    assert.match(stream.captured().stdout, /^\d+\.\d+\.\d+\n$/)
    assert.equal(stream.captured().stderr, '')
  }
})

test('critique-code help <command> and <command> --help show focused help', async () => {
  const topic = io(['help', 'review'])
  assert.equal(await runCritiqueCodeCli(topic), CRITIQUE_CODE_EXIT.ok)
  assert.match(topic.captured().stdout, /--fail-on/)
  assert.match(topic.captured().stdout, /GITHUB_STEP_SUMMARY/)
  assert.doesNotMatch(topic.captured().stdout, /Session commands/)
  const flag = io(['review', '--help'])
  assert.equal(await runCritiqueCodeCli(flag), CRITIQUE_CODE_EXIT.ok)
  assert.equal(flag.captured().stdout, topic.captured().stdout)
  const missing = io(['help', 'nope'])
  assert.equal(await runCritiqueCodeCli(missing), CRITIQUE_CODE_EXIT.usage)
})

test('critique-code suggests the closest command for a typo', async () => {
  const stream = io(['reveiw'])
  assert.equal(await runCritiqueCodeCli(stream), CRITIQUE_CODE_EXIT.usage)
  assert.match(stream.captured().stderr, /Did you mean `critique-code review`\?/)
  const flag = io(['review', '--dpeth', 'quick'])
  assert.equal(await runCritiqueCodeCli(flag), CRITIQUE_CODE_EXIT.usage)
  assert.match(flag.captured().stderr, /Unknown option --dpeth/)
  assert.match(flag.captured().stderr, /critique-code review \[--depth/)
})

test('critique-code completion prints bash, zsh and fish scripts', async () => {
  for (const [shell, marker] of [['bash', /complete -F _critique_code critique-code/], ['zsh', /#compdef critique-code/], ['fish', /complete -c critique-code/]] as const) {
    const stream = io(['completion', shell])
    assert.equal(await runCritiqueCodeCli(stream), CRITIQUE_CODE_EXIT.ok)
    assert.match(stream.captured().stdout, marker)
    assert.match(stream.captured().stdout, /review/)
  }
  const missing = io(['completion'])
  assert.equal(await runCritiqueCodeCli(missing), CRITIQUE_CODE_EXIT.usage)
})

function reviewedOutcome(severities: Array<'critical' | 'high' | 'medium' | 'low'>) {
  const findings = severities.map((severity, index) => ({
    hypothesis_id: `hyp_${String(index).padStart(24, '0')}`,
    decision_id: `adj_${String(index).padStart(24, '0')}`,
    proof_state: 'PROVEN',
    severity,
    defect_class: 'correctness',
    claim: `Claim ${index} about the upload retry loop.`,
    mechanism: 'The retry counter resets on every attempt.',
    expected_bad_behavior: 'Uploads retry forever.',
    affected_code: [{ path: `lib/upload-${index}.ts`, start_line: 10 + index }],
    evidence_ids: ['ev_1'],
    threat_model_refs: [],
  }))
  return {
    kind: 'outcome' as const,
    outcome: {
      schema_version: 'critique.code-review-outcome.v1',
      status: 'reviewed',
      completed_at: '2026-08-14T12:00:00.000Z',
      route: {
        review_run_id: 'review_abc123', selected_depth: 'quick', recommended_depth: 'quick', risk_level: 'medium',
        lenses: ['correctness'], under_provisioned: false, reasons: ['changed_code'],
      },
      preflight: { status: 'ready', model_spend_allowed: true, checks: [], limitations: [], blocking_reasons: [] },
      report: {
        status: 'complete',
        conclusion: findings.length ? 'findings_promoted' : 'none_promoted',
        findings,
        limitations: [],
        panel: { accepted_hypothesis_ids: findings.map((item) => item.hypothesis_id) },
        proof_budget: { limit_units: 16, spent_units: 8, remaining_units: 8 },
      },
    } as never,
  }
}

test('critique-code review renders a human report in a terminal and gates with --fail-on', async () => {
  const tty = io(['review', '--fail-on', 'high'])
  const code = await runCritiqueCodeCli({
    ...tty,
    stdout: Object.assign(tty.stdout, { isTTY: true }),
    async review() { return reviewedOutcome(['medium', 'critical']) },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.findings)
  const text = tty.captured().stdout
  assert.match(text, /2 findings promoted/)
  assert.ok(text.indexOf('CRITICAL') < text.indexOf('MEDIUM'), 'findings are ordered by severity')
  assert.match(text, /lib\/upload-1\.ts:11/)
  assert.match(text, /critique-code repair review_abc123/)
  assert.match(text, /--fail-on high: 1 finding at or above high/)

  const passing = io(['review', '--fail-on', 'critical', '--format', 'json'])
  assert.equal(await runCritiqueCodeCli({ ...passing, async review() { return reviewedOutcome(['medium']) } }), CRITIQUE_CODE_EXIT.ok)
  assert.equal(JSON.parse(passing.captured().stdout).command, 'review')

  const markdown = io(['review', '--format', 'markdown'])
  assert.equal(await runCritiqueCodeCli({ ...markdown, async review() { return reviewedOutcome(['high']) } }), CRITIQUE_CODE_EXIT.ok)
  assert.match(markdown.captured().stdout, /^### CritiqueCode review: 1 finding promoted/)
  assert.match(markdown.captured().stdout, /\| high \| `lib\/upload-0\.ts:10` \|/)

  const none = io(['review'])
  assert.equal(await runCritiqueCodeCli({ ...none, stdout: Object.assign(none.stdout, { isTTY: true }), async review() { return reviewedOutcome([]) } }), CRITIQUE_CODE_EXIT.ok)
  assert.match(none.captured().stdout, /No findings promoted/)
  assert.match(none.captured().stdout, /none_promoted is not a correctness proof/)

  const badGate = io(['review', '--fail-on', 'severe'])
  assert.equal(await runCritiqueCodeCli(badGate), CRITIQUE_CODE_EXIT.usage)
})

test('a crash in an interactive TTY session is still reported on stderr', async () => {
  const stream = io(['chat'])
  const code = await runCritiqueCodeCli({
    ...stream,
    stdin: Object.assign(process.stdin, {}) as never,
    async chat() { throw new Error('boom from the session') },
  })
  assert.equal(code, CRITIQUE_CODE_EXIT.infrastructure_error)
  assert.match(stream.captured().stderr, /critique-code chat failed: boom from the session/)
})
