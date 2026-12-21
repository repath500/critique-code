import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  checkpointFromOutcome,
  computeCheckpointDelta,
  FileReviewCheckpointStore,
  formatAuthorReviewStatus,
} from './critique-code-review-checkpoint.ts'
import { structuralFindingFingerprint } from './review-dismissals.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}` as const
const hyp = `hyp_${'1'.repeat(24)}`

const finding = {
  hypothesis_id: hyp,
  decision_id: `adj_${'2'.repeat(24)}`,
  proof_state: 'PROVEN' as const,
  severity: 'high' as const,
  defect_class: 'correctness' as const,
  claim: 'zero is rejected',
  mechanism: 'parser drops zero',
  expected_bad_behavior: 'valid zero fails',
  affected_code: [{ path: 'value.ts', start_line: 12 }],
  evidence_ids: ['ev_repro'],
  threat_model_refs: [],
}

const migration = {
  ...finding,
  hypothesis_id: `hyp_${'3'.repeat(24)}`,
  defect_class: 'migration' as const,
  claim: 'adds a database migration',
  affected_code: [{ path: 'migrations/001.sql' }],
}

function outcome(findings: typeof finding[] = []) {
  return {
    schema_version: 'critique.code-review-outcome.v1' as const,
    status: 'reviewed' as const,
    completed_at: '2026-08-15T05:00:00.000Z',
    route: { review_run_id: 'review_checkpoint_1', reasons: ['author_gate'] },
    preflight: { status: 'ready', model_spend_allowed: true },
    report: {
      schema_version: 'critique.code-review.v1' as const,
      review_run_id: 'review_checkpoint_1',
      conclusion: findings.length > 0 ? 'findings_promoted' as const : 'none_promoted' as const,
      findings,
    },
  }
}

test('review checkpoint overwrites the latest cursor and matches capsule digest', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-checkpoint-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const store = new FileReviewCheckpointStore(root)
  assert.equal(await store.load(), null)
  const first = {
    schema_version: 'critique.code-review-checkpoint.v1' as const,
    review_run_id: 'review_checkpoint_1',
    capsule_digest: digest('a'),
    changed_paths: ['src/health.ts'],
    created_at: '2026-08-15T05:00:00.000Z',
  }
  await store.save(first)
  assert.deepEqual(await store.load(), first)
  assert.equal((await store.matches(digest('a')))?.review_run_id, 'review_checkpoint_1')
  assert.equal(await store.matches(digest('b')), null)
  const second = { ...first, review_run_id: 'review_checkpoint_2', capsule_digest: digest('b') }
  await store.save(second)
  assert.equal((await store.load())?.review_run_id, 'review_checkpoint_2')
  assert.match(await readFile(join(root, '.gitignore'), 'utf8'), /^\*\n$/)
})

test('author review status splits agent findings from human callouts', () => {
  const saved = checkpointFromOutcome({
    outcome: outcome([finding, migration]) as never,
    capsule_digest: digest('a'),
    changed_paths: ['value.ts', 'migrations/001.sql'],
    created_at: '2026-08-15T05:00:00.000Z',
  })
  const text = formatAuthorReviewStatus({
    result: { kind: 'outcome', outcome: outcome([finding, migration]) as never },
    checkpoint: saved,
  })
  assert.match(text, /Verdict: findings_promoted/)
  assert.match(text, /\[high\]\[correctness\] zero is rejected \(value\.ts:12\)/)
  assert.match(text, /Human Reviewer Callouts/)
  assert.match(text, /\[high\]\[migration\] adds a database migration/)
  assert.match(text, /\/repair to queue verified fixes/)
  assert.match(text, /Review checkpoint saved \(review_checkpoint_1\)/)
})

test('unchanged since-review queue stays empty without pretending the tree is correct', () => {
  const text = formatAuthorReviewStatus({
    skipped: true,
    checkpoint: {
      schema_version: 'critique.code-review-checkpoint.v1',
      review_run_id: 'review_checkpoint_1',
      capsule_digest: digest('a'),
      changed_paths: ['src/health.ts'],
      created_at: '2026-08-15T05:00:00.000Z',
    },
  })
  assert.match(text, /No changes since the last review checkpoint/)
  assert.match(text, /Since-review is empty/)
  assert.match(text, /\/review all/)
  assert.doesNotMatch(text, /correctness proof/)
})

test('computeCheckpointDelta scopes incremental changed files and invalidates on branch or comparison_key change', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-checkpoint-delta-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const store = new FileReviewCheckpointStore(root)

  const saved = checkpointFromOutcome({
    outcome: outcome([]) as never,
    capsule_digest: digest('a'),
    comparison_key: digest('1'),
    branch: 'feat/retry',
    relevant_file_digests: {
      'src/a.ts': digest('2'),
      'src/b.ts': digest('3'),
    },
    changed_paths: ['src/a.ts', 'src/b.ts'],
    created_at: '2026-12-16T10:00:00.000Z',
  })
  await store.save(saved)

  // Only src/b.ts changed and src/c.ts was added: src/a.ts stays unchanged.
  const result = await store.deltaFor({
    capsule_digest: digest('b'),
    comparison_key: digest('1'),
    branch: 'feat/retry',
    changed_paths: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
    relevant_file_digests: {
      'src/a.ts': digest('2'),
      'src/b.ts': digest('4'),
      'src/c.ts': digest('5'),
    },
  })
  assert.ok(result)
  assert.equal(result.delta.unchanged, false)
  assert.equal(result.delta.reason, 'files_changed')
  assert.deepEqual(result.delta.incremental_paths, ['src/b.ts', 'src/c.ts'])
  assert.deepEqual(result.delta.unchanged_paths, ['src/a.ts'])

  // Switching depth/models (comparison_key) never skips unchanged files.
  const keyDelta = computeCheckpointDelta(saved, {
    capsule_digest: digest('a'),
    comparison_key: digest('9'),
    branch: 'feat/retry',
    changed_paths: ['src/a.ts', 'src/b.ts'],
  })
  assert.equal(keyDelta.unchanged, false)
  assert.equal(keyDelta.reason, 'comparison_key_changed')
  assert.deepEqual(keyDelta.incremental_paths, ['src/a.ts', 'src/b.ts'])

  // Switching branches invalidates checkpoint match.
  assert.equal(await store.matches(digest('a'), digest('1'), 'main'), null)
  assert.equal((await store.matches(digest('a'), digest('1'), 'feat/retry'))?.review_run_id, 'review_checkpoint_1')
})

test('formatAuthorReviewStatus hides findings matching structural fingerprint suppression', () => {
  const suppressed = new Set([structuralFindingFingerprint(finding)])
  const reRunFinding = { ...finding, hypothesis_id: `hyp_${'8'.repeat(24)}` }
  const text = formatAuthorReviewStatus({
    result: { kind: 'outcome', outcome: outcome([reRunFinding]) as never },
    suppressed,
  })
  assert.doesNotMatch(text, /zero is rejected/)
})
