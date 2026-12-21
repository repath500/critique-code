import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import {
  repairCandidateRecordSchema,
  repairPortfolioPlanSchema,
  type CheckProofSemantics,
  type CheckRequest,
  type RepairVerificationKind,
  type ToolObservation,
} from '@critique/protocol'

import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'
import {
  ControllerOwnedRepairVerificationRunner,
  StaticRepairVerificationRecipeBook,
  type RepairCheckControllerFactory,
  type RepairVerificationRecipe,
} from './repair-verification-runner.ts'
import type { WorkspaceLease } from './runtime-providers.ts'
import { canonicalCritiqueJson } from './handoff.ts'

const digest = (character: string): `sha256:${string}` => `sha256:${character.repeat(64)}`
const required: RepairVerificationKind[] = [
  'original_reproduction', 'focused_test', 'nearby_regression', 'changed_line_coverage',
  'mutation', 'secret_scan', 'falsification',
]
const state = {
  tree_digest: digest('a'), base_sha: 'abc', candidate_sha: 'def', relevant_file_digests: {},
  env_digest: null, observed_at: '2026-08-13T10:00:00.000Z',
}
const assignment = {
  assignment_id: `rpasg_${'1'.repeat(24)}`, candidate_id: `rpcand_${'2'.repeat(24)}`,
  model: { provider: 'a', family: 'a', model_id: 'repairer' }, cost_tier: 'economical' as const,
  wave: 1, objective: 'smallest_safe_patch' as const,
}
const plan = repairPortfolioPlanSchema.parse({
  schema_version: 'critique.repair-portfolio-plan.v1', portfolio_id: `rpp_${'3'.repeat(24)}`,
  repair_run_id: 'repair_verify',
  finding: {
    id: 'f_bug', fingerprint: digest('b'), claim: 'zero is rejected', impact: 'valid requests fail',
    affected_code: [{ file: 'src/value.ts', start_line: 10, end_line: 12 }], rank: 'proven', independent_sources: 1,
    lifecycle: 'PROVEN', evidence_ids: ['ev_original'], reproduction: {
      reproduction_id: 'repro_bug', evidence_id: 'ev_original', command: 'trusted-discovered-test-id',
      exit_code: 1, output_digest: digest('c'),
    }, confidence: 0.9, dependencies: [],
  },
  base_state: state, severity: 'high', defect_class: 'correctness', depth: 'standard',
  route: 'diverse_parallel', allowed_paths: ['src/value.ts', 'test/value.test.ts'], preservation_constraints: [],
  required_verification: required, assignments: [assignment],
  diversity: { nominal_candidates: 1, providers: 1, families: 1, limitation: 'Topology requires calibration.' },
  created_at: '2026-08-13T10:00:00.000Z',
})
const candidate = repairCandidateRecordSchema.parse({
  schema_version: 'critique.repair-candidate.v1', assignment, status: 'completed', workspace_id: 'workspace-1',
  conversation_id: 'pi_repair', summary: 'narrow repair', patch: 'diff --git a/src/value.ts b/src/value.ts',
  patch_digest: digest('d'), patch_state_digest: digest('e'), changed_paths: ['src/value.ts'],
  changed_file_digests: { 'src/value.ts': digest('f') }, limitations: [],
  usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 1 },
  started_at: '2026-08-13T10:00:00.000Z', completed_at: '2026-08-13T10:00:00.000Z',
})
const workspace = {
  id: 'workspace-1', root: '/tmp/workspace-1', purpose: 'verifier', isolation: 'filesystem_clone',
  async captureDiff() { return { patch: '', changed_paths: [] } },
  async reset() {}, async release() {},
} satisfies WorkspaceLease

function recipe(
  kind: RepairVerificationKind,
  capability: CheckRequest['capability'],
  operation: CheckRequest['operation'],
  target: CheckRequest['target'],
): RepairVerificationRecipe {
  return { kind, request: { capability, operation, target, purpose: `Controller recipe for ${kind}.`, budget_class: 'focused' } }
}

