import assert from 'node:assert/strict'
import test from 'node:test'

import { findingFingerprint } from './critique-code-session-ops.ts'
import {
  REVIEW_DEPTHS,
  REVIEW_LENSES,
  checkpointTimeline,
  compareFindingSets,
  filterWorkbenchFindings,
  findingLifecycle,
  formatReviewCommand,
  reviewHistoryRow,
  reviewIntentSuffix,
  toWorkbenchFinding,
  type WorkbenchFinding,
} from './critique-code-web-workbench.ts'

function finding(overrides: Partial<{
  hypothesis_id: string
  claim: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  defect_class: string
  path: string
  start_line: number
}> = {}) {
  return {
    hypothesis_id: overrides.hypothesis_id ?? 'hyp_aaaaaaaaaaaaaaaaaaaaaaaa',
    claim: overrides.claim ?? 'auth bypass on empty token',
    severity: overrides.severity ?? 'high' as const,
    defect_class: overrides.defect_class ?? 'security',
    affected_code: [{
      path: overrides.path ?? 'src/auth.ts',
      ...(overrides.start_line !== undefined ? { start_line: overrides.start_line } : { start_line: 12 }),
    }],
  }
}

function row(overrides: Partial<WorkbenchFinding> = {}): WorkbenchFinding {
  return {
    id: 'hyp_aaaaaaaaaaaaaaaaaaaaaaaa',
    claim: 'auth bypass on empty token',
    severity: 'high',
    lens: 'security',
    path: 'src/auth.ts',
    start_line: 12,
    status: 'promoted',
    review_run_id: 'review_left',
    evidence: true,
    ...overrides,
  }
}

test('findingLifecycle prefers dismissed, then verified, repairing, promoted', () => {
  assert.equal(findingLifecycle({ dismissed: true, verified: true, repairing: true, promoted: true }), 'dismissed')
  assert.equal(findingLifecycle({ verified: true, repairing: true, promoted: true }), 'verified')
  assert.equal(findingLifecycle({ repairing: true, promoted: true }), 'repairing')
  assert.equal(findingLifecycle({ promoted: true }), 'promoted')
  assert.equal(findingLifecycle({}), 'open')
})

test('toWorkbenchFinding maps structural findings as controller Evidence', () => {
  const mapped = toWorkbenchFinding({
    finding: finding(),
    review_run_id: 'review_abc',
  })
  assert.equal(mapped.id, 'hyp_aaaaaaaaaaaaaaaaaaaaaaaa')
  assert.equal(mapped.lens, 'security')
  assert.equal(mapped.path, 'src/auth.ts')
  assert.equal(mapped.start_line, 12)
  assert.equal(mapped.status, 'promoted')
  assert.equal(mapped.evidence, true)
  assert.equal(mapped.review_run_id, 'review_abc')
})

test('toWorkbenchFinding marks dismissed, repairing, and verified by fingerprint/id', () => {
  const source = finding()
  const dismissed = toWorkbenchFinding({
    finding: source,
    review_run_id: 'review_abc',
    suppressed: new Set([findingFingerprint(source)]),
  })
  assert.equal(dismissed.status, 'dismissed')

  const verified = toWorkbenchFinding({
    finding: source,
    review_run_id: 'review_abc',
    repairing_ids: new Set([source.hypothesis_id]),
    verified_ids: new Set([source.hypothesis_id]),
  })
  assert.equal(verified.status, 'verified')

  const repairing = toWorkbenchFinding({
    finding: source,
    review_run_id: 'review_abc',
    repairing_ids: new Set([source.hypothesis_id]),
  })
  assert.equal(repairing.status, 'repairing')
})

test('filterWorkbenchFindings matches severity, lens, path, status, and query', () => {
  const findings = [
    row(),
    row({
      id: 'hyp_bbbbbbbbbbbbbbbbbbbbbbbb',
      claim: 'n+1 query in list',
      severity: 'medium',
      lens: 'performance',
      path: 'src/list.ts',
      status: 'repairing',
    }),
  ]
  assert.equal(filterWorkbenchFindings(findings, { severity: 'high' }).length, 1)
  assert.equal(filterWorkbenchFindings(findings, { lens: 'performance' })[0]?.id, 'hyp_bbbbbbbbbbbbbbbbbbbbbbbb')
  assert.equal(filterWorkbenchFindings(findings, { path: 'auth.ts' })[0]?.path, 'src/auth.ts')
  assert.equal(filterWorkbenchFindings(findings, { status: 'repairing' }).length, 1)
  assert.equal(filterWorkbenchFindings(findings, { query: 'n+1' }).length, 1)
  assert.equal(filterWorkbenchFindings(findings, { severity: 'all', status: 'all' }).length, 2)
})

