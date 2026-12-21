import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildConnectFeedItems,
  formatCompactTokens,
  formatRelativeAge,
  type ConnectEventRow,
} from './critique-code-connect-feed.ts'

function row(seq: number, type: string, payload: Record<string, unknown> = {}): ConnectEventRow {
  return { seq, type, payload }
}

test('contiguous assistant deltas coalesce without inserting newlines', () => {
  const items = buildConnectFeedItems([
    row(1, 'assistant_delta', { text: 'Hello ' }),
    row(2, 'assistant_delta', { text: 'world' }),
  ])

  assert.deepEqual(items, [{ kind: 'assistant', key: 'assistant:1', text: 'Hello world' }])
})

test('contiguous thinking events coalesce into one thinking block', () => {
  const items = buildConnectFeedItems([
    row(1, 'thinking', { text: 'Considering ' }),
    row(2, 'thinking', { text: 'the options' }),
  ])

  assert.deepEqual(items, [{ kind: 'thinking', key: 'thinking:1', text: 'Considering the options' }])
})

test('assistant deltas separated by another rendered item start a new message', () => {
  const items = buildConnectFeedItems([
    row(1, 'assistant_delta', { text: 'first' }),
    row(2, 'user', { text: 'question' }),
    row(3, 'assistant_delta', { text: 'second' }),
  ])

  assert.deepEqual(items, [
    { kind: 'assistant', key: 'assistant:1', text: 'first' },
    { kind: 'user', key: 'user:2', text: 'question' },
    { kind: 'assistant', key: 'assistant:3', text: 'second' },
  ])
})

test('contiguous tools group together and fold started -> completed for the same name', () => {
  const items = buildConnectFeedItems([
    row(1, 'tool', { name: 'read_file', phase: 'started', detail: 'a.ts' }),
    row(2, 'tool', { name: 'read_file', phase: 'completed', detail: 'done' }),
    row(3, 'tool', { name: 'grep', phase: 'started', detail: 'foo' }),
  ])

  assert.deepEqual(items, [
    {
      kind: 'tools',
      key: 'tools:1',
      items: [
        { name: 'read_file', phase: 'completed', detail: 'done' },
        { name: 'grep', phase: 'started', detail: 'foo' },
      ],
    },
  ])
})

test('a completed tool without a matching start is kept as its own entry', () => {
  const items = buildConnectFeedItems([
    row(1, 'tool', { name: 'shell', phase: 'completed', detail: 'exit 0' }),
  ])

  assert.deepEqual(items, [
    { kind: 'tools', key: 'tools:1', items: [{ name: 'shell', phase: 'completed', detail: 'exit 0' }] },
  ])
})

test('tool groups break when a non-tool item appears between them', () => {
  const items = buildConnectFeedItems([
    row(1, 'tool', { name: 'read_file', phase: 'started', detail: 'a.ts' }),
    row(2, 'assistant_delta', { text: 'checking' }),
    row(3, 'tool', { name: 'grep', phase: 'started', detail: 'foo' }),
  ])

  assert.deepEqual(items.map((item) => item.kind), ['tools', 'assistant', 'tools'])
})

test('optimistic user events dedupe against the echoed real event', () => {
  const items = buildConnectFeedItems([
    row(-1, 'user', { text: '  fix the build  ' }),
    row(7, 'user', { text: 'fix the build' }),
  ])

  assert.deepEqual(items, [{ kind: 'user', key: 'user:7', text: 'fix the build' }])
})

test('optimistic user events dedupe even when the echo arrives first', () => {
  const items = buildConnectFeedItems([
    row(4, 'user', { text: 'ship it' }),
    row(-1, 'user', { text: ' ship it ' }),
  ])

  assert.deepEqual(items, [{ kind: 'user', key: 'user:4', text: 'ship it' }])
})

test('a lone optimistic user event stays marked pending', () => {
  const items = buildConnectFeedItems([row(-1, 'user', { text: 'hello' })])

  assert.deepEqual(items, [{ kind: 'user', key: 'user:-1', text: 'hello', pending: true }])
})

