import assert from 'node:assert/strict'
import test from 'node:test'

import { classifyTurnFailure, decideNextAuthorTurn } from './turn-scheduler.ts'

test('conditional turn scheduler finalizes immediately when candidate passes validation', () => {
  const decision = decideNextAuthorTurn({
    expected_effect: 'mutation_required',
    turns_used: 1,
    max_turns: 8,
    stop_reason: 'complete',
    mutated_paths: ['src/health.ts'],
    requirements: [{ id: 'req_1', description: 'Health export exists.', status: 'validated' }],
    validation_ran: true,
    validation_passed: true,
  })
  assert.equal(decision.action, 'finalize')
})

test('conditional turn scheduler validates a new candidate before issuing another prompt', () => {
  const decision = decideNextAuthorTurn({
    expected_effect: 'mutation_required',
    turns_used: 1,
    max_turns: 8,
    stop_reason: 'complete',
    mutated_paths: ['src/health.ts'],
    requirements: [{ id: 'req_1', description: 'Health export exists.', status: 'pending' }],
    validation_ran: false,
  })
  assert.equal(decision.action, 'validate')
})

test('conditional turn scheduler builds a compact packet with only unresolved requirements', () => {
  const decision = decideNextAuthorTurn({
    expected_effect: 'mutation_required',
    turns_used: 1,
    max_turns: 4,
    stop_reason: 'complete',
    mutated_paths: ['src/health.ts'],
    requirements: [
      { id: 'req_1', description: 'Health export exists.', status: 'validated' },
      { id: 'req_2', description: 'Status export exists.', status: 'failed', failure: 'Status export is absent.' },
    ],
    validation_ran: true,
    validation_passed: false,
  })
  assert.equal(decision.action, 'continue')
  if (decision.action === 'continue') {
    assert.match(decision.prompt, /Status export exists\./)
    assert.match(decision.prompt, /Status export is absent\./)
    assert.doesNotMatch(decision.prompt, /Health export exists\./)
  }
})

test('repeated unchanged failure triggers one bounded recovery then stops', () => {
  const base = {
    expected_effect: 'mutation_required' as const,
    turns_used: 2,
    max_turns: 8,
    stop_reason: 'complete' as const,
    mutated_paths: ['src/health.ts'],
    workspace_digest: 'sha256:aaa',
    previous_workspace_digest: 'sha256:aaa',
    requirements: [{ id: 'req_1', description: 'Health export exists.', status: 'failed', failure: 'Assertion failed' }],
    validation_ran: true,
    validation_passed: false,
    last_failure_signature: 'sig_1',
    previous_failure_signature: 'sig_1',
  }
  const first = decideNextAuthorTurn({ ...base, recovery_attempts: 0 })
  assert.equal(first.action, 'recover')
  if (first.action === 'recover') assert.equal(first.classification, 'implementation')

  const second = decideNextAuthorTurn({ ...base, recovery_attempts: 1 })
  assert.equal(second.action, 'stop')
  if (second.action === 'stop') assert.equal(second.status, 'blocked')
})

test('unchanged setup or permission blockers stop immediately without burning turns', () => {
  const setup = decideNextAuthorTurn({
    expected_effect: 'mutation_required',
    turns_used: 1,
    max_turns: 8,
    stop_reason: 'complete',
    mutated_paths: ['src/health.ts'],
    workspace_digest: 'sha256:aaa',
    previous_workspace_digest: 'sha256:aaa',
    requirements: [{ id: 'req_1', description: 'Tests pass.', status: 'failed', failure: 'Cannot find module missing-dep' }],
    validation_ran: true,
    validation_passed: false,
  })
  assert.equal(setup.action, 'stop')
  if (setup.action === 'stop') assert.equal(setup.status, 'blocked')

  const permission = decideNextAuthorTurn({
    expected_effect: 'mutation_required',
    turns_used: 1,
    max_turns: 8,
    stop_reason: 'complete',
    mutated_paths: ['src/health.ts'],
    requirements: [{ id: 'req_1', description: 'Tests pass.', status: 'failed', failure: 'EACCES: permission denied' }],
    validation_ran: true,
    validation_passed: false,
  })
  assert.equal(permission.action, 'stop')
  if (permission.action === 'stop') assert.equal(permission.status, 'blocked')
})

test('cancelled, deadline, budget, and approval states stop with zero further model turns', () => {
  const base = {
    expected_effect: 'mutation_required' as const,
    turns_used: 1,
    max_turns: 8,
    mutated_paths: [],
    requirements: [{ id: 'req_1', description: 'Fix bug.', status: 'pending' }],
  }
  assert.deepEqual(decideNextAuthorTurn({ ...base, cancelled: true }).action, 'stop')
  assert.equal(decideNextAuthorTurn({ ...base, deadline_exceeded: true }).action, 'stop')
  assert.equal(decideNextAuthorTurn({ ...base, budget_exhausted: true }).action, 'stop')
  assert.equal(decideNextAuthorTurn({ ...base, approval_required: true }).action, 'stop')
})

test('classifyTurnFailure distinguishes failure classes', () => {
  assert.equal(classifyTurnFailure('EACCES: permission denied'), 'permission')
  assert.equal(classifyTurnFailure('Cannot find module vitest'), 'setup')
  assert.equal(classifyTurnFailure('Source file changed after capture: digest mismatch'), 'stale_edit')
  assert.equal(classifyTurnFailure('Request timed out (503)'), 'flaky')
  assert.equal(classifyTurnFailure('Expected 2 to equal 3'), 'implementation')
})
