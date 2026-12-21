import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  capabilityManifestSchema,
  checkExecutionResultSchema,
  resolvedCheckSchema,
  toolObservationSchema,
  type CheckRequest,
} from '@critique/protocol'

import { buildWorkingTreeCapsule } from '../change-capsule/index.ts'
import { runHeadlessAuthor, type HeadlessAuthorTask } from './critique-code-headless-author.ts'
import type { PiKernelDriver, PiKernelSession, PiKernelTurnResult } from './pi-session-harness.ts'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function gitRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'critique-headless-author-'))
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 'test@critique.sh')
  git(root, 'config', 'user.name', 'Critique Test')
  await writeFile(join(root, 'README.md'), 'headless fixture\n')
  git(root, 'add', 'README.md')
  git(root, 'commit', '-qm', 'base')
  return realpath(root)
}

const digest = (character: string) => `sha256:${character.repeat(64)}` as const

function manifest() {
  return capabilityManifestSchema.parse({
    schema_version: 'critique.capability-manifest.v1',
    repository_state: {
      tree_digest: digest('a'),
      base_sha: 'base',
      candidate_sha: 'candidate',
      relevant_file_digests: {},
      env_digest: digest('b'),
      observed_at: '2026-09-05T10:00:00.000Z',
    },
    manifest_digest: digest('c'),
    projects: [{ project_id: 'root', root: '.', configured_capabilities: ['test.focused'] }],
    available_capabilities: ['test.focused'],
    discovered_at: '2026-09-05T10:00:00.000Z',
  })
}

function headlessDriver(): PiKernelDriver {
  return {
    async createSession(request): Promise<PiKernelSession> {
      let wrote = false
      let planned = false
      return {
        id: request.session_id,
        async prompt(): Promise<PiKernelTurnResult> {
          if (!planned) {
            const plan = request.tools.find((tool) => tool.name === 'critique_plan')
            assert.ok(plan, 'headless author must receive the controller plan tool')
            const current = await buildWorkingTreeCapsule({ repositoryRoot: request.workspace_root })
            const requirementId = request.system_prompt.match(/req_[a-f0-9]{24}/)?.[0]
            assert.ok(requirementId)
            await plan.execute({
              workspace_digest: current.digest,
              requirement_steps: [{
                requirement_ids: [requirementId],
                expected_paths: ['src/health.ts'],
                expected_symbols: ['health'],
                expected_tests: ['health.test.ts'],
                validation_capabilities: ['test.focused'],
              }],
              allowed_surfaces: ['src/**', 'tests/**'],
              sensitive_surfaces: [],
              justification: 'Implement the requested health export in the source surface.',
            })
            planned = true
          }
          if (!wrote) {
            const write = request.tools.find((tool) => tool.name === 'critique_write_file')
            assert.ok(write, 'headless author must receive the controller write tool')
            await write.execute({
              path: 'src/health.ts',
              operation: 'create',
              expected_absent: true,
              content: 'export const health = true\n',
            })
            wrote = true
          }
          return {
            output: 'Implemented the health export.',
            usage: { input_tokens: 3, output_tokens: 2, reasoning_tokens: 0 },
            stop_reason: 'complete',
          }
        },
        subscribe() { return () => {} },
        async abort() {},
        async close() {},
      }
    },
    async health() { return { ok: true, detail: 'headless fixture driver' } },
  }
}