test('diff events render with optional path, branch, and truncation', () => {
  const items = buildConnectFeedItems([
    row(1, 'diff', { path: 'src/a.ts', branch: 'main', diff: '@@ -1 +1 @@', truncated: true }),
  ])

  assert.deepEqual(items, [
    { kind: 'diff', key: 'diff:1', path: 'src/a.ts', branch: 'main', diff: '@@ -1 +1 @@', truncated: true },
  ])
})

test('exec, review, error, and status events render distinctly', () => {
  const items = buildConnectFeedItems([
    row(1, 'exec_request', { command: 'npm test' }),
    row(2, 'exec_resolved', { command: 'npm test', decision: 'allow' }),
    row(3, 'review', { text: 'Looks good', conclusion: 'approve' }),
    row(4, 'error', { message: 'boom' }),
    row(5, 'note', { text: 'heads up' }),
    row(6, 'interrupt', {}),
    row(7, 'ended', {}),
  ])

  assert.deepEqual(items, [
    { kind: 'exec', key: 'exec:1', type: 'exec_request', text: 'npm test' },
    { kind: 'exec', key: 'exec:2', type: 'exec_resolved', text: 'npm test', decision: 'allow' },
    { kind: 'review', key: 'review:3', text: 'Looks good', conclusion: 'approve' },
    { kind: 'error', key: 'error:4', text: 'boom' },
    { kind: 'status', key: 'status:5', text: 'heads up', tone: 'muted' },
    { kind: 'status', key: 'status:6', text: 'Interrupted', tone: 'muted' },
    { kind: 'status', key: 'status:7', text: 'Session ended', tone: 'muted' },
  ])
})

test('noisy bookkeeping events are skipped', () => {
  const items = buildConnectFeedItems([
    row(1, 'gate', {}),
    row(2, 'changes', {}),
    row(3, 'usage', {}),
    row(4, 'model', {}),
    row(5, 'title', {}),
    row(6, 'session_list', {}),
    row(7, 'something_unknown', {}),
  ])

  assert.deepEqual(items, [])
})

test('redundant busy events are skipped but busy transitions render', () => {
  const items = buildConnectFeedItems([
    row(1, 'busy', { busy: true }),
    row(2, 'busy', { busy: true }),
    row(3, 'busy', { busy: false }),
  ])

  assert.deepEqual(items, [
    { kind: 'status', key: 'status:1', text: 'Working…', tone: 'accent' },
    { kind: 'status', key: 'status:3', text: 'Idle', tone: 'muted' },
  ])
})

test('formatRelativeAge describes recent ages', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z')
  const iso = (offsetMs: number) => new Date(now - offsetMs).toISOString()

  assert.equal(formatRelativeAge(iso(1000), now), 'just now')
  assert.equal(formatRelativeAge(iso(12000), now), '12s ago')
  assert.equal(formatRelativeAge(iso(3 * 60_000), now), '3m ago')
  assert.equal(formatRelativeAge(iso(2 * 3_600_000), now), '2h ago')
  assert.equal(formatRelativeAge(iso(3 * 86_400_000), now), '3d ago')
  assert.equal(formatRelativeAge('not-a-date', now), 'just now')
  assert.equal(formatRelativeAge(iso(-60_000), now), 'just now')
})

test('formatCompactTokens abbreviates thousands and millions', () => {
  assert.equal(formatCompactTokens(0), '0')
  assert.equal(formatCompactTokens(850), '850')
  assert.equal(formatCompactTokens(999), '999')
  assert.equal(formatCompactTokens(1000), '1k')
  assert.equal(formatCompactTokens(1500), '1.5k')
  assert.equal(formatCompactTokens(12_400), '12.4k')
  assert.equal(formatCompactTokens(1_200_000), '1.2M')
  assert.equal(formatCompactTokens(1_234_567), '1.2M')
  assert.equal(formatCompactTokens(-1500), '-1.5k')
})
