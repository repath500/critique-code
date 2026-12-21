import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { EarendilPiDriver, refreshCritiqueCodePiRuntimeAuth, resolveEarendilPiModel } from './earendil-pi-driver.ts'
import { saveCritiqueCodeCredential } from './critique-code-runtime-config.ts'
import { EgressController, PatternSecretScannerAdapter } from './egress-controller.ts'
import type { PiKernelSessionRequest } from './pi-session-harness.ts'

function fixture() {
  const loaderOptions: Record<string, unknown>[] = []
  const sessionOptions: Record<string, unknown>[] = []
  const toolDefinitions: Record<string, unknown>[] = []
  const listeners = new Set<(event: Record<string, unknown>) => void>()
  const prompts: string[] = []
  let disposed = false
  let aborted = false
  const sdkSession = {
    sessionId: 'pi_sdk_session',
    messages: [] as unknown[],
    async prompt(prompt: string) {
      prompts.push(prompt)
      for (const listener of listeners) {
        listener({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'Think.' } })
        listener({ type: 'tool_execution_start', toolName: 'critique_check', toolCallId: 'call-1', args: { action: 'grep' } })
        listener({ type: 'tool_execution_end', toolName: 'critique_check', toolCallId: 'call-1' })
        listener({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '{"verdict":"refuted"}' } })
        listener({ type: 'message_end', message: { role: 'assistant', usage: { input: 12, output: 4 } } })
        listener({ type: 'agent_end', message: { role: 'assistant', usage: { input: 12, output: 4 } } })
      }
      sdkSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: '{"verdict":"refuted"}' }], stopReason: 'stop' })
    },
    subscribe(listener: (event: Record<string, unknown>) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async abort() { aborted = true },
    dispose() { disposed = true },
  }
  class Loader {
    constructor(options: Record<string, unknown>) { loaderOptions.push(options) }
    async reload() {}
  }
  const sdk = {
    DefaultResourceLoader: Loader,
    SettingsManager: { inMemory: (options: unknown) => ({ options }) },
    SessionManager: { inMemory: (cwd: string, options: unknown) => ({ cwd, options }) },
    defineTool(definition: Record<string, unknown>) { toolDefinitions.push(definition); return definition },
    async createAgentSession(options: Record<string, unknown>) { sessionOptions.push(options); return { session: sdkSession } },
  }
  const typebox = { Type: { Unsafe: (schema: unknown) => ({ unsafe: schema }) } }
  return {
    sdk, typebox, loaderOptions, sessionOptions, toolDefinitions, sdkSession,
    prompts,
    emit(event: Record<string, unknown>) { for (const listener of listeners) listener(event) },
    disposed: () => disposed,
    aborted: () => aborted,
  }
}

function request(execute: (input: unknown) => Promise<unknown> = async () => ({ ok: true })): PiKernelSessionRequest {
  return {
    session_id: 'session_1', role: 'adjudicator', model: 'google/gemini',
    workspace_root: '/workspace/repo', agent_root: '/opt/critique/pi',
    system_prompt: 'Critique policy.', fresh: true, prompt_cache: 'disabled',
    resources: {
      project_extensions: false, project_packages: false, project_skills: false,
      project_prompt_templates: false, project_context_files: false, project_commands: false,
      project_themes: false, compaction: false,
    },
    tools: [{
      name: 'critique_check', label: 'Check', description: 'Controlled check.', effect: 'check',
      input_schema: { type: 'object', additionalProperties: false }, execute,
    }],
  }
}

function egress() {
  return new EgressController({ scanner: new PatternSecretScannerAdapter({
    tool_id: 'critique-secret-patterns', version: '1.0.0', binary_digest: `sha256:${'a'.repeat(64)}`,
    source: 'critique_managed', license_class: 'permissive',
  }) })
}

