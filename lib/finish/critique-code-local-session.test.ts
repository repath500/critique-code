import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { CheckRequest } from '@critique/protocol'

import { buildWorkingTreeCapsule } from '../change-capsule/index.ts'
import { discoverLocalCritiqueCodeCapabilities, runLocalCritiqueCodeReview } from './critique-code-local-session.ts'
import { CritiqueCodePreflightController, type CritiqueCodePreflightRunner } from './critique-code-preflight.ts'
import { FileCritiqueCodeOutcomeStore } from './critique-code-report-store.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'
import type { PiKernelDriver, PiKernelEvent, PiKernelSession, PiKernelTurnResult } from './pi-session-harness.ts'
import type { WorkspaceLease, WorkspaceProvider } from './runtime-providers.ts'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function gitRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-cli-'))
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 'test@critique.sh')
  git(root, 'config', 'user.name', 'Critique Test')
  await writeFile(join(root, 'readme.md'), 'hello\n')
  git(root, 'add', 'readme.md')
  git(root, 'commit', '-qm', 'base')
  return root
}

const gitleaksScript = `#!/bin/sh
if [ "$1" = "version" ] || [ "$1" = "--version" ]; then echo "8.28.0"; exit 0; fi
report=/dev/stdout
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--report-path" ]; then shift; report="$1"; fi
  shift
done
if [ "$report" = "/dev/stdout" ] || [ "$report" = "-" ]; then printf '%s' '[]'; else printf '%s' '[]' > "$report"; fi
exit 0
`

async function gitleaksFixture(): Promise<{ root: string; executable: string }> {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-gitleaks-'))
  const executable = join(root, 'gitleaks')
  await writeFile(executable, gitleaksScript)
  await chmod(executable, 0o700)
  return { root, executable }
}

class FakeKernelSession implements PiKernelSession {
  readonly id: string
  constructor(id: string) { this.id = id }
  async prompt(): Promise<PiKernelTurnResult> {
    return {
      output: JSON.stringify({ hypotheses: [], clearances: [], limitations: [] }),
      usage: { input_tokens: 12, output_tokens: 4, reasoning_tokens: 0 },
      stop_reason: 'complete',
    }
  }
  subscribe(_listener: (event: PiKernelEvent) => void | Promise<void>): () => void { return () => {} }
  async abort(): Promise<void> {}
  async close(): Promise<void> {}
}

function fakeReviewKernel() {
  const driver: PiKernelDriver = {
    async createSession() { return new FakeKernelSession('kernel_1') },
    async health() { return { ok: true, detail: 'ready' } },
  }
  let allocations = 0
  const workspaces: WorkspaceProvider = {
    kind: 'isolated_clone',
    async allocate(): Promise<WorkspaceLease> {
      allocations += 1
      const id = `workspace_${allocations}`
      return {
        id, root: `/workspaces/${id}`, purpose: 'specialist', isolation: 'filesystem_clone',
        async captureDiff() { return { patch: '', changed_paths: [] } },
        async reset() {},
        async release() {},
      }
    },
    async health() { return { ok: true, detail: 'ready' } },
  }
  return { driver, workspaces }
}

test('local CritiqueCode session completes with zero spend for an unchanged tree', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const result = await runLocalCritiqueCodeReview({
    cwd: root, host_tools: 'none', now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(result.kind, 'outcome')
  if (result.kind !== 'outcome') return
  assert.equal(result.outcome.status, 'deterministic_complete')
  assert.equal(result.outcome.route.reasons[0], 'no_change')
  assert.equal(result.outcome.report, undefined)
})

test('local CritiqueCode session blocks a dirty tree when secret scanning is not installed', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'src.ts'), 'export const changed = true\n')
  const result = await runLocalCritiqueCodeReview({
    cwd: root, host_tools: 'none', now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(result.kind, 'outcome')
  if (result.kind !== 'outcome') return
  assert.equal(result.outcome.status, 'blocked')
  assert.match(result.outcome.preflight.blocking_reasons.join(' '), /secret/i)
  assert.equal(result.outcome.report, undefined)
})

