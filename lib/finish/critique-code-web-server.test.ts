import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  capabilityManifestSchema,
  checkExecutionResultSchema,
  toolObservationSchema,
  type CheckRequest,
} from '@critique/protocol'

import {
  startCritiqueCodeWebServer,
  type CritiqueCodeWebServer,
} from './critique-code-web-server.ts'
import type { PiKernelDriver, PiKernelEvent, PiKernelSession, PiKernelTurnResult } from './pi-session-harness.ts'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function gitRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-web-'))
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
  observed_at: '2026-08-16T07:00:00.000Z',
}
const manifest = capabilityManifestSchema.parse({
  schema_version: 'critique.capability-manifest.v1',
  repository_state: state,
  manifest_digest: digest('d'),
  projects: [{ project_id: 'root', root: '.', configured_capabilities: ['search.literal'] }],
  available_capabilities: ['search.literal'],
  discovered_at: '2026-08-16T07:00:00.000Z',
})

function recordingChecks(received: CheckRequest[]) {
  return {
    async execute(request: CheckRequest) {
      received.push(request)
      const result = checkExecutionResultSchema.parse({
        schema_version: 'critique.check-result.v1',
        check_id: 'chk_web_named',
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
        observation_id: 'obs_web_named',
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

function dummyDriver(
  prompts: string[] = [],
  imageTurns: Array<ReadonlyArray<{ type: 'image'; data: string; mimeType: string }>> = [],
): PiKernelDriver {
  return {
    async createSession(request) {
      return {
        id: request.session_id,
        async prompt(input: { prompt: string; images?: ReadonlyArray<{ type: 'image'; data: string; mimeType: string }> }): Promise<PiKernelTurnResult> {
          prompts.push(input.prompt)
          imageTurns.push(input.images ?? [])
          return {
            output: 'ok',
            usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0 },
            stop_reason: 'complete',
          }
        },
        subscribe(_listener: (event: PiKernelEvent) => void | Promise<void>) { return () => {} },
        async abort() {},
        async close() {},
      } satisfies PiKernelSession
    },
    async health() { return { ok: true, detail: 'test web driver' } },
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

function isWebServer(
  result: CritiqueCodeWebServer | { kind: 'kernel_required'; limitation: string },
): result is CritiqueCodeWebServer {
  return 'url' in result && typeof result.url === 'string' && typeof result.close === 'function'
}

async function startTestServer(
  context: { after: (fn: () => unknown) => void },
  options: { prompts?: string[]; imageTurns?: Array<ReadonlyArray<{ type: 'image'; data: string; mimeType: string }>> } = {},
) {
  const root = await gitRepo()
  const home = await mkdtemp(join(tmpdir(), 'critique-code-web-home-'))
  const stream = io()
  const prompts = options.prompts ?? []
  const imageTurns = options.imageTurns ?? []
  const result = await startCritiqueCodeWebServer({
    cwd: root,
    env: { CRITIQUE_CODE_MODELS: 'test:family:test/web-model', CRITIQUE_CODE_HOME: home },
    driver: dummyDriver(prompts, imageTurns),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    open: false,
    port: 0,
    now: () => new Date('2026-08-16T07:00:00.000Z'),
    ...stream,
  })
  assert.equal(isWebServer(result), true)
  if (!isWebServer(result)) return { server: result as never, stream, root, prompts }
  context.after(async () => {
    await result.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
  return { server: result, stream, root, prompts, imageTurns, home }
}

test('web UI binds only loopback 127.0.0.1', async (context) => {
  const { server } = await startTestServer(context)
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(typeof server.token, 'string')
  assert.ok(server.token.length > 0)
})

test('GET / without a token still serves local CritiqueCode HTML', async (context) => {
  const { server } = await startTestServer(context)
  const response = await fetch(`${server.url}/`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /text\/html/i)
  const html = await response.text()
  assert.match(html, /CritiqueCode/)
  assert.match(html, /Message CritiqueCode/)
  assert.match(html, /Create Branch/)
  assert.match(html, /id="commit-go"/)
  assert.match(html, /id="changes-pill"/)
  assert.match(html, /id="commit"/)
  assert.match(html, /New session/)
  assert.match(html, /id="new-session"/)
  assert.match(html, /id="sessions"/)
  assert.match(html, /id="changes-pane"/)
  assert.match(html, /id="term-input"/)
  assert.match(html, /Always approve/)
  assert.match(html, /id="theme-light"/)
  assert.match(html, /id="toggle-rail"/)
  assert.match(html, /html\[data-theme="light"\]/)
  assert.match(html, /color-scheme:light/)
  assert.match(html, /--menu:#ffffff/)
  assert.match(html, /critique-code-theme/)
  assert.match(html, /\.shell\.rail-off\{grid-template-columns:minmax\(0,1fr\)/)
  assert.match(html, /\.shell\.rail-off\.changes-off\{grid-template-columns:minmax\(0,1fr\)\}/)
  assert.match(html, /id="toggle-changes"/)
  assert.match(html, /data-cmd="\/login"/)
  assert.match(html, /id="cmd-open"/)
  assert.match(html, /id="model"/)
  assert.match(html, /id="model-open"/)
  assert.match(html, /id="model-filter"/)
  assert.match(html, /Input \/ 1M/)
  assert.match(html, /Output \/ 1M/)
  assert.match(html, /test\/web-model/)
  assert.match(html, /id="model-summary-name"/)
  assert.match(html, /model-option/)
  assert.match(html, /id="thinking"/)
  assert.match(html, /id="thinking-open"/)
  assert.match(html, /id="connection-list"/)
  assert.match(html, /Connect and use/)
  assert.match(html, /id="mention"/)
  assert.match(html, /id="mode-open"/)
  assert.match(html, /id="send"/)
  assert.match(html, /addEventListener\("paste"/)
  assert.match(html, /pendingImages/)
  assert.match(html, /@ to add context/)
  assert.match(html, /commands and skills/)
  const bootMatch = html.match(/<script type="application\/json" id="boot">([^<]*)<\/script>/)
  assert.ok(bootMatch)
  const boot = JSON.parse(bootMatch[1] ?? '{}') as {
    palette?: Array<{ value?: string }>
    skills?: Array<{ id?: string; name?: string; description?: string }>
  }
  assert.ok((boot.palette ?? []).some((item) => item.value === '/review'))
  assert.ok((boot.skills ?? []).some((item) => item.id === 'code-review'))
  assert.match(html, /rankSlashItems/)
  assert.match(html, /slashQuery/)
  assert.match(html, /id="thinking-boot"/)
  assert.match(html, /id="model-icons"/)
  assert.match(html, /id="term-timeout-open"/)
  assert.match(html, /pointer-events:none/)
  assert.match(html, /id="queue-send"/)
  assert.match(html, /md-table/)
  assert.match(html, /function renderMd/)
  assert.match(html, /resetUsage/)
  assert.match(html, /id="status"/)
  assert.match(html, /127\.0\.0\.1/)
  assert.match(html, /id="ship-gate"/)
  assert.match(html, /id="tab-findings"/)
  assert.match(html, /id="accept-file"/)
  assert.match(html, /Not Evidence/)
  const scriptOpen = html.lastIndexOf('<script>')
  const script = html.slice(scriptOpen + 8, html.lastIndexOf('</script>'))
  new Function(script)
})

test('GET /api/studio returns dual-model badges and a ship gate', async (context) => {
  const { server } = await startTestServer(context)
  const response = await fetch(`${server.url}/api/studio`, {
    headers: { 'x-critique-code-token': server.token },
  })
  assert.equal(response.status, 200)
  const body = await response.json() as {
    badges?: { author?: { id: string }; independent?: boolean }
    gate?: { steps?: unknown[] }
    none_promoted_copy?: string
  }
  assert.ok(body.badges?.author?.id)
  assert.ok(Array.isArray(body.gate?.steps))
  assert.match(body.none_promoted_copy ?? '', /not proof the tree is correct/i)
})

test('POST /api/prompt shows the dummy author reply in snapshot events', async (context) => {
  const { server } = await startTestServer(context)
  const headers = {
    'content-type': 'application/json',
    'x-critique-code-token': server.token,
  }
  const queued = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: 'Say hi.' }),
  })
  assert.equal(queued.status, 202)

  const deadline = Date.now() + 8_000
  let events: Array<{ type?: string; text?: string }> = []
  while (Date.now() < deadline) {
    const snapshot = await fetch(`${server.url}/api/snapshot`, {
      headers: { 'x-critique-code-token': server.token },
    })
    const body = await snapshot.json() as { events?: Array<{ type?: string; text?: string }> }
    events = body.events ?? []
    if (events.some((event) => event.type === 'assistant_delta' && event.text === 'ok')) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.ok(events.some((event) => event.type === 'user' && event.text === 'Say hi.'))
  assert.ok(
    events.some((event) => event.type === 'assistant_delta' && event.text === 'ok'),
    `expected assistant_delta, got ${events.map((event) => event.type).join(',')}`,
  )
})

test('GET /api/snapshot without a token returns 401', async (context) => {
  const { server } = await startTestServer(context)
  const response = await fetch(`${server.url}/api/snapshot`)
  assert.equal(response.status, 401)
})

test('GET /api/snapshot with x-critique-code-token returns 200 JSON with model or kernel fields', async (context) => {
  const { server } = await startTestServer(context)
  const response = await fetch(`${server.url}/api/snapshot`, {
    headers: { 'x-critique-code-token': server.token },
  })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /json/i)
  const body = await response.json() as Record<string, unknown>
  assert.equal(typeof body, 'object')
  assert.ok(body !== null)
  assert.ok('model' in body || 'kernel' in body)
  assert.equal(typeof body.repository_root, 'string')
  assert.ok(Array.isArray(body.sessions))
  assert.equal(typeof body.active_session_id, 'string')
  assert.equal(body.thinking_level, 'medium')
})

test('POST /api/sessions creates a revisitable chat and settings can always-approve runs', async (context) => {
  const { server } = await startTestServer(context)
  const headers = {
    'content-type': 'application/json',
    'x-critique-code-token': server.token,
    origin: server.url,
  }
  const created = await fetch(`${server.url}/api/sessions`, {
    method: 'POST',
    headers,
    body: '{}',
  })
  assert.equal(created.status, 200)
  const createdBody = await created.json() as { ok: boolean; id: string; sessions: unknown[] }
  assert.equal(createdBody.ok, true)
  assert.equal(typeof createdBody.id, 'string')
  assert.ok(createdBody.sessions.length >= 2)

  const selected = await fetch(`${server.url}/api/sessions/select`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: createdBody.id }),
  })
  assert.equal(selected.status, 200)

  const settings = await fetch(`${server.url}/api/settings`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ exec_approval: 'always' }),
  })
  assert.equal(settings.status, 200)
  const settingsBody = await settings.json() as { ok: boolean; exec_approval: string }
  assert.equal(settingsBody.exec_approval, 'always')
})

test('web UI serves working-tree diffs and runs a loopback terminal command', async (context) => {
  const { server, root } = await startTestServer(context)
  const headers = {
    'x-critique-code-token': server.token,
    origin: server.url,
  }
  await writeFile(join(root, 'readme.md'), 'hello world\n')
  const changes = await fetch(`${server.url}/api/changes`, { headers })
  assert.equal(changes.status, 200)
  const tree = await changes.json() as { files: Array<{ path: string }>; branch: string }
  assert.ok(tree.files.some((file) => file.path === 'readme.md'))
  const patch = await fetch(`${server.url}/api/changes?path=readme.md`, { headers })
  const body = await patch.json() as { patch: string }
  assert.match(body.patch, /hello world/)

  const term = await fetch(`${server.url}/api/terminal`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ command: 'printf hi' }),
  })
  assert.equal(term.status, 202)

  const listedRes = await fetch(`${server.url}/api/tree`, { headers })
  assert.equal(listedRes.status, 200)
  const listed = await listedRes.json() as {
    entries: Array<{ path: string; kind?: string }>
    tree: Array<{ name: string; children?: unknown[] }>
  }
  assert.ok(listed.entries.some((entry) => entry.path === 'readme.md'))
  assert.ok(listed.tree.some((node) => node.name === 'readme.md'))

  const grep = await fetch(`${server.url}/api/grep?q=hello`, { headers })
  const hits = await grep.json() as { hits: Array<{ path: string }> }
  assert.ok(hits.hits.some((hit) => hit.path === 'readme.md'))

  await writeFile(join(root, 'feat.ts'), 'export const feat = true\n')
  const preview = await fetch(`${server.url}/api/commit-preview`, { headers })
  const previewBody = await preview.json() as { suggested_branch: string; branch: string }
  assert.match(previewBody.suggested_branch, /^critique\//)
  const created = await fetch(`${server.url}/api/commit`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'add feat', branch: 'critique/feat', create_branch: true }),
  })
  const createdBody = await created.json() as { ok: boolean; branch?: string; sha?: string }
  assert.equal(created.status, 200)
  assert.equal(createdBody.ok, true)
  assert.equal(createdBody.branch, 'critique/feat')
  const branches = await fetch(`${server.url}/api/branches`, { headers })
  const branchBody = await branches.json() as { current: string; branches: string[] }
  assert.equal(branchBody.current, 'critique/feat')
  assert.ok(branchBody.branches.includes('critique/feat'))

  const forked = await fetch(`${server.url}/api/sessions/fork`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(forked.status, 200)
})