const recipes: RepairVerificationRecipe[] = [
  recipe('secret_scan', 'scan.secrets', 'scan', { paths: ['src/value.ts'], regions: [], symbols: [], test_ids: [], contract_ids: [] }),
  recipe('original_reproduction', 'test.focused', 'reproduce', { paths: ['test/value.test.ts'], regions: [], symbols: [], test_ids: ['original'], contract_ids: [] }),
  recipe('focused_test', 'test.focused', 'run', { paths: ['test/value.test.ts'], regions: [], symbols: [], test_ids: ['focused'], contract_ids: [] }),
  recipe('nearby_regression', 'test.project', 'run', { paths: ['src/value.ts'], regions: [], symbols: [], test_ids: [], contract_ids: [] }),
  recipe('changed_line_coverage', 'coverage.changed', 'measure', {
    paths: ['src/value.ts'], regions: [{ path: 'src/value.ts', start_line: 10, end_line: 12 }], symbols: [], test_ids: ['focused'], contract_ids: [],
  }),
  recipe('mutation', 'mutation.changed', 'measure', {
    paths: ['src/value.ts'], regions: [{ path: 'src/value.ts', start_line: 10, end_line: 12 }], symbols: [], test_ids: ['focused'], contract_ids: [],
  }),
  recipe('falsification', 'browser.probe', 'reproduce', { paths: ['src/value.ts'], regions: [], symbols: [], test_ids: ['boundary-probe'], contract_ids: [] }),
]

function observation(request: CheckRequest, kind: ToolObservation['kind'], metadata: ToolObservation['metadata'], severity: ToolObservation['severity'] = 'info'): ToolObservation {
  return {
    schema_version: 'critique.tool-observation.v1', observation_id: `obs_${request.request_id.slice(-12)}_${kind}`,
    check_id: `chk_${request.request_id.slice(-18)}`, kind, severity, message: `${kind} result`, path: 'src/value.ts',
    start_line: 10, end_line: 12, fingerprint: digest(kind === 'coverage' ? '6' : '7'), metadata,
  }
}

class FakeCheckController implements CheckRequestController {
  readonly requests: CheckRequest[] = []
  readonly secretFailure: boolean

  constructor(secretFailure = false) { this.secretFailure = secretFailure }

  async execute(request: CheckRequest): Promise<CheckRequestOutcome> {
    this.requests.push(structuredClone(request))
    const checkId = `chk_${request.request_id.slice(-18)}`
    let exitCode = 0
    let semantics: CheckProofSemantics = 'repository_test'
    let observations: ToolObservation[] = []
    if (request.capability === 'scan.secrets') {
      semantics = 'diagnostic_findings'
      if (this.secretFailure) {
        exitCode = 1
        observations = [{ ...observation(request, 'secret', {}, 'critical'), check_id: checkId }]
      }
    } else if (request.capability === 'coverage.changed') {
      semantics = 'coverage_threshold'
      observations = [{ ...observation(request, 'coverage', { instrumented: 3, covered: 3, uncovered: 0, coverage_percent: 100 }), check_id: checkId }]
    } else if (request.capability === 'mutation.changed') {
      semantics = 'mutation_survivors'
      observations = [{ ...observation(request, 'mutation', { assessed: 2, killed: 2, survived: 0, no_coverage: 0, invalid: 0 }), check_id: checkId }]
    } else if (request.capability === 'browser.probe') {
      semantics = 'reproduction_probe'
      exitCode = 1
    }
    return {
      result: {
        schema_version: 'critique.check-result.v1', check_id: checkId, status: 'completed', exit_code: exitCode,
        duration_ms: 5, stdout_digest: digest('8'), stderr_digest: digest('9'), output_summary: '', state: { ...state, tree_digest: candidate.patch_state_digest },
        attestation: {
          isolation: 'sandbox', workspace_state_digest: candidate.patch_state_digest, tool_binary_digest: digest('1'), dependency_digests: {},
          network: 'enforced', writes: 'enforced', resources: {
            wall_timeout: 'enforced', cpu_time: 'enforced', memory: 'enforced', process_count: 'enforced',
            open_files: 'enforced', output_bytes: 'enforced', artifact_bytes: 'enforced',
          },
        }, artifacts: [],
      },
      observations, proof_semantics: semantics,
      assessment: { binding: 'valid', evidence_eligible: true, maximum_strength: 'E3_BEHAVIORAL_REPRODUCTION', limitations: [] },
    }
  }
}

function factory(controller: FakeCheckController): RepairCheckControllerFactory {
  return { create: () => controller }
}

