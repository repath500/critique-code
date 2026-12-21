import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  capabilityManifestSchema,
  checkExecutionResultSchema,
  toolObservationSchema,
  type CheckRequest,
} from '@critique/protocol'

import { runLocalCritiqueCodeAuthor } from './critique-code-local-author.ts'
import type { PiKernelDriver, PiKernelEvent, PiKernelSession, PiKernelTurnResult } from './pi-session-harness.ts'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

test('greetings produce a reply without creating a coding contract, calling a model, or reviewing dirty work', async (context) => {
  const root = await gitRepo()
  context.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'notes.md'), 'existing user work\n')
  const events: PiKernelEvent[] = []
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/model', CRITIQUE_CODE_HOME: join(root, '.home') },
    driver: {
      async health() { return { ok: true, detail: 'test driver' } },
      async createSession() { throw new Error('Greeting must not open a model session') },
    },
    review: async () => { throw new Error('Greeting must not review existing work') },
    manifest,
    host_tools: 'none',
    lines: ['hi', 'thanks'],
    stdout: { write() {} }, stderr: { write() {} },
    on_kernel_event: (event) => events.push(event),
  })
  assert.equal(result.kind, 'session_ended')
  if (result.kind === 'session_ended') assert.equal(result.session, undefined)
  assert.match(events.map((event) => event.text).join(' '), /What would you like/)
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), 'existing user work\n')
})

test('busy follows model execution and workers can run after an interruption', async (context) => {
  const root = await gitRepo()
  context.after(() => rm(root, { recursive: true, force: true }))
  const states: boolean[] = []
  let interrupt!: () => Promise<void>
  let turns = 0
  let workers = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/model', CRITIQUE_CODE_HOME: join(root, '.home') },
    driver: {
      async health() { return { ok: true, detail: 'test driver' } },
      async createSession(request) {
        return {
          id: request.session_id,
          async prompt() {
            assert.equal(states.at(-1), true)
            if (request.session_id.includes('_sub_')) workers++
            else if (++turns === 1) await interrupt()
            else {
              const task = request.tools.find((tool) => tool.name === 'critique_task')!
              const ran = await task.execute({ agent: 'explore', description: 'Inspect readme', prompt: 'Read the readme' }) as { status: string }
              assert.equal(ran.status, 'completed')
            }
            return { output: 'Inspected.', usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 }, stop_reason: 'complete' as const }
          },
          subscribe() { return () => {} }, async abort() {}, async close() {},
        }
      },
    },
    manifest, host_tools: 'none',
    lines: ['Inspect the repository', 'Delegate the remaining investigation', '/exit'],
    stdout: { write() {} }, stderr: { write() {} },
    bind_interrupt: (callback) => { interrupt = callback },
    on_turn_state: (busy) => states.push(busy),
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(workers, 1)
  assert.equal(states.at(-1), false)
})

async function gitRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-author-'))
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 'test@critique.sh')
  git(root, 'config', 'user.name', 'Critique Test')
  await writeFile(join(root, 'readme.md'), 'hello\n')
  git(root, 'add', 'readme.md')
  git(root, 'commit', '-qm', 'base')
  return realpath(root)
}

const digest = (character: string) => `sha256:${character.repeat(64)}` as const
const state = {
  tree_digest: digest('a'),
  base_sha: 'abc123',
  candidate_sha: 'def456',
  relevant_file_digests: { 'readme.md': digest('b') },
  env_digest: digest('c'),
  observed_at: '2026-08-15T04:40:00.000Z',
}
const manifest = capabilityManifestSchema.parse({
  schema_version: 'critique.capability-manifest.v1',
  repository_state: state,
  manifest_digest: digest('d'),
  projects: [{ project_id: 'root', root: '.', configured_capabilities: ['search.literal'] }],
  available_capabilities: ['search.literal'],
  discovered_at: '2026-08-15T04:40:00.000Z',
})

function recordingChecks(received: CheckRequest[]) {
  return {
    async execute(request: CheckRequest) {
      received.push(request)
      const result = checkExecutionResultSchema.parse({
        schema_version: 'critique.check-result.v1',
        check_id: 'chk_author_named',
        status: 'completed',
        exit_code: 0,
        duration_ms: 8,
        stdout_digest: digest('1'),
        stderr_digest: digest('2'),
        output_summary: 'ok export present.',
        state,
        attestation: {
          isolation: 'cgroup_v2',
          workspace_state_digest: state.tree_digest,
          tool_binary_digest: digest('3'),
          network: 'enforced',
          writes: 'enforced',
          resources: {
            wall_timeout: 'enforced', cpu_time: 'enforced', memory: 'enforced', process_count: 'enforced',
            open_files: 'enforced', output_bytes: 'enforced', artifact_bytes: 'enforced',
          },
        },
      })
      const observation = toolObservationSchema.parse({
        schema_version: 'critique.tool-observation.v1',
        observation_id: 'obs_author_named',
        check_id: result.check_id,
        kind: 'reference',
        severity: 'info',
        message: 'ok',
        path: 'src/health.ts',
        fingerprint: digest('4'),
      })
      return {
        result,
        assessment: {
          binding: 'valid' as const,
          evidence_eligible: true,
          maximum_strength: 'E2_OBSERVATION' as const,
          limitations: [],
        },
        observations: [observation],
        proof_semantics: 'context_only' as const,
      }
    },
  }
}