function controllerChecks(root: string, received: CheckRequest[]) {
  return {
    async execute(request: CheckRequest) {
      received.push(request)
      const current = await buildWorkingTreeCapsule({ repositoryRoot: root })
      const result = checkExecutionResultSchema.parse({
        schema_version: 'critique.check-result.v1',
        check_id: `chk_headless_${received.length}`,
        status: 'completed',
        exit_code: 0,
        duration_ms: 2,
        stdout_digest: digest('1'),
        stderr_digest: digest('2'),
        output_summary: 'Health export exists.',
        state: {
          tree_digest: current.digest,
          base_sha: current.base_sha,
          candidate_sha: current.candidate_sha,
          relevant_file_digests: {},
          env_digest: digest('b'),
          observed_at: '2026-09-05T10:00:00.000Z',
        },
        attestation: {
          isolation: 'cgroup_v2',
          workspace_state_digest: current.digest,
          tool_binary_digest: digest('3'),
          network: 'enforced',
          writes: 'enforced',
          resources: {
            wall_timeout: 'enforced',
            cpu_time: 'enforced',
            memory: 'enforced',
            process_count: 'enforced',
            open_files: 'enforced',
            output_bytes: 'enforced',
            artifact_bytes: 'enforced',
          },
        },
      })
      const observation = toolObservationSchema.parse({
        schema_version: 'critique.tool-observation.v1',
        observation_id: `obs_headless_${received.length}`,
        check_id: result.check_id,
        kind: 'test_result',
        severity: 'info',
        message: 'Health export exists in src/health.ts.',
        path: 'src/health.ts',
        fingerprint: digest('4'),
      })
      const resolved_check = resolvedCheckSchema.parse({
        schema_version: 'critique.resolved-check.v1',
        check_id: result.check_id,
        request,
        executable: '/critique/tools/pnpm',
        args: ['test', '--', 'health'],
        cwd: '.',
        state: result.state,
        tool: { tool_id: 'pnpm', version: '10.10.0', binary_digest: digest('3'), source: 'repository_pinned', license_class: 'permissive' },
        resources: {
          wall_timeout_ms: 90_000, cpu_time_ms: 60_000, memory_mb: 2_048,
          process_limit: 64, open_file_limit: 1_024, output_bytes: 2_000_000, artifact_bytes: 100_000_000,
        },
        network: { mode: 'disabled' },
        writes: { mode: 'temporary_only' },
        parser: 'junit.v1',
        evidence_policy: 'behavioral-reproduction.v1',
        proof_semantics: 'repository_test',
        relevant_paths: ['src/health.ts'],
        selection_source: 'repository_script',
      })
      return {
        result,
        resolved_check,
        assessment: {
          binding: 'valid' as const,
          evidence_eligible: true,
          maximum_strength: 'E3_BEHAVIORAL_REPRODUCTION' as const,
          limitations: [],
        },
        observations: [observation],
        proof_semantics: 'repository_test' as const,
      }
    },
  }
}

function task(root: string, storeRoot: string): HeadlessAuthorTask {
  return {
    repository_root: root,
    intent: 'Add a health export.',
    acceptance_criteria: ['Health export exists.'],
    expected_effect: 'mutation_required',
    budgets: { max_turns: 1, timeout_ms: 30_000 },
    store_root: storeRoot,
  }
}

test('headless mode drives the current author controller and emits an auditable artifact', async (context) => {
  const root = await gitRepo()
  const storeRoot = await mkdtemp(join(tmpdir(), 'critique-headless-store-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(storeRoot, { recursive: true, force: true })
  })
  const checks: CheckRequest[] = []
  const result = await runHeadlessAuthor({
    task: task(root, storeRoot),
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: headlessDriver(),
    checks: controllerChecks(root, checks),
    manifest: manifest(),
    async review(input) {
      assert.equal(input.intent, 'Add a health export.')
      assert.equal(input.expected_capsule_digest !== undefined, true)
      return {
        kind: 'outcome',
        outcome: {
          schema_version: 'critique.code-review-outcome.v1',
          status: 'reviewed',
          completed_at: '2026-09-05T10:00:00.000Z',
          route: { review_run_id: 'review_headless_fixture', reasons: ['author_gate'] },
          preflight: { status: 'ready', model_spend_allowed: true },
          report: { status: 'complete', findings: [], conclusion: 'none_promoted' },
        } as never,
      }
    },
  })
  assert.equal(result.termination, 'complete', JSON.stringify(result.limitations))
  assert.equal(result.completion_basis, 'verified')
  assert.equal(result.result.kind, 'session_ended')
  assert.equal(result.generation_accounting.complete, false, 'fallback/local usage is not provider reconciliation')
  assert.ok(result.limitations.some((item) => /authoritative provider identity|generation records/i.test(item)))
  assert.ok(result.compiled_requirements.some((item) => item.description === 'Health export exists.'))
  assert.ok(result.requirement_validations.some((item) => item.qualification === 'qualifying'))
  assert.ok(result.phase_history.some((item) => item.to === 'FINAL_VERIFY'))
  assert.ok(result.patch.changed_paths.includes('src/health.ts'))
  assert.equal(checks.length, 1)
  assert.equal(await readFile(join(root, 'src/health.ts'), 'utf8'), 'export const health = true\n')
  const evidenceSessions = await readdir(join(storeRoot, 'evidence'))
  assert.equal(evidenceSessions.length, 1)
  const registry = JSON.parse(await readFile(join(storeRoot, 'evidence', evidenceSessions[0]!, 'registry.json'), 'utf8')) as {
    evidence?: unknown[]; claims?: Array<{ status?: string }>
  }
  assert.equal(registry.evidence?.length, 1)
  assert.equal(registry.claims?.[0]?.status, 'confirmed')
})