test('controller-owned repair verification schedules proof dependencies and derives every pass from Check Runtime evidence', async () => {
  const controller = new FakeCheckController()
  const runner = new ControllerOwnedRepairVerificationRunner({
    recipes: new StaticRepairVerificationRecipeBook(recipes), checks: factory(controller),
    now: () => new Date('2026-08-13T10:00:00.000Z'),
  })
  const result = await runner.verify({ portfolio: plan, candidate, workspace, required_checks: required, timeout_ms: 10_000 })
  assert.equal(result.checks.length, required.length)
  assert.ok(result.checks.every((item) => item.status === 'passed'))
  assert.ok(result.checks.every((item) => item.evidence_ids.length === 1 && item.request_id && item.runtime_check_id))
  assert.deepEqual(controller.requests.map((item) => item.capability), [
    'scan.secrets', 'test.focused', 'test.focused', 'test.project', 'coverage.changed', 'mutation.changed', 'browser.probe',
  ])
  assert.equal(result.checks.find((item) => item.kind === 'changed_line_coverage')?.metric, 100)
  assert.equal(result.checks.find((item) => item.kind === 'mutation')?.metric, 100)
})

test('original reproduction replays the frozen recipe on the defective and repaired states', async () => {
  const baselineSummary = 'zero is rejected on the defective state'
  const baselineDigest = `sha256:${createHash('sha256').update(baselineSummary).digest('hex')}` as const
  const replayPlan = repairPortfolioPlanSchema.parse({
    ...plan,
    required_verification: ['original_reproduction'],
    original_reproduction: {
      reproduction_id: plan.finding.reproduction!.reproduction_id,
      evidence_id: plan.finding.reproduction!.evidence_id,
      baseline_state_digest: plan.base_state.tree_digest,
      baseline_exit_code: 1,
      baseline_output_digest: baselineDigest,
      recipe_identity_digest: `sha256:${createHash('sha256').update(canonicalCritiqueJson({ kind: 'test_id', value: 'original' })).digest('hex')}`,
    },
  })
  const baselineWorkspace = { ...workspace, id: 'workspace-baseline', root: '/tmp/workspace-baseline' }
  const requests: Array<{ workspace: string; request: CheckRequest }> = []
  const checks: RepairCheckControllerFactory = {
    create({ workspace: selected }) {
      return {
        async execute(request) {
          requests.push({ workspace: selected.id, request })
          const isBaseline = selected.id === baselineWorkspace.id
          const checkId = `chk_${isBaseline ? 'baseline' : 'candidate'}`
          return {
            result: {
              schema_version: 'critique.check-result.v1', check_id: checkId, status: 'completed',
              exit_code: isBaseline ? 1 : 0, duration_ms: 5,
              stdout_digest: digest('8'), stderr_digest: digest('9'),
              output_summary: isBaseline ? baselineSummary : 'original regression now passes',
              state: { ...state, tree_digest: isBaseline ? replayPlan.base_state.tree_digest : candidate.patch_state_digest },
              attestation: {
                isolation: 'sandbox', workspace_state_digest: isBaseline ? replayPlan.base_state.tree_digest : candidate.patch_state_digest,
                tool_binary_digest: digest('1'), dependency_digests: {}, network: 'enforced', writes: 'enforced',
                resources: { wall_timeout: 'enforced', cpu_time: 'enforced', memory: 'enforced', process_count: 'enforced', open_files: 'enforced', output_bytes: 'enforced', artifact_bytes: 'enforced' },
              }, artifacts: [],
            },
            observations: [], proof_semantics: 'repository_test' as const,
            assessment: { binding: 'valid' as const, evidence_eligible: true, maximum_strength: 'E3_BEHAVIORAL_REPRODUCTION' as const, limitations: [] },
          }
        },
      }
    },
  }
  const runner = new ControllerOwnedRepairVerificationRunner({
    recipes: new StaticRepairVerificationRecipeBook(recipes.filter((item) => item.kind === 'original_reproduction')),
    checks,
  })
  const result = await runner.verify({
    portfolio: replayPlan,
    candidate,
    workspace,
    baseline_workspace: baselineWorkspace,
    required_checks: ['original_reproduction'],
    timeout_ms: 10_000,
  })
  assert.deepEqual(requests.map((item) => item.workspace), ['workspace-baseline', 'workspace-1'])
  assert.equal(requests[0]?.request.capability, requests[1]?.request.capability)
  assert.deepEqual(requests[0]?.request.target, requests[1]?.request.target)
  assert.equal(result.checks[0]?.status, 'passed')
  assert.equal(result.checks[0]?.baseline?.repository_state_digest, replayPlan.base_state.tree_digest)
  assert.equal(result.checks[0]?.baseline?.output_digest, baselineDigest)
})

