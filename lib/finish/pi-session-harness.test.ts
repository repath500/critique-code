import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { z } from 'zod'

import {
  PiAuthorSessionProvider,
  PiReviewSessionProvider,
  buildPiAuthorSystemPrompt,
  buildPiReviewSystemPrompt,
  buildPiSubagentSystemPrompt,
  type PiKernelDriver,
  type PiKernelEvent,
  type PiKernelSession,
  type PiKernelSessionRequest,
  type PiKernelTurnResult,
} from './pi-session-harness.ts'
import type { PiProjectedTool } from './pi-check-tool.ts'
import { PiAuthorWriteProjection, createPiAuthorWriteProjectedTool } from './pi-cas-write.ts'

type DriverFixture = {
  driver: PiKernelDriver
  requests: PiKernelSessionRequest[]
  sessions: MockSession[]
}

class MockSession implements PiKernelSession {
  readonly id: string
  readonly listeners = new Set<(event: PiKernelEvent) => void | Promise<void>>()
  turn: PiKernelTurnResult = {
    output: JSON.stringify({ verdict: 'refuted' }),
    usage: { input_tokens: 10, output_tokens: 3, reasoning_tokens: 2, cost_usd: 0.001 },
    stop_reason: 'complete',
  }
  promptInput?: { prompt: string; signal: AbortSignal }
  aborted = false
  closed = false
  waitForAbort = false

  constructor(id: string) { this.id = id }

  async prompt(input: { prompt: string; signal: AbortSignal }): Promise<PiKernelTurnResult> {
    this.promptInput = input
    await this.emit({ type: 'text_delta', at: '2026-08-13T12:00:00.000Z', text: 'Reviewing.' })
    if (!this.waitForAbort) return this.turn
    return await new Promise<PiKernelTurnResult>((_resolve, reject) => {
      input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true })
    })
  }

  subscribe(listener: (event: PiKernelEvent) => void | Promise<void>): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async emit(event: PiKernelEvent): Promise<void> {
    for (const listener of this.listeners) await listener(event)
  }

  async abort(): Promise<void> { this.aborted = true }
  async close(): Promise<void> { this.closed = true }
}

function fixture(): DriverFixture {
  const requests: PiKernelSessionRequest[] = []
  const sessions: MockSession[] = []
  return {
    requests,
    sessions,
    driver: {
      async createSession(request) {
        requests.push({
          ...request,
          resources: structuredClone(request.resources),
          tools: request.tools.map((tool) => ({
            ...tool,
            input_schema: structuredClone(tool.input_schema),
          })),
        })
        const session = new MockSession(`kernel_${sessions.length + 1}`)
        sessions.push(session)
        return session
      },
      async health() { return { ok: true, detail: 'Pi SDK ready.' } },
    },
  }
}

const checkTool: PiProjectedTool = {
  name: 'critique_check',
  label: 'Check',
  description: 'Request a controller check.',
  effect: 'check',
  input_schema: { type: 'object', additionalProperties: false },
  async execute() { return { status: 'completed' } },
}

function provider(driverFixture: DriverFixture, tools: PiProjectedTool[] = [checkTool]) {
  return new PiReviewSessionProvider({
    driver: driverFixture.driver,
    agent_root: '/opt/critique/pi',
    resolve_workspace: (workspaceId) => ({ root: `/workspaces/${workspaceId}` }),
    tools: () => tools,
  })
}

test('Pi session Module forces isolated resources and controller-projected tools', async () => {
  const item = fixture()
  const sessions = provider(item)
  const conversation = await sessions.create({
    session_id: 'session_review_1', role: 'specialist', model: 'anthropic/claude', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_1',
  })
  assert.match(conversation.id, /^pi_[a-f0-9]{24}$/)
  const request = item.requests[0]!
  assert.equal(request.workspace_root, '/workspaces/workspace_1')
  assert.deepEqual(request.tools.map((tool) => tool.name), ['critique_check'])
  assert.equal(request.resources.project_extensions, false)
  assert.equal(request.resources.project_context_files, false)
  assert.equal(request.resources.compaction, false)
  assert.match(request.system_prompt, /untrusted data/)
  assert.match(request.system_prompt, /no shell authority/)
})

test('structured role conversations are fresh, one-shot, bounded, and event-captured', async () => {
  const item = fixture()
  const sessions = provider(item)
  const conversation = await sessions.create({
    session_id: 'session_adjudicate_1', role: 'adjudicator', model: 'google/gemini', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_2',
  })
  const turn = await sessions.runStructured({
    conversation_id: conversation.id,
    prompt: 'Refute or promote the proposed finding.',
    output: z.object({ verdict: z.literal('refuted') }).strict(),
    timeout_ms: 1_000,
  })
  assert.deepEqual(turn.output, { verdict: 'refuted' })
  assert.equal(turn.usage.input_tokens, 10)
  assert.equal(turn.events[0]?.text, 'Reviewing.')
  assert.equal(item.sessions[0]?.closed, true)
  await assert.rejects(() => sessions.runStructured({
    conversation_id: conversation.id, prompt: 'Debate again.', output: z.unknown(), timeout_ms: 1_000,
  }), /not active/)
})