test('headless completion rejects a task when one of two required outcomes is omitted', async (context) => {
  const root = await gitRepo()
  const storeRoot = await mkdtemp(join(tmpdir(), 'critique-headless-omitted-store-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(storeRoot, { recursive: true, force: true })
  })
  const received: CheckRequest[] = []
  const passing = controllerChecks(root, received)
  const result = await runHeadlessAuthor({
    task: {
      ...task(root, storeRoot),
      acceptance_criteria: ['Health export exists.', 'Status export exists.'],
    },
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: headlessDriver(),
    manifest: manifest(),
    checks: {
      async execute(request) {
        const outcome = await passing.execute(request)
        if (!request.purpose.includes('Status export exists.')) return outcome
        return {
          ...outcome,
          assessment: { ...outcome.assessment, evidence_eligible: false, limitations: ['Status export is absent.'] },
        }
      },
    },
    async review() {
      return {
        kind: 'outcome',
        outcome: {
          schema_version: 'critique.code-review-outcome.v1',
          status: 'reviewed',
          completed_at: '2026-09-05T10:00:00.000Z',
          route: { review_run_id: 'review_headless_omitted', reasons: ['author_gate'] },
          preflight: { status: 'ready', model_spend_allowed: true },
          report: { status: 'complete', findings: [], conclusion: 'none_promoted' },
        } as never,
      }
    },
  })
  assert.notEqual(result.termination, 'complete')
  assert.equal(result.completion_basis, 'unverified')
  assert.equal(result.compiled_requirements.length, 2)
  assert.ok(result.compiled_requirements.some((requirement) => requirement.description === 'Status export exists.'))
  assert.equal(result.result.kind === 'session_ended' ? result.result.last_done : undefined, undefined)
})

test('headless mode records timeout/incomplete termination instead of claiming completion', async (context) => {
  const root = await gitRepo()
  const storeRoot = await mkdtemp(join(tmpdir(), 'critique-headless-timeout-store-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(storeRoot, { recursive: true, force: true })
  })
  const result = await runHeadlessAuthor({
    task: {
      ...task(root, storeRoot),
      budgets: { max_turns: 1, timeout_ms: 1_000 },
    },
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      ...headlessDriver(),
      async createSession(request) {
        const session = await headlessDriver().createSession(request)
        return {
          ...session,
          async prompt() {
            await new Promise((resolve) => setTimeout(resolve, 1_100))
            return session.prompt()
          },
        }
      },
    },
    checks: controllerChecks(root, []),
    manifest: manifest(),
  })
  assert.notEqual(result.termination, 'complete')
  assert.match(result.result.kind === 'session_ended' ? result.result.limitation ?? '' : '', /timeout|incomplete|timed out/i)
})

test('headless mode never invents an initial digest from a mutated post-failure workspace', async (context) => {
  const root = await gitRepo()
  const storeRoot = await mkdtemp(join(tmpdir(), 'critique-headless-failure-store-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(storeRoot, { recursive: true, force: true })
  })
  const before = await buildWorkingTreeCapsule({ repositoryRoot: root })
  const result = await runHeadlessAuthor({
    task: task(root, storeRoot),
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() {
        await writeFile(join(root, 'driver-created.txt'), 'mutation before session creation failed\n')
        throw new Error('driver initialization failed')
      },
      async health() { return { ok: true, detail: 'failure fixture driver' } },
    },
    checks: controllerChecks(root, []),
    manifest: manifest(),
  })
  assert.equal(result.initial_workspace_digest, before.digest)
  assert.notEqual(result.final_workspace_digest, result.initial_workspace_digest)
  assert.match(result.limitations.join(' '), /driver initialization failed/i)
})

