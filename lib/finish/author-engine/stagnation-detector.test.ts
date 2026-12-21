import assert from 'node:assert/strict'
import test from 'node:test'

import {
  classifyCheckFailure,
  createAuthorLoopState,
  isAuthorLoopState,
  normalizeFailureMessage,
  recordLoopCheckFailure,
  recordLoopMutation,
  recordLoopReadActivity,
} from './stagnation-detector.ts'

const d = (c: string) => `sha256:${c.repeat(64)}`

test('oscillation detector flags repeated A -> B -> A cycles and ignores undo/rollback', () => {
  let state = createAuthorLoopState()
  assert.equal(isAuthorLoopState(state), true)

  // First A -> B -> A revert is normal workflow (no escalation yet).
  state = recordLoopMutation(state, { digest: d('a'), source: 'author_write', paths: ['src/x.ts'] }).state
  state = recordLoopMutation(state, { digest: d('b'), source: 'author_write', paths: ['src/x.ts'] }).state
  const firstRevert = recordLoopMutation(state, { digest: d('a'), source: 'author_write', paths: ['src/x.ts'] })
  assert.equal(firstRevert.verdict.kind, 'ok')

  // Second revisit escalates to oscillation.
  state = recordLoopMutation(firstRevert.state, { digest: d('b'), source: 'author_write', paths: ['src/x.ts'] }).state
  const secondRevert = recordLoopMutation(state, { digest: d('a'), source: 'author_write', paths: ['src/x.ts'] })
  assert.equal(secondRevert.verdict.kind, 'oscillation')
  assert.match(secondRevert.verdict.kind === 'oscillation' ? secondRevert.verdict.steering_prompt : '', /oscillation/i)

  // Undo/rollback never triggers oscillation.
  const undo = recordLoopMutation(secondRevert.state, { digest: d('b'), source: 'undo', paths: ['src/x.ts'] })
  assert.equal(undo.verdict.kind, 'ok')
})

test('per-path oscillation catches file-level A -> B -> A even when other files change in between', () => {
  let state = createAuthorLoopState()
  state = recordLoopMutation(state, { digest: d('1'), source: 'author_write', path_digests: { 'src/retry.ts': 'fA' } }).state
  state = recordLoopMutation(state, { digest: d('2'), source: 'author_write', path_digests: { 'src/retry.ts': 'fB' } }).state
  state = recordLoopMutation(state, { digest: d('3'), source: 'author_write', path_digests: { 'src/retry.ts': 'fA' } }).state
  state = recordLoopMutation(state, { digest: d('4'), source: 'author_write', path_digests: { 'src/retry.ts': 'fB' } }).state
  const fifth = recordLoopMutation(state, { digest: d('5'), source: 'author_write', path_digests: { 'src/retry.ts': 'fA' } })
  assert.equal(fifth.verdict.kind, 'oscillation')
  assert.deepEqual(fifth.verdict.kind === 'oscillation' ? fifth.verdict.paths : [], ['src/retry.ts'])
})

test('failure signature repeats across distinct digests escalate while same-digest reruns and infra failures stay distinct', () => {
  assert.equal(
    normalizeFailureMessage('AssertionError at /Users/dev/repo/foo.ts:12:3 after 42ms'),
    normalizeFailureMessage('AssertionError at /Users/dev/repo/foo.ts:88:9 after 99ms'),
  )
  let state = createAuthorLoopState()
  const first = recordLoopCheckFailure(state, {
    workspace_digest: d('a'),
    capability: 'test.focused',
    status: 'completed',
    exit_code: 1,
    output_summary: 'AssertionError at /Users/dev/repo/foo.ts:12:3: expected 1 got 4',
  })
  assert.equal(first.verdict.kind, 'ok')

  // Re-running on the same digest does not count as a second equivalent edit.
  const sameDigest = recordLoopCheckFailure(first.state, {
    workspace_digest: d('a'),
    capability: 'test.focused',
    status: 'completed',
    exit_code: 1,
    output_summary: 'AssertionError at /Users/dev/repo/foo.ts:12:3: expected 1 got 4',
  })
  assert.equal(sameDigest.verdict.kind, 'ok')

  // Repeating after a new edit (distinct digest) flags repeat_failure.
  const secondEdit = recordLoopCheckFailure(sameDigest.state, {
    workspace_digest: d('b'),
    capability: 'test.focused',
    status: 'completed',
    exit_code: 1,
    output_summary: 'AssertionError at /Users/dev/repo/foo.ts:40:7: expected 1 got 4',
  })
  assert.equal(secondEdit.verdict.kind, 'repeat_failure')

  // Infrastructure/timeout failures classify separately and never increment repeat_failure.
  const infra = classifyCheckFailure({ capability: 'test.focused', status: 'wall_timeout', exit_code: 124 })
  assert.equal(infra.is_infra, true)
  const infraVerdict = recordLoopCheckFailure(secondEdit.state, {
    workspace_digest: d('c'),
    capability: 'test.focused',
    status: 'wall_timeout',
    exit_code: 124,
  })
  assert.equal(infraVerdict.verdict.kind, 'infra_failure')
})

test('low-information read tracking escalates on repeated reads and resets on requirement progress', () => {
  let state = createAuthorLoopState()
  state = recordLoopReadActivity(state, { fact_key: 'read:src/a.ts:1-20', requirement_status_hash: 'h1', threshold: 2 }).state
  const repeat1 = recordLoopReadActivity(state, { fact_key: 'read:src/a.ts:1-20', requirement_status_hash: 'h1', threshold: 2 })
  assert.equal(repeat1.verdict.kind, 'ok')
  const repeat2 = recordLoopReadActivity(repeat1.state, { fact_key: 'read:src/a.ts:1-20', requirement_status_hash: 'h1', threshold: 2 })
  assert.equal(repeat2.verdict.kind, 'low_information')

  const progressed = recordLoopReadActivity(repeat2.state, { fact_key: 'read:src/a.ts:1-20', requirement_status_hash: 'h2', threshold: 2 })
  assert.equal(progressed.verdict.kind, 'ok')
})
