import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  capabilityManifestSchema,
  critiqueCodeReviewReportSchema,
  finishCommandSchema,
  specialistPanelRunSchema,
  type CapabilityManifest,
  type CritiqueDepth,
  type CritiqueCodeReviewReport,
} from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import { CritiqueCodePreflightController } from './critique-code-preflight.ts'
import { FileCritiqueCodeOutcomeStore } from './critique-code-report-store.ts'
import {
  CritiqueCodeReviewCoordinator,
  type RunCoordinatedCritiqueCodeReviewInput,
} from './critique-code-review-coordinator.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'
import { CritiqueCodeReviewRouter } from './review-spend-router.ts'

const digest = (character: string): `sha256:${string}` => `sha256:${character.repeat(64)}`
const stateDigest = digest('a')
const model = { provider: 'a', family: 'a', model_id: 'reviewer' }
const judge = { provider: 'b', family: 'b', model_id: 'judge' }
const command = finishCommandSchema.parse({ intent: 'Review the candidate.', repair: 'none', review_focus: ['general'], model: 'auto' })

function capsule(paths: string[], patch = '+ change'): ChangeCapsule {
  return {
    schema_version: 'change-capsule.v1', repository: { root_name: 'repo', remote: null, branch: 'main' },
    base_ref: 'HEAD', base_sha: '0'.repeat(40), candidate_sha: '1'.repeat(40), patch,
    changed_paths: paths, untracked_files: [], exclusions: [], redaction_count: 0,
    workspace_archive: null, digest: stateDigest,
  }
}

function manifest(available: CapabilityManifest['available_capabilities']): CapabilityManifest {
  return capabilityManifestSchema.parse({
    schema_version: 'critique.capability-manifest.v1', repository_state: {
      tree_digest: stateDigest, base_sha: '0'.repeat(40), candidate_sha: '1'.repeat(40), relevant_file_digests: {},
      env_digest: digest('e'), observed_at: '2026-08-13T10:00:00.000Z',
    }, manifest_digest: digest('d'), projects: [{
      project_id: 'root', root: '.', languages: ['typescript'], package_manager: 'pnpm', configured_capabilities: available,
    }], available_capabilities: available, unavailable_capabilities: [], discovered_at: '2026-08-13T10:00:00.000Z',
  })
}

class CleanChecks implements CheckRequestController {
  calls = 0
  async execute(request: Parameters<CheckRequestController['execute']>[0]): Promise<CheckRequestOutcome> {
    this.calls += 1
    const checkId = `chk_${request.request_id.slice(-18)}`
    return {
      result: {
        schema_version: 'critique.check-result.v1', check_id: checkId, status: 'completed', exit_code: 0,
        duration_ms: 1, stdout_digest: digest('1'), stderr_digest: digest('2'), output_summary: '',
        state: {
          tree_digest: stateDigest, base_sha: '0'.repeat(40), candidate_sha: '1'.repeat(40), relevant_file_digests: {},
          env_digest: digest('e'), observed_at: '2026-08-13T10:00:00.000Z',
        }, attestation: {
          isolation: 'sandbox', workspace_state_digest: stateDigest, tool_binary_digest: digest('3'), dependency_digests: {},
          network: 'enforced', writes: 'enforced', resources: {
            wall_timeout: 'enforced', cpu_time: 'enforced', memory: 'enforced', process_count: 'enforced',
            open_files: 'enforced', output_bytes: 'enforced', artifact_bytes: 'enforced',
          },
        }, artifacts: [],
      }, observations: [], proof_semantics: 'diagnostic_findings',
      assessment: { binding: 'valid', evidence_eligible: true, maximum_strength: 'E1_STATIC_OBSERVATION', limitations: [] },
    }
  }
}

function input(cap: ChangeCapsule, capabilities: CapabilityManifest): RunCoordinatedCritiqueCodeReviewInput {
  return {
    review_run_id: 'review_coordinated', repository_state_digest: stateDigest, source_repository: '/repo',
    command, capsule: cap, specialist_models: [model], adjudicator_models: [judge],
    proof_budget_units: 8, timeout_ms: 1_000, capability_manifest: capabilities,
  }
}