test('POST /api/model persists the author model', async (context) => {
  const { server } = await startTestServer(context)
  const response = await fetch(`${server.url}/api/model`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-critique-code-token': server.token,
      origin: server.url,
    },
    body: JSON.stringify({ id: 'critique/deepseek/deepseek-v4-flash' }),
  })
  assert.equal(response.status, 200)
  const body = await response.json() as { ok: boolean; model: string }
  assert.equal(body.ok, true)
  assert.match(body.model, /deepseek/)
})

test('Connections can store, activate, switch, and remove direct provider keys', async (context) => {
  const { server, home } = await startTestServer(context)
  const headers = {
    'content-type': 'application/json',
    'x-critique-code-token': server.token,
    origin: server.url,
  }
  const connected = await fetch(`${server.url}/api/keys`, {
    method: 'POST', headers,
    body: JSON.stringify({ kind: 'google', key: 'google-test-key' }),
  })
  assert.equal(connected.status, 200)
  const connectedBody = await connected.json() as {
    model: string
    credentials: Array<{ kind: string; connected: boolean; active: boolean; hint?: string }>
  }
  assert.equal(connectedBody.model, 'google/gemini-3.5-flash')
  assert.equal(connectedBody.credentials.find((row) => row.kind === 'google')?.active, true)
  assert.equal(JSON.stringify(connectedBody).includes('google-test-key'), false)
  const settings = JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')) as { route?: string }
  assert.equal(settings.route, 'google')

  const second = await fetch(`${server.url}/api/keys`, {
    method: 'POST', headers,
    body: JSON.stringify({ kind: 'deepseek', key: 'deepseek-test-key' }),
  })
  assert.equal(second.status, 200)
  const switched = await fetch(`${server.url}/api/provider`, {
    method: 'POST', headers,
    body: JSON.stringify({ route: 'google' }),
  })
  assert.equal(switched.status, 200)
  const switchedBody = await switched.json() as { model: string }
  assert.equal(switchedBody.model, 'google/gemini-3.5-flash')

  const removed = await fetch(`${server.url}/api/keys/remove`, {
    method: 'POST', headers,
    body: JSON.stringify({ kind: 'google' }),
  })
  assert.equal(removed.status, 200)
  const removedBody = await removed.json() as { credentials: Array<{ kind: string; connected: boolean; active: boolean }> }
  assert.equal(removedBody.credentials.find((row) => row.kind === 'google')?.connected, false)
  assert.equal(removedBody.credentials.find((row) => row.kind === 'deepseek')?.active, true)
})