test('local CritiqueCode review rejects a workspace that changed after the captured capsule', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'src.ts'), 'export const changed = true\n')
  const captured = await buildWorkingTreeCapsule({ repositoryRoot: root })
  await writeFile(join(root, 'src.ts'), 'export const changed = false\n')

  await assert.rejects(
    () => runLocalCritiqueCodeReview({
      cwd: root,
      host_tools: 'none',
      expected_capsule_digest: captured.digest,
      now: () => new Date('2026-08-14T12:00:00.000Z'),
    }),
    /expected capsule digest/i,
  )
})

test('local CritiqueCode session refuses Pi spend after a clean secret preflight', async (context) => {
  const root = await gitRepo()
  const home = await mkdtemp(join(tmpdir(), 'critique-code-session-home-'))
  const tool = await gitleaksFixture()
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
    await rm(tool.root, { recursive: true, force: true })
  })
  await writeFile(join(root, 'src.ts'), 'export const changed = true\n')
  const result = await runLocalCritiqueCodeReview({
    cwd: root,
    env: {
      PATH: '',
      CRITIQUE_CODE_HOME: home,
      CRITIQUE_CODE_GITLEAKS: tool.executable,
      CRITIQUE_CODE_PI_DRIVER: 'off',
    },
    now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(result.kind, 'kernel_required')
  if (result.kind !== 'kernel_required') return
  assert.equal(result.preflight.model_spend_allowed, true)
  assert.equal(result.preflight.checks.find((check) => check.capability === 'scan.secrets')?.disposition, 'clean')
  assert.match(result.limitation, /provider key is configured/)
})