test('direct Pi Adapter disables discovered resources and exposes only projected tools', async () => {
  const item = fixture()
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' }, model_runtime: { id: 'runtime' } }),
    load_sdk: async () => item.sdk,
    load_typebox: async () => item.typebox,
    egress: egress(),
  })
  const session = await driver.createSession(request())
  assert.equal(session.id, 'pi_sdk_session')
  assert.equal(item.loaderOptions[0]?.cwd, '/workspace/repo')
  assert.equal(item.loaderOptions[0]?.agentDir, '/opt/critique/pi')
  assert.equal(item.loaderOptions[0]?.noExtensions, true)
  assert.equal(item.loaderOptions[0]?.noSkills, true)
  assert.equal(item.loaderOptions[0]?.noPromptTemplates, true)
  assert.equal(item.loaderOptions[0]?.noThemes, true)
  assert.equal(item.loaderOptions[0]?.noContextFiles, true)
  assert.equal(item.loaderOptions[0]?.noPackages, true)
  assert.equal(item.loaderOptions[0]?.noCommands, true)
  assert.deepEqual(item.sessionOptions[0]?.tools, ['critique_check'])
  assert.equal(item.sessionOptions[0]?.noTools, 'builtin')
  assert.deepEqual(item.sessionOptions[0]?.excludeTools, ['bash', 'powershell', 'edit', 'write', 'read', 'grep', 'find', 'ls'])
  assert.equal(item.sessionOptions[0]?.thinkingLevel, 'high')
  assert.equal(item.toolDefinitions[0]?.name, 'critique_check')
})

test('author sessions enable Pi skills so staged SKILL.md folders load', async () => {
  const item = fixture()
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' } }),
    load_sdk: async () => item.sdk,
    load_typebox: async () => item.typebox,
    egress: egress(),
  })
  await driver.createSession({
    ...request(),
    role: 'author',
    resources: {
      project_extensions: false, project_packages: false, project_skills: true,
      project_prompt_templates: false, project_context_files: false, project_commands: false,
      project_themes: false, compaction: false,
    },
    tools: [{
      name: 'critique_write_file', label: 'Write', description: 'CAS write.', effect: 'write',
      input_schema: { type: 'object', additionalProperties: false },
      execute: async () => ({ ok: true }),
    }],
  })
  assert.equal(item.loaderOptions[0]?.noSkills, false)
  assert.equal(item.loaderOptions[0]?.noExtensions, true)
})

test('direct Pi Adapter maps lifecycle, structured output, deduplicated usage, and disposal', async () => {
  const item = fixture()
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' } }),
    load_sdk: async () => item.sdk,
    load_typebox: async () => item.typebox,
    egress: egress(),
  })
  const session = await driver.createSession(request())
  const events: string[] = []
  const toolEvents: Array<{ tool_call_id?: string; tool_action?: string }> = []
  session.subscribe((event) => {
    events.push(event.type)
    if (event.type === 'tool_started' || event.type === 'tool_completed') toolEvents.push(event)
  })
  const result = await session.prompt({ prompt: 'Refute.', signal: new AbortController().signal })
  assert.equal(result.output, '{"verdict":"refuted"}')
  assert.equal(result.stop_reason, 'complete')
  assert.deepEqual(result.usage, { input_tokens: 12, output_tokens: 4, reasoning_tokens: 0, cost_status: 'unknown' })
  assert.deepEqual(events, ['session_started', 'reasoning_delta', 'tool_started', 'tool_completed', 'text_delta', 'usage', 'session_completed'])
  assert.deepEqual(toolEvents.map((event) => event.tool_call_id), ['call-1', 'call-1'])
  assert.equal(toolEvents[0]?.tool_action, 'grep')
  const second = await session.prompt({ prompt: 'Again.', signal: new AbortController().signal })
  assert.equal(second.output, '{"verdict":"refuted"}')
  assert.equal(second.output.includes('{"verdict":"refuted"}{"verdict":"refuted"}'), false)
  await session.close()
  assert.equal(item.disposed(), true)
})