test('Custom OpenAI-compatible connections validate and persist endpoint details', async (context) => {
  const { server, home } = await startTestServer(context)
  const headers = {
    'content-type': 'application/json',
    'x-critique-code-token': server.token,
    origin: server.url,
  }
  const connected = await fetch(`${server.url}/api/keys`, {
    method: 'POST', headers,
    body: JSON.stringify({
      kind: 'custom-openai',
      key: 'custom-test-key',
      name: 'Local gateway',
      base_url: 'http://127.0.0.1:9999/v1/',
    }),
  })
  assert.equal(connected.status, 200)
  const connectedBody = await connected.json() as {
    model: string
    credentials: Array<{ kind: string; connected: boolean; active: boolean }>
  }
  assert.equal(connectedBody.model, 'custom-openai/default')
  assert.equal(connectedBody.credentials.find((row) => row.kind === 'custom-openai')?.active, true)
  assert.equal(JSON.stringify(connectedBody).includes('custom-test-key'), false)
  const settings = JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')) as {
    custom_openai?: { name?: string; base_url?: string }
  }
  assert.deepEqual(settings.custom_openai, { id: 'custom-openai', name: 'Local gateway', base_url: 'http://127.0.0.1:9999/v1' })

  const invalid = await fetch(`${server.url}/api/keys`, {
    method: 'POST', headers,
    body: JSON.stringify({ kind: 'custom-openai', key: 'custom-test-key', base_url: 'file:///tmp/model' }),
  })
  assert.equal(invalid.status, 400)
  const invalidBody = await invalid.json() as { error?: string }
  assert.match(invalidBody.error ?? '', /http/i)
})