test('local capability discovery returns a state-bound manifest', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const discovered = await discoverLocalCritiqueCodeCapabilities({
    cwd: root, host_tools: 'none', now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(discovered.repository_root, await realpath(root))
  assert.equal(discovered.manifest.schema_version, 'critique.capability-manifest.v1')
  assert.ok(discovered.manifest.projects.some((project) => project.root === '.'))
  assert.ok(discovered.manifest.unavailable_capabilities.some((item) => item.capability === 'scan.secrets'))
})

test('local CritiqueCode session keeps kernel_required when models are set without a driver', async (context) => {
  const root = await gitRepo()
  const tool = await gitleaksFixture()
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(tool.root, { recursive: true, force: true })
  })
  await writeFile(join(root, 'src.ts'), 'export const changed = true\n')
  const result = await runLocalCritiqueCodeReview({
    cwd: root,
    env: { PATH: '', CRITIQUE_CODE_GITLEAKS: tool.executable, CRITIQUE_CODE_PI_DRIVER: 'off' },
    specialist_models: [{ provider: 'openai', family: 'gpt', model_id: 'openai/gpt-review' }],
    now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(result.kind, 'kernel_required')
  if (result.kind !== 'kernel_required') return
  assert.match(result.limitation, /driver is not available/)
})

test('local CritiqueCode session emits a reviewed Outcome when a kernel driver is injected', async (context) => {
  const root = await gitRepo()
  const tool = await gitleaksFixture()
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(tool.root, { recursive: true, force: true })
  })
  await writeFile(join(root, 'src.ts'), 'export const changed = true\n')
  const kernel = fakeReviewKernel()
  const result = await runLocalCritiqueCodeReview({
    cwd: root,
    env: { PATH: '', CRITIQUE_CODE_GITLEAKS: tool.executable },
    driver: kernel.driver,
    workspaces: kernel.workspaces,
    agent_root: '/opt/critique/pi',
    specialist_models: [{ provider: 'openai', family: 'gpt', model_id: 'openai/gpt-review' }],
    depth: 'quick',
    now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(result.kind, 'outcome')
  if (result.kind !== 'outcome') return
  assert.equal(result.outcome.status, 'reviewed')
  assert.equal(result.outcome.report?.conclusion, 'none_promoted')
  assert.ok(result.outcome.report)
})

test('local CritiqueCode session starts security lanes from a structural Threat Model', async (context) => {
  const root = await gitRepo()
  const tool = await gitleaksFixture()
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(tool.root, { recursive: true, force: true })
  })
  await writeFile(join(root, 'src.ts'), 'export const changed = true\n')
  const kernel = fakeReviewKernel()
  const result = await runLocalCritiqueCodeReview({
    cwd: root,
    env: { PATH: '', CRITIQUE_CODE_GITLEAKS: tool.executable },
    driver: kernel.driver,
    workspaces: kernel.workspaces,
    agent_root: '/opt/critique/pi',
    specialist_models: [{ provider: 'openai', family: 'gpt', model_id: 'openai/gpt-review' }],
    depth: 'standard',
    review_focus: ['security'],
    now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(result.kind, 'outcome')
  if (result.kind !== 'outcome') return
  assert.equal(result.outcome.status, 'reviewed')
  const security = result.outcome.report?.panel.lanes.find((lane) => lane.assignment.lens === 'security')
  assert.ok(security)
  assert.equal(security?.status, 'completed')
  assert.notEqual(security?.error_message, 'Security specialist was not started because no state-matched Threat Model was registered.')
})

test('repeated local reviews on unchanged state coexist immutably without storage collision (Probe A4)', async (context) => {
  const root = await gitRepo()
  const storeRoot = join(root, 'reports')
  context.after(async () => { await rm(root, { recursive: true, force: true }) })

  const first = await runLocalCritiqueCodeReview({
    cwd: root,
    store_root: storeRoot,
    host_tools: 'none',
    now: () => new Date(1797422400000),
  })
  const second = await runLocalCritiqueCodeReview({
    cwd: root,
    store_root: storeRoot,
    host_tools: 'none',
    now: () => new Date(1797422401000),
  })

  assert.equal(first.kind, 'outcome')
  assert.equal(second.kind, 'outcome')
  if (first.kind !== 'outcome' || second.kind !== 'outcome') return
  assert.equal(first.outcome.status, 'deterministic_complete')
  assert.equal(second.outcome.status, 'deterministic_complete')
  assert.notEqual(first.outcome.route.review_run_id, second.outcome.route.review_run_id)
  // Both share the same 12-hex comparison prefix while keeping distinct run IDs.
  assert.equal(
    first.outcome.route.review_run_id.slice(0, 'review_'.length + 12),
    second.outcome.route.review_run_id.slice(0, 'review_'.length + 12),
  )
})

const fixedDigest = (character: string): `sha256:${string}` => `sha256:${character.repeat(64)}`

/** Check Runtime double: completed results bound to the routed state; `material` capabilities fail. */
function stateBoundChecks(stateDigest: string, material: ReadonlySet<CheckRequest['capability']> = new Set()) {
  const requested: CheckRequest['capability'][] = []
  const checks: CheckRequestController = {
    async execute(request: CheckRequest): Promise<CheckRequestOutcome> {
      requested.push(request.capability)
      const checkId = `chk_${request.request_id.slice(-18)}`
      const isMaterial = material.has(request.capability)
      return {
        result: {
          schema_version: 'critique.check-result.v1', check_id: checkId, status: 'completed', exit_code: isMaterial ? 1 : 0,
          duration_ms: 1, stdout_digest: fixedDigest('3'), stderr_digest: fixedDigest('4'), output_summary: '',
          state: {
            tree_digest: stateDigest, base_sha: '0'.repeat(40),
            relevant_file_digests: {}, env_digest: null, observed_at: '2026-08-14T12:00:00.000Z',
          },
          attestation: {
            isolation: 'sandbox', workspace_state_digest: stateDigest, tool_binary_digest: fixedDigest('5'), dependency_digests: {},
            network: 'enforced', writes: 'enforced', resources: {
              wall_timeout: 'enforced', cpu_time: 'enforced', memory: 'enforced', process_count: 'enforced',
              open_files: 'enforced', output_bytes: 'enforced', artifact_bytes: 'enforced',
            },
          }, artifacts: [],
        },
        proof_semantics: 'diagnostic_findings',
        observations: isMaterial ? [{
          schema_version: 'critique.tool-observation.v1', observation_id: `obs_${request.request_id.slice(-18)}`,
          check_id: checkId, kind: 'secret', severity: 'critical', message: 'secret finding',
          fingerprint: fixedDigest('1'), metadata: {},
        }] : [],
        assessment: { binding: 'valid', evidence_eligible: true, maximum_strength: 'E1_STATIC_OBSERVATION', limitations: [] },
      }
    },
  }
  return { checks, requested }
}

async function dirtyReviewFixture(context: { after: (fn: () => Promise<void>) => void }) {
  const root = await gitRepo()
  const tool = await gitleaksFixture()
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(tool.root, { recursive: true, force: true })
  })
  await writeFile(join(root, 'src.ts'), 'export const changed = true\n')
  return { root, env: { PATH: '', CRITIQUE_CODE_GITLEAKS: tool.executable } }
}