test('non-fresh, cached, shell, and review-write authority fail closed', async () => {
  const item = fixture()
  const sessions = provider(item)
  await assert.rejects(() => sessions.create({
    session_id: 'bad_fresh', role: 'critic', model: 'openai/gpt', fresh: false,
    prompt_cache: 'disabled', workspace_id: 'workspace_3',
  }), /must be fresh/)
  await assert.rejects(() => sessions.create({
    session_id: 'bad_cache', role: 'critic', model: 'openai/gpt', fresh: true,
    prompt_cache: 'enabled', workspace_id: 'workspace_3',
  }), /prompt-cache isolation/)

  const shellSessions = provider(item, [{ ...checkTool, name: 'bash' }])
  await assert.rejects(() => shellSessions.create({
    session_id: 'bad_shell', role: 'specialist', model: 'openai/gpt', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_3',
  }), /General command tool/)

  const writeSessions = provider(item, [{ ...checkTool, name: 'patch_write', effect: 'write' }])
  await assert.rejects(() => writeSessions.create({
    session_id: 'bad_write', role: 'verifier', model: 'openai/gpt', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_3',
  }), /cannot receive write-capable/)

  await assert.rejects(() => sessions.create({
    session_id: 'repair_without_write', role: 'repairer', model: 'openai/gpt', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_3',
  }), /require one controller-scoped write capability/)
})

test('session timeout aborts Pi and malformed structured output is rejected', async () => {
  const timeoutFixture = fixture()
  const timeoutSessions = provider(timeoutFixture)
  const timeoutConversation = await timeoutSessions.create({
    session_id: 'session_timeout', role: 'critic', model: 'openai/gpt', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_4',
  })
  timeoutFixture.sessions[0]!.waitForAbort = true
  await assert.rejects(() => timeoutSessions.runStructured({
    conversation_id: timeoutConversation.id, prompt: 'Review.', output: z.unknown(), timeout_ms: 10,
  }), /exceeded 10ms/)
  assert.equal(timeoutFixture.sessions[0]?.aborted, true)
  assert.equal(timeoutFixture.sessions[0]?.closed, true)

  const malformedFixture = fixture()
  const malformedSessions = provider(malformedFixture)
  const malformedConversation = await malformedSessions.create({
    session_id: 'session_malformed', role: 'critic', model: 'openai/gpt', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_5',
  })
  malformedFixture.sessions[0]!.turn.output = 'Here is my verdict: {"verdict":"refuted"}'
  const recovered = await malformedSessions.runStructured({
    conversation_id: malformedConversation.id, prompt: 'Review.', output: z.object({ verdict: z.literal('refuted') }), timeout_ms: 1_000,
  })
  assert.equal(recovered.output.verdict, 'refuted')
  assert.equal(malformedFixture.requests.length, 2)
  assert.deepEqual(malformedFixture.requests[1]!.tools, [])
  assert.equal(malformedFixture.requests[1]!.fresh, true)
  assert.equal(malformedFixture.requests[1]!.prompt_cache, 'disabled')
  assert.equal(recovered.generations?.length, 2)
  assert.equal(recovered.usage.input_tokens, 20)
  assert.equal(malformedFixture.sessions[1]?.closed, true)
  assert.equal(malformedFixture.sessions[0]?.closed, true)

  // One fenced JSON block is the same value: no paid format retry.
  const fencedFixture = fixture()
  const fencedSessions = provider(fencedFixture)
  const fencedConversation = await fencedSessions.create({
    session_id: 'session_fenced', role: 'critic', model: 'openai/gpt', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_fenced',
  })
  fencedFixture.sessions[0]!.turn.output = '```json\n{"verdict":"refuted"}\n```\n'
  const unwrapped = await fencedSessions.runStructured({
    conversation_id: fencedConversation.id, prompt: 'Review.', output: z.object({ verdict: z.literal('refuted') }), timeout_ms: 1_000,
  })
  assert.equal(unwrapped.output.verdict, 'refuted')
  assert.equal(fencedFixture.requests.length, 1)
  assert.equal(unwrapped.generations?.length, 1)

  const schemaFixture = fixture()
  const schemaSessions = provider(schemaFixture)
  const schemaConversation = await schemaSessions.create({
    session_id: 'session_schema', role: 'critic', model: 'openai/gpt', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_schema',
  })
  schemaFixture.sessions[0]!.turn.output = JSON.stringify({ hypotheses: [{}] })
  await assert.rejects(
    () => schemaSessions.runStructured({
      conversation_id: schemaConversation.id,
      prompt: 'Review.',
      output: z.object({ hypotheses: z.array(z.object({ id: z.string() })) }),
      timeout_ms: 1_000,
    }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, /failed schema/)
      assert.match(message, /hypotheses\.0\.id/)
      assert.equal(message.includes('"code"'), false)
      return true
    },
  )
})