test('late provider response metadata upgrades an anonymous usage observation', async () => {
  const item = fixture()
  item.sdkSession.prompt = async () => {
    item.emit({ type: 'message_end', message: { role: 'assistant', usage: { input: 12, output: 4 } } })
    item.emit({ type: 'agent_end', response: { responseId: 'gen-late' }, message: { role: 'assistant', usage: { input: 12, output: 4 } } })
    item.sdkSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: '{"ok":true}' }], stopReason: 'stop' })
  }
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' } }),
    load_sdk: async () => item.sdk,
    load_typebox: async () => item.typebox,
    egress: egress(),
  })
  const session = await driver.createSession(request())
  const result = await session.prompt({ prompt: 'Record.', signal: new AbortController().signal })
  assert.equal(result.generations?.length, 1)
  assert.equal(result.generations?.[0]?.provider_generation_id, 'gen-late')
  assert.equal(result.generations?.[0]?.accounting, 'reconciled')
  assert.deepEqual(result.usage, { input_tokens: 12, output_tokens: 4, reasoning_tokens: 0, cost_status: 'unknown' })
})

test('projected Pi tool delegates through the harness-owned executor', async () => {
  const item = fixture()
  const received: unknown[] = []
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: {} }), load_sdk: async () => item.sdk, load_typebox: async () => item.typebox,
    egress: egress(),
  })
  await driver.createSession(request(async (input) => { received.push(input); return { status: 'completed' } }))
  const execute = item.toolDefinitions[0]?.execute as (id: string, input: unknown) => Promise<Record<string, unknown>>
  const result = await execute('tool_1', { capability: 'search.literal' })
  assert.deepEqual(received, [{ capability: 'search.literal' }])
  assert.deepEqual(result.content, [{ type: 'text', text: '{"status":"completed"}' }])
  assert.match(String((result.details as Record<string, unknown>).egress_decision_id), /^egr_/)
})

function modelRuntimeFixture(options: {
  resolveCliModel?: (input: { cliModel: string; modelRuntime: unknown }) => unknown
  getModel?: (provider: string, id: string) => unknown
  create?: (createOptions: Record<string, unknown>) => Promise<unknown>
} = {}) {
  const creates: Record<string, unknown>[] = []
  const keys: Array<[string, string]> = []
  const runtime = {
    getModel: options.getModel ?? ((provider: string, id: string) => ({ provider, id, source: 'getModel' })),
    async setRuntimeApiKey(providerId: string, apiKey: string) {
      keys.push([providerId, apiKey])
    },
  }
  const ModelRuntime = {
    async create(createOptions: Record<string, unknown>) {
      creates.push(createOptions)
      if (options.create) return options.create(createOptions)
      return runtime
    },
  }
  const sdk: Record<string, unknown> = { ModelRuntime }
  if (options.resolveCliModel) sdk.resolveCliModel = options.resolveCliModel
  return { sdk, runtime, creates, keys, ModelRuntime }
}