test('POST /api/settings stores thinking level without requiring a model persist', async (context) => {
  const { server } = await startTestServer(context)
  const headers = {
    'content-type': 'application/json',
    'x-critique-code-token': server.token,
    origin: server.url,
  }
  const response = await fetch(`${server.url}/api/settings`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ thinking_level: 'high' }),
  })
  assert.equal(response.status, 200)
  const body = await response.json() as { ok: boolean; thinking_level: string }
  assert.equal(body.thinking_level, 'high')
  const snapshot = await fetch(`${server.url}/api/snapshot`, {
    headers: { 'x-critique-code-token': server.token },
  })
  const snap = await snapshot.json() as { thinking_level?: string }
  assert.equal(snap.thinking_level, 'high')
})

test('POST /api/sessions starts a chat whose events do not include the prior prompt', async (context) => {
  const prompts: string[] = []
  const { server } = await startTestServer(context, { prompts })
  const headers = {
    'content-type': 'application/json',
    'x-critique-code-token': server.token,
  }
  const first = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: 'secret from chat one' }),
  })
  assert.equal(first.status, 202)

  const deadline = Date.now() + 8_000
  let firstEvents: Array<{ type?: string; text?: string }> = []
  while (Date.now() < deadline) {
    const snapshot = await fetch(`${server.url}/api/snapshot`, {
      headers: { 'x-critique-code-token': server.token },
    })
    const body = await snapshot.json() as { events?: Array<{ type?: string; text?: string }> }
    firstEvents = body.events ?? []
    if (firstEvents.some((event) => event.type === 'assistant_delta' && event.text === 'ok')) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.ok(firstEvents.some((event) => event.type === 'user' && event.text === 'secret from chat one'))
  assert.ok(firstEvents.some((event) => event.type === 'usage'))

  const created = await fetch(`${server.url}/api/sessions`, {
    method: 'POST',
    headers,
    body: '{}',
  })
  assert.equal(created.status, 200)

  const snap = await fetch(`${server.url}/api/snapshot`, {
    headers: { 'x-critique-code-token': server.token },
  })
  const body = await snap.json() as { events?: Array<{ type?: string; text?: string }> }
  const events = body.events ?? []
  assert.equal(events.some((event) => event.text === 'secret from chat one'), false)
  assert.equal(events.some((event) => event.type === 'usage'), false)

  const follow = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: 'what are the local changes about now?' }),
  })
  assert.equal(follow.status, 202)
  const followDeadline = Date.now() + 8_000
  while (Date.now() < followDeadline && prompts.length < 2) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(prompts[0], 'secret from chat one')
  assert.equal(prompts[1], 'what are the local changes about now?')
})