function authorDriver(): PiKernelDriver {
  return {
    async createSession(request) {
      assert.match(request.system_prompt, /Repository map \(prepared deterministically before authoring\)/)
      let wrote = false
      let checked = false
      return {
        id: 'author_kernel',
        async prompt(): Promise<PiKernelTurnResult> {
          const write = request.tools.find((tool) => tool.name === 'critique_write_file')
          const check = request.tools.find((tool) => tool.name === 'critique_check')
          if (write && !wrote) {
            await write.execute({
              path: 'src/health.ts',
              operation: 'create',
              expected_absent: true,
              content: 'export const ok = true\n',
            })
            wrote = true
            const read = request.tools.find((tool) => tool.name === 'critique_read_source')
            if (read) {
              const source = await read.execute({ path: 'src/health.ts', start_line: 1 }) as { content?: string }
              assert.match(source.content ?? '', /export const ok = true/)
            }
          }
          if (check && wrote && !checked) {
            const named = await check.execute({
              capability: 'search.literal',
              operation: 'query',
              target: { paths: ['src/health.ts'], query: 'ok' },
              purpose: 'Confirm the health export exists.',
              budget_class: 'light',
            }) as { evidence_eligible?: boolean }
            assert.equal(named.evidence_eligible, false)
            checked = true
          }
          assert.equal(request.tools.some((tool) => /^(bash|shell|exec)$/i.test(tool.name)), false)
          const names = request.tools.map((tool) => tool.name).sort()
          if (request.session_id.includes('_explore_sub_')) {
            assert.deepEqual(names, ['critique_check', 'critique_read_source', 'critique_workspace'])
          } else if (/_sub_\d+$/.test(request.session_id)) {
            assert.equal(names.includes('critique_task'), false)
            assert.equal(names.includes('critique_cli'), false)
            assert.ok(names.includes('critique_write_file'))
            assert.ok(names.includes('critique_patch'))
          } else {
            assert.deepEqual(
              names,
              ['critique_check', 'critique_cli', 'critique_patch', 'critique_read_source', 'critique_run', 'critique_task', 'critique_workspace', 'critique_write_file'],
            )
          }
          return {
            output: 'Created src/health.ts',
            usage: { input_tokens: 8, output_tokens: 4, reasoning_tokens: 0 },
            stop_reason: 'complete',
          }
        },
        subscribe(_listener: (event: PiKernelEvent) => void | Promise<void>) { return () => {} },
        async abort() {},
        async close() {},
      } satisfies PiKernelSession
    },
    async health() { return { ok: true, detail: 'test author driver' } },
  }
}

function subagentDriver(): PiKernelDriver {
  return {
    async createSession(request) {
      return {
        id: `kernel_${request.session_id}`,
        async prompt(): Promise<PiKernelTurnResult> {
          const names = request.tools.map((tool) => tool.name).sort()
          const task = request.tools.find((tool) => tool.name === 'critique_task')
          if (task) {
            assert.deepEqual(
              names,
              ['critique_check', 'critique_cli', 'critique_patch', 'critique_read_source', 'critique_run', 'critique_task', 'critique_workspace', 'critique_write_file'],
            )
            const result = await task.execute({
              description: 'Find health export',
              prompt: 'Read src/health.ts and report whether ok is exported.',
              agent: 'explore',
            }) as { status?: string; report?: string; agent?: string }
            assert.equal(result.status, 'completed')
            assert.equal(result.agent, 'explore')
            assert.match(result.report ?? '', /ok export/)
            return {
              output: 'Worker found the health export.',
              usage: { input_tokens: 8, output_tokens: 4, reasoning_tokens: 0 },
              stop_reason: 'complete',
            }
          }
          assert.deepEqual(names, ['critique_check', 'critique_read_source', 'critique_workspace'])
          const read = request.tools.find((tool) => tool.name === 'critique_read_source')
          if (read) {
            const source = await read.execute({ path: 'src/health.ts', start_line: 1 }) as { content?: string }
            assert.match(source.content ?? '', /export const ok = true/)
          }
          return {
            output: 'ok export is present in src/health.ts',
            usage: { input_tokens: 4, output_tokens: 6, reasoning_tokens: 0 },
            stop_reason: 'complete',
          }
        },
        subscribe(_listener: (event: PiKernelEvent) => void | Promise<void>) { return () => {} },
        async abort() {},
        async close() {},
      } satisfies PiKernelSession
    },
    async health() { return { ok: true, detail: 'subagent driver' } },
  }
}