test('local CritiqueCode session starts specialists from the gate Preflight and saves the completed advisory Preflight', async (context) => {
  const { root, env } = await dirtyReviewFixture(context)
  const storeRoot = join(root, 'reports')
  const events: string[] = []
  let releaseAdvisory!: () => void
  const advisoryReleased = new Promise<void>((resolve) => { releaseAdvisory = resolve })
  // Deadlock guard: if the session waited for advisory checks before starting
  // specialists, this releases them and the order assertion below fails.
  const fallback = setTimeout(() => { events.push('advisory_timeout'); releaseAdvisory() }, 5_000)
  context.after(() => { clearTimeout(fallback) })
  const kernel = fakeReviewKernel()
  const driver: PiKernelDriver = {
    async createSession(...args) {
      events.push('specialist_session')
      releaseAdvisory()
      return kernel.driver.createSession(...args)
    },
    health: () => kernel.driver.health(),
  }
  const preflight: CritiqueCodePreflightRunner = {
    async run() { throw new Error('runSplit must be preferred over run') },
    async runSplit(input) {
      const split = await new CritiqueCodePreflightController({
        checks: stateBoundChecks(input.route.repository_state_digest).checks,
      }).runSplit(input)
      events.push(`gate_${split.gatePreflight.phase}`)
      return {
        gatePreflight: split.gatePreflight,
        advisoryComplete: advisoryReleased.then(async () => {
          const complete = await split.advisoryComplete
          events.push('advisory_complete')
          return complete
        }),
      }
    },
  }
  const result = await runLocalCritiqueCodeReview({
    cwd: root, env, driver, workspaces: kernel.workspaces, agent_root: '/opt/critique/pi', preflight,
    specialist_models: [{ provider: 'openai', family: 'gpt', model_id: 'openai/gpt-review' }],
    depth: 'quick', store_root: storeRoot, now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(result.kind, 'outcome')
  if (result.kind !== 'outcome') return
  assert.equal(result.outcome.status, 'reviewed')
  assert.deepEqual(events.slice(0, 2), ['gate_gate_only', 'specialist_session'])
  assert.ok(events.includes('advisory_complete'))
  assert.ok(!events.includes('advisory_timeout'), 'specialists started before advisory checks finished')
  assert.equal(result.outcome.preflight.phase, 'complete')
  assert.ok(result.outcome.preflight.checks.every((check) => !/still running/.test(check.limitations.join(' '))))
  const saved = await new FileCritiqueCodeOutcomeStore(storeRoot).load(result.outcome.route.review_run_id)
  assert.equal(saved?.preflight.phase, 'complete')
  assert.deepEqual(saved?.preflight, result.outcome.preflight)
})

test('local CritiqueCode session falls back to run() for a Preflight runner without runSplit', async (context) => {
  const { root, env } = await dirtyReviewFixture(context)
  const kernel = fakeReviewKernel()
  let runs = 0
  const preflight: CritiqueCodePreflightRunner = {
    async run(input) {
      runs += 1
      return new CritiqueCodePreflightController({ checks: stateBoundChecks(input.route.repository_state_digest).checks }).run(input)
    },
  }
  const result = await runLocalCritiqueCodeReview({
    cwd: root, env, driver: kernel.driver, workspaces: kernel.workspaces, agent_root: '/opt/critique/pi', preflight,
    specialist_models: [{ provider: 'openai', family: 'gpt', model_id: 'openai/gpt-review' }],
    depth: 'quick', now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(runs, 1)
  assert.equal(result.kind, 'outcome')
  if (result.kind !== 'outcome') return
  assert.equal(result.outcome.status, 'reviewed')
  assert.equal(result.outcome.preflight.phase, undefined)
})

test('local CritiqueCode session gate failure blocks model spend and never runs advisory checks', async (context) => {
  const { root, env } = await dirtyReviewFixture(context)
  const kernel = fakeReviewKernel()
  let sessions = 0
  const driver: PiKernelDriver = {
    async createSession(...args) { sessions += 1; return kernel.driver.createSession(...args) },
    health: () => kernel.driver.health(),
  }
  let requested: CheckRequest['capability'][] = []
  const preflight: CritiqueCodePreflightRunner = {
    async run() { throw new Error('runSplit must be preferred over run') },
    async runSplit(input) {
      const fake = stateBoundChecks(input.route.repository_state_digest, new Set(['scan.secrets']))
      requested = fake.requested
      return new CritiqueCodePreflightController({ checks: fake.checks }).runSplit(input)
    },
  }
  const result = await runLocalCritiqueCodeReview({
    cwd: root, env, driver, workspaces: kernel.workspaces, agent_root: '/opt/critique/pi', preflight,
    specialist_models: [{ provider: 'openai', family: 'gpt', model_id: 'openai/gpt-review' }],
    depth: 'quick', now: () => new Date('2026-08-14T12:00:00.000Z'),
  })
  assert.equal(result.kind, 'outcome')
  if (result.kind !== 'outcome') return
  assert.equal(result.outcome.status, 'blocked')
  assert.equal(result.outcome.preflight.model_spend_allowed, false)
  assert.equal(result.outcome.preflight.phase, 'complete')
  assert.equal(result.outcome.report, undefined)
  assert.equal(sessions, 0)
  assert.deepEqual(requested, ['scan.secrets'])
})

test('local CritiqueCode session settles a rejected advisory Preflight when the harness throws', async (context) => {
  const { root, env } = await dirtyReviewFixture(context)
  let advisorySettled = false
  let closed = false
  const preflight: CritiqueCodePreflightRunner = {
    async run() { throw new Error('runSplit must be preferred over run') },
    async runSplit(input) {
      const split = await new CritiqueCodePreflightController({
        checks: stateBoundChecks(input.route.repository_state_digest).checks,
      }).runSplit(input)
      return {
        gatePreflight: split.gatePreflight,
        advisoryComplete: new Promise((_resolve, reject) => {
          setTimeout(() => { advisorySettled = true; reject(new Error('advisory exploded')) }, 20)
        }),
      }
    },
  }
  await assert.rejects(() => runLocalCritiqueCodeReview({
    cwd: root, env, preflight,
    kernel: {
      harness: { async review() { throw new Error('harness exploded') } },
      specialist_models: [{ provider: 'openai', family: 'gpt', model_id: 'openai/gpt-review' }],
      adjudicator_models: [{ provider: 'openai', family: 'gpt', model_id: 'openai/gpt-review' }],
      async close() { closed = true },
    },
    depth: 'quick', now: () => new Date('2026-08-14T12:00:00.000Z'),
  }), /harness exploded/)
  assert.equal(advisorySettled, true, 'the review does not return while advisory checks are still running')
  assert.equal(closed, true)
})
