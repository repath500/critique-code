import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AuthorTaskCancelledError,
  AuthorTaskGate,
  PiAuthorTaskProjection,
  authorSubagentSessionId,
  clipAuthorTaskReport,
  createPiAuthorTaskProjectedTool,
  isAuthorSubagentSession,
  isExploreSubagentSession,
} from './pi-author-task.ts'
import { buildPiAuthorSystemPrompt, buildPiSubagentSystemPrompt } from './pi-session-harness.ts'

test('explore workers are read-only session ids; others are not', () => {
  const explore = authorSubagentSessionId('aus_parent', 1, 'explore')
  const general = authorSubagentSessionId('aus_parent', 2, 'general')
  assert.equal(isExploreSubagentSession(explore), true)
  assert.equal(isAuthorSubagentSession(explore), true)
  assert.equal(isExploreSubagentSession(general), false)
  assert.equal(isAuthorSubagentSession(general), true)
  assert.equal(isAuthorSubagentSession('aus_parent'), false)
})

test('critique_task runs the assigned worker and clips the report', async () => {
  const tool = createPiAuthorTaskProjectedTool(new PiAuthorTaskProjection(async (input) => ({
    status: 'completed',
    agent: input.agent,
    description: input.description,
    report: clipAuthorTaskReport('ok'),
    limitation: 'Worker output is not Evidence. Independent review stays on /review.',
  })))
  const result = await tool.execute({
    description: 'Find auth',
    prompt: 'Where is session auth enforced?',
    agent: 'explore',
  }) as { status: string; agent: string; report: string }
  assert.equal(result.status, 'completed')
  assert.equal(result.agent, 'explore')
  assert.equal(result.report, 'ok')
  assert.match(tool.description, /Independent review is \/review/)
})

test('task gate caps concurrency and session total', async () => {
  const gate = new AuthorTaskGate(1, 2)
  const first = await gate.acquire()
  assert.equal(first, 1)
  let secondStarted = false
  const second = gate.acquire().then((value) => {
    secondStarted = true
    return value
  })
  await Promise.resolve()
  assert.equal(secondStarted, false)
  gate.release()
  assert.equal(await second, 2)
  gate.release()
  await assert.rejects(() => gate.acquire(), /limited to 2/)
})

test('task gate reserves the session quota when queued workers start', async () => {
  const gate = new AuthorTaskGate(1, 2)
  await gate.acquire()
  const second = gate.acquire()
  const third = gate.acquire()

  gate.release()
  assert.equal(await second, 2)
  await assert.rejects(third, /limited to 2/)
  gate.release()
  assert.equal(gate.started, 2)
})

test('task gate rejects queued workers when cancellation interrupts the parent', async () => {
  const gate = new AuthorTaskGate(1, 2)
  await gate.acquire()
  const pending = gate.acquire()

  gate.cancelPending()
  await assert.rejects(pending, (error: unknown) => error instanceof AuthorTaskCancelledError)
  gate.release()
  await assert.rejects(() => gate.acquire(), (error: unknown) => error instanceof AuthorTaskCancelledError)
})

test('author prompt teaches critique_task; workers cannot nest or review', () => {
  assert.match(buildPiAuthorSystemPrompt(), /critique_task/)
  assert.match(buildPiAuthorSystemPrompt(), /Native evidence is \/review/)
  assert.match(buildPiAuthorSystemPrompt(), /critique_cli/)
  const explore = buildPiSubagentSystemPrompt('explore')
  assert.match(explore, /explore worker/)
  assert.match(explore, /Do not write files/)
  assert.match(explore, /cannot nest critique_task/)
  assert.match(buildPiSubagentSystemPrompt('implement'), /implementation worker/)
})

test('worker reports respect UTF-8 byte limits', () => {
  const report = clipAuthorTaskReport('😀'.repeat(100), 80)
  assert.ok(Buffer.byteLength(report) <= 80)
  assert.ok(report.endsWith('…truncated…'))
  assert.equal(clipAuthorTaskReport('long', 1), '')
})

test('worker contracts preserve acceptance criteria and integration context', async () => {
  const projection = new PiAuthorTaskProjection(async (input) => {
    assert.deepEqual(input.acceptance_criteria, ['Existing callers pass'])
    assert.equal(input.integration_context, 'The adapter is ready; update consumers')
    return { status: 'completed', agent: input.agent, description: input.description, report: 'checked', limitation: 'Unverified worker report' }
  })
  const result = await projection.execute({ description: 'Migrate consumers', prompt: 'Update the callers', acceptance_criteria: ['Existing callers pass'], integration_context: 'The adapter is ready; update consumers' })
  assert.equal(result.status, 'completed')
})