test('POST /api/prompt /skills lists skills in the chat snapshot', async (context) => {
  const { server } = await startTestServer(context)
  const headers = {
    'content-type': 'application/json',
    'x-critique-code-token': server.token,
  }
  const response = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: '/skill' }),
  })
  assert.equal(response.status, 202)

  const deadline = Date.now() + 8_000
  let events: Array<{ type?: string; text?: string }> = []
  while (Date.now() < deadline) {
    const snapshot = await fetch(`${server.url}/api/snapshot`, {
      headers: { 'x-critique-code-token': server.token },
    })
    const body = await snapshot.json() as { events?: Array<{ type?: string; text?: string }> }
    events = body.events ?? []
    if (events.some((event) => event.type === 'note' && /code-review/.test(event.text ?? ''))) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.ok(events.some((event) => event.type === 'user' && event.text === '/skill'))
  assert.ok(
    events.some((event) => event.type === 'note' && /code-review/.test(event.text ?? '')),
    `expected skills list in chat notes, got ${JSON.stringify(events.map((event) => event.type))}`,
  )
})

test('POST /api/prompt injects a tagged prior chat into the author turn', async (context) => {
  const prompts: string[] = []
  const { server } = await startTestServer(context, { prompts })
  const headers = {
    'content-type': 'application/json',
    'x-critique-code-token': server.token,
  }
  const first = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: 'add a health check' }),
  })
  assert.equal(first.status, 202)

  const deadline = Date.now() + 8_000
  let firstId = ''
  while (Date.now() < deadline) {
    const snapshot = await fetch(`${server.url}/api/snapshot`, {
      headers: { 'x-critique-code-token': server.token },
    })
    const body = await snapshot.json() as {
      active_session_id?: string
      events?: Array<{ type?: string; text?: string }>
    }
    firstId = body.active_session_id ?? ''
    if (body.events?.some((event) => event.type === 'assistant_delta' && event.text === 'ok')) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.ok(firstId)

  const created = await fetch(`${server.url}/api/sessions`, {
    method: 'POST',
    headers,
    body: '{}',
  })
  assert.equal(created.status, 200)

  const tagged = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      text: `what did we discuss? @chat:${firstId}`,
      mentions: [{ kind: 'session', id: firstId }],
    }),
  })
  assert.equal(tagged.status, 202)

  const taggedDeadline = Date.now() + 8_000
  while (Date.now() < taggedDeadline && !prompts.some((prompt) => /Prior chat/.test(prompt))) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.ok(
    prompts.some((prompt) => /Prior chat/.test(prompt) && /add a health check/.test(prompt)),
    `expected tagged transcript in prompts, got ${JSON.stringify(prompts)}`,
  )
})