test('live model resolver uses resolveCliModel and caches one ModelRuntime', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-pi-runtime-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const env = { CRITIQUE_CODE_HOME: home }
  const resolved: { cliModel: string; modelRuntime: unknown }[] = []
  const item = modelRuntimeFixture({
    resolveCliModel(input) {
      resolved.push(input)
      return { model: { id: input.cliModel, provider: 'openai' } }
    },
  })
  const first = await resolveEarendilPiModel('openai/gpt-5.4', { load_sdk: async () => item.sdk, env })
  const second = await resolveEarendilPiModel('anthropic/claude-sonnet-4.6', { load_sdk: async () => item.sdk, env })
  assert.equal(item.creates.length, 1)
  assert.equal(item.creates[0]?.allowModelNetwork, false)
  assert.equal(item.creates[0]?.authPath, join(home, 'auth.json'))
  assert.equal(item.creates[0]?.modelsPath, join(home, 'models.json'))
  assert.equal(first.model_runtime, item.runtime)
  assert.deepEqual(first.model, { id: 'openai/gpt-5.4', provider: 'openai' })
  assert.deepEqual(second.model, { id: 'anthropic/claude-sonnet-4.6', provider: 'openai' })
  assert.equal(resolved[0]?.modelRuntime, item.runtime)
  const sessionFixture = fixture()
  const driver = new EarendilPiDriver({
    resolve_model: (model) => resolveEarendilPiModel(model, { load_sdk: async () => item.sdk, env }),
    load_sdk: async () => sessionFixture.sdk,
    load_typebox: async () => sessionFixture.typebox,
    egress: egress(),
  })
  await driver.createSession({ ...request(), model: 'openai/gpt-5.4' })
  assert.deepEqual(sessionFixture.sessionOptions[0]?.model, { id: 'openai/gpt-5.4', provider: 'openai' })
  assert.equal(sessionFixture.sessionOptions[0]?.modelRuntime, item.runtime)
  const factories = sessionFixture.loaderOptions[0]?.extensionFactories as Array<{ name?: string }> | undefined
  assert.equal(factories?.[0]?.name, 'critique.sh-openrouter')
})

test('refreshCritiqueCodePiRuntimeAuth copies a newly stored Inference key onto the cached runtime', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-pi-refresh-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const env = { CRITIQUE_CODE_HOME: home }
  const item = modelRuntimeFixture({
    resolveCliModel: (input) => ({ model: { id: input.cliModel } }),
  })
  await resolveEarendilPiModel('critique/critique/auto', { load_sdk: async () => item.sdk, env })
  assert.deepEqual(item.keys, [])
  await saveCritiqueCodeCredential({ home, kind: 'critique', key: 'crt_after_login' })
  await refreshCritiqueCodePiRuntimeAuth(env)
  assert.deepEqual(item.keys, [['critique', 'crt_after_login']])
})

test('live model resolver falls back to getModel when resolveCliModel is absent', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-pi-runtime-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const lookups: Array<[string, string]> = []
  const item = modelRuntimeFixture({
    getModel(provider, id) {
      lookups.push([provider, id])
      return { provider, id }
    },
  })
  const resolved = await resolveEarendilPiModel('anthropic/claude-sonnet-4.6', {
    load_sdk: async () => item.sdk,
    env: { CRITIQUE_CODE_HOME: home, CRITIQUE_CODE_PI_MODEL_REFRESH: '1' },
  })
  assert.equal(item.creates[0]?.allowModelNetwork, true)
  assert.equal(item.creates[0]?.authPath, join(home, 'auth.json'))
  assert.deepEqual(lookups, [['anthropic', 'claude-sonnet-4.6']])
  assert.deepEqual(resolved.model, { provider: 'anthropic', id: 'claude-sonnet-4.6' })
})

test('live model resolver accepts a separate load_model_runtime hook', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-pi-runtime-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const item = modelRuntimeFixture({
    getModel: (provider, id) => ({ provider, id }),
  })
  const resolved = await resolveEarendilPiModel('openai/gpt-5.4', {
    load_model_runtime: async () => item.ModelRuntime,
    env: { CRITIQUE_CODE_HOME: home },
  })
  assert.equal(item.creates[0]?.allowModelNetwork, false)
  assert.deepEqual(resolved.model, { provider: 'openai', id: 'gpt-5.4' })
  assert.equal(resolved.model_runtime, item.runtime)
})

test('live model resolver refuses stub models when resolution fails', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-pi-runtime-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const env = { CRITIQUE_CODE_HOME: home }
  const missing = modelRuntimeFixture({
    resolveCliModel: () => ({ error: 'unknown model openai/not-a-model' }),
  })
  await assert.rejects(
    () => resolveEarendilPiModel('openai/not-a-model', { load_sdk: async () => missing.sdk, env }),
    /could not resolve model openai\/not-a-model/,
  )
  const empty = modelRuntimeFixture({ getModel: () => undefined })
  await assert.rejects(
    () => resolveEarendilPiModel('openai/gpt-5.4', { load_sdk: async () => empty.sdk, env }),
    /will not invent a stub model object/,
  )
})

