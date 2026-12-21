import assert from 'node:assert/strict'
import test from 'node:test'

import type { EvidenceRegistrySnapshot } from './evidence-registry.ts'
import { buildCompletionProof } from './completion-proof.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}` as const
const state = {
  tree_digest: digest('a'), base_sha: 'b'.repeat(40), candidate_sha: 'b'.repeat(40),
  relevant_file_digests: { 'src/auth.ts': digest('c') }, env_digest: null, observed_at: '2026-08-07T00:00:00.000Z',
}
const independent = {
  author_harness: 'codex', author_model: 'gpt-author', review_model: 'claude-reviewer', verifier_model: 'gemini-verifier',
  conversation: 'fresh' as const, workspace: 'reset' as const, evidence_execution: 'independent' as const,
  model_relation: { reviewer: 'different_family' as const, verifier: 'different_family' as const },
}

function registry(trust: 'critique_executed' | 'author_supplied' = 'critique_executed'): EvidenceRegistrySnapshot {
  const author = trust === 'author_supplied'
  return {
    schema_version: 'critique.evidence-registry.v1', session_id: 'ses_test', revision: 1, state,
    evidence: [
      {
        id: 'ev_criterion', type: author ? 'author_assertion' : 'test_execution', trust_domain: trust,
        claim: 'Non-owners are denied.', ...(author ? {} : { command: 'node --test auth', exit_code: 0, output_digest: digest('d') }),
        state, relevant_paths: ['src/auth.ts'], dependency_paths: [], reproduced_by: [], created_by: author ? 'author' : 'critique', created_at: state.observed_at,
      },
      {
        id: 'ev_regression', type: 'test_execution', trust_domain: 'critique_executed', claim: 'Regression tests pass.',
        command: 'node --test', exit_code: 0, output_digest: digest('e'), state, relevant_paths: ['src/auth.ts'], dependency_paths: [],
        reproduced_by: [], created_by: 'critique', created_at: state.observed_at,
      },
    ],
    claims: [{
      id: 'cl_auth', text: 'Non-owners are denied.', importance: 'high', source: author ? 'author' : 'critique',
      target: { files: ['src/auth.ts'], criteria: ['Non-owners are denied'] }, status: 'confirmed', evidence_ids: ['ev_criterion'], blocked_by_decision_ids: [],
    }],
    decisions: [], findings: [],
  }
}

test('current independent criterion and regression evidence can produce COMPLETE', () => {
  const proof = buildCompletionProof({
    runId: 'run_complete', registry: registry(), criteria: [{ text: 'Non-owners are denied' }],
    regressionEvidenceIds: ['ev_regression'], independence: independent,
  })
  assert.equal(proof.verdict, 'COMPLETE')
  assert.equal(proof.criteria[0]?.status, 'VERIFIED')
})

test('author-supplied evidence can never produce a done claim', () => {
  const proof = buildCompletionProof({
    runId: 'run_author', registry: registry('author_supplied'), criteria: [{ text: 'Non-owners are denied' }],
    regressionEvidenceIds: ['ev_regression'], independence: independent,
  })
  assert.equal(proof.verdict, 'INCOMPLETE')
  assert.equal(proof.criteria[0]?.status, 'UNVERIFIED')
})

test('an explicit human decision boundary produces conditional completion only with regression evidence', () => {
  const value = registry()
  value.claims = []
  value.decisions = [{
    id: 'dec_auth_policy', question: 'Should admins bypass ownership?', why_it_blocks_verification: 'Expected behavior is ambiguous.',
    options: [{ label: 'Allow', consequence: 'Admins bypass.', risk: 'Broader access.' }, { label: 'Deny', consequence: 'Ownership applies.', risk: 'Admin workflow changes.' }],
    recommendation: 'Deny', affected_criteria: ['Non-owners are denied'], risk_if_unanswered: 'Completion cannot be asserted.', status: 'open',
  }]
  const proof = buildCompletionProof({
    runId: 'run_conditional', registry: value, criteria: [{ text: 'Non-owners are denied' }],
    regressionEvidenceIds: ['ev_regression'], independence: independent,
  })
  assert.equal(proof.verdict, 'CONDITIONALLY_COMPLETE')
  assert.deepEqual(proof.decisions_needed, ['dec_auth_policy'])
})

test('missing infrastructure returns UNVERIFIABLE rather than success', () => {
  const value = registry()
  value.claims = []
  const proof = buildCompletionProof({
    runId: 'run_unverifiable', registry: value, criteria: [{ text: 'Non-owners are denied' }],
    independence: independent, infrastructureBlocker: 'The test database was unavailable.',
  })
  assert.equal(proof.verdict, 'UNVERIFIABLE')
  assert.match(proof.honest_summary, /could not produce/i)
})