function liveEventsDriver(): PiKernelDriver {
  return {
    async createSession() {
      const listeners = new Set<(event: PiKernelEvent) => void | Promise<void>>()
      return {
        id: 'author_live',
        async prompt(): Promise<PiKernelTurnResult> {
          const emit = (event: PiKernelEvent) => {
            for (const listener of listeners) void listener(event)
          }
          emit({ type: 'reasoning_delta', at: '2026-08-15T16:00:00.000Z', text: 'Will write hello.ts. ' })
          emit({ type: 'tool_started', at: '2026-08-15T16:00:00.100Z', tool_name: 'critique_write_file', detail: 'hello.ts' })
          emit({ type: 'tool_completed', at: '2026-08-15T16:00:00.200Z', tool_name: 'critique_write_file', detail: 'hello.ts' })
          emit({ type: 'text_delta', at: '2026-08-15T16:00:00.300Z', text: 'Created hello.ts' })
          return {
            output: 'Created hello.ts',
            usage: { input_tokens: 8, output_tokens: 4, reasoning_tokens: 2 },
            stop_reason: 'complete',
          }
        },
        subscribe(listener: (event: PiKernelEvent) => void | Promise<void>) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        async abort() {},
        async close() {},
      } satisfies PiKernelSession
    },
    async health() { return { ok: true, detail: 'live events' } },
  }
}

function passiveAuthorDriver(onPrompt?: (prompt: string) => void): PiKernelDriver {
  return {
    async createSession(request) {
      return {
        id: request.session_id,
        async prompt(input): Promise<PiKernelTurnResult> {
          onPrompt?.(input.prompt)
          return {
            output: 'No file changes made.',
            usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
            stop_reason: 'complete',
          }
        },
        subscribe(_listener: (event: PiKernelEvent) => void | Promise<void>) { return () => {} },
        async abort() {},
        async close() {},
      } satisfies PiKernelSession
    },
    async health() { return { ok: true, detail: 'passive author driver' } },
  }
}

function reviewedAuthorResult(reviewRunId: string): never {
  return {
    kind: 'outcome',
    outcome: {
      schema_version: 'critique.code-review-outcome.v1',
      status: 'reviewed',
      completed_at: '2026-08-15T04:42:01.000Z',
      route: { review_run_id: reviewRunId, reasons: ['author_gate'] },
      preflight: { status: 'ready', model_spend_allowed: true },
      report: { findings: [], conclusion: 'none_promoted' },
    },
  } as never
}

function turnScopedEventsDriver(): PiKernelDriver {
  return {
    async createSession(request) {
      const listeners = new Set<(event: PiKernelEvent) => void | Promise<void>>()
      let turns = 0
      return {
        id: request.session_id,
        async prompt(): Promise<PiKernelTurnResult> {
          turns += 1
          if (turns === 1) {
            const event: PiKernelEvent = {
              type: 'text_delta',
              at: '2026-08-15T16:00:00.000Z',
              text: 'first streamed',
            }
            for (const listener of listeners) void listener(event)
          }
          return {
            output: turns === 1 ? 'first streamed' : 'second fallback',
            usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
            stop_reason: 'complete',
          }
        },
        subscribe(listener: (event: PiKernelEvent) => void | Promise<void>) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        async abort() {},
        async close() {},
      } satisfies PiKernelSession
    },
    async health() { return { ok: true, detail: 'turn-scoped events' } },
  }
}

function io() {
  let stdout = ''
  let stderr = ''
  return {
    stdout: { write(chunk: string) { stdout += chunk } },
    stderr: { write(chunk: string) { stderr += chunk } },
    captured: () => ({ stdout, stderr }),
  }
}

test('interactive author without models or a driver stays kernel_required, not a fake chat', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-author-home-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const stream = io()
  const result = await runLocalCritiqueCodeAuthor({
    cwd: process.cwd(),
    env: { CRITIQUE_CODE_HOME: home, CRITIQUE_CODE_PI_DRIVER: 'off' },
    lines: ['Add a health module.'],
    ...stream,
  })
  assert.equal(result.kind, 'kernel_required')
  assert.match(result.limitation, /not a fake chat/)
})

test('author REPL creates a file, runs a named check, and reviews without leaking the transcript', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const received: CheckRequest[] = []
  const stream = io()
  const secret = 'SECRET_AUTHOR_CHAT_DO_NOT_LEAK'
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: authorDriver(),
    checks: recordingChecks(received),
    manifest,
    host_tools: 'none',
    lines: [
      'Add a health module that exports ok.',
      secret,
      'review',
    ],
    now: () => new Date('2026-08-15T04:42:00.000Z'),
    async review(input) {
      assert.equal(input.intent, 'Add a health module that exports ok.')
      assert.doesNotMatch(input.intent ?? '', /SECRET_AUTHOR/)
      assert.equal(input.cwd, root)
      return {
        kind: 'outcome',
        outcome: {
          schema_version: 'critique.code-review-outcome.v1',
          status: 'reviewed',
          completed_at: '2026-08-15T04:42:01.000Z',
          route: { review_run_id: 'review_author_repl', reasons: ['author_gate'] },
          preflight: { status: 'ready', model_spend_allowed: true },
          report: { findings: [], conclusion: 'none_promoted' },
        } as never,
      }
    },
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  if (result.kind !== 'session_ended') return
  assert.equal(result.last_review?.kind, 'outcome')
  assert.equal(result.last_handoff?.author_transcript_withheld, true)
  assert.equal(JSON.stringify(result.last_handoff).includes(secret), false)
  assert.deepEqual(result.session?.changed_paths, ['src/health.ts'])
  assert.equal(result.session?.writes_used, 1)
  assert.equal(result.session?.creates_used, 1)
  assert.equal(await readFile(join(root, 'src/health.ts'), 'utf8'), 'export const ok = true\n')
  assert.equal(received.length, 1)
  assert.equal(received[0]?.capability, 'search.literal')
  assert.match(stream.captured().stderr, /not a correctness proof/)
  assert.match(stream.captured().stderr, /transcript is withheld/)
  assert.match(stream.captured().stderr, /Review checkpoint saved/)
  assert.match(stream.captured().stderr, /Human Reviewer Callouts/)
})

