import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  authorReviewHandoffSchema,
  authorSessionRecordSchema,
} from '@critique/protocol'

import {
  compactWithheld,
  FileSessionOpsStore,
  findingFingerprint,
  findingMatchesSeverity,
  formatContextReport,
  formatCostLedger,
  formatDoctorReport,
  formatExplainFinding,
  summarizeCostLedger,
  type AuthorSessionSnapshot,
} from './critique-code-session-ops.ts'

const authorDigest = (character: string) => `sha256:${character.repeat(64)}` as `sha256:${string}`

test('session ops persist suppressions, aliases, and snapshots', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-ops-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const store = new FileSessionOpsStore(root)
  await store.load()
  await store.suppress({
    fingerprint: 'hyp_aaaaaaaaaaaaaaaaaaaaaaaa',
    reason: 'false positive',
    created_at: '2026-08-17T00:00:00.000Z',
    hypothesis_id: 'hyp_aaaaaaaaaaaaaaaaaaaaaaaa',
  })
  await store.setAlias('rs', '/review+/repair')
  await store.addSnapshot({
    id: 'snap1',
    label: 'before repair',
    created_at: '2026-08-17T00:00:00.000Z',
    git_sha: 'abc1234',
    thread_id: 'default',
    withheld: 'hello',
  })
  const reloaded = new FileSessionOpsStore(root)
  await reloaded.load()
  assert.equal(reloaded.isSuppressed('hyp_aaaaaaaaaaaaaaaaaaaaaaaa'), true)
  assert.equal(reloaded.alias('rs'), '/review+/repair')
  assert.equal(reloaded.snapshot('snap1')?.git_sha, 'abc1234')
})

