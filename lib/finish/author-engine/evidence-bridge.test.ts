import assert from 'node:assert/strict'
import test from 'node:test'

import {
  checkExecutionResultSchema,
  checkRequestSchema,
  evidenceSchema,
  resolvedCheckSchema,
  type CheckExecutionResult,
  type ResolvedCheck,
} from '@critique/protocol'

import { assessCheckResult } from '../check-result-controller.ts'
import { EvidenceRegistry } from '../evidence-registry.ts'
import { bindRequirementProof } from './proof-binder.ts'
import { recordAuthorRequirementEvidence } from './evidence-bridge.ts'
import { compileAuthorTask } from './task-compiler.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}` as const
const state = {
  tree_digest: digest('a'),
  base_sha: 'abc123',
  candidate_sha: 'def456',
  relevant_file_digests: { 'src/quota.ts': digest('b') },
  env_digest: digest('c'),
  observed_at: '2026-09-06T12:00:00.000Z',
}
const requirement = compileAuthorTask({ intent: 'Add quota enforcement.', acceptance_criteria: [] }).requirements[0]!
const request = checkRequestSchema.parse({
  schema_version: 'critique.check-request.v1',
  request_id: 'chkreq_evidence_bridge',
  capability: 'test.focused',
  operation: 'run',
  target: { paths: ['src/quota.ts'], contract_ids: [requirement.id] },
  purpose: 'Prove quota enforcement behavior.',
  budget_class: 'focused',
})
const check: ResolvedCheck = resolvedCheckSchema.parse({
  schema_version: 'critique.resolved-check.v1',
  check_id: 'chk_evidence_bridge',
  request,
  executable: '/critique/tools/pnpm',
  args: ['test', '--', 'quota'],
  cwd: '.',
  state,
  tool: {
    tool_id: 'pnpm', version: '10.10.0', binary_digest: digest('d'),
    source: 'repository_pinned', license_class: 'permissive',
  },
  resources: {
    wall_timeout_ms: 90_000, cpu_time_ms: 60_000, memory_mb: 2_048,
    process_limit: 64, open_file_limit: 1_024, output_bytes: 2_000_000, artifact_bytes: 100_000_000,
  },
  network: { mode: 'disabled' },
  writes: { mode: 'temporary_only' },
  parser: 'junit.v1',
  evidence_policy: 'behavioral-reproduction.v1',
  proof_semantics: 'repository_test',
  relevant_paths: ['src/quota.ts'],
  selection_source: 'repository_script',
})
const result: CheckExecutionResult = checkExecutionResultSchema.parse({
  schema_version: 'critique.check-result.v1',
  check_id: check.check_id,
  status: 'completed',
  exit_code: 0,
  duration_ms: 52,
  stdout_digest: digest('1'),
  stderr_digest: digest('2'),
  output_summary: 'quota enforcement test passed',
  state,
  attestation: {
    isolation: 'cgroup_v2', workspace_state_digest: state.tree_digest,
    tool_binary_digest: digest('d'), network: 'enforced', writes: 'enforced',
    resources: {
      wall_timeout: 'enforced', cpu_time: 'enforced', memory: 'enforced', process_count: 'enforced',
      open_files: 'enforced', output_bytes: 'enforced', artifact_bytes: 'enforced',
    },
  },
})
const observations = [{
  schema_version: 'critique.tool-observation.v1' as const,
  observation_id: 'obs_evidence_bridge',
  check_id: check.check_id,
  kind: 'test_result' as const,
  severity: 'info' as const,
  message: 'quota enforcement test passed',
  path: 'src/quota.ts',
  fingerprint: digest('e'),
}]