test('author can fan out a read-only explore worker', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src/health.ts'), 'export const ok = true\n')
  const stream = io()
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: subagentDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['Where is ok exported?', '/exit'],
    now: () => new Date('2026-08-16T06:00:00.000Z'),
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
})

test('author /review since skips a second harness run when the capsule is unchanged', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'REVIEW_GUIDELINES.md'), 'Prefer fail-fast error handling.\n')
  const stream = io()
  let reviews = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: authorDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: [
      'Add a health module that exports ok.',
      '/review',
      '/review since',
    ],
    now: () => new Date('2026-08-15T04:42:00.000Z'),
    async review(input) {
      reviews += 1
      assert.match(input.constraints?.join('\n') ?? '', /fail-fast/)
      return {
        kind: 'outcome',
        outcome: {
          schema_version: 'critique.code-review-outcome.v1',
          status: 'reviewed',
          completed_at: '2026-08-15T04:42:01.000Z',
          route: { review_run_id: 'review_author_repl', reasons: ['author_gate'] },
          preflight: { status: 'ready', model_spend_allowed: true },
          report: { findings: [], conclusion: 'none_promoted' },
        } as never,
      }
    },
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(reviews, 1)
  assert.match(stream.captured().stderr, /No changes since the last review checkpoint/)
  assert.match(stream.captured().stderr, /Since-review is empty/)
})

test('task-wide review budget stops repeated review cycles and persists the stop reason', async (context) => {
  const root = await gitRepo()
  const store = await mkdtemp(join(tmpdir(), 'critique-code-author-review-budget-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(store, { recursive: true, force: true })
  })
  let reviews = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    store_root: store,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: passiveAuthorDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    intent: 'Review this task within a bounded cycle budget.',
    cycle_budget: { max_review_cycles: 1 },
    lines: ['/review all', '/review all', '/exit'],
    async review() {
      reviews += 1
      return reviewedAuthorResult('review_bounded_cycle')
    },
    ...io(),
  })
  assert.equal(reviews, 1)
  assert.equal(result.kind, 'session_ended')
  if (result.kind !== 'session_ended') return
  assert.equal(result.cycle_state?.usage.review_cycles, 1)
  assert.equal(result.cycle_state?.stop_reason, 'review_cycle_budget')
  const persisted = new (await import('./critique-code-session-ops.ts')).FileSessionOpsStore(store)
  await persisted.load()
  assert.equal(persisted.latestAuthorSession(root)?.cycle_state?.stop_reason, 'review_cycle_budget')
})

test('author /review pr stays off git checkout and /review all re-runs the harness', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'REVIEW_GUIDELINES.md'), 'Prefer fail-fast error handling.\n')
  const stream = io()
  let reviews = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: authorDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: [
      'Add a health module that exports ok.',
      '/review pr 12',
      '/review',
      '/review all',
    ],
    now: () => new Date('2026-08-15T04:42:00.000Z'),
    async review() {
      reviews += 1
      return {
        kind: 'outcome',
        outcome: {
          schema_version: 'critique.code-review-outcome.v1',
          status: 'reviewed',
          completed_at: '2026-08-15T04:42:01.000Z',
          route: { review_run_id: 'review_author_repl', reasons: ['author_gate'] },
          preflight: { status: 'ready', model_spend_allowed: true },
          report: { findings: [], conclusion: 'none_promoted' },
        } as never,
      }
    },
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(reviews, 2)
  assert.match(stream.captured().stderr, /not a git checkout/)
  assert.match(stream.captured().stderr, /critique-code review --base/)
})