test('conditional headless scheduler finishes a passing first candidate in 1 outer prompt even at default max_turns', async (context) => {
  const root = await gitRepo()
  const storeRoot = await mkdtemp(join(tmpdir(), 'critique-headless-single-turn-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(storeRoot, { recursive: true, force: true })
  })
  let prompts = 0
  const checks: CheckRequest[] = []
  const inner = headlessDriver()
  const result = await runHeadlessAuthor({
    task: {
      ...task(root, storeRoot),
      budgets: { timeout_ms: 30_000 },
    },
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      ...inner,
      async createSession(request) {
        const session = await inner.createSession(request)
        return {
          ...session,
          async prompt(input) {
            prompts += 1
            return session.prompt(input)
          },
        }
      },
    },
    checks: controllerChecks(root, checks),
    manifest: manifest(),
    async review() {
      return {
        kind: 'outcome',
        outcome: {
          schema_version: 'critique.code-review-outcome.v1',
          status: 'reviewed',
          completed_at: '2026-09-05T10:00:00.000Z',
          route: { review_run_id: 'review_headless_single_turn', reasons: ['author_gate'] },
          preflight: { status: 'ready', model_spend_allowed: true },
          report: { status: 'complete', findings: [], conclusion: 'none_promoted' },
        } as never,
      }
    },
  })
  assert.equal(result.termination, 'complete', JSON.stringify(result.limitations))
  assert.equal(result.completion_basis, 'verified')
  assert.equal(prompts, 1, 'passing first candidate must not receive 7 wasted continuation prompts')
  assert.equal(result.generation_accounting.outer_prompts, 1)
  assert.equal(checks.length, 1, 'validation passed for live digest must not re-run on /done')
})