test('severity filters and compact keep triage and context usable', () => {
  assert.equal(findingMatchesSeverity('critical', 'critical'), true)
  assert.equal(findingMatchesSeverity('low', 'critical'), false)
  assert.equal(findingMatchesSeverity('low', 'warnings'), true)
  assert.equal(findingFingerprint({ hypothesis_id: 'hyp_1', claim: 'x' }), 'hyp_1')
  const compacted = compactWithheld('one\ntwo\nthree\nfour\n', 2)
  assert.equal(compacted.dropped, 0)
  assert.match(compacted.text, /one/)
  const steering = compactWithheld('Preserve compatibility\nContinue\nContinue\n', 2)
  assert.match(steering.text, /Preserve compatibility/)
  assert.doesNotMatch(steering.text, /Continue/)
  assert.match(compacted.text, /three/)
  // A decisive mid-session correction survives compaction in a 30-turn session.
  const longTurns = Array.from({ length: 30 }, (_, index) =>
    index === 14
      ? 'Actually do not change the legacy JSON key ordering; preserve existing clients.'
      : `Turn status note #${index}`)
  const compactedLong = compactWithheld(longTurns.join('\n'), 2)
  assert.match(compactedLong.text, /Actually do not change the legacy JSON key ordering/)
  assert.match(compactedLong.text, /Turn status note #0/)
  assert.match(compactedLong.text, /Turn status note #29/)
  const explained = formatExplainFinding({
    hypothesis_id: `hyp_${'a'.repeat(24)}`,
    decision_id: `adj_${'b'.repeat(24)}`,
    proof_state: 'PROVEN',
    severity: 'high',
    defect_class: 'correctness',
    claim: 'zero is rejected',
    mechanism: 'parser drops zero',
    expected_bad_behavior: 'valid zero fails',
    affected_code: [{ path: 'value.ts', start_line: 12 }],
    evidence_ids: ['ev_repro'],
    threat_model_refs: ['tm_parser'],
  })
  assert.match(explained, /Failure scenario/)
  assert.match(explained, /parser drops zero/)
  const doctor = formatDoctorReport({
    repositoryRoot: '/repo',
    branch: 'main',
    dirty: true,
    credentials: [],
    authorModel: 'critique/auto',
    reviewModels: ['critique/auto'],
    driverOk: true,
    storeRoot: '/repo/.critique/code',
  })
  assert.match(doctor, /dirty/)
  assert.match(doctor, /\/login/)
})

test('author session metadata survives restart without persisting a transcript', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-author-ops-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const taskId = `task_${'a'.repeat(24)}`
  const authorSessionId = `aus_${'b'.repeat(24)}`
  const reviewRunId = `review_${'c'.repeat(24)}`
  const handoff = authorReviewHandoffSchema.parse({
    schema_version: 'critique.author-review-handoff.v1',
    author_session_id: authorSessionId,
    task_id: taskId,
    intent: 'Implement the resumable author contract.',
    acceptance_criteria: ['Resume with the same task identity.'],
    constraints: ['Do not persist raw author transcript.'],
    capsule_digest: authorDigest('d'),
    changed_paths: ['src/index.ts'],
    write_count: 1,
    gate: 'user_review',
    author_transcript_withheld: true,
    handed_off_at: '2026-08-17T00:00:01.000Z',
  })
  const snapshot: AuthorSessionSnapshot = {
    schema_version: 'critique.code-author-session.v1',
    thread_id: 'resume-thread',
    repository_root: '/tmp/critique-repo',
    author_session: authorSessionRecordSchema.parse({
      schema_version: 'critique.author-session.v1',
      author_session_id: authorSessionId,
      conversation_id: 'pi_resume',
      task: {
        schema_version: 'critique.author-task.v1',
        task_id: taskId,
        intent: 'Implement the resumable author contract.',
        acceptance_criteria: ['Resume with the same task identity.'],
        constraints: ['Do not persist raw author transcript.'],
        review_gate: 'user_review',
        write_budget: { max_writes: 4, max_creates: 2 },
        created_at: '2026-08-17T00:00:00.000Z',
      },
      write_scope: {
        schema_version: 'critique.author-write-scope.v1',
        path_policy: 'session_tree',
        mkdir: true,
        operations: ['replace', 'delete', 'create'],
        allowed_paths: [],
        max_writes: 4,
        max_bytes_per_write: 2_097_152,
      },
      writes_used: 1,
      creates_used: 1,
      changed_paths: ['src/index.ts'],
      review_required: true,
      last_review_run_id: reviewRunId,
      status: 'review_pending',
      limitations: [],
      started_at: '2026-08-17T00:00:00.000Z',
      updated_at: '2026-08-17T00:00:01.000Z',
    }),
    kernel_conversation_id: 'pi_kernel_before_restart',
    summary: 'Task contract and review metadata only.',
    working_tree_digest: authorDigest('d'),
    handoff,
    last_review: { run_id: reviewRunId, status: 'reviewed', capsule_digest: authorDigest('d') },
    repair_pending: false,
    lifecycle: 'review_pending',
    goal: {
      objective: 'Finish the resumable author contract and verify it with /review.',
      status: 'active',
      created_at: '2026-08-17T00:00:00.000Z',
      updated_at: '2026-08-17T00:00:01.000Z',
    },
    cycle_state: {
      schema_version: 'critique.author-cycle-state.v1',
      budget: { max_author_turns: 8, max_review_cycles: 3, max_repair_attempts_per_finding: 2 },
      usage: { author_turns: 2, review_cycles: 1, repair_attempts_by_finding: {} },
    },
    updated_at: '2026-08-17T00:00:01.000Z',
  }
  const store = new FileSessionOpsStore(root)
  await store.load()
  await store.saveAuthorSession(snapshot)

  const reloaded = new FileSessionOpsStore(root)
  await reloaded.load()
  assert.equal(reloaded.latestAuthorSession('/tmp/critique-repo')?.author_session.task.task_id, taskId)
  assert.equal(reloaded.latestAuthorSession('/tmp/critique-repo')?.goal?.status, 'active')
  assert.equal(reloaded.latestAuthorSession('/tmp/critique-repo')?.cycle_state?.usage.review_cycles, 1)
  assert.equal(reloaded.authorSession('resume-thread')?.last_review?.run_id, reviewRunId)
  assert.equal(reloaded.authorSession(authorSessionId)?.handoff?.capsule_digest, authorDigest('d'))
  const persisted = JSON.parse(await readFile(join(root, 'session-ops.json'), 'utf8')) as {
    author_sessions?: Array<Record<string, unknown>>
  }
  assert.equal('withheld' in (persisted.author_sessions?.[0] ?? {}), false)
  assert.doesNotMatch(JSON.stringify(persisted), /RAW_AUTHOR_TRANSCRIPT/)
})

test('context report shows the real window, current estimate, and cumulative tokens separately', () => {
  const report = formatContextReport({
    filesLoaded: ['src/index.ts'],
    tokensIn: 120_000,
    tokensOut: 11_346,
    withheldChars: 500,
    reviewPaths: [],
    context_window: 1_000_000,
    last_turn_input_tokens: 45_000,
  })
  assert.match(report, /1,000,000/)
  assert.match(report, /current context estimate: 45000/)
  assert.match(report, /cumulative session tokens: 120000 in \/ 11346 out \(131346 total\)/)
  assert.match(report, /src\/index\.ts/)

  const fallback = formatContextReport({
    filesLoaded: [],
    tokensIn: 1_000,
    tokensOut: 500,
    withheldChars: 0,
    reviewPaths: [],
  })
  assert.match(fallback, /200,000/)
  assert.match(fallback, /current context estimate: 1500/)
  assert.match(fallback, /cumulative session tokens: 1000 in \/ 500 out \(1500 total\)/)
})

test('durable cost ledger deduplicates transport rows by provider generation identity', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-costs-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const store = new FileSessionOpsStore(root)
  await store.load()
  await store.recordCost({
    at: '2026-09-05T00:00:00.000Z', source: 'author', model: 'provider/model',
    input_tokens: 10, output_tokens: 2, provider_generation_id: 'gen_1', accounting: 'reconciled',
  })
  await store.recordCost({
    at: '2026-09-05T00:00:01.000Z', source: 'author', model: 'provider/model',
    input_tokens: 11, output_tokens: 3, call_id: 'picall_local_retry', provider_generation_id: 'gen_1', accounting: 'reconciled',
  })
  await store.recordCost({
    at: '2026-09-05T00:00:02.000Z', source: 'author', model: 'provider/model',
    input_tokens: 12, output_tokens: 4, call_id: 'picall_distinct', provider_generation_id: 'gen_2', accounting: 'reconciled',
  })
  assert.equal(store.state().costs.length, 2)
  assert.deepEqual(store.state().costs.map((entry) => entry.provider_generation_id), ['gen_1', 'gen_2'])
  assert.equal(store.state().costs[0]?.input_tokens, 11)
})