test('OpenRouter key without --models uses DeepSeek V4.1 Flash', async (context) => {
  const root = await gitRepo()
  const home = await mkdtemp(join(tmpdir(), 'critique-code-author-home-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  })
  const stream = io()
  const models: string[] = []
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_HOME: home, OPENROUTER_API_KEY: 'sk-or-test-key' },
    driver: {
      async createSession(request) {
        models.push(request.model)
        return {
          id: request.session_id,
          async prompt() {
            return {
              output: 'ok',
              events: [],
              usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'test' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['Say hi.', 'exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.deepEqual(models, ['openrouter/deepseek/deepseek-v4.1-flash-1214'])
  assert.match(stream.captured().stderr, /deepseek-v4\.1-flash/)
})

test('author REPL streams thinking, tool calls, and text as they happen', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: liveEventsDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['Create hello.ts', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  const stderr = stream.captured().stderr
  assert.match(stderr, /write/)
  assert.match(stderr, /hello\.ts/)
  assert.match(stderr, /Created hello.ts/)
  assert.doesNotMatch(stderr, /Will write hello\.ts/)
})

test('slash help and unknown commands never reach the model', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  let prompts = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() {
        return {
          id: 'author_slash',
          async prompt() {
            prompts += 1
            return {
              output: 'should not run',
              usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'slash' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['/help', '/please-write-code', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(prompts, 0)
  assert.match(stream.captured().stderr, /never sent to the model/)
  assert.match(stream.captured().stderr, /Unknown command \/please-write-code/)
})

test('explicit /exit before any author task ends cleanly, EOF does not', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const run = (lines: string[]) => runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() { throw new Error('no author session expected') },
      async health() { return { ok: true, detail: 'exit' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines,
    ...io(),
  })
  const exited = await run(['/help', '/exit'])
  assert.equal(exited.kind, 'session_ended')
  if (exited.kind === 'session_ended') assert.equal(exited.finalization, 'complete')
  const eof = await run(['/help'])
  if (eof.kind === 'session_ended') assert.equal(eof.finalization, 'incomplete')
})

test('an active goal is durable controller context, not a slash prompt sent to the author', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  const prompts: string[] = []
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() {
        return {
          id: 'author_goal',
          async prompt(request) {
            prompts.push(request.prompt)
            return {
              output: 'working', usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 }, stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'goal' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['/goal Finish the health module with a clean native review.', 'Implement the module.', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(prompts.length, 1)
  assert.match(prompts[0]!, /Active CritiqueCode goal/)
  assert.match(prompts[0]!, /Finish the health module/)
  assert.match(prompts[0]!, /Implement the module/)
  assert.doesNotMatch(prompts[0]!, /^\/goal/m)
})

test('an active goal takes autonomous turns until the user pauses it', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  const prompts: string[] = []
  async function* lines() {
    yield '/goal Build the health module and finish only after native review.'
    await new Promise((resolve) => setTimeout(resolve, 650))
    yield '/goal pause'
    yield '/exit'
  }
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() {
        return {
          id: 'author_goal_autonomy',
          async prompt(request) {
            prompts.push(request.prompt)
            return { output: 'checkpoint complete', usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 }, stop_reason: 'complete' as const }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'goal-autonomy' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: lines(),
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.ok(prompts.length >= 1)
  assert.ok(prompts.every((prompt) => prompt.includes('Continue the active goal.')))
  assert.match(stream.captured().stderr, /Goal paused/)
})

test('unknown slash spelling suggests the closest command', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  let prompts = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() {
        return {
          id: 'author_typo',
          async prompt() {
            prompts += 1
            return {
              output: 'should not run',
              usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'typo' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['/reveiw', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(prompts, 0)
  assert.match(stream.captured().stderr, /Unknown command \/reveiw/)
  assert.match(stream.captured().stderr, /Closest: \/review(?:\s|$)/)
})

test('slash skill names prompt the author instead of unknown-command', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  const prompts: string[] = []
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() {
        return {
          id: 'author_skill',
          async prompt(input: { prompt: string }) {
            prompts.push(input.prompt)
            return {
              output: 'ok',
              usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'skill' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['/code-review', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(prompts.length, 1)
  assert.match(prompts[0] ?? '', /Follow the Code review skill \(code-review\)/)
  assert.match(prompts[0] ?? '', /not Evidence/)
})

test('author /critique spawns the Critique CLI sidecar and never prompts the model', async (context) => {
  const root = await gitRepo()
  const binDir = await mkdtemp(join(tmpdir(), 'critique-cli-bin-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(binDir, { recursive: true, force: true })
  })
  const binary = join(binDir, 'critique')
  await writeFile(binary, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({
  schema_version: 'finish.v1',
  run_id: 'fin_author',
  state: 'completed',
  outcome: 'verified',
  summary: 'sidecar from /critique',
  argv: process.argv.slice(2),
}))
`, { encoding: 'utf8', mode: 0o755 })
  await chmod(binary, 0o755)
  const stream = io()
  let prompts = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: {
      PATH: process.env.PATH,
      CRITIQUE_CODE_MODELS: 'test:family:test/author-model',
      CRITIQUE_CLI: binary,
    },
    driver: {
      async createSession() {
        return {
          id: 'unused',
          async prompt() {
            prompts += 1
            return { output: 'should not run', usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0 }, stop_reason: 'complete' as const }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'cli' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    intent: 'Add retries.',
    lines: ['/critique', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(prompts, 0)
  assert.match(stream.captured().stderr, /Critique CLI sidecar/)
  assert.match(stream.captured().stderr, /fin_author/)
  assert.match(stream.captured().stderr, /not CritiqueCode Evidence/)
})

test('command picker can select /exit without prompting the model', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  let prompts = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() {
        return {
          id: 'author_palette',
          async prompt() {
            prompts += 1
            return {
              output: 'should not run',
              usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'palette' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    settings_ui: {
      async select() { return '/exit' },
      async prompt() { return undefined },
      note() {},
    },
    lines: ['/'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(prompts, 0)
})

test('voice capture sends the transcript to the author', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  const prompts: string[] = []
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() {
        return {
          id: 'author_voice',
          async prompt(turn) {
            prompts.push(turn.prompt)
            return {
              output: 'Heard you.',
              usage: { input_tokens: 2, output_tokens: 2, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'voice' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    async voice() {
      return { transcript: 'add a health check in src/health.ts' }
    },
    lines: ['/voice', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.deepEqual(prompts, ['add a health check in src/health.ts'])
  assert.match(stream.captured().stderr, /you: add a health check/)
})

test('a missing provider key fails the turn and the next prompt starts a fresh author session', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  let sessions = 0
  let prompts = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession(request) {
        sessions += 1
        const id = request.session_id
        return {
          id,
          async prompt() {
            prompts += 1
            if (prompts === 1) {
              throw new Error('No API key found for openrouter.\nSee .vendor/node_modules/pi/docs/providers.md')
            }
            return {
              output: 'ok after login',
              usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'missing key' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['Inspect the readme', 'Inspect it again', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(result.reason, 'exit')
  assert.equal(prompts, 2)
  assert.equal(sessions, 2)
  assert.match(stream.captured().stderr, /No API key for openrouter.*\/keys.*\/login/)
  assert.doesNotMatch(stream.captured().stderr, /\.vendor\/node_modules/)
})

test('switching thinking keeps the prior discussion for the next model turn', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  const prompts: string[] = []
  const thinking: Array<string | undefined> = []
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession(request) {
        thinking.push(request.thinking_level)
        return {
          id: request.session_id,
          async prompt(turn) {
            prompts.push(turn.prompt)
            return {
              output: 'ok',
              usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'thinking' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['add a health check', '/thinking high', 'what did we discuss?', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(prompts[0], 'add a health check')
  assert.match(prompts[1] ?? '', /changed thinking to high/)
  assert.match(prompts[1] ?? '', /add a health check/)
  assert.match(prompts[1] ?? '', /what did we discuss\?/)
  assert.deepEqual(thinking, ['medium', 'high'])
  assert.match(stream.captured().stderr, /Thinking high/)
})

test('a new session starts a fresh author kernel without prior chat tokens', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  const prompts: string[] = []
  const sessions: string[] = []
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession(request) {
        sessions.push(request.session_id)
        return {
          id: request.session_id,
          async prompt(turn) {
            prompts.push(turn.prompt)
            return {
              output: 'ok',
              usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'new-session' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: [
      'secret from chat one',
      '/new',
      '/thinking high',
      'what are the local changes about now?',
      '/exit',
    ],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(prompts[0], 'secret from chat one')
  assert.equal(prompts[1], 'what are the local changes about now?')
  assert.equal(sessions.length, 2)
  assert.notEqual(sessions[0], sessions[1])
  assert.match(stream.captured().stderr, /New session/)
})

test('status, doctor, checkpoint, dismiss, and repeat stay off the model', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'notes.md'), 'dirty\n')
  const stream = io()
  let prompts = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      async createSession() {
        return {
          id: 'ops',
          async prompt() {
            prompts += 1
            return {
              output: 'should not run',
              usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
      async health() { return { ok: true, detail: 'ops' } },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: [
      '/status',
      '/doctor',
      '/checkpoint before-repair',
      '/dismiss hyp_ffffffffffffffffffffffff false-positive',
      '/repeat',
      '/exit',
    ],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  assert.equal(prompts, 0)
  const stderr = stream.captured().stderr
  assert.match(stderr, /Session status/)
  assert.match(stderr, /CritiqueCode doctor/)
  assert.match(stderr, /Checkpoint /)
  assert.match(stderr, /Suppressed/)
})

test('EOF reviews dirty work but records the author session as incomplete', async (context) => {
  const root = await gitRepo()
  const store = await mkdtemp(join(tmpdir(), 'critique-code-author-finalize-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(store, { recursive: true, force: true })
  })
  await writeFile(join(root, 'notes.md'), 'unfinished work\n')
  const stream = io()
  let reviews = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    store_root: store,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: passiveAuthorDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    intent: 'Review dirty work before I continue.',
    lines: [],
    async review() {
      reviews += 1
      return reviewedAuthorResult('review_eof_finalize')
    },
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  if (result.kind !== 'session_ended') return
  assert.equal(result.finalization, 'incomplete')
  assert.equal(result.reason, 'eof')
  assert.equal(reviews, 1)
  assert.equal(result.last_done, undefined)
  assert.equal(result.last_handoff?.author_transcript_withheld, true)
  const persisted = new (await import('./critique-code-session-ops.ts')).FileSessionOpsStore(store)
  await persisted.load()
  assert.equal(persisted.authorSessions()[0]?.lifecycle, 'incomplete')
})

test('/done blocks an unchanged mutation-required task even after a valid reviewed Outcome', async (context) => {
  const root = await gitRepo()
  const store = await mkdtemp(join(tmpdir(), 'critique-code-author-done-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(store, { recursive: true, force: true })
  })
  const stream = io()
  let reviews = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    store_root: store,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: passiveAuthorDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    intent: 'Finish the clean task.',
    lines: ['/done'],
    async review() {
      reviews += 1
      return reviewedAuthorResult('review_done_finalize')
    },
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  if (result.kind !== 'session_ended') return
  assert.equal(result.reason, 'blocked')
  assert.equal(result.finalization, 'incomplete')
  assert.equal(result.last_done, undefined)
  assert.notEqual(result.session?.status, 'complete')
  assert.equal(reviews, 1)
})

test('a resumed implementation remains incomplete until its requirements are revalidated', async (context) => {
  const root = await gitRepo()
  const store = await mkdtemp(join(tmpdir(), 'critique-code-author-resumed-done-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(store, { recursive: true, force: true })
  })
  const first = await runLocalCritiqueCodeAuthor({
    cwd: root,
    store_root: store,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: authorDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    intent: 'Resume and finalize this implementation.',
    lines: ['Add the health module.', '/review', '/exit'],
    async review() { return reviewedAuthorResult('review_resumed_first') },
    ...io(),
  })
  assert.equal(first.kind, 'session_ended')
  if (first.kind !== 'session_ended') return
  assert.equal(first.finalization, 'incomplete')

  const second = await runLocalCritiqueCodeAuthor({
    cwd: root,
    store_root: store,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: passiveAuthorDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['/done'],
    async review() { return reviewedAuthorResult('review_resumed_done') },
    ...io(),
  })
  assert.equal(second.kind, 'session_ended')
  if (second.kind !== 'session_ended') return
  assert.equal(second.finalization, 'incomplete')
  assert.equal(second.last_done, undefined)
  assert.notEqual(second.session?.status, 'complete')
})

test('author task metadata resumes across process restart without raw transcript', async (context) => {
  const root = await gitRepo()
  const store = await mkdtemp(join(tmpdir(), 'critique-code-author-resume-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(store, { recursive: true, force: true })
  })
  const secret = 'RAW_AUTHOR_TRANSCRIPT_SECRET'
  const first = await runLocalCritiqueCodeAuthor({
    cwd: root,
    store_root: store,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: passiveAuthorDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    intent: 'Resume this task with the same contract.',
    lines: [secret, '/exit'],
    ...io(),
  })
  assert.equal(first.kind, 'session_ended')
  if (first.kind !== 'session_ended') return
  assert.equal(first.finalization, 'incomplete')

  const prompts: string[] = []
  const second = await runLocalCritiqueCodeAuthor({
    cwd: root,
    store_root: store,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: passiveAuthorDriver((prompt) => prompts.push(prompt)),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['continue from the task', '/exit'],
    ...io(),
  })
  assert.equal(second.kind, 'session_ended')
  assert.equal(prompts.length, 1)
  assert.match(prompts[0] ?? '', /resumed after a process restart/)
  assert.match(prompts[0] ?? '', /Resume this task with the same contract/)
  assert.doesNotMatch(prompts[0] ?? '', new RegExp(secret))
  const raw = await readFile(join(store, 'session-ops.json'), 'utf8')
  assert.doesNotMatch(raw, new RegExp(secret))
  assert.match(raw, /critique\.code-author-session\.v1/)
})

test('resume refuses a repository whose working tree no longer matches the snapshot', async (context) => {
  const root = await gitRepo()
  const store = await mkdtemp(join(tmpdir(), 'critique-code-author-stale-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(store, { recursive: true, force: true })
  })
  const first = await runLocalCritiqueCodeAuthor({
    cwd: root,
    store_root: store,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: passiveAuthorDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    intent: 'Keep this task resumable.',
    lines: ['/exit'],
    ...io(),
  })
  assert.equal(first.kind, 'session_ended')
  await writeFile(join(root, 'readme.md'), 'changed outside the author session\n')
  let created = false
  const stream = io()
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    store_root: store,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: {
      ...passiveAuthorDriver(),
      async createSession(request) {
        created = true
        return passiveAuthorDriver().createSession(request)
      },
    },
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: [],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  if (result.kind !== 'session_ended') return
  assert.equal(result.finalization, 'stale')
  assert.match(result.limitation ?? '', /repository changed/i)
  assert.equal(created, false)
  assert.match(stream.captured().stderr, /stale\/incomplete/)
})

test('author kernel text fallback is scoped to the current turn', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const textEvents: string[] = []
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model' },
    driver: turnScopedEventsDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    lines: ['first', 'second', '/exit'],
    on_kernel_event(event) {
      if (event.type === 'text_delta' && event.text) textEvents.push(event.text)
    },
    ...io(),
  })
  assert.equal(result.kind, 'session_ended')
  assert.deepEqual(textEvents, ['first streamed', 'second fallback'])
})

test('/prs and /stats use the repository collector without starting author or review work', async (context) => {
  const root = await gitRepo()
  context.after(() => rm(root, { recursive: true, force: true }))
  const output: string[] = []
  let calls = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/model', CRITIQUE_CODE_HOME: join(root, '.home') },
    driver: {
      async health() { return { ok: true } },
      async createSession() { throw new Error('PR reports must not start author work') },
    },
    pr_run: async (args) => {
      calls++
      if (args[0] === 'pr') return { number: 123, state: 'OPEN', headRefOid: 'f'.repeat(40) }
      if (args[0] === 'repo') return { nameWithOwner: 'o/r', url: 'https://github.com/o/r' }
      if (args.some((arg) => arg.includes('query { viewer'))) return { data: { viewer: { login: 'me' } } }
      return { data: Object.fromEntries(['authored', 'awaiting', 'reviewed'].map((key) => [key, { issueCount: 0, nodes: [] }])) }
    },
    review: async () => { throw new Error('PR reports must not run the review harness') },
    manifest, host_tools: 'none', lines: ['/prs', '/stats --json', '/prs work 123'],
    stdout: { write(chunk) { output.push(chunk) } }, stderr: { write(chunk) { output.push(chunk) } },
  })
  assert.equal(result.kind, 'session_ended')
  if (result.kind === 'session_ended') assert.equal(result.session, undefined)
  assert.equal(calls, 8)
  assert.match(output.join(''), /Your open PRs/)
  assert.match(output.join(''), /Check out PR #123/)
  assert.match(output.join(''), /"reviewCycleHours": null/)
})

test('Ask is one read-only model turn with no task contract or review, even on a dirty tree', async (context) => {
  const root = await gitRepo()
  context.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'notes.md'), 'existing user work\n')
  const events: PiKernelEvent[] = []
  let turns = 0
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/model', CRITIQUE_CODE_HOME: join(root, '.home') },
    driver: {
      async health() { return { ok: true, detail: 'fixture' } },
      async createSession(request) {
        assert.deepEqual(request.tools.map((tool) => tool.name).sort(), ['critique_read_source', 'critique_search'])
        assert.deepEqual(request.tools.map((tool) => tool.effect), ['read', 'read'])
        assert.equal(request.tools.some((tool) => /write|exec|task|check|workspace/.test(tool.name)), false)
        let listener: ((event: PiKernelEvent) => void | Promise<void>) | undefined
        return {
          id: request.session_id,
          async prompt() {
            turns++
            await listener?.({ type: 'text_delta', at: new Date().toISOString(), text: 'Let me retry that source path.' })
            return { output: 'The file contains a greeting.', usage: { input_tokens: 1, output_tokens: 7, reasoning_tokens: 0 }, stop_reason: 'complete' as const }
          },
          subscribe(next) { listener = next; return () => { listener = undefined } }, async abort() {}, async close() {},
        }
      },
    },
    review: async () => { throw new Error('Ask must not review') },
    manifest, host_tools: 'none', lines: ['/ask Explain readme.md and then edit it.'],
    stdout: { write() {} }, stderr: { write() {} }, on_kernel_event: (event) => events.push(event),
  })
  assert.equal(turns, 1)
  assert.equal(result.kind, 'session_ended')
  if (result.kind === 'session_ended') { assert.equal(result.session, undefined); assert.equal(result.finalization, 'complete') }
  assert.equal(events.filter((event) => event.type === 'text_delta').length, 1)
  assert.equal(events.some((event) => event.text?.includes('retry')), false)
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), 'existing user work\n')
})

test('worker child usage is retained in generation ledger and /cost (12 in / 10 out)', async (context) => {
  const root = await gitRepo()
  context.after(() => rm(root, { recursive: true, force: true }))
  const stream = io()
  const result = await runLocalCritiqueCodeAuthor({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/author-model', CRITIQUE_CODE_HOME: join(root, '.home') },
    driver: {
      async health() { return { ok: true, detail: 'worker usage fixture' } },
      async createSession(request) {
        let calledWorker = false
        return {
          id: request.session_id,
          async prompt() {
            if (request.session_id.includes('_sub_')) {
              return {
                output: 'Worker inspected.',
                usage: { input_tokens: 4, output_tokens: 6, reasoning_tokens: 0, cache_read_tokens: 30, cost_usd: 0.02 },
                stop_reason: 'complete' as const,
              }
            }
            if (!calledWorker) {
              calledWorker = true
              const task = request.tools.find((tool) => tool.name === 'critique_task')!
              await task.execute({ agent: 'explore', description: 'Check export', prompt: 'Inspect files.' })
            }
            return {
              output: 'Parent done.',
              usage: { input_tokens: 8, output_tokens: 4, reasoning_tokens: 0, cache_read_tokens: 50, cost_usd: 0.01 },
              stop_reason: 'complete' as const,
            }
          },
          subscribe() { return () => {} },
          async abort() {},
          async close() {},
        }
      },
    },
    manifest,
    host_tools: 'none',
    lines: ['Inspect src and implement a change.', '/cost', '/exit'],
    ...stream,
  })
  assert.equal(result.kind, 'session_ended')
  if (result.kind !== 'session_ended') return
  const totalIn = (result.generations ?? []).reduce((sum, row) => sum + row.usage.input_tokens, 0)
  const totalOut = (result.generations ?? []).reduce((sum, row) => sum + row.usage.output_tokens, 0)
  const totalCacheRead = (result.generations ?? []).reduce((sum, row) => sum + (row.usage.cache_read_tokens ?? 0), 0)
  assert.equal(totalIn, 12)
  assert.equal(totalOut, 10)
  assert.equal(totalCacheRead, 80)
  assert.equal(result.spend_summary?.by_role.worker?.input_tokens, 4)
  assert.equal(result.spend_summary?.by_role.worker?.output_tokens, 6)
  assert.match(stream.captured().stderr, /\$0\.0300 confirmed/)
  assert.match(stream.captured().stderr, /cache 80 read/)
  assert.match(stream.captured().stderr, /- worker:/)
})
