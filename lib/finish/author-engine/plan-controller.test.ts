import assert from 'node:assert/strict'
import test from 'node:test'

import { acceptAuthorPlan, assessAuthorPlanMutation } from './plan-controller.ts'
import { compileAuthorTask } from './task-compiler.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}` as const

test('accepted plans cover every explicit requirement and bind expected paths to surfaces', () => {
  const requirements = compileAuthorTask({
    intent: 'Add quota enforcement across storage and API.',
    acceptance_criteria: ['Add quota enforcement in storage.', 'Expose quota enforcement in API.'],
  }).requirements
  const plan = acceptAuthorPlan({
    requirements,
    workspace_digest: digest('a'),
    plan: {
      workspace_digest: digest('a'),
      requirement_steps: requirements.map((requirement, index) => ({
        requirement_ids: [requirement.id],
        expected_paths: [index === 0 ? 'src/storage/quota.ts' : 'src/api/quota.ts'],
        expected_symbols: ['quota'], expected_tests: ['tests/quota.test.ts'], validation_capabilities: ['test.focused'],
      })),
      allowed_surfaces: ['src/**', 'tests/**'],
      sensitive_surfaces: [],
      justification: 'Implement each layer and test the public behavior.',
    },
  })
  assert.equal(plan.status, 'accepted')
  assert.match(plan.plan_id, /^auplan_[a-f0-9]{24}$/)
  assert.throws(() => acceptAuthorPlan({
    requirements,
    workspace_digest: digest('a'),
    plan: {
      workspace_digest: digest('a'), requirement_steps: [{ requirement_ids: [requirements[0]!.id], expected_paths: ['src/quota.ts'] }],
      allowed_surfaces: ['src/**'], sensitive_surfaces: [], justification: 'Missing one requirement.',
    },
  }), /cover every requirement/i)
  assert.throws(() => acceptAuthorPlan({
    requirements: [requirements[0]!], workspace_digest: digest('a'), plan: {
      workspace_digest: digest('a'), requirement_steps: [{ requirement_ids: [requirements[0]!.id], expected_paths: ['tests/quota.test.ts'] }],
      allowed_surfaces: ['src/**'], sensitive_surfaces: [], justification: 'Path is outside scope.',
    },
  }), /outside allowed surfaces/i)
})

test('blast-radius signals are ordered, deterministic, and distinguish test edits from deletion', () => {
  const requirement = compileAuthorTask({ intent: 'Add quota.', acceptance_criteria: [] }).requirements[0]!
  const plan = acceptAuthorPlan({
    requirements: [requirement], workspace_digest: digest('a'),
    plan: {
      workspace_digest: digest('a'), requirement_steps: [{ requirement_ids: [requirement.id], expected_paths: ['src/**'] }],
      allowed_surfaces: ['src/**', 'tests/**'], sensitive_surfaces: [], justification: 'Small implementation.',
    },
  })
  const touchedTest = assessAuthorPlanMutation({ plan, workspace_digest: digest('a'), requested_paths: ['tests/quota.test.ts'], actual_paths: ['tests/quota.test.ts'] })
  assert.equal(touchedTest.some((signal) => signal.code === 'test_deletion'), false)
  const risks = assessAuthorPlanMutation({
    plan, workspace_digest: digest('a'), requested_paths: ['package.json', 'src/index.ts', 'docs/other.ts'],
    actual_paths: ['package.json', 'src/index.ts', 'docs/other.ts'], deleted_paths: ['tests/quota.test.ts'], added_lines: 1_500,
  })
  assert.deepEqual(risks.map((signal) => signal.code), ['unplanned_path', 'sensitive_surface', 'test_deletion', 'large_change', 'public_api_change', 'config_change'])
  assert.equal(risks.find((signal) => signal.code === 'test_deletion')?.severity, 'critical')
  const stale = assessAuthorPlanMutation({ plan, workspace_digest: digest('b'), requested_paths: ['src/quota.ts'] })
  assert.equal(stale[0]?.code, 'plan_stale')
})