test('POST /api/prompt without a token returns 401', async (context) => {
  const { server } = await startTestServer(context)
  const response = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'Add a health module.' }),
  })
  assert.equal(response.status, 401)
})

test('POST /api/prompt with a token queues author text', async (context) => {
  const { server } = await startTestServer(context)
  const response = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-critique-code-token': server.token,
    },
    body: JSON.stringify({ text: 'Say hi.' }),
  })
  assert.equal(response.status, 202)
  const body = await response.json() as { ok: boolean }
  assert.equal(body.ok, true)
})

test('POST /api/prompt with a PNG sends the image to the author driver', async (context) => {
  const imageTurns: Array<ReadonlyArray<{ type: 'image'; data: string; mimeType: string }>> = []
  const prompts: string[] = []
  const { server } = await startTestServer(context, { prompts, imageTurns })
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhAGAhKMFIQAAAABJRU5ErkJggg=='
  const queued = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-critique-code-token': server.token,
    },
    body: JSON.stringify({
      text: '',
      images: [{ mimeType: 'image/png', data: png, name: 'paste.png' }],
    }),
  })
  assert.equal(queued.status, 202)
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline && imageTurns.every((turn) => turn.length === 0)) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const withImages = imageTurns.find((turn) => turn.length > 0)
  assert.ok(withImages, `expected image turn, prompts=${JSON.stringify(prompts)} imageTurns=${imageTurns.length}`)
  assert.equal(withImages[0]?.mimeType, 'image/png')
  assert.equal(withImages[0]?.data, png)
  assert.ok(prompts.some((prompt) => prompt.includes('Look at the attached image.')))
  assert.equal(prompts.some((prompt) => prompt.includes('<<<critique-code-images>>>')), false)
})

test('POST /api/prompt from an unknown Origin is 403', async (context) => {
  const { server } = await startTestServer(context)
  const response = await fetch(`${server.url}/api/prompt`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-critique-code-token': server.token,
      origin: 'http://evil.example',
    },
    body: JSON.stringify({ prompt: 'Add a health module.' }),
  })
  assert.equal(response.status, 403)
})

test('web UI without models or a driver stays kernel_required and does not listen', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-web-home-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const stream = io()
  const result = await startCritiqueCodeWebServer({
    cwd: process.cwd(),
    env: { CRITIQUE_CODE_HOME: home, CRITIQUE_CODE_PI_DRIVER: 'off' },
    open: false,
    port: 0,
    ...stream,
  })
  assert.equal('kind' in result && result.kind === 'kernel_required', true)
  if (!('kind' in result) || result.kind !== 'kernel_required') return
  assert.match(result.limitation, /not a fake chat/)
  assert.equal('url' in result, false)
})

test('host 0.0.0.0 is rejected', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const stream = io()
  await assert.rejects(
    () => startCritiqueCodeWebServer({
      cwd: root,
      env: { CRITIQUE_CODE_MODELS: 'test:family:test/web-model' },
      driver: dummyDriver(),
      checks: recordingChecks([]),
      manifest,
      host_tools: 'none',
      host: '0.0.0.0',
      open: false,
      port: 0,
      now: () => new Date('2026-08-16T07:00:00.000Z'),
      ...stream,
    }),
    (error: unknown) => {
      assert.match(String(error), /127\.0\.0\.1|loopback|refused|rejected|not allowed/i)
      return true
    },
  )
})