test('driver health fails closed when the installed Pi surface is incompatible', async () => {
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: {} }), load_sdk: async () => ({}), load_typebox: async () => ({}),
    egress: egress(),
  })
  const health = await driver.health()
  assert.equal(health.ok, false)
  assert.match(health.detail, /required CritiqueCode session surface/)
})

test('vendor-installed Pi library exposes the CritiqueCode session surface', async () => {
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: {} }),
    egress: egress(),
  })
  const health = await driver.health()
  assert.equal(health.ok, true)
  assert.match(health.detail, /session surface is available/)
})

test('model prompts and cross-chunk model responses cross egress before exposure', async () => {
  const item = fixture()
  const promptToken = `ghp_${'P'.repeat(30)}`
  const responseToken = `sk-${'R'.repeat(30)}`
  item.sdkSession.prompt = async (prompt: string) => {
    item.prompts.push(prompt)
    item.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: responseToken.slice(0, 12) } })
    item.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: responseToken.slice(12) } })
    item.sdkSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: responseToken }], stopReason: 'stop' })
  }
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: {} }), load_sdk: async () => item.sdk, load_typebox: async () => item.typebox,
    egress: egress(),
  })
  const session = await driver.createSession({ ...request(), system_prompt: `System token ${promptToken}` })
  const exposed: string[] = []
  session.subscribe((event) => { if (event.text) exposed.push(event.text) })
  const result = await session.prompt({ prompt: `Review token ${promptToken}`, signal: new AbortController().signal })
  assert.equal(item.prompts[0]?.includes(promptToken), false)
  assert.equal(String((item.loaderOptions[0]?.systemPromptOverride as () => string)()).includes(promptToken), false)
  assert.equal(String(result.output).includes(responseToken), false)
  assert.match(String(result.output), /\[REDACTED:openai-key\]/)
  assert.equal(exposed.some((value) => value.includes(responseToken)), false)
})

test('EarendilPiDriver wires parallel/sequential executionMode, cacheWarming, steer, setThinkingLevel, setModel, compact, and cache usage', async () => {
  const item = fixture()
  const steered: string[] = []
  const followedUp: string[] = []
  const thinkingLevels: string[] = []
  const models: unknown[] = []
  const compacted: Array<string | undefined> = []
  const extendedSession = Object.assign(item.sdkSession, {
    async steer(text: string) { steered.push(text) },
    async followUp(text: string) { followedUp.push(text) },
    setThinkingLevel(level: string) { thinkingLevels.push(level) },
    async setModel(model: unknown) { models.push(model) },
    async compact(instructions?: string) { compacted.push(instructions); return { summary: 'Compacted summary' } },
  })
  item.sdk.createAgentSession = async (options: Record<string, unknown>) => {
    item.sessionOptions.push(options)
    return { session: extendedSession }
  }
  const driver = new EarendilPiDriver({
    resolve_model: (model) => ({ model: { id: model } }),
    load_sdk: async () => item.sdk,
    egress: egress(),
  })
  const session = await driver.createSession({
    ...request(),
    role: 'author',
    prompt_cache: 'enabled',
    resources: { ...request().resources, project_skills: true, compaction: true },
    tools: [
      { name: 'critique_read_source', label: 'Read', description: 'Read.', effect: 'read', input_schema: { type: 'object' }, execute: async () => ({ ok: true }) },
      { name: 'critique_write_file', label: 'Write', description: 'Write.', effect: 'write', input_schema: { type: 'object' }, execute: async () => ({ ok: true }) },
    ],
  })
  assert.equal(item.toolDefinitions[0]?.executionMode, 'parallel')
  assert.equal(item.toolDefinitions[1]?.executionMode, 'sequential')
  const settings = (item.sessionOptions[0]?.settingsManager as { options?: Record<string, unknown> })?.options
  assert.equal(settings?.cacheWarming, 'idle')
  assert.deepEqual(settings?.compaction, { enabled: true })

  assert.equal(await session.steer?.('focus on tests'), true)
  assert.deepEqual(steered, ['focus on tests'])
  assert.equal(await session.followUp?.('then summarize'), true)
  assert.deepEqual(followedUp, ['then summarize'])
  assert.equal(await session.setThinkingLevel?.('high'), true)
  assert.deepEqual(thinkingLevels, ['high'])
  assert.equal(await session.setModel?.('anthropic/claude-opus-5-5'), true)
  assert.deepEqual(models, [{ id: 'anthropic/claude-opus-5-5' }])
  assert.deepEqual(await session.compact?.('keep errors'), { compacted: true, summary: 'Compacted summary' })
  assert.deepEqual(compacted, ['keep errors'])
})

