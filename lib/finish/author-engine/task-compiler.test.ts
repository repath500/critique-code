import assert from 'node:assert/strict'
import test from 'node:test'

import { compileAuthorTask } from './task-compiler.ts'

test('task compiler decomposes explicitly enumerated surfaces without inventing blockers', () => {
  const compiled = compileAuthorTask({
    intent: 'Add get_value across storage, FSM and scene APIs; preserve existing value behaviour.',
    acceptance_criteria: [],
  })
  assert.deepEqual(compiled.requirements.map((requirement) => requirement.description), [
    'Add get_value in storage.',
    'Add get_value in FSM.',
    'Add get_value in scene.',
    'preserve existing value behaviour.',
  ])
  assert.deepEqual(compiled.invariants, ['preserve existing value behaviour.'])
  assert.deepEqual(compiled.derived_hypotheses, [
    'Inspect storage and its direct consumers before implementation.',
    'Inspect FSM and its direct consumers before implementation.',
    'Inspect scene and its direct consumers before implementation.',
  ])
})

test('provided acceptance criteria remain the only blocking requirements', () => {
  const compiled = compileAuthorTask({
    intent: 'Implement something broad and investigate nearby callers.',
    acceptance_criteria: ['Expose the public endpoint.'],
  })
  assert.deepEqual(compiled.requirements.map((requirement) => requirement.description), ['Expose the public endpoint.'])
  assert.deepEqual(compiled.derived_hypotheses, [])
  assert.deepEqual(compiled.proof_plan.map((item) => item.expected_observation), [
    'Demonstrate required outcome: Expose the public endpoint.',
  ])
})

test('explicit preservation clauses in intent survive alongside partial acceptance criteria (Probe A2)', () => {
  const compiled = compileAuthorTask({
    intent: 'Add CSV export and preserve JSON compatibility.',
    acceptance_criteria: ['CSV contains a header.'],
  })
  assert.deepEqual(compiled.explicit_requirements, ['CSV contains a header.'])
  assert.deepEqual(compiled.invariants, ['preserve JSON compatibility.'])
  assert.equal(compiled.invariant_records[0]?.provenance.source, 'intent')
  assert.equal(compiled.preservation_reconciliation[0]?.disposition, 'from_intent_alongside_partial_criteria')
  assert.deepEqual(compiled.requirements[0]?.symbols, [])

  // No duplicate when the same preservation clause is already in acceptance criteria.
  const deduped = compileAuthorTask({
    intent: 'Add CSV export and preserve JSON compatibility.',
    acceptance_criteria: ['CSV contains a header.', 'Preserve JSON compatibility.'],
  })
  assert.equal(deduped.invariants.length, 1)

  // Examples mode unions explicit examples with decomposed intent clauses.
  const examples = compileAuthorTask({
    intent: 'Add CSV export and preserve JSON compatibility.',
    acceptance_criteria: ['CSV contains a header.'],
    acceptance_mode: 'examples',
  })
  assert.deepEqual(examples.explicit_requirements, [
    'CSV contains a header.',
    'Add CSV export',
    'preserve JSON compatibility.',
  ])

  // Code identifiers (backticked, camelCase, snake_case) still extract cleanly without English prose noise.
  const withSymbols = compileAuthorTask({
    intent: 'Add `getValue` and format_csv_row across exportHandler.',
    acceptance_criteria: [],
  })
  assert.deepEqual(withSymbols.requirements[0]?.symbols, ['getValue', 'format_csv_row', 'exportHandler'])
})
