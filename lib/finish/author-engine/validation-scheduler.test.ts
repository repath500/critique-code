import assert from 'node:assert/strict'
import test from 'node:test'

import type { CapabilityManifest, CheckRequest } from '@critique/protocol'
import { toolObservationSchema } from '@critique/protocol'

import { compileAuthorTask } from './task-compiler.ts'
import { executeAuthorValidationSchedule, scheduleAuthorValidation } from './validation-scheduler.ts'
import type { CheckRequestOutcome } from '../pi-check-tool.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}` as const

function manifest(capabilities: string[]): CapabilityManifest {
  return { available_capabilities: capabilities } as CapabilityManifest
}

function controller() {
  let calls = 0
  return {
    get calls() { return calls },
    async execute(request: CheckRequest) {
      calls += 1
      const observation = toolObservationSchema.parse({
        schema_version: 'critique.tool-observation.v1',
        observation_id: `obs_schedule_${calls}`,
        check_id: 'chk_schedule',
        kind: 'test_result', severity: 'info',
        message: 'quota enforcement focused test passed', path: 'src/quota.ts',
        fingerprint: digest('f'), metadata: { test_id: 'quota.test.ts' },
      })
      return {
        result: {
          check_id: 'chk_schedule', status: 'completed', exit_code: 0,
          attestation: { workspace_state_digest: digest('a') },
        },
        assessment: { binding: 'valid', evidence_eligible: true, maximum_strength: 'E3_BEHAVIORAL_REPRODUCTION', limitations: [] },
        proof_semantics: 'repository_test', observations: [observation], request,
      } as unknown as CheckRequestOutcome
    },
  }
}

test('scheduler creates focused controller requests and binds semantic observations', async () => {
  const requirement = compileAuthorTask({ intent: 'Add quota enforcement.', acceptance_criteria: [] }).requirements[0]!
  const schedule = scheduleAuthorValidation({
    requirements: [requirement], manifest: manifest(['test.focused']), changed_paths: ['src/quota.ts'],
  })
  assert.equal(schedule.steps.length, 1)
  assert.equal(schedule.steps[0]?.tier, 'focused_requirement')
  assert.equal(schedule.steps[0]?.operation, 'reproduce')
  assert.equal(schedule.steps[0]?.expected_observation, 'Demonstrate required outcome: Add quota enforcement.')
  const checks = controller()
  const execution = await executeAuthorValidationSchedule({
    schedule, requirements: [requirement], workspace_digest: digest('a'), controller: checks,
  })
  assert.equal(checks.calls, 1)
  assert.equal(execution.required_failures.length, 0)
  assert.equal(execution.validations[0]?.qualification, 'qualifying')
  assert.equal(execution.validations[0]?.binding_basis, 'controller_semantic_match')
  assert.equal(execution.entries[0]?.request.expected_observation, 'Demonstrate required outcome: Add quota enforcement.')
})

test('risk policy adds a required project tier and inconclusive differential evidence blocks it', async () => {
  const requirement = compileAuthorTask({ intent: 'Preserve quota compatibility.', acceptance_criteria: [] }).requirements[0]!
  const schedule = scheduleAuthorValidation({
    requirements: [requirement], manifest: manifest(['test.focused', 'test.project']), changed_paths: ['src/quota.ts'], high_risk: true,
  })
  assert.ok(schedule.steps.some((step) => step.tier === 'project_regression' && step.required))
  const execution = await executeAuthorValidationSchedule({
    schedule, requirements: [requirement], workspace_digest: digest('a'), controller: controller(),
    differential: async (_request, step) => step.tier === 'project_regression'
      ? { status: 'inconclusive', limitations: ['baseline environment changed'] }
      : { status: 'compared' },
  })
  assert.ok(execution.required_failures.some((stepId) => stepId.includes('project_regression')))
  assert.ok(execution.limitations.some((item) => /baseline environment/i.test(item)))
})

test('required proof obligations fail closed when the repository exposes no usable capability', async () => {
  const requirement = compileAuthorTask({ intent: 'Preserve quota compatibility.', acceptance_criteria: [] }).requirements[0]!
  const schedule = scheduleAuthorValidation({
    requirements: [requirement], manifest: manifest([]), changed_paths: ['src/quota.ts'], high_risk: true,
  })
  assert.ok(schedule.unavailable_obligations.some((item) => item.tier === 'focused_requirement' && item.required))
  assert.ok(schedule.unavailable_obligations.some((item) => item.tier === 'project_regression' && item.required))
  assert.ok(schedule.unavailable_obligations.some((item) => item.tier === 'deep_falsification' && item.required))
  const checks = controller()
  const execution = await executeAuthorValidationSchedule({
    schedule, requirements: [requirement], workspace_digest: digest('a'), controller: checks,
  })
  assert.equal(checks.calls, 0)
  assert.equal(execution.required_failures.length >= 2, true)
  assert.ok(execution.limitations.some((item) => /unavailable/i.test(item)))
})

