import {
  capabilityManifestSchema,
  findingSchema,
  repairCandidateRecordSchema,
  repairCandidateVerificationSchema,
  repairPortfolioRunSchema,
  type CheckRequest,
  type CritiqueCodePreflight,
  type CritiqueDepth,
  type Finding,
  type RepairPortfolioRun,
  type ToolObservation,
} from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import { CritiqueCodePreflightController } from './critique-code-preflight.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'
import { PiRepairPortfolioController } from './pi-repair-portfolio.ts'
import { PiRepairWriteScopeRegistry } from './pi-repair-tool.ts'
import { CritiqueCodeReviewRouter } from './review-spend-router.ts'

const digest = (character: string): `sha256:${string}` => `sha256:${character.repeat(64)}`

type TestPreflightObservation = Pick<ToolObservation, 'kind' | 'severity' | 'message'>
  & Partial<Pick<ToolObservation, 'rule_id' | 'path' | 'start_line' | 'end_line' | 'metadata'>>

export async function testAllowedPreflight(input: {
  review_run_id: string
  repository_state_digest: `sha256:${string}`
  capsule: ChangeCapsule
  command: Parameters<CritiqueCodeReviewRouter['route']>[0]['command']
  depth: CritiqueDepth
  observations?: readonly TestPreflightObservation[]
}): Promise<CritiqueCodePreflight> {
  const capabilities = ['scan.secrets', 'typecheck.native', 'lint.native', 'test.project'] as const
  const manifest = capabilityManifestSchema.parse({
    schema_version: 'critique.capability-manifest.v1', repository_state: {
      tree_digest: input.repository_state_digest, base_sha: input.capsule.base_sha, candidate_sha: input.capsule.candidate_sha,
      relevant_file_digests: {}, env_digest: digest('e'), observed_at: '2026-08-13T10:00:00.000Z',
    }, manifest_digest: digest('d'), projects: [{
      project_id: 'root', root: '.', languages: ['typescript'], package_manager: 'pnpm', configured_capabilities: capabilities,
    }], available_capabilities: capabilities, unavailable_capabilities: [], discovered_at: '2026-08-13T10:00:00.000Z',
  })
  const capsule = { ...input.capsule, workspace_archive: input.capsule.workspace_archive ?? null }
  const route = new CritiqueCodeReviewRouter({ now: () => new Date('2026-08-13T10:00:00.000Z') }).route({
    review_run_id: input.review_run_id, repository_state_digest: input.repository_state_digest,
    command: input.command, capsule, requested_depth: input.depth, capability_manifest: manifest,
  })
  const checks: CheckRequestController = {
    async execute(request: CheckRequest): Promise<CheckRequestOutcome> {
      const checkId = `chk_${request.request_id.slice(-18)}`
      const observations = request.capability === 'scan.secrets' ? [] : (input.observations ?? []).map((observation, index) => ({
        schema_version: 'critique.tool-observation.v1' as const,
        observation_id: `obs_${checkId.slice(4)}_${index}`,
        check_id: checkId,
        kind: observation.kind,
        severity: observation.severity,
        message: observation.message,
        fingerprint: digest('4'),
        metadata: observation.metadata ?? {},
        ...(observation.rule_id ? { rule_id: observation.rule_id } : {}),
        ...(observation.path ? { path: observation.path } : {}),
        ...(observation.start_line ? { start_line: observation.start_line } : {}),
        ...(observation.end_line ? { end_line: observation.end_line } : {}),
      }))
      return {
        result: {
          schema_version: 'critique.check-result.v1', check_id: checkId, status: 'completed', exit_code: 0,
          duration_ms: 1, stdout_digest: digest('1'), stderr_digest: digest('2'), output_summary: '',
          state: manifest.repository_state,
          attestation: {
            isolation: 'sandbox', workspace_state_digest: input.repository_state_digest, tool_binary_digest: digest('3'), dependency_digests: {},
            network: 'enforced', writes: 'enforced', resources: {
              wall_timeout: 'enforced', cpu_time: 'enforced', memory: 'enforced', process_count: 'enforced',
              open_files: 'enforced', output_bytes: 'enforced', artifact_bytes: 'enforced',
            },
          }, artifacts: [],
        }, observations,
        proof_semantics: request.capability === 'test.project' ? 'repository_test' : 'diagnostic_findings',
        assessment: { binding: 'valid', evidence_eligible: true, maximum_strength: 'E1_STATIC_OBSERVATION', limitations: [] },
      }
    },
  }
  return new CritiqueCodePreflightController({ checks, now: () => new Date('2026-08-13T10:00:01.000Z') }).run({
    route, capsule, capability_manifest: manifest,
  })
}