test('multi-turn loop without generation ids emits one usage per turn and turn_end events', async () => {
  const item = fixture()
  item.sdkSession.prompt = async () => {
    // Turn 0
    item.emit({ type: 'turn_start' })
    item.emit({ type: 'message_start', message: { role: 'user' } })
    item.emit({ type: 'message_end', message: { role: 'user' } })
    item.emit({ type: 'message_start', message: { role: 'assistant' } })
    item.emit({ type: 'message_end', message: { role: 'assistant', usage: { input: 10, output: 3 } } })
    item.emit({ type: 'tool_execution_start', toolName: 'critique_check', toolCallId: 'call-1' })
    item.emit({ type: 'tool_execution_end', toolName: 'critique_check', toolCallId: 'call-1' })
    item.emit({ type: 'message_start', message: { role: 'toolResult' } })
    item.emit({ type: 'message_end', message: { role: 'toolResult', usage: { input: 10, output: 3 } } })
    item.emit({ type: 'turn_end', message: { role: 'assistant' }, toolResults: [] })
    // Turn 1
    item.emit({ type: 'turn_start' })
    item.emit({ type: 'message_start', message: { role: 'assistant' } })
    item.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '{"ok":true}' } })
    item.emit({ type: 'message_end', message: { role: 'assistant', usage: { input: 20, output: 5 } } })
    item.emit({ type: 'turn_end', message: { role: 'assistant' }, toolResults: [] })
    // Trailing agent_end duplicating last turn usage must not double-count.
    item.emit({ type: 'agent_end', message: { role: 'assistant', usage: { input: 20, output: 5 } } })
    item.sdkSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: '{"ok":true}' }], stopReason: 'stop' })
  }
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' } }),
    load_sdk: async () => item.sdk,
    load_typebox: async () => item.typebox,
    egress: egress(),
  })
  const session = await driver.createSession(request())
  const usageEvents: Array<{ input_tokens: number; output_tokens: number }> = []
  const turnEndIndices: Array<number | undefined> = []
  session.subscribe((event) => {
    if (event.type === 'usage' && event.usage) {
      usageEvents.push({ input_tokens: event.usage.input_tokens, output_tokens: event.usage.output_tokens })
    }
    if (event.type === 'turn_end') turnEndIndices.push(event.turn_index)
  })
  const result = await session.prompt({ prompt: 'Run review.', signal: new AbortController().signal })
  assert.deepEqual(usageEvents, [
    { input_tokens: 10, output_tokens: 3 },
    { input_tokens: 20, output_tokens: 5 },
  ])
  assert.deepEqual(turnEndIndices, [0, 1])
  assert.deepEqual(result.usage, { input_tokens: 30, output_tokens: 8, reasoning_tokens: 0, cost_status: 'unknown' })
  assert.equal(result.generations?.length, 2)
})