test('conditional headless scheduler sends a compact retry packet when a second requirement is missing and completes on turn 2', async (context) => {
  const root = await gitRepo()
  const storeRoot = await mkdtemp(join(tmpdir(), 'critique-headless-two-turn-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(storeRoot, { recursive: true, force: true })
  })
  const prompts: string[] = []
  const received: CheckRequest[] = []
  const passing = controllerChecks(root, received)
  let step = 0
  const result = await runHeadlessAuthor({
    task: {
      ...task(root, storeRoot),
      acceptance_criteria: ['Health export exists.', 'Status export exists.'],
      budgets: { max_turns: 4, timeout_ms: 30_000 },
    },
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async health() { return { ok: true, detail: 'two-turn fixture' } },
      async createSession(request) {
        return {
          id: request.session_id,
          async prompt(input) {
            step += 1
            prompts.push(input.prompt)
            const write = request.tools.find((tool) => tool.name === 'critique_write_file')!
            if (step === 1) {
              const plan = request.tools.find((tool) => tool.name === 'critique_plan')!
              const current = await buildWorkingTreeCapsule({ repositoryRoot: request.workspace_root })
              const reqIds = [...request.system_prompt.matchAll(/req_[a-f0-9]{24}/g)].map((m) => m[0])
              await plan.execute({
                workspace_digest: current.digest,
                requirement_steps: reqIds.map((reqId) => ({
                  requirement_ids: [reqId],
                  expected_paths: ['src/health.ts', 'src/status.ts'],
                  expected_symbols: ['health', 'status'],
                  expected_tests: ['health.test.ts'],
                  validation_capabilities: ['test.focused'],
                })),
                allowed_surfaces: ['src/**', 'tests/**'],
                sensitive_surfaces: [],
                justification: 'Implement both requested exports.',
              })
              await write.execute({ path: 'src/health.ts', operation: 'create', expected_absent: true, content: 'export const health = true\n' })
            } else {
              await write.execute({ path: 'src/status.ts', operation: 'create', expected_absent: true, content: 'export const status = "ok"\n' })
            }
            return { output: `Step ${step} done.`, usage: { input_tokens: 4, output_tokens: 2, reasoning_tokens: 0 }, stop_reason: 'complete' }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
    },
    manifest: manifest(),
    checks: {
      async execute(request) {
        const outcome = await passing.execute(request)
        if (request.purpose.includes('Status export exists.') && prompts.length < 2) {
          return {
            ...outcome,
            assessment: { ...outcome.assessment, evidence_eligible: false, limitations: ['Status export is absent.'] },
          }
        }
        return outcome
      },
    },
    async review() {
      return {
        kind: 'outcome',
        outcome: {
          schema_version: 'critique.code-review-outcome.v1',
          status: 'reviewed',
          completed_at: '2026-09-05T10:00:00.000Z',
          route: { review_run_id: 'review_headless_two_turn', reasons: ['author_gate'] },
          preflight: { status: 'ready', model_spend_allowed: true },
          report: { status: 'complete', findings: [], conclusion: 'none_promoted' },
        } as never,
      }
    },
  })
  assert.equal(prompts.length, 2)
  assert.match(prompts[1]!, /Status export exists\./)
  assert.equal(result.termination, 'complete', JSON.stringify(result.limitations))
  assert.equal(result.completion_basis, 'verified')
})

test('cancelled headless run makes zero model calls', async (context) => {
  const root = await gitRepo()
  const storeRoot = await mkdtemp(join(tmpdir(), 'critique-headless-cancel-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(storeRoot, { recursive: true, force: true })
  })
  let prompts = 0
  const controller = new AbortController()
  controller.abort()
  const result = await runHeadlessAuthor({
    task: task(root, storeRoot),
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    signal: controller.signal,
    driver: {
      async health() { return { ok: true, detail: 'cancel fixture' } },
      async createSession() {
        prompts += 1
        throw new Error('Cancelled run must not open a session')
      },
    },
    checks: controllerChecks(root, []),
    manifest: manifest(),
  })
  assert.equal(prompts, 0)
  assert.notEqual(result.termination, 'complete')
})

test('headless read-only intent is data, never a slash command or a write-capable session', async context => {
  const root = await gitRepo()
  const store = await mkdtemp(join(tmpdir(), 'cc-readonly-'))
  context.after(() => Promise.all([root, store].map(dir => rm(dir, { recursive: true, force: true }))).then(() => {}))
  let tools: string[] = []
  const result = await runHeadlessAuthor({
    task: { ...task(root, store), expected_effect: 'read_only', intent: '/repair explain scoped changes' },
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/model' },
    driver: {
      ...headlessDriver(),
      async createSession(request) {
        tools = request.tools.map(tool => tool.name)
        return {
          id: request.session_id,
          async prompt() { return { output: 'Here is the explanation.', usage: { input_tokens: 3, output_tokens: 4, reasoning_tokens: 0 }, stop_reason: 'complete' as const } },
          async abort() {}, async close() {}, subscribe() { return () => {} },
        }
      },
    },
    checks: controllerChecks(root, []),
    manifest: manifest(),
  })
  assert.deepEqual(tools.sort(), ['critique_read_source', 'critique_search'])
  assert.equal(result.termination, 'complete')
  assert.equal(result.completion_basis, 'not_applicable')
  assert.equal(result.result.kind === 'session_ended' && result.result.answer, 'Here is the explanation.')
  assert.equal(result.generation_accounting.outer_prompts, 1)
  assert.equal(result.reviews.length, 0)
})

test('setup and spend blockers terminate before dispatch without waiting for a model callback', { timeout: 10000 }, async context => {
  const root = await gitRepo()
  const store = await mkdtemp(join(tmpdir(), 'cc-blocked-'))
  context.after(() => Promise.all([root, store].map(dir => rm(dir, { recursive: true, force: true }))).then(() => {}))
  let opened = 0
  for (const budgets of [{ max_cost_usd: 0 }, { strict_cost_cap: true, max_cost_usd: 5 }, {}]) {
    const result = await runHeadlessAuthor({
      task: { ...task(root, store), budgets },
      env: { CRITIQUE_CODE_MODELS: 'test:family:test/model' },
      driver: { ...headlessDriver(), async createSession() { opened++; throw new Error('unexpected dispatch') } },
      checks: controllerChecks(root, []),
      manifest: { ...manifest(), available_capabilities: [], projects: [] },
    })
    assert.match(result.limitations.join(' '), /budget|setup/i)
    assert.notEqual(result.termination, 'complete')
  }
  assert.equal(opened, 0)
})
