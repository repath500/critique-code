import assert from 'node:assert/strict'
import test from 'node:test'

import { createAuthorCycleState, recordAuthorCycle } from './cycle-budget.ts'

test('task-wide cycle budgets stop repeated reviews and repairs deterministically', () => {
  let state = createAuthorCycleState({ max_author_turns: 4, max_review_cycles: 2, max_repair_attempts_per_finding: 1 })
  state = recordAuthorCycle(state, { kind: 'review' }).state
  state = recordAuthorCycle(state, { kind: 'review' }).state
  const reviewBlocked = recordAuthorCycle(state, { kind: 'review' })
  assert.equal(reviewBlocked.allowed, false)
  assert.equal(reviewBlocked.state.stop_reason, 'review_cycle_budget')
  assert.equal(reviewBlocked.state.usage.review_cycles, 2)

  state = createAuthorCycleState({ max_author_turns: 4, max_review_cycles: 2, max_repair_attempts_per_finding: 1 })
  state = recordAuthorCycle(state, { kind: 'repair', finding_ids: ['f_a', 'f_b'] }).state
  const repairBlocked = recordAuthorCycle(state, { kind: 'repair', finding_ids: ['f_a'] })
  assert.equal(repairBlocked.allowed, false)
  assert.equal(repairBlocked.state.stop_reason, 'repair_attempt_budget')
  assert.deepEqual(repairBlocked.state.usage.repair_attempts_by_finding, { f_a: 1, f_b: 1 })
})

test('restored cycle state preserves spent budget and cannot be reset by new defaults', () => {
  let state = createAuthorCycleState({ max_author_turns: 1, max_review_cycles: 3, max_repair_attempts_per_finding: 2 })
  state = recordAuthorCycle(state, { kind: 'author_turn' }).state
  const restored = createAuthorCycleState(undefined, JSON.parse(JSON.stringify(state)))
  const blocked = recordAuthorCycle(restored, { kind: 'author_turn' })
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.state.usage.author_turns, 1)
  assert.equal(blocked.state.stop_reason, 'author_turn_budget')
})