test('web errors hide vendor paths and name the missing provider', async () => {
  const { humanizeCritiqueCodeWebError } = await import('./critique-code-web-ui.ts')
  const text = humanizeCritiqueCodeWebError(
    'No API key found for openrouter.\nSee /Users/me/project/.vendor/node_modules/@mariozechner/pi-coding-agent/docs/providers.md',
  )
  assert.match(text, /No API key for openrouter/)
  assert.match(text, /Settings → Connections/)
  assert.equal(text.includes('node_modules'), false)
  assert.equal(text.includes('providers.md'), false)
  assert.match(humanizeCritiqueCodeWebError('session failed'), /\/login once/)
  assert.match(
    humanizeCritiqueCodeWebError(
      'error 402: {"message":"Daily Inference API request cap reached (1 / 1 requests).","type":"insufficient_quota","param":null,"code":"spend_cap"}',
    ),
    /request limit was reached/,
  )
  assert.equal(
    humanizeCritiqueCodeWebError(
      'error 402: {"message":"Daily Inference API request cap reached (1 / 1 requests).","type":"insufficient_quota","param":null,"code":"spend_cap"}',
    ).includes('insufficient_quota'),
    false,
  )
})

test('remote pairing binds LAN, gates the UI on a PIN, and keeps the kernel local', async (context) => {
  const root = await gitRepo()
  const home = await mkdtemp(join(tmpdir(), 'critique-code-pair-home-'))
  const stream = io()
  const pushed: string[] = []
  const result = await startCritiqueCodeWebServer({
    cwd: root,
    env: {
      CRITIQUE_CODE_MODELS: 'test:family:test/web-model',
      CRITIQUE_CODE_HOME: home,
      CRITIQUE_CODE_PORTAL_SECRET: 'portal-secret',
    },
    driver: dummyDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    access: 'pair',
    attach: { push(line) { pushed.push(line); return true } },
    open: false,
    port: 0,
    now: () => new Date('2026-08-16T07:00:00.000Z'),
    ...stream,
  })
  assert.equal('url' in result && typeof result.url === 'string', true)
  if (!('url' in result)) return
  context.after(async () => {
    await result.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
  assert.equal(result.access, 'pair')
  assert.equal(typeof result.pin, 'string')
  assert.match(stream.captured().stderr, /this laptop is the agent/i)
  assert.match(stream.captured().stderr, /pairing pin/i)

  const base = `http://127.0.0.1:${new URL(result.url).port}`
  const gated = await fetch(`${base}/`)
  assert.equal(gated.status, 200)
  assert.match(await gated.text(), /Pair this phone/)

  const badPin = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin: '000000' }),
  })
  assert.equal(badPin.status, 401)

  const paired = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin: result.pin }),
  })
  assert.equal(paired.status, 200)
  const setCookie = paired.headers.get('set-cookie') ?? ''
  assert.match(setCookie, /critique_code_pair=/)
  assert.match(setCookie, /HttpOnly/i)
  assert.match(setCookie, /SameSite=Lax/i)
  const pairBody = await paired.json() as { token: string; url: string }
  assert.equal(pairBody.token, result.token)
  assert.equal(pairBody.url, '/')

  const cookiePage = await fetch(`${base}/`, {
    headers: { cookie: setCookie.split(';')[0] ?? '' },
  })
  assert.equal(cookiePage.status, 200)
  assert.match(await cookiePage.text(), /this laptop/)

  const page = await fetch(`${base}/?token=${encodeURIComponent(result.token)}`)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /this laptop/)
  assert.match(html, /class="remote"/)

  const inbound = await fetch(`${base}/api/portal/inbound`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-critique-portal-secret': 'portal-secret',
    },
    body: JSON.stringify({ text: 'fix the flaky test' }),
  })
  assert.equal(inbound.status, 202)
  assert.deepEqual(pushed, ['fix the flaky test'])
})