test('a controller-bound author validation settles a state-bound requirement claim exactly once', () => {
  const assessment = assessCheckResult(check, result)
  const response = {
    request_id: request.request_id,
    check_id: check.check_id,
    status: result.status,
    exit_code: result.exit_code,
    evidence_eligible: assessment.evidence_eligible,
    maximum_strength: assessment.maximum_strength,
    proof_semantics: check.proof_semantics,
    binding: assessment.binding,
    workspace_digest: state.tree_digest,
    observations,
    limitations: assessment.limitations,
  }
  const binding = bindRequirementProof({
    requirement,
    request,
    response,
    workspace_digest: state.tree_digest,
    binding_basis: 'controller_semantic_match',
    now: () => new Date('2026-09-06T12:01:00.000Z'),
  })
  assert.equal(binding.sufficient, true)

  const registry = new EvidenceRegistry({ sessionId: 'ses_author_bridge', state })
  const input = {
    registry,
    task: { task_id: `task_${'f'.repeat(24)}`, revision: 3 },
    requirement,
    request,
    response,
    validation: binding.record,
    check,
    result,
    observations,
    implementation: { paths: ['src/quota.ts'], symbols: ['enforceQuota'] },
    now: () => new Date('2026-09-06T12:01:00.000Z'),
  } as const

  const first = recordAuthorRequirementEvidence(input)
  const firstRevision = registry.snapshot().revision
  const second = recordAuthorRequirementEvidence(input)
  const snapshot = registry.snapshot()

  assert.equal(first.evidence.id, second.evidence.id)
  assert.equal(first.claim.id, second.claim.id)
  assert.equal(snapshot.revision, firstRevision)
  assert.equal(snapshot.evidence.length, 1)
  assert.equal(snapshot.claims.length, 1)
  assert.equal(snapshot.claims[0]?.status, 'confirmed')
  assert.deepEqual(snapshot.claims[0]?.evidence_ids, [snapshot.evidence[0]?.id])
  assert.deepEqual(snapshot.claims[0]?.author_context, {
    task_id: `task_${'f'.repeat(24)}`,
    task_revision: 3,
    requirement_ids: [requirement.id],
    implementation_paths: ['src/quota.ts'],
    implementation_symbols: ['enforceQuota'],
  })
  assert.equal(first.validation.evidence_id, first.evidence.id)
  assert.equal(first.validation.task_revision, 3)
  assert.equal(first.evidence.state.tree_digest, state.tree_digest)
})

test('forged or stale validation cannot leave partial truth records', () => {
  const assessment = assessCheckResult(check, result)
  const response = {
    request_id: request.request_id, check_id: check.check_id, status: result.status, exit_code: result.exit_code,
    evidence_eligible: assessment.evidence_eligible, maximum_strength: assessment.maximum_strength,
    proof_semantics: check.proof_semantics, binding: assessment.binding, workspace_digest: state.tree_digest,
    observations, limitations: assessment.limitations,
  }
  const binding = bindRequirementProof({
    requirement, request, response, workspace_digest: state.tree_digest,
    binding_basis: 'controller_semantic_match', now: () => new Date('2026-09-06T12:01:00.000Z'),
  })
  const registry = new EvidenceRegistry({ sessionId: 'ses_author_bridge_stale', state })
  const common = {
    registry, task: { task_id: `task_${'f'.repeat(24)}`, revision: 3 }, requirement, request, response,
    check, result, observations, now: () => new Date('2026-09-06T12:01:00.000Z'),
  } as const

  assert.throws(() => recordAuthorRequirementEvidence({ ...common, validation: { ...binding.record } }), /controller-produced/)
  assert.equal(registry.snapshot().revision, 0)

  registry.observeState({
    ...state,
    tree_digest: digest('9'),
    relevant_file_digests: { 'src/quota.ts': digest('8') },
    observed_at: '2026-09-06T12:02:00.000Z',
  })
  const revisionAfterStateChange = registry.snapshot().revision
  assert.throws(() => recordAuthorRequirementEvidence({ ...common, validation: binding.record }), /stale/i)
  assert.equal(registry.snapshot().revision, revisionAfterStateChange)
  assert.deepEqual(registry.snapshot().evidence, [])
  assert.deepEqual(registry.snapshot().claims, [])
})

test('registry transaction rolls proof promotion back when the session update fails', () => {
  const registry = new EvidenceRegistry({ sessionId: 'ses_author_atomic', state })
  assert.throws(() => registry.transaction(() => {
    registry.addEvidence(evidenceSchema.parse({
      id: 'ev_atomic', type: 'test_execution', trust_domain: 'critique_executed', claim: 'temporary proof',
      command: 'pnpm test', exit_code: 0, cwd: '.', duration_ms: 1, output_digest: digest('7'),
      state, relevant_paths: ['src/quota.ts'], dependency_paths: [], created_by: 'critique',
      created_at: '2026-09-06T12:01:00.000Z',
    }))
    throw new Error('session update failed')
  }), /session update failed/)
  assert.equal(registry.snapshot().revision, 0)
  assert.deepEqual(registry.snapshot().evidence, [])
})
