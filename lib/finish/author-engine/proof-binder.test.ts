import assert from 'node:assert/strict'
import test from 'node:test'

import { checkRequestSchema } from '@critique/protocol'

import { bindRequirementProof } from './proof-binder.ts'
import { compileAuthorTask } from './task-compiler.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}` as const
const requirement = compileAuthorTask({ intent: 'Add quota enforcement.', acceptance_criteria: [] }).requirements[0]!

function request(overrides: Record<string, unknown> = {}) {
  return checkRequestSchema.parse({
    schema_version: 'critique.check-request.v1',
    request_id: 'chkreq_proof_test',
    capability: 'test.focused',
    operation: 'run',
    target: { paths: ['src/quota.ts'], contract_ids: [requirement.id] },
    purpose: 'Prove quota enforcement behavior.',
    ...overrides,
  })
}

function response(overrides: Record<string, unknown> = {}) {
  return {
    request_id: 'chkreq_proof_test',
    check_id: 'chk_proof_test',
    status: 'completed' as const,
    exit_code: 0,
    evidence_eligible: true,
    maximum_strength: 'E3_BEHAVIORAL_REPRODUCTION' as const,
    proof_semantics: 'repository_test' as const,
    binding: 'valid' as const,
    workspace_digest: digest('a'),
    observations: [],
    limitations: [],
    ...overrides,
  }
}

test('a green typecheck cannot certify a behavioral requirement', () => {
  const binding = bindRequirementProof({
    requirement,
    request: request({ capability: 'typecheck.native', target: { paths: ['src/quota.ts'], contract_ids: [requirement.id] } }),
    response: response({ proof_semantics: 'structural_presence', maximum_strength: 'E2_STRUCTURAL_TRACE' }),
    workspace_digest: digest('a'),
    binding_basis: 'explicit_contract_target',
  })
  assert.equal(binding.sufficient, false)
  assert.equal(binding.record.qualification, 'supporting')
  assert.match(binding.record.reasons.join(' '), /not accepted|capability/i)
})

test('an author contract id with no semantic target edge remains supporting evidence', () => {
  const binding = bindRequirementProof({
    requirement,
    request: request({ target: { contract_ids: [requirement.id] } }),
    response: response(),
    workspace_digest: digest('a'),
    binding_basis: 'explicit_contract_target',
  })
  assert.equal(binding.sufficient, false)
  assert.equal(binding.record.result, 'failed')
  assert.match(binding.record.binding_reasons.join(' '), /semantic edge/i)
})

test('a controller-observed focused test qualifies at the exact live digest', () => {
  const binding = bindRequirementProof({
    requirement,
    request: request(),
    response: response({
      observations: [{
        schema_version: 'critique.tool-observation.v1',
        observation_id: 'obs_quota_test',
        check_id: 'chk_proof_test',
        kind: 'test_result',
        severity: 'info',
        message: 'quota enforcement test passed',
        path: 'src/quota.ts',
        fingerprint: digest('c'),
        metadata: { test_id: 'quota.test.ts' },
      }],
    }),
    workspace_digest: digest('a'),
    binding_basis: 'controller_semantic_match',
  })
  assert.equal(binding.sufficient, true)
  assert.equal(binding.record.qualification, 'qualifying')
  assert.equal(binding.record.workspace_digest, digest('a'))
  assert.deepEqual(binding.record.targeted_paths, ['src/quota.ts'])
})

test('controller proof receipts are immutable after they are branded', () => {
  const binding = bindRequirementProof({
    requirement,
    request: request(),
    response: response({
      observations: [{
        schema_version: 'critique.tool-observation.v1',
        observation_id: 'obs_quota_frozen',
        check_id: 'chk_proof_test',
        kind: 'test_result', severity: 'info',
        message: 'quota enforcement test passed', path: 'src/quota.ts', fingerprint: digest('f'),
      }],
    }),
    workspace_digest: digest('a'),
    binding_basis: 'controller_semantic_match',
  })
  assert.equal(Object.isFrozen(binding.record), true)
  assert.equal(Object.isFrozen(binding.record.targeted_paths), true)
  assert.throws(() => {
    ;(binding.record.targeted_paths as string[]).push('untrusted.ts')
  }, TypeError)
})

test('a proof captured before the current state is rejected as stale', () => {
  const binding = bindRequirementProof({
    requirement,
    request: request(),
    response: response({
      observations: [{
        schema_version: 'critique.tool-observation.v1',
        observation_id: 'obs_quota_test_stale',
        check_id: 'chk_proof_test',
        kind: 'test_result',
        severity: 'info',
        message: 'quota enforcement test passed',
        path: 'src/quota.ts',
        fingerprint: digest('d'),
      }],
    }),
    workspace_digest: digest('b'),
    binding_basis: 'controller_semantic_match',
  })
  assert.equal(binding.sufficient, false)
  assert.match(binding.record.reasons.join(' '), /different workspace/i)
})

test('a response from another request or resolved check is not qualifying evidence', () => {
  const binding = bindRequirementProof({
    requirement,
    request: request(),
    response: response({
      request_id: 'chkreq_other_request',
      observations: [{
        schema_version: 'critique.tool-observation.v1',
        observation_id: 'obs_wrong_check',
        check_id: 'chk_other_check',
        kind: 'test_result', severity: 'info',
        message: 'quota enforcement test passed', path: 'src/quota.ts', fingerprint: digest('g'),
      }],
    }),
    workspace_digest: digest('a'),
    binding_basis: 'controller_semantic_match',
  })
  assert.equal(binding.sufficient, false)
  assert.match(binding.record.reasons.join(' '), /request identity|different resolved check/i)
})
