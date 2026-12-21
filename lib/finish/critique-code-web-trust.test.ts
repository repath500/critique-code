import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NONE_PROMOTED_COPY,
  TRUST_LEGEND,
  classifyWebTrust,
  deriveShipGate,
  reviewCardTrust,
  trustHint,
  trustLabel,
  type WebTrustKind,
} from './critique-code-web-trust.ts'
import { deriveSessionTaskView } from './critique-code-session-view.ts'

const AUTHOR_KINDS: readonly WebTrustKind[] = [
  'author_chat',
  'thinking',
  'tool',
  'worker',
  'sidecar',
  'exec',
  'terminal',
]

function step(state: ReturnType<typeof deriveShipGate>, id: 'implement' | 'review' | 'repair' | 'ship') {
  const found = state.steps.find((entry) => entry.id === id)
  assert.ok(found, `missing ${id} step`)
  return found
}

test('author output is Not Evidence; controller output is Evidence', () => {
  for (const kind of AUTHOR_KINDS) {
    const trust = classifyWebTrust(kind)
    assert.equal(trust, 'unverified')
    assert.equal(trustLabel(trust), 'Not Evidence')
    assert.match(trustHint(trust), /not Evidence/)
  }

  assert.equal(classifyWebTrust('review_finding'), 'evidence')
  assert.equal(classifyWebTrust('named_check'), 'evidence')
  assert.equal(classifyWebTrust('controller_note'), 'evidence')
  assert.equal(trustLabel('evidence'), 'Evidence')
})

test('none_promoted is not a proof and is not Evidence', () => {
  const trust = classifyWebTrust('review_none_promoted')
  assert.equal(trust, 'none_promoted')
  assert.equal(trustLabel(trust), 'Not a proof')
  assert.match(trustHint(trust), /this is not proof the tree is correct/)
  assert.equal(NONE_PROMOTED_COPY, 'No findings promoted — this is not proof the tree is correct.')
  assert.match(NONE_PROMOTED_COPY, /this is not proof the tree is correct/)
})

test('verified repair is its own trust class', () => {
  const trust = classifyWebTrust('verified_repair')
  assert.equal(trust, 'verified_repair')
  assert.equal(trustLabel(trust), 'Verified repair')
})

test('legend teaches every visible trust class', () => {
  assert.deepEqual(
    TRUST_LEGEND.map((entry) => entry.trust),
    ['evidence', 'unverified', 'none_promoted', 'verified_repair'],
  )
  for (const entry of TRUST_LEGEND) {
    assert.equal(entry.title, trustLabel(entry.trust))
    assert.equal(entry.body, trustHint(entry.trust))
  }
})

test('review cards map conclusions onto trust classes', () => {
  assert.equal(reviewCardTrust('none_promoted'), 'none_promoted')
  assert.equal(reviewCardTrust('No findings promoted — this is not proof the tree is correct.'), 'none_promoted')
  assert.equal(reviewCardTrust('findings_promoted'), 'evidence')
  assert.equal(reviewCardTrust('Verified repair applied to the working tree.'), 'verified_repair')
  assert.equal(reviewCardTrust('Evidence harness checkpoint: Repair Portfolio transcript is withheld'), 'evidence')
  assert.equal(reviewCardTrust('Verdict: findings_promoted'), 'evidence')
  assert.equal(reviewCardTrust('I think the tests pass.'), 'unverified')
  assert.equal(reviewCardTrust(), 'unverified')
})

test('ship gate starts on implement and is not shippable', () => {
  const state = deriveShipGate({ implemented: false })
  assert.equal(state.current, 'implement')
  assert.equal(state.shippable, false)
  assert.equal(step(state, 'implement').status, 'active')
  assert.equal(step(state, 'review').status, 'idle')
  assert.equal(step(state, 'repair').status, 'idle')
  assert.equal(step(state, 'ship').status, 'idle')
})

test('implemented work opens review; live review stays active', () => {
  const waiting = deriveShipGate({ implemented: true })
  assert.equal(waiting.current, 'review')
  assert.equal(step(waiting, 'implement').status, 'verified')
  assert.equal(step(waiting, 'review').status, 'active')

  const running = deriveShipGate({ implemented: true, reviewing: true })
  assert.equal(running.current, 'review')
  assert.equal(step(running, 'review').status, 'active')
})

test('none_promoted blocks review and forbids ship', () => {
  const state = deriveShipGate({
    implemented: true,
    conclusion: 'none_promoted',
    shippable: true,
  })
  assert.equal(state.current, 'review')
  assert.equal(state.shippable, false)
  assert.equal(step(state, 'review').status, 'blocked')
  assert.equal(step(state, 'review').detail, NONE_PROMOTED_COPY)
  assert.notEqual(step(state, 'ship').status, 'verified')
})

test('promoted findings make review ready and open repair', () => {
  const state = deriveShipGate({
    implemented: true,
    conclusion: 'findings_promoted',
    promoted_count: 3,
  })
  assert.equal(state.current, 'repair')
  assert.equal(state.shippable, false)
  assert.equal(step(state, 'review').status, 'ready')
  assert.equal(step(state, 'review').detail, '3 promoted')
  assert.equal(step(state, 'repair').status, 'active')
})

test('repairing stays on the repair step until verified', () => {
  const state = deriveShipGate({
    implemented: true,
    conclusion: 'findings_promoted',
    promoted_count: 2,
    repairing: true,
  })
  assert.equal(state.current, 'repair')
  assert.equal(step(state, 'repair').status, 'active')
})

test('verified repair marks repair done and can ready ship', () => {
  const ready = deriveShipGate({
    implemented: true,
    conclusion: 'findings_promoted',
    promoted_count: 0,
    repaired_verified: true,
  })
  assert.equal(step(ready, 'repair').status, 'verified')
  assert.equal(step(ready, 'ship').status, 'ready')
  assert.equal(ready.shippable, false)

  const ship = deriveShipGate({
    implemented: true,
    conclusion: 'findings_promoted',
    promoted_count: 0,
    repaired_verified: true,
    shippable: true,
  })
  assert.equal(ship.current, 'ship')
  assert.equal(ship.shippable, true)
  assert.equal(step(ship, 'repair').status, 'verified')
  assert.ok(step(ship, 'ship').status === 'verified' || step(ship, 'ship').status === 'ready')
})

test('a user override is shippable but never presented as verified completion', () => {
  const state = deriveShipGate({
    implemented: true,
    completion_overridden: true,
  })
  assert.equal(state.shippable, true)
  assert.equal(state.current, 'ship')
  assert.equal(step(state, 'review').status, 'blocked')
  assert.match(step(state, 'review').detail, /override/i)
  assert.equal(step(state, 'ship').status, 'ready')
  assert.match(step(state, 'ship').detail, /override/i)
})

test('the task line names overridden completion explicitly', () => {
  assert.deepEqual(deriveSessionTaskView({
    busy: false,
    implemented: true,
    completion_overridden: true,
  }), {
    phase: 'ready',
    label: 'Completed by override',
    detail: 'The user accepted unresolved verification; this result is not verified.',
  })
})