test('250-call long session preserves exact totals, cache, roles, unpriced gaps, and evicted idempotency', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-costs-long-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const store = new FileSessionOpsStore(root)
  await store.load()
  for (let i = 0; i < 250; i += 1) {
    const unpriced = i % 10 === 0
    await store.recordCost({
      at: `2026-09-05T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
      source: i % 5 === 0 ? 'review' : 'author',
      role: i % 7 === 0 ? 'worker' : (i % 5 === 0 ? 'review' : 'author'),
      model: i % 2 === 0 ? 'provider/a' : 'provider/b',
      input_tokens: 10,
      output_tokens: 4,
      reasoning_tokens: 1,
      cache_read_tokens: 20,
      cache_write_tokens: 5,
      ...(unpriced ? { cost_status: 'unknown' as const } : { cost_usd: 0.01, cost_status: 'billed' as const }),
      call_id: `picall_${String(i).padStart(24, '0')}` as `picall_${string}`,
      provider_generation_id: `gen_${i}`,
      accounting: 'reconciled',
    })
  }
  // Re-deliver an already-evicted call (gen_0) — must be ignored idempotently!
  await store.recordCost({
    at: '2026-09-05T00:00:00.000Z',
    source: 'author',
    model: 'provider/a',
    input_tokens: 999,
    output_tokens: 999,
    call_id: `picall_${String(0).padStart(24, '0')}` as `picall_${string}`,
    provider_generation_id: 'gen_0',
    accounting: 'reconciled',
  })
  const reloaded = new FileSessionOpsStore(root)
  await reloaded.load()
  assert.equal(reloaded.state().costs.length, 200)
  assert.equal(reloaded.state().cost_totals?.evicted_calls, 50)
  const summary = summarizeCostLedger(reloaded.state().costs, reloaded.state().cost_totals)
  assert.equal(summary.calls, 250)
  assert.equal(summary.input_tokens, 2500)
  assert.equal(summary.output_tokens, 1000)
  assert.equal(summary.reasoning_tokens, 250)
  assert.equal(summary.cache_read_tokens, 5000)
  assert.equal(summary.cache_write_tokens, 1250)
  assert.equal(summary.unpriced_calls, 25)
  assert.equal(summary.confirmed_cost_usd, 2.25)
  assert.equal(summary.partial, true)
  const formatted = formatCostLedger(reloaded.state().costs, reloaded.state().cost_totals, {
    reserved_usd: 0.12,
    remaining_usd: 1.5,
  })
  assert.match(formatted, /\$2\.2500 confirmed/)
  assert.match(formatted, /25 unpriced calls/)
  assert.match(formatted, /\$0\.1200 reserved/)
  assert.match(formatted, /cache 5000 read \/ 1250 write/)
  assert.match(formatted, /50 older calls rolled up/)
  assert.match(formatted, /- worker:/)
  assert.match(formatted, /Accounting gap:/)
})

test('late provider receipt preserves cache tokens and known cost', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-costs-upgrade-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const store = new FileSessionOpsStore(root)
  await store.load()
  await store.recordCost({
    at: '2026-09-05T00:00:00.000Z',
    source: 'author',
    model: 'openrouter/model',
    input_tokens: 15,
    output_tokens: 6,
    cache_read_tokens: 80,
    cache_write_tokens: 10,
    cost_usd: 0.03,
    cost_status: 'billed',
    call_id: 'picall_upgrade_1',
    accounting: 'unreconciled',
  })
  await store.recordCost({
    at: '2026-09-05T00:00:01.000Z',
    source: 'author',
    model: 'openrouter/model',
    input_tokens: 15,
    output_tokens: 6,
    call_id: 'picall_upgrade_1',
    provider_generation_id: 'gen_late_1',
    accounting: 'reconciled',
  })
  assert.equal(store.state().costs.length, 1)
  assert.equal(store.state().costs[0]?.cache_read_tokens, 80)
  assert.equal(store.state().costs[0]?.cache_write_tokens, 10)
  assert.equal(store.state().costs[0]?.cost_usd, 0.03)
  assert.equal(store.state().costs[0]?.provider_generation_id, 'gen_late_1')
  assert.equal(store.state().costs[0]?.accounting, 'reconciled')
})