test('validation steps run concurrently with baseline overlap and merge in schedule order', async () => {
  const requirement = compileAuthorTask({ intent: 'Preserve quota compatibility.', acceptance_criteria: [] }).requirements[0]!
  const schedule = scheduleAuthorValidation({
    requirements: [requirement], manifest: manifest(['search.structural', 'test.focused', 'test.project', 'coverage.changed']),
    changed_paths: ['src/quota.ts'], high_risk: true,
  })
  assert.ok(schedule.steps.length >= 4)
  const inner = controller()
  let active = 0
  let peak = 0
  const track = async <T>(work: () => Promise<T>): Promise<T> => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 20))
    try { return await work() } finally { active -= 1 }
  }
  const started = Date.now()
  const execution = await executeAuthorValidationSchedule({
    schedule, requirements: [requirement], workspace_digest: digest('a'), concurrency: 8,
    controller: { execute: (request: CheckRequest) => track(() => inner.execute(request)) },
    differential: () => track(async () => ({ status: 'compared' as const })),
  })
  const elapsed = Date.now() - started
  assert.deepEqual(execution.entries.map((entry) => entry.step.step_id), schedule.steps.map((step) => step.step_id))
  assert.ok(peak >= schedule.steps.length, `candidate and baseline work overlapped (peak ${peak})`)
  assert.ok(elapsed < schedule.steps.length * 2 * 20, `parallel validation took ${elapsed}ms`)
  assert.ok(execution.entries.filter((entry) => entry.step.tier !== 'focused_requirement' && entry.step.tier !== 'mutation_integrity')
    .every((entry) => entry.differential?.status === 'compared'))
})

test('sequential validation (concurrency 1) never starts a baseline before the candidate check', async () => {
  const requirement = compileAuthorTask({ intent: 'Preserve quota compatibility.', acceptance_criteria: [] }).requirements[0]!
  const schedule = scheduleAuthorValidation({
    requirements: [requirement], manifest: manifest(['test.focused', 'test.project']), changed_paths: ['src/quota.ts'], high_risk: true,
  })
  const events: string[] = []
  const inner = controller()
  await executeAuthorValidationSchedule({
    schedule, requirements: [requirement], workspace_digest: digest('a'), concurrency: 1,
    controller: { async execute(request: CheckRequest) { events.push(`candidate:${request.capability}`); return inner.execute(request) } },
    differential: async (request) => { events.push(`baseline:${request.capability}`); return { status: 'compared' } },
  })
  assert.ok(events.some((event) => event.startsWith('baseline:')))
  for (let index = 0; index < events.length; index += 1) {
    if (events[index]!.startsWith('baseline:')) assert.equal(events[index - 1], events[index]!.replace('baseline:', 'candidate:'))
  }
})

test('scheduler ranks focused tests per requirement instead of slicing the first 20 global tests', () => {
  const compiled = compileAuthorTask({
    intent: 'Add `csvExport` formatter and fix `retryPolicy` zero limit.',
    acceptance_criteria: ['Add `csvExport` formatter.', 'Fix `retryPolicy` zero limit.'],
  })
  const fillerTests = Array.from({ length: 30 }, (_, index) => ({
    path: `tests/unrelated-${String(index).padStart(2, '0')}.test.ts`,
    score: 50 - index,
    reasons: ['dependency-edge'],
  }))
  const repository = {
    schema_version: 'critique.author-repository-context.v1' as const,
    workspace_digest: digest('a'),
    files_indexed: 40,
    symbols: [
      { name: 'csvExport', qualified_name: 'src/csv.ts#csvExport', path: 'src/csv.ts', start_line: 1, end_line: 10, kind: 'function' as const, exported: true },
      { name: 'retryPolicy', qualified_name: 'src/retry.ts#retryPolicy', path: 'src/retry.ts', start_line: 1, end_line: 10, kind: 'function' as const, exported: true },
    ],
    references: [],
    likely_entrypoints: [],
    public_api: [],
    relevant_tests: [
      ...fillerTests,
      { path: 'tests/csv-export.test.ts', score: 1, reasons: ['test-to-symbol:csvExport'] },
      { path: 'tests/retry-policy.test.ts', score: 1, reasons: ['test-to-symbol:retryPolicy'] },
    ],
    dependency_neighborhoods: [],
    unresolved_specifiers: [],
    unsupported_languages: [],
    limitations: [],
    map: {
      schema_version: 'critique.author-repository-map.v1' as const,
      files_indexed: 40,
      languages: ['TypeScript'],
      package_managers: ['pnpm'],
      projects: [],
      validation_capabilities: ['test.focused' as const],
      paths: [],
      source_paths: [],
      test_paths: [],
      configuration_paths: [],
    },
  }
  const schedule = scheduleAuthorValidation({
    requirements: compiled.requirements,
    manifest: manifest(['test.focused', 'test.project']),
    repository,
    changed_paths: ['src/csv.ts', 'src/retry.ts'],
  })
  const focused = schedule.steps.filter((step) => step.tier === 'focused_requirement')
  assert.equal(focused.length, 2)
  assert.equal(focused[0]?.target_tests[0], 'tests/csv-export.test.ts')
  assert.equal(focused[0]?.target_tests.includes('tests/retry-policy.test.ts'), false)
  assert.equal(focused[1]?.target_tests[0], 'tests/retry-policy.test.ts')
  assert.equal(focused[1]?.target_tests.includes('tests/csv-export.test.ts'), false)
  assert.ok(focused[0]!.target_tests.length <= 8)
})