test('compareFindingSets splits columns by claim text', () => {
  const left = {
    model: 'model-a',
    review_run_id: 'review_left',
    findings: [row(), row({ claim: 'only on left', id: 'hyp_left' })],
  }
  const right = {
    model: 'model-b',
    review_run_id: 'review_right',
    findings: [
      row({ review_run_id: 'review_right', id: 'hyp_right_shared' }),
      row({ claim: 'only on right', id: 'hyp_right', review_run_id: 'review_right' }),
    ],
  }
  const split = compareFindingSets(left, right)
  assert.deepEqual(split.shared, ['auth bypass on empty token'])
  assert.deepEqual(split.only_left, ['only on left'])
  assert.deepEqual(split.only_right, ['only on right'])
  assert.equal(split.left.model, 'model-a')
  assert.equal(split.right.model, 'model-b')
})

test('checkpointTimeline is chronological with cursor as a checkpoint', () => {
  const nodes = checkpointTimeline({
    cursor: {
      review_run_id: 'review_cursor',
      created_at: '2026-08-17T12:00:00.000Z',
      conclusion: 'findings_promoted',
    },
    snapshots: [{ id: 'snap_1', label: 'before repair', created_at: '2026-08-17T11:00:00.000Z' }],
    runs: [{
      review_run_id: 'review_older',
      completed_at: '2026-08-17T10:00:00.000Z',
      conclusion: 'none_promoted',
      promoted: 0,
      depth: 'standard',
    }],
  })
  assert.deepEqual(nodes.map((node) => node.kind), ['review', 'snapshot', 'checkpoint'])
  assert.equal(nodes[0]?.kind === 'review' && nodes[0].id, 'review_older')
  assert.equal(nodes[1]?.kind === 'snapshot' && nodes[1].label, 'before repair')
  assert.equal(nodes[2]?.kind === 'checkpoint' && nodes[2].review_run_id, 'review_cursor')
  assert.equal(nodes[2]?.kind === 'checkpoint' && nodes[2].label, 'findings_promoted')
})

test('reviewHistoryRow counts promoted findings unless none_promoted', () => {
  const promoted = reviewHistoryRow({
    review_run_id: 'review_1',
    conclusion: 'findings_promoted',
    findings: [{ severity: 'high' }, { severity: 'low' }],
    depth: 'paranoid',
    model: 'critique/auto',
    completed_at: '2026-08-17T12:00:00.000Z',
    focus: 'security',
  })
  assert.equal(promoted.promoted, 2)
  assert.equal(promoted.none_promoted, false)
  assert.equal(promoted.lens, 'security')
  assert.equal(promoted.at, '2026-08-17T12:00:00.000Z')

  const empty = reviewHistoryRow({
    review_run_id: 'review_2',
    conclusion: 'none_promoted',
    findings: [{ severity: 'high' }],
    completed_at: '2026-08-17T13:00:00.000Z',
  })
  assert.equal(empty.promoted, 0)
  assert.equal(empty.none_promoted, true)
})

test('formatReviewCommand emits supported slash lines only', () => {
  assert.equal(formatReviewCommand({}), '/review')
  assert.equal(formatReviewCommand({ mode: 'since' }), '/review')
  assert.equal(formatReviewCommand({ mode: 'all' }), '/review all')
  assert.equal(formatReviewCommand({ mode: 'since', severity: 'critical' }), '/review critical')
  assert.equal(formatReviewCommand({ mode: 'all', severity: 'warnings' }), '/review all warnings')
  assert.equal(formatReviewCommand({ mode: 'all', depth: 'paranoid', focus: ['security'] }), '/review all')
})

test('reviewIntentSuffix is a UI label, not a slash flag', () => {
  assert.equal(reviewIntentSuffix({ depth: 'paranoid', focus: ['security', 'reliability'] }), 'paranoid · security,reliability')
  assert.equal(reviewIntentSuffix({ depth: 'quick' }), 'quick')
  assert.equal(reviewIntentSuffix({ focus: ['performance'] }), 'performance')
  assert.equal(reviewIntentSuffix({}), '')
  assert.deepEqual(REVIEW_DEPTHS, ['quick', 'standard', 'paranoid'])
  assert.deepEqual(REVIEW_LENSES, ['general', 'security', 'performance', 'reliability', 'stress'])
})