test('initial_active_tools narrows after createAgentSession and setActiveTools delegates', async () => {
  const item = fixture()
  const activeCalls: string[][] = []
  const extendedSession = Object.assign(item.sdkSession, {
    setActiveToolsByName(names: string[]) { activeCalls.push(names) },
  })
  item.sdk.createAgentSession = async (options: Record<string, unknown>) => {
    item.sessionOptions.push(options)
    return { session: extendedSession }
  }
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' } }),
    load_sdk: async () => item.sdk,
    load_typebox: async () => item.typebox,
    egress: egress(),
  })
  const session = await driver.createSession({
    ...request(),
    tools: [
      { name: 'diff_hunk', label: 'Diff', description: 'Diff.', effect: 'read', input_schema: { type: 'object' }, execute: async () => ({}) },
      { name: 'record_hypothesis', label: 'Hyp', description: 'Hyp.', effect: 'read', execution_mode: 'sequential', input_schema: { type: 'object' }, execute: async () => ({}) },
      { name: 'critique_check', label: 'Check', description: 'Check.', effect: 'check', input_schema: { type: 'object' }, execute: async () => ({}) },
    ],
    initial_active_tools: ['diff_hunk'],
  })
  // All projected tools remain in the createAgentSession allowlist.
  assert.deepEqual(item.sessionOptions[0]?.tools, ['diff_hunk', 'record_hypothesis', 'critique_check'])
  // Narrowing happens via setActiveToolsByName before the first prompt.
  assert.deepEqual(activeCalls, [['diff_hunk']])
  assert.equal(session.setActiveTools?.(['diff_hunk', 'record_hypothesis']), true)
  assert.deepEqual(activeCalls, [['diff_hunk'], ['diff_hunk', 'record_hypothesis']])
  // execution_mode overrides the effect-based default.
  assert.equal(item.toolDefinitions[0]?.executionMode, 'parallel')
  assert.equal(item.toolDefinitions[1]?.executionMode, 'sequential')
  assert.equal(item.toolDefinitions[2]?.executionMode, 'sequential')

  // When the SDK session lacks setActiveToolsByName, setActiveTools returns false.
  const bareItem = fixture()
  const bareDriver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' } }),
    load_sdk: async () => bareItem.sdk,
    load_typebox: async () => bareItem.typebox,
    egress: egress(),
  })
  const bareSession = await bareDriver.createSession({ ...request(), initial_active_tools: ['critique_check'] })
  assert.equal(bareSession.setActiveTools?.(['critique_check']), false)
})

test('before_tool_call registers hidden extension factory only when requested and forwards block/reason/terminate', async () => {
  // Author / ordinary sessions do NOT get the before_tool_call extension.
  const plainItem = fixture()
  const plainDriver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' } }),
    load_sdk: async () => plainItem.sdk,
    load_typebox: async () => plainItem.typebox,
    egress: egress(),
  })
  await plainDriver.createSession({ ...request(), role: 'author' })
  const plainFactories = plainItem.loaderOptions[0]?.extensionFactories as Array<{ name?: string }> | undefined
  assert.equal(plainFactories?.some((factory) => factory.name === 'critique.sh-before-tool-call'), false)

  // Review session with before_tool_call registers the hidden factory and maps the decision.
  const gatedItem = fixture()
  const seenCalls: Array<{ tool_name: string; tool_call_id?: string; args: unknown }> = []
  const gatedDriver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' } }),
    load_sdk: async () => gatedItem.sdk,
    load_typebox: async () => gatedItem.typebox,
    egress: egress(),
  })
  await gatedDriver.createSession({
    ...request(),
    before_tool_call(input) {
      seenCalls.push(input)
      if (input.tool_name === 'critique_check') {
        return { block: true, reason: 'Phase forbids critique_check', terminate: true }
      }
      return undefined
    },
  })
  const factories = gatedItem.loaderOptions[0]?.extensionFactories as Array<{
    name?: string
    hidden?: boolean
    factory: (pi: { on(event: string, handler: (event: Record<string, unknown>) => Promise<unknown>): void }) => void
  }> | undefined
  const gateExtension = factories?.find((factory) => factory.name === 'critique.sh-before-tool-call')
  assert.ok(gateExtension)
  assert.equal(gateExtension.hidden, true)
  const handlers = new Map<string, (event: Record<string, unknown>) => Promise<unknown>>()
  gateExtension.factory({ on(event, handler) { handlers.set(event, handler) } })
  const toolCallHandler = handlers.get('tool_call')
  assert.ok(toolCallHandler)
  const blocked = await toolCallHandler({ type: 'tool_call', toolName: 'critique_check', toolCallId: 'tc_1', input: { cmd: 'x' } })
  assert.deepEqual(blocked, { block: true, reason: 'Phase forbids critique_check', terminate: true })
  const allowed = await toolCallHandler({ type: 'tool_call', toolName: 'diff_hunk', toolCallId: 'tc_2', input: {} })
  assert.equal(allowed, undefined)
  assert.deepEqual(seenCalls, [
    { tool_name: 'critique_check', tool_call_id: 'tc_1', args: { cmd: 'x' } },
    { tool_name: 'diff_hunk', tool_call_id: 'tc_2', args: {} },
  ])
})