test('remote pairing boots before Critique Inference login when the driver is live', async (context) => {
  const root = await gitRepo()
  const home = await mkdtemp(join(tmpdir(), 'critique-code-pair-deferred-'))
  const stream = io()
  const result = await startCritiqueCodeWebServer({
    cwd: root,
    env: { CRITIQUE_CODE_HOME: home },
    driver: dummyDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    access: 'pair',
    attach: { push() { return true } },
    open: false,
    port: 0,
    ...stream,
  })
  assert.equal('url' in result, true)
  if (!('url' in result)) return
  context.after(async () => {
    await result.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
})

test('website connect relays prompts from critique.sh onto the laptop kernel', async (context) => {
  const root = await gitRepo()
  const home = await mkdtemp(join(tmpdir(), 'critique-code-site-home-'))
  const stream = io()
  const pushed: string[] = []
  const calls: string[] = []
  const result = await startCritiqueCodeWebServer({
    cwd: root,
    env: {
      CRITIQUE_CODE_MODELS: 'test:family:test/web-model',
      CRITIQUE_CODE_HOME: home,
      CRITIQUE_API_KEY: 'crt_test_key',
    },
    driver: dummyDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    attach: { push(line) { pushed.push(line); return true } },
    open: false,
    port: 0,
    site: {
      offerCode: 'K7M2-9QWX',
      async fetch(url, init) {
        calls.push(String(url))
        if (String(url).includes('/relay/sessions')) {
          return new Response(JSON.stringify({
            id: 'cag_1',
            agentId: 'cag_1',
            agentToken: 'cca_token',
            browser_url: 'https://critique.sh/connect',
          }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { commands?: unknown }
        return new Response(JSON.stringify({
          agentId: 'cag_1',
          commands: calls.length === 2
            ? [{ id: 'cmd_1', kind: 'prompt', payload: { text: 'from the website' }, createdAt: '2026-08-17T22:00:00.000Z' }]
            : [],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    },
    now: () => new Date('2026-08-17T22:00:00.000Z'),
    ...stream,
  })
  assert.equal('site' in result && result.site?.agentId, 'cag_1')
  if (!('close' in result)) return
  context.after(async () => {
    await result.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(calls.some((url) => url.includes('/relay/sessions')), true)
  assert.deepEqual(pushed, ['from the website'])
  assert.match(stream.captured().stderr, /critique\.sh\/connect/)
})

test('DELETE /api/sessions/:id and POST /api/sessions/delete remove chats and keep an active one', async (context) => {
  const { server } = await startTestServer(context)
  const headers = { 'content-type': 'application/json', 'x-critique-code-token': server.token, origin: server.url }
  const created = await (await fetch(`${server.url}/api/sessions`, { method: 'POST', headers, body: '{}' })).json() as { id: string }
  const del = await fetch(`${server.url}/api/sessions/${created.id}`, { method: 'DELETE', headers })
  assert.equal(del.status, 200)
  const body = await del.json() as { ok: boolean; deletedId: string; activeId: string; sessions: Array<{ id: string }> }
  assert.equal(body.deletedId, created.id)
  assert.ok(body.sessions.every((item) => item.id !== created.id))
  assert.ok(body.sessions.some((item) => item.id === body.activeId))
  const missing = await fetch(`${server.url}/api/sessions/delete`, { method: 'POST', headers, body: JSON.stringify({ id: created.id }) })
  assert.equal(missing.status, 404)
  const last = await (await fetch(`${server.url}/api/sessions/delete`, { method: 'POST', headers, body: JSON.stringify({ id: body.activeId }) })).json() as { activeId: string; sessions: unknown[] }
  assert.equal(last.sessions.length, 1)
  assert.notEqual(last.activeId, body.activeId)
})

test('remote pairing rate limits repeated bad PIN attempts and rejects expired PINs', async (context) => {
  let clock = new Date('2026-12-21T00:00:00.000Z')
  const root = await gitRepo()
  const home = await mkdtemp(join(tmpdir(), 'critique-code-pair-limit-'))
  const stream = io()
  const result = await startCritiqueCodeWebServer({
    cwd: root,
    env: {
      CRITIQUE_CODE_MODELS: 'test:family:test/web-model',
      CRITIQUE_CODE_HOME: home,
    },
    driver: dummyDriver(),
    checks: recordingChecks([]),
    manifest,
    host_tools: 'none',
    access: 'pair',
    attach: { push() { return true } },
    open: false,
    port: 0,
    now: () => clock,
    ...stream,
  })
  assert.equal('url' in result && typeof result.url === 'string', true)
  if (!('url' in result)) return
  context.after(async () => {
    await result.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const base = `http://127.0.0.1:${new URL(result.url).port}`
  const wrongPin = result.pin === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i += 1) {
    const attempt = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: wrongPin }),
    })
    assert.equal(attempt.status, 401)
  }
  const locked = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin: result.pin }),
  })
  assert.equal(locked.status, 429)

  // After lockout and PIN TTL elapse, even valid PIN returns 410 expired.
  clock = new Date(clock.getTime() + 6 * 60_000)
  const expired = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin: result.pin }),
  })
  assert.equal(expired.status, 410)
})