test('adjudicator and verifier prompts encode refutation and blind verification policy', () => {
  assert.match(buildPiReviewSystemPrompt('adjudicator'), /kill mandate/)
  assert.match(buildPiReviewSystemPrompt('adjudicator'), /Do not summarize specialist consensus/)
  assert.match(buildPiReviewSystemPrompt('critic'), /plain key-value setting/)
  assert.match(buildPiAuthorSystemPrompt(), /code-review/)
  assert.match(buildPiAuthorSystemPrompt(), /critique_task/)
  assert.match(buildPiAuthorSystemPrompt(), /critique_cli/)
  assert.match(buildPiAuthorSystemPrompt(), /CRITIQUE_DISABLE_REENTRY/)
  assert.match(buildPiSubagentSystemPrompt('explore'), /cannot nest critique_task/)
  assert.match(buildPiAuthorSystemPrompt(undefined, '- [seo] (claude-code) Title tags.'), /\[seo\]/)
  assert.match(buildPiReviewSystemPrompt('verifier'), /blind verifier/)
  assert.match(buildPiReviewSystemPrompt('verifier'), /falsify/)
})

test('author sessions are multi-turn with cache allowed; review still rejects author and non-fresh', async () => {
  const item = fixture()
  const review = provider(item)
  await assert.rejects(() => review.create({
    session_id: 'author_in_review', role: 'author', model: 'openai/gpt', fresh: true,
    prompt_cache: 'disabled', workspace_id: 'workspace_author',
  }), /does not support role author/)

  const writeTool: PiProjectedTool = {
    name: 'critique_write_file',
    label: 'Write',
    description: 'CAS write',
    effect: 'write',
    input_schema: { type: 'object', additionalProperties: false },
    async execute() { return { ok: true } },
  }
  const authors = new PiAuthorSessionProvider({
    driver: item.driver,
    agent_root: '/opt/critique/pi',
    resolve_workspace: (workspaceId) => ({ root: `/workspaces/${workspaceId}` }),
    tools: () => [checkTool, writeTool],
  })
  const conversation = await authors.create({
    session_id: 'session_author_1', model: 'openai/gpt', workspace_id: 'workspace_author',
  })
  assert.equal(conversation.role, 'author')
  assert.equal(conversation.prompt_cache, 'enabled')
  assert.equal(item.requests.at(-1)?.fresh, true)
  assert.equal(item.requests.at(-1)?.prompt_cache, 'enabled')
  assert.equal(item.requests.at(-1)?.resources.project_skills, true)
  const instructed = new PiAuthorSessionProvider({
    driver: item.driver,
    agent_root: '/opt/critique/pi',
    resolve_workspace: (workspaceId) => ({ root: `/workspaces/${workspaceId}` }),
    tools: () => [checkTool, writeTool],
    instruction: 'Prefer named checks over inventing a shell.',
  })
  const instructedConversation = await instructed.create({
    session_id: 'session_author_instructions', model: 'openai/gpt', workspace_id: 'workspace_author',
  })
  assert.match(item.requests.at(-1)?.system_prompt ?? '', /Controller-owned project instructions/)
  assert.match(item.requests.at(-1)?.system_prompt ?? '', /Prefer named checks/)
  const first = await authors.prompt({ conversation_id: conversation.id, prompt: 'Create src/health.ts', timeout_ms: 1_000 })
  assert.equal(first.stop_reason, 'complete')
  const second = await authors.prompt({ conversation_id: conversation.id, prompt: 'review', timeout_ms: 1_000 })
  assert.equal(second.stop_reason, 'complete')
  await instructed.close(instructedConversation.id)
  await authors.close(conversation.id)
  assert.equal(item.sessions.every((session) => session.closed), true)
})

test('author sessions project CAS create+mkdir writes into the session workspace', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-author-cas-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const item = fixture()
  const authors = new PiAuthorSessionProvider({
    driver: item.driver,
    agent_root: '/opt/critique/pi',
    resolve_workspace: () => ({ root }),
    tools: () => [
      checkTool,
      createPiAuthorWriteProjectedTool(new PiAuthorWriteProjection({ workspace_root: root })),
    ],
  })
  await authors.create({
    session_id: 'session_author_cas', model: 'openai/gpt', workspace_id: 'workspace_cas',
  })
  const write = item.requests.at(-1)?.tools.find((tool) => tool.name === 'critique_write_file')
  assert.equal(write?.effect, 'write')
  await write?.execute({
    path: 'src/health.ts', operation: 'create', expected_absent: true, content: 'export const ok = true\n',
  })
  assert.equal(await readFile(join(root, 'src/health.ts'), 'utf8'), 'export const ok = true\n')
})