test('driver captures cache-only usage, preserves cache on abort, and drains appended cache_warm/compaction entries once', async () => {
  const item = fixture()
  const entries = [
    { id: 'ent_warm_1', type: 'usage', kind: 'cache_warm', timestamp: '2026-12-21T00:00:00.000Z', usage: { input: 0, output: 0, cacheRead: 256, cost: { total: 0.001 } } },
    { id: 'ent_cmp_1', type: 'compaction', timestamp: '2026-12-21T00:00:01.000Z', usage: { input: 50, output: 10, cost: { total: 0.002 } } },
  ]
  const history = [{ ...entries[0]!, id: 'old_session_warm' }]
  const extended = Object.assign(item.sdkSession, { sessionManager: { getEntries: () => history } })
  extended.prompt = async () => {
    history.push(...entries, { ...entries[0]!, id: 'already_recorded', kind: 'model_response' })
    item.emit({ type: 'message_end', message: { role: 'assistant', usage: { input: 0, output: 0, cacheRead: 128 } } })
    item.sdkSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'warmed' }], stopReason: 'stop' })
  }
  const driver = new EarendilPiDriver({
    resolve_model: () => ({ model: { id: 'gemini' } }),
    load_sdk: async () => item.sdk,
    load_typebox: async () => item.typebox,
    egress: egress(),
  })
  const session = await driver.createSession(request())
  const first = await session.prompt({ prompt: 'First.', signal: new AbortController().signal })
  assert.equal(first.usage.cache_read_tokens, 384)
  assert.equal(first.usage.input_tokens, 50)
  assert.equal(first.usage.output_tokens, 10)
  assert.equal(first.usage.cost_usd, 0.003)
  assert.equal(first.generations?.length, 3)
  assert.equal(first.generations?.some((g) => g.phase === 'cache_warm'), true)
  assert.equal(first.generations?.some((g) => g.phase === 'compaction'), true)

  // Second prompt must not double-count previously drained entries; abort must keep cache tokens.
  const abortController = new AbortController()
  extended.prompt = async () => {
    item.emit({ type: 'message_end', message: { role: 'assistant', usage: { input: 4, output: 2, cacheRead: 64, cacheWrite: 16 } } })
    abortController.abort()
    throw new Error('aborted')
  }
  const aborted = await session.prompt({ prompt: 'Abort me.', signal: abortController.signal })
  assert.equal(aborted.stop_reason, 'aborted')
  assert.equal(aborted.usage.input_tokens, 4)
  assert.equal(aborted.usage.output_tokens, 2)
  assert.equal(aborted.usage.cache_read_tokens, 64)
  assert.equal(aborted.usage.cache_write_tokens, 16)
  assert.equal(aborted.usage.cost_status, 'unknown')
})
