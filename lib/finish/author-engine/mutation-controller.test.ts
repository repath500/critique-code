import assert from 'node:assert/strict'
import test from 'node:test'

import { AuthorMutationController } from './mutation-controller.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}` as const
function state(digestValue: `sha256:${string}`, paths: string[] = []) {
  return {
    digest: digestValue,
    changed_paths: paths,
    candidate_sha: 'candidate',
    captured_at: '2026-09-05T12:00:00.000Z',
    path_digests: Object.fromEntries(paths.map((path) => [path, digestValue])),
  }
}

test('mutation ledger increments only on a digest change and preserves source/paths', async () => {
  const records: string[] = []
  const controller = new AuthorMutationController({
    initial_state: state(digest('a')),
    now: () => new Date('2026-09-05T12:00:00.000Z'),
    on_mutation: (record) => { records.push(record.mutation_id) },
  })
  const noop = await controller.recordMutation({
    source: 'author_write', before: state(digest('a')), after: state(digest('a')), requested_paths: ['same.ts'],
  })
  assert.equal(noop.changed, false)
  assert.equal(noop.state_sequence, 0)
  assert.deepEqual(records, [])

  const changed = await controller.recordMutation({
    source: 'author_exec', before: state(digest('a')), after: state(digest('b'), ['src/new.ts']), requested_paths: ['src/new.ts'], reversible_batch_id: 'batch_1',
  })
  assert.equal(changed.changed, true)
  assert.equal(changed.state_sequence, 1)
  assert.equal(changed.source, 'author_exec')
  assert.deepEqual(changed.actual_paths, ['src/new.ts'])
  assert.equal(changed.reversible_batch_id, 'batch_1')
  assert.equal(records.length, 1)
  assert.equal(controller.state().digest, digest('b'))
})

test('external reconciliation never turns a pre-existing path into an author path', async () => {
  const controller = new AuthorMutationController({ initial_state: state(digest('a'), ['user.ts']) })
  const record = await controller.reconcile(state(digest('b'), ['user.ts']), 'external')
  assert.equal(record.source, 'external')
  assert.deepEqual(record.actual_paths, ['user.ts'])
  assert.equal(controller.sequence(), 1)
})

test('stale mutation records fail closed and cannot replace the live state', async () => {
  const controller = new AuthorMutationController({ initial_state: state(digest('a')) })
  await assert.rejects(() => controller.recordMutation({
    source: 'author_write',
    before: state(digest('stale')),
    after: state(digest('b'), ['src/new.ts']),
    requested_paths: ['src/new.ts'],
  }), /stale workspace state/i)
  assert.equal(controller.state().digest, digest('a'))
  assert.equal(controller.sequence(), 0)
})

test('downstream acknowledgement failure leaves the mutation state retryable', async () => {
  let failures = 1
  const sequences: number[] = []
  const controller = new AuthorMutationController({
    initial_state: state(digest('a')),
    on_mutation: (record) => {
      sequences.push(record.state_sequence)
      if (failures > 0) {
        failures -= 1
        throw new Error('coordinator unavailable')
      }
    },
  })
  const before = state(digest('a'))
  const after = state(digest('b'), ['new.ts'])
  await assert.rejects(controller.recordMutation({ source: 'author_write', before, after }), /coordinator unavailable/)
  assert.equal(controller.sequence(), 0)
  assert.equal(controller.state().digest, digest('a'))
  const retried = await controller.recordMutation({ source: 'author_write', before, after })
  assert.equal(retried.state_sequence, 1)
  assert.deepEqual(sequences, [1, 1])
  assert.equal(controller.state().digest, digest('b'))
})