test('multi-stage plans retain acceptance examples and reject ambiguous dependency graphs', () => {
  const requirements = compileAuthorTask({ intent: 'Migrate the storage adapter and callers.', acceptance_criteria: [] }).requirements
  const step = (step_id: string, depends_on: string[] = []) => ({
    step_id, depends_on, requirement_ids: [requirements[0]!.id],
    acceptance_examples: ['Existing callers retain their behavior.'],
    integration_check: 'Run adapter compatibility and caller tests together.',
  })
  const accept = (steps: unknown[]) => acceptAuthorPlan({ requirements, workspace_digest: digest('a'), plan: {
    workspace_digest: digest('a'), requirement_steps: steps, allowed_surfaces: ['src/**'], justification: 'Migrate adapter before consumers.',
  } })
  const plan = accept([step('adapter'), step('callers', ['adapter'])])
  assert.deepEqual(plan.requirement_steps[1]?.depends_on, ['adapter'])
  assert.equal(plan.requirement_steps[1]?.acceptance_examples?.length, 1)
  assert.throws(() => accept([step('adapter', ['callers']), step('callers', ['adapter'])]), /cycle/)
  assert.throws(() => accept([step('adapter', ['missing'])]), /Unknown plan dependency/)
  assert.throws(() => accept([step('adapter'), step('adapter')]), /Duplicate plan step/)
})

test('declared public API mutations on an accepted plan observe rather than endlessly replanning (Probe A3)', () => {
  const requirements = compileAuthorTask({
    intent: 'Add CSV export and preserve JSON compatibility.',
    acceptance_criteria: ['CSV contains a header.'],
  }).requirements
  const plan = acceptAuthorPlan({
    requirements,
    workspace_digest: digest('a'),
    plan: {
      workspace_digest: digest('a'),
      allowed_surfaces: ['src/index.ts'],
      sensitive_surfaces: ['public_api'],
      justification: 'Expose CSV alongside JSON and check both callers.',
      requirement_steps: [{
        requirement_ids: requirements.map((item) => item.id),
        expected_paths: ['src/index.ts'],
        expected_tests: ['test/exports.ts'],
        validation_capabilities: ['test.focused'],
      }],
    },
  })
  assert.equal(plan.status, 'accepted')
  assert.equal(plan.risk_resolutions?.[0]?.code, 'public_api_change')

  const planned = assessAuthorPlanMutation({
    plan,
    workspace_digest: digest('a'),
    requested_paths: ['src/index.ts'],
  })
  assert.equal(planned.length, 1)
  assert.equal(planned[0]?.code, 'public_api_change')
  assert.equal(planned[0]?.response, 'observe')
  assert.equal(planned[0]?.severity, 'medium')
  assert.deepEqual(planned[0]?.paths, ['src/index.ts'])

  // Stale status blocks even when digest matches.
  const staleStatus = assessAuthorPlanMutation({
    plan: { ...plan, status: 'stale' },
    workspace_digest: digest('a'),
    requested_paths: ['src/index.ts'],
  })
  assert.equal(staleStatus[0]?.code, 'plan_stale')
  assert.equal(staleStatus[0]?.response, 'replan')

  // Unplanned public API path still blocks and demands replan.
  const unplannedOther = assessAuthorPlanMutation({
    plan,
    workspace_digest: digest('a'),
    requested_paths: ['src/other/index.ts'],
  })
  assert.ok(unplannedOther.some((signal) => signal.code === 'unplanned_path' && signal.response === 'replan'))
  assert.ok(unplannedOther.some((signal) => signal.code === 'public_api_change' && signal.response === 'replan'))

  // Bare wildcard expected_paths cannot authorize sensitive surfaces.
  assert.throws(() => acceptAuthorPlan({
    requirements,
    workspace_digest: digest('a'),
    plan: {
      workspace_digest: digest('a'),
      allowed_surfaces: ['**'],
      sensitive_surfaces: ['public_api'],
      justification: 'Too broad.',
      requirement_steps: [{ requirement_ids: requirements.map((item) => item.id), expected_paths: ['**'] }],
    },
  }), /bare wildcard/i)

  // test_deletion stays rejected even if declared in sensitive_surfaces.
  const deleteSignal = assessAuthorPlanMutation({
    plan: { ...plan, sensitive_surfaces: ['public_api', 'test_deletion'] },
    workspace_digest: digest('a'),
    requested_paths: ['tests/exports.test.ts'],
    deleted_paths: ['tests/exports.test.ts'],
  })
  assert.ok(deleteSignal.some((signal) => signal.code === 'test_deletion' && signal.response === 'reject'))
})