test('missing coverage recipe produces an exact resumable gap and prevents meaningless mutation spend', async () => {
  const controller = new FakeCheckController()
  const runner = new ControllerOwnedRepairVerificationRunner({
    recipes: new StaticRepairVerificationRecipeBook(recipes.filter((item) => item.kind !== 'changed_line_coverage')),
    checks: factory(controller),
  })
  const result = await runner.verify({ portfolio: plan, candidate, workspace, required_checks: required, timeout_ms: 10_000 })
  const coverage = result.checks.find((item) => item.kind === 'changed_line_coverage')!
  const mutation = result.checks.find((item) => item.kind === 'mutation')!
  assert.equal(coverage.status, 'unavailable')
  assert.match(coverage.limitation!, /No declarative changed_line_coverage recipe/)
  assert.equal(mutation.status, 'unavailable')
  assert.match(mutation.limitation!, /prerequisite checks pass: changed_line_coverage/)
  assert.equal(controller.requests.some((item) => item.capability === 'mutation.changed'), false)
})

test('a controller-observed secret rejects the patch and gates every downstream verification check', async () => {
  const controller = new FakeCheckController(true)
  const runner = new ControllerOwnedRepairVerificationRunner({
    recipes: new StaticRepairVerificationRecipeBook(recipes), checks: factory(controller),
  })
  const result = await runner.verify({ portfolio: plan, candidate, workspace, required_checks: required, timeout_ms: 10_000 })
  assert.equal(result.checks.find((item) => item.kind === 'secret_scan')?.status, 'failed')
  assert.deepEqual(controller.requests.map((item) => item.capability), ['scan.secrets'])
  assert.ok(result.checks.filter((item) => item.kind !== 'secret_scan').every((item) => item.status === 'unavailable'))
})

test('concurrent repair verification overlaps independent kinds, honors dependencies, and keeps controller order', async () => {
  const inner = new FakeCheckController()
  const events: string[] = []
  let active = 0
  let peak = 0
  const slow: CheckRequestController = {
    async execute(request) {
      active += 1
      peak = Math.max(peak, active)
      const label = `${request.capability}:${request.target.test_ids.join(',') || request.target.paths.join(',')}`
      events.push(`start:${label}`)
      await new Promise((resolve) => setTimeout(resolve, 15))
      events.push(`end:${label}`)
      active -= 1
      return inner.execute(request)
    },
  }
  const runner = new ControllerOwnedRepairVerificationRunner({
    recipes: new StaticRepairVerificationRecipeBook(recipes), checks: { create: () => slow }, concurrency: 4,
  })
  const result = await runner.verify({ portfolio: plan, candidate, workspace, required_checks: required, timeout_ms: 10_000 })
  assert.ok(result.checks.every((item) => item.status === 'passed'))
  assert.deepEqual(result.checks.map((item) => item.kind), [
    'secret_scan', 'original_reproduction', 'focused_test', 'nearby_regression', 'changed_line_coverage', 'mutation', 'falsification',
  ])
  assert.ok(peak >= 2, 'independent verification kinds overlap')
  const at = (event: string) => events.indexOf(event)
  assert.ok(at('end:scan.secrets:src/value.ts') < at('start:test.focused:original'))
  assert.ok(at('end:test.focused:original') < at('start:test.focused:focused'))
  assert.ok(at('end:test.focused:focused') < at('start:coverage.changed:focused'))
  assert.ok(at('end:coverage.changed:focused') < at('start:mutation.changed:focused'))
  assert.ok(at('end:test.project:src/value.ts') < at('start:browser.probe:boundary-probe'))
  assert.ok(at('start:test.project:src/value.ts') < at('end:test.focused:focused'), 'nearby regression overlaps the focused test')
})

test('concurrent repair verification still lets a failed secret scan gate every downstream kind', async () => {
  const controller = new FakeCheckController(true)
  const runner = new ControllerOwnedRepairVerificationRunner({
    recipes: new StaticRepairVerificationRecipeBook(recipes), checks: factory(controller), concurrency: 8,
  })
  const result = await runner.verify({ portfolio: plan, candidate, workspace, required_checks: required, timeout_ms: 10_000 })
  assert.deepEqual(controller.requests.map((item) => item.capability), ['scan.secrets'])
  assert.ok(result.checks.filter((item) => item.kind !== 'secret_scan').every((item) => item.status === 'unavailable'))
})
