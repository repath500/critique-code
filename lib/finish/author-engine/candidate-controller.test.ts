import assert from 'node:assert/strict'
import test from 'node:test'

import { AuthorCandidateController, type AuthorCandidateRecord } from './candidate-controller.ts'

function candidate(overrides: Partial<AuthorCandidateRecord> = {}): AuthorCandidateRecord {
  return {
    candidate_id: 'rpcand_aaaaaaaaaaaaaaaaaaaaaaaa',
    base_workspace_digest: `sha256:${'a'.repeat(64)}`,
    patch_digest: `sha256:${'b'.repeat(64)}`,
    changed_paths: ['src/value.ts'],
    file_digests: { 'src/value.ts': `sha256:${'c'.repeat(64)}` },
    requirement_coverage: { req_one: 'qualifying' },
    regressions: [], risk_score: 1, limitations: [], ...overrides,
  }
}

test('candidate selection uses hard evidence gates before deterministic tie-breakers', () => {
  const controller = new AuthorCandidateController({} as never)
  const chosen = controller.choose([
    candidate({ candidate_id: 'rpcand_bbbbbbbbbbbbbbbbbbbbbbbb', risk_score: 2 }),
    candidate({ candidate_id: 'rpcand_cccccccccccccccccccccccc', risk_score: 1, changed_paths: ['src/value.ts', 'tests/value.test.ts'] }),
    candidate({ candidate_id: 'rpcand_dddddddddddddddddddddddd', regressions: ['regression'] }),
    candidate({ candidate_id: 'rpcand_eeeeeeeeeeeeeeeeeeeeeeee', requirement_coverage: { req_one: 'supporting' } }),
  ])
  assert.equal(chosen?.candidate_id, 'rpcand_cccccccccccccccccccccccc')
})

test('candidate controller rejects vacuous empty coverage, stale bases, and unknown-price tie wins', () => {
  const controller = new AuthorCandidateController({} as never)
  assert.equal(controller.choose([candidate({ requirement_coverage: {} })]), undefined)
  assert.equal(controller.choose([
    candidate({ candidate_id: 'rpcand_stale', base_workspace_digest: `sha256:${'f'.repeat(64)}` }),
  ], { base_workspace_digest: `sha256:${'a'.repeat(64)}` }), undefined)
  assert.equal(controller.choose([
    candidate({ requirement_coverage: { req_one: 'qualifying' } }),
  ], { expected_requirements: ['req_one', 'req_two'] }), undefined)
  const pricedTie = controller.choose([
    candidate({ candidate_id: 'rpcand_aaaa_unknown_cost', cost_usd: undefined }),
    candidate({ candidate_id: 'rpcand_zzzz_known_cost', cost_usd: 0.05 }),
  ])
  assert.equal(pricedTie?.candidate_id, 'rpcand_zzzz_known_cost')
})

test('candidate controller can be disposed even when no leases were allocated', async () => {
  const controller = new AuthorCandidateController({} as never)
  await controller.dispose()
})