function emptyReport(depth: CritiqueDepth): CritiqueCodeReviewReport {
  const assignment = {
    assignment_id: `spasg_${'1'.repeat(24)}`, lane_id: 'lane_correctness_empty', lens: 'correctness' as const,
    obligation_ids: ['changed-behavior-regression'], model, family_sample: 1,
  }
  const panel = {
    schema_version: 'critique.specialist-panel-plan.v1' as const, panel_id: `spp_${'2'.repeat(24)}`,
    review_run_id: 'review_coordinated', repository_state_digest: stateDigest, depth, assignments: [assignment],
    diversity: { nominal_lanes: 1, providers: 1, families: 1, repeated_family_lanes: 0, limitation: 'One nominal lane.' },
    created_at: '2026-08-13T10:00:00.000Z',
  }
  const submission = {
    schema_version: 'critique.specialist-lane.v1' as const, lane_id: assignment.lane_id, session_id: 'pi_empty',
    repository_state_digest: stateDigest, lens: assignment.lens, model, fresh_context: true as const,
    hypotheses: [], clearances: [], limitations: [], submitted_at: '2026-08-13T10:00:01.000Z',
  }
  const panelRun = specialistPanelRunSchema.parse({
    schema_version: 'critique.specialist-panel-run.v1', panel, status: 'complete', lanes: [{
      assignment, status: 'completed', workspace_id: 'workspace-empty', conversation_id: 'pi_empty', submission,
      usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
      started_at: '2026-08-13T10:00:00.000Z', completed_at: '2026-08-13T10:00:01.000Z',
    }], accepted_hypothesis_ids: [], completed_at: '2026-08-13T10:00:01.000Z',
  })
  return critiqueCodeReviewReportSchema.parse({
    schema_version: 'critique.code-review.v1', review_run_id: 'review_coordinated', repository_state_digest: stateDigest,
    depth, status: 'complete', conclusion: 'none_promoted', panel: panelRun, cases: [], findings: [],
    proof_budget: { limit_units: 8, spent_units: 0, remaining_units: 8 },
    diversity: { nominal_lanes: 1, providers: 1, families: 1, limitation: 'One nominal lane.' },
    limitations: ['No Finding survived the executed scope; this is not proof of correctness.'],
    completed_at: '2026-08-13T10:00:02.000Z',
  })
}

test('Coordinator spends no model budget for an empty Change Capsule', async () => {
  const checks = new CleanChecks()
  let modelCalls = 0
  let persistedStatus: string | undefined
  const capabilities = manifest(['scan.secrets'])
  const coordinator = new CritiqueCodeReviewCoordinator({
    router: new CritiqueCodeReviewRouter(), preflight: new CritiqueCodePreflightController({ checks }),
    harness: { async review() { modelCalls += 1; throw new Error('must not run') } },
    store: { async save(value) { persistedStatus = value.status } },
  })
  const outcome = await coordinator.review({ ...input(capsule([], ''), capabilities), depth: 'paranoid' })
  assert.equal(outcome.status, 'deterministic_complete')
  assert.equal(outcome.report, undefined)
  assert.equal(modelCalls, 0)
  assert.equal(checks.calls, 0)
  assert.equal(persistedStatus, 'deterministic_complete')
  const root = await mkdtemp(join(tmpdir(), 'critique-outcome-store-'))
  try {
    const store = new FileCritiqueCodeOutcomeStore(root)
    await store.save(outcome)
    await store.save(outcome)
    assert.deepEqual(await store.load(outcome.route.review_run_id), outcome)
    await assert.rejects(() => store.save({ ...outcome, completed_at: '2026-08-13T11:00:00.000Z' }), /different immutable content/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Coordinator cannot bypass a missing secret gate to reach Pi', async () => {
  const checks = new CleanChecks()
  let modelCalls = 0
  const capabilities = manifest(['typecheck.native'])
  const coordinator = new CritiqueCodeReviewCoordinator({
    router: new CritiqueCodeReviewRouter(), preflight: new CritiqueCodePreflightController({ checks }),
    harness: { async review() { modelCalls += 1; throw new Error('must not run') } },
  })
  const outcome = await coordinator.review(input(capsule(['src/value.ts']), capabilities))
  assert.equal(outcome.status, 'blocked')
  assert.equal(modelCalls, 0)
  assert.equal(checks.calls, 0)
})

test('Coordinator enforces the controller-selected deep depth when invoking the Pi Harness', async () => {
  const checks = new CleanChecks()
  const capabilities = manifest(['scan.secrets'])
  let invokedDepth: CritiqueDepth | undefined
  const coordinator = new CritiqueCodeReviewCoordinator({
    router: new CritiqueCodeReviewRouter(), preflight: new CritiqueCodePreflightController({ checks }),
    harness: { async review(reviewInput) {
      invokedDepth = reviewInput.depth
      return emptyReport(reviewInput.depth!)
    } },
    now: () => new Date('2026-08-13T10:00:03.000Z'),
  })
  const outcome = await coordinator.review(input(
    capsule(['app/api/queue/auth-worker.ts'], '+ export async function POST() { return retry(authorize(userId)) }'),
    capabilities,
  ))
  assert.equal(invokedDepth, 'paranoid')
  assert.equal(outcome.route.spend_tier, 'deep_panel')
  assert.equal(outcome.preflight.status, 'partial')
  assert.equal(outcome.status, 'reviewed')
  assert.equal(outcome.report?.depth, 'paranoid')
})
