import assert from 'node:assert/strict'
import test from 'node:test'

import { AuthorPhaseMachine, guardAuthorPhaseTransition, nextAuthorPhase, transitionAuthorPhaseChecked } from './phase-machine.ts'

const ready = {
  explicit_requirements: 1,
  mapped_requirements: 1,
  accepted_plan: true,
  mutation_observed: true,
  already_satisfied: false,
  all_requirements_validated: true,
  regression_clear: true,
  review_complete: true,
  blocking_findings: 0,
  repair_verified: true,
  workspace_current: true,
}

test('phase transitions are deterministic and preserve a flexible in-phase author', () => {
  const machine = new AuthorPhaseMachine()
  assert.equal(machine.transition('intake_complete'), 'EXPLORE')
  assert.equal(machine.transition('exploration_complete'), 'PLAN')
  assert.equal(machine.transition('plan_accepted'), 'IMPLEMENT')
  assert.equal(machine.transition('validation_requested'), 'VALIDATE')
  assert.equal(machine.transition('validation_passed'), 'REVIEW')
  assert.equal(machine.transition('review_complete'), 'FINAL_VERIFY')
  assert.equal(machine.transition('final_verify'), 'FINAL_VERIFY')
  assert.equal(nextAuthorPhase('REVIEW', 'repair_required'), 'REPAIR')
})

test('exit guards reject skipped evidence and accept complete controller facts', () => {
  const blocked = guardAuthorPhaseTransition('PLAN', 'plan_accepted', { ...ready, accepted_plan: false })
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.guard_results.accepted_plan, false)
  assert.throws(() => transitionAuthorPhaseChecked({ current: 'VALIDATE', event: 'validation_passed', facts: { ...ready, all_requirements_validated: false } }), /all_requirements_validated/)

  const allowed = transitionAuthorPhaseChecked({ current: 'FINAL_VERIFY', event: 'complete', facts: ready })
  assert.equal(allowed.phase, 'FINAL_VERIFY')
  assert.equal(allowed.guard.allowed, true)
})

test('invalid event edges fail instead of silently skipping a phase', () => {
  assert.throws(() => nextAuthorPhase('INTAKE', 'complete'), /cannot consume event/i)
  const result = guardAuthorPhaseTransition('REPAIR', 'repair_applied', { ...ready, repair_verified: false })
  assert.equal(result.allowed, false)
  assert.equal(result.guard_results.verified_repair, false)
})

test('review cannot reach final verification without current requirement proof', () => {
  const result = guardAuthorPhaseTransition('REVIEW', 'review_complete', {
    ...ready,
    all_requirements_validated: false,
  })
  assert.equal(result.allowed, false)
  assert.equal(result.guard_results.all_requirements_validated, false)
})