const stateDigest = digest('a')

export function testVerifiedRepairPortfolioRun(input: {
  patch?: string
  path?: string
  repair_run_id?: string
} = {}): RepairPortfolioRun {
  const path = input.path ?? 'value.ts'
  const finding = findingSchema.parse({
    id: 'f_bug', fingerprint: digest('b'),
    claim: 'zero is rejected', impact: 'valid requests fail',
    affected_code: [{ file: path, start_line: 1, end_line: 1 }],
    rank: 'verified', independent_sources: 1, lifecycle: 'VERIFIED',
    evidence_ids: ['ev_support'], confidence: 0.7, dependencies: [],
  }) satisfies Finding
  const controller = new PiRepairPortfolioController({
    sessions: {} as never,
    workspaces: {} as never,
    verification: {} as never,
    repair_writes: new PiRepairWriteScopeRegistry(),
    now: () => new Date('2026-08-15T04:11:00.000Z'),
  })
  const plan = controller.plan({
    repair_run_id: input.repair_run_id ?? 'repair_author_apply',
    finding,
    base_state: {
      tree_digest: stateDigest, base_sha: '0'.repeat(40), candidate_sha: '1'.repeat(40),
      relevant_file_digests: {}, env_digest: null, observed_at: '2026-08-15T04:11:00.000Z',
    },
    severity: 'medium', defect_class: 'correctness', depth: 'quick',
    allowed_paths: [path],
    models: [{ model: { provider: 'a', family: 'cheap', model_id: 'cheap' }, cost_tier: 'economical' }],
  })
  const assignment = plan.assignments[0]!
  const patch = input.patch ?? `diff --git a/${path} b/${path}\n`
  const candidate = repairCandidateRecordSchema.parse({
    schema_version: 'critique.repair-candidate.v1', assignment, status: 'completed',
    workspace_id: 'wsp_1', conversation_id: 'pi_repair', summary: 'narrow repair',
    patch, patch_digest: digest('d'), patch_state_digest: digest('e'),
    changed_paths: [path], changed_file_digests: { [path]: digest('f') }, limitations: [],
    usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 1 },
    started_at: '2026-08-15T04:11:00.000Z', completed_at: '2026-08-15T04:11:00.000Z',
  })
  const checks = plan.required_verification.map((kind, index) => ({
    check_id: `repchk_${String(index).padStart(24, '0')}`,
    kind,
    status: 'passed' as const,
    repository_state_digest: candidate.patch_state_digest,
    controller_owned: true as const,
    request_id: `chkreq_${kind}`,
    runtime_check_id: `chk_${kind}`,
    proof_semantics: 'repository_test' as const,
    evidence_ids: [`ev_${kind}`],
  }))
  const verification = repairCandidateVerificationSchema.parse({
    schema_version: 'critique.repair-candidate-verification.v1',
    verification_id: `repver_${'1'.repeat(24)}`,
    candidate_id: assignment.candidate_id,
    patch_digest: candidate.patch_digest,
    patch_state_digest: candidate.patch_state_digest,
    status: 'verified',
    verifier_session_id: 'pi_verify',
    verifier_model: { provider: 'b', family: 'verifier', model_id: 'verifier' },
    repair_model_relation: 'different_family',
    fresh_context: true,
    context_policy: 'blind_patch_and_finding_only',
    required_checks: plan.required_verification,
    checks,
    falsification_attempts: ['Tried the original reproduction against the patched state.'],
    limitations: [],
    completed_at: '2026-08-15T04:11:00.000Z',
  })
  return repairPortfolioRunSchema.parse({
    schema_version: 'critique.repair-portfolio-run.v1',
    plan,
    candidates: [candidate],
    verifications: [verification],
    selection: {
      schema_version: 'critique.repair-portfolio-selection.v1',
      portfolio_id: plan.portfolio_id,
      outcome: 'selected_verified',
      selected_candidate_id: assignment.candidate_id,
      candidate_order: [assignment.candidate_id],
      missing_verification: [],
      resumption_requirements: [],
      rationale_code: 'verified_smallest_patch',
      selected_at: '2026-08-15T04:11:00.000Z',
    },
    completed_at: '2026-08-15T04:11:00.000Z',
  })
}
