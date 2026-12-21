import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { DEFAULT_OPENROUTER_MODEL } from './critique-code-model-defaults.ts'
import { loadCritiqueCodeRuntimeConfig } from './critique-code-runtime-config.ts'
import {
  createLineSettingsUi,
  fetchPersonalizedOpenRouterModels,
  modelsForRoute,
  readClipboardImagePaths,
  runCritiqueCodeSettingsSession,
} from './critique-code-settings-tui.ts'

test('Critique Inference model choices expose exact input and output rates', () => {
  const priced = modelsForRoute('critique-inference').filter((model) => model.inputPrice && model.outputPrice)
  assert.ok(priced.length > 0)
  assert.ok(priced.every((model) => model.inputPrice?.startsWith('$') && model.outputPrice?.startsWith('$')))
  assert.match(modelsForRoute('critique-inference')[0]?.pricingNote ?? '', /routed model/i)
})

test('BYOK catalogs include current frontier models alongside existing entries', () => {
  const values = (route: Parameters<typeof modelsForRoute>[0]) => modelsForRoute(route).map((model) => model.value)
  for (const value of ['anthropic/claude-opus-5-5', 'anthropic/claude-sonnet-5-5', 'anthropic/claude-haiku-5-5', 'anthropic/claude-fable-5-2', 'anthropic/claude-sonnet-4-6', 'anthropic/claude-opus-4-6']) {
    assert.ok(values('anthropic').includes(value), value)
  }
  for (const value of ['openai/gpt-6.3-astra', 'openai/gpt-6.2-sol', 'openai/gpt-6.1-terra', 'openai/gpt-5.4', 'openai/gpt-5.4-mini']) {
    assert.ok(values('openai').includes(value), value)
  }
  for (const value of ['google/gemini-4-hydrogen', 'google/gemini-4-neon', 'google/gemini-4-carbon', 'google/gemini-3.5-flash', 'google/gemini-2.5-pro']) {
    assert.ok(values('google').includes(value), value)
  }
  for (const value of ['xai/grok-4.7', 'xai/grok-4.5', 'xai/grok-4.3']) {
    assert.ok(values('xai').includes(value), value)
  }
  for (const value of [
    'openrouter/deepseek/deepseek-v4.1-flash-1214',
    'openrouter/anthropic/claude-opus-5.5',
    'openrouter/anthropic/claude-sonnet-5.5',
    'openrouter/anthropic/claude-haiku-5.5',
    'openrouter/anthropic/claude-fable-5.2',
    'openrouter/openai/gpt-6.3-astra',
    'openrouter/openai/gpt-6.2-sol',
    'openrouter/google/gemini-4-hydrogen',
    'openrouter/google/gemini-4-neon',
    'openrouter/google/gemini-4-carbon',
    'openrouter/x-ai/grok-4.7',
  ]) {
    assert.ok(values('openrouter').includes(value), value)
  }
})

test('secret prompts mask typed and pasted characters on a TTY', async () => {
  const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?(mode: boolean): void }
  stdin.isTTY = true
  const rawModes: boolean[] = []
  stdin.setRawMode = (mode) => { rawModes.push(mode) }
  const printed: string[] = []
  const ui = createLineSettingsUi({
    write: (chunk) => { printed.push(chunk) },
    async readLine() { throw new Error('readLine must not be used for TTY secrets') },
    stdin,
  })
  const pending = ui.prompt('Paste key', { secret: true })
  stdin.write('sk-secret')
  stdin.write('\x7f')
  stdin.write('t\r')
  assert.equal(await pending, 'sk-secret')
  const output = printed.join('')
  assert.equal(output.includes('sk-secret'), false)
  assert.match(output, /\*{9}/)
  assert.deepEqual(rawModes, [true, false])

  const cancelled = ui.prompt('Paste key', { secret: true })
  stdin.write('abc\x03')
  assert.equal(await cancelled, undefined)

  const escaped = ui.prompt('Paste key', { secret: true })
  stdin.write('\x1b')
  assert.equal(await escaped, undefined)
  assert.equal(printed.join('').includes('abc'), false)
})

test('secret prompts prefer an injected readSecret callback', async () => {
  const ui = createLineSettingsUi({
    write: () => {},
    async readLine() { throw new Error('readLine must not be used when readSecret is set') },
    async readSecret(title) {
      assert.match(title, /Paste/)
      return '  sk-callback-secret  '
    },
  })
  assert.equal(await ui.prompt('Paste key', { secret: true }), 'sk-callback-secret')
})

test('every direct provider route offers a provider-native default model', () => {
  for (const route of ['google', 'xai', 'groq', 'deepseek'] as const) {
    const models = modelsForRoute(route)
    assert.ok(models.length > 0)
    assert.ok(models[0]?.value.startsWith(`${route}/`))
  }
})

test('settings TUI stores an OpenRouter key and keeps DeepSeek V4.1 Flash as the default model', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-settings-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const lines = [
    '2',
    '3',
    'sk-or-test-openrouter-key-value',
    '0',
    '0',
  ]
  let index = 0
  const printed: string[] = []
  const ui = createLineSettingsUi({
    write: (chunk) => { printed.push(chunk) },
    async readLine() { return lines[index++] },
  })
  const config = await runCritiqueCodeSettingsSession({
    ui,
    env: { CRITIQUE_CODE_HOME: home },
  })
  assert.equal(config.settings?.route, 'openrouter')
  assert.deepEqual(config.settings?.author_model, DEFAULT_OPENROUTER_MODEL)
  assert.equal(config.credentials[0]?.kind, 'openrouter')
  assert.equal(config.credentials[0]?.hint.includes('openrouter-key-value'), false)
  assert.match(printed.join(''), /CRITIQUECODE/)
  assert.equal(printed.join('').includes('sk-or-test-openrouter-key-value'), false)
})

test('settings TUI can switch the default route to Critique Inference Auto', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-settings-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const lines = [
    '2',
    '2',
    'crt_inference_key_for_tests',
    '0',
    '0',
  ]
  let index = 0
  const ui = createLineSettingsUi({
    write: () => {},
    async readLine() { return lines[index++] },
  })
  const config = await runCritiqueCodeSettingsSession({
    ui,
    env: { CRITIQUE_CODE_HOME: home },
  })
  assert.equal(config.settings?.route, 'critique-inference')
  assert.equal(config.settings?.author_model.model_id, 'critique/critique/auto')
  const loaded = await loadCritiqueCodeRuntimeConfig({ CRITIQUE_CODE_HOME: home })
  assert.equal(loaded.credentials[0]?.kind, 'critique')
})

test('settings Done without changes does not write default settings', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-settings-empty-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const ui = createLineSettingsUi({
    write: () => {},
    async readLine() { return '0' },
  })
  const config = await runCritiqueCodeSettingsSession({
    ui,
    env: { CRITIQUE_CODE_HOME: home },
  })
  assert.equal(config.settings, undefined)
  await assert.rejects(access(join(home, 'settings.json')))
})

test('choosing an unconnected route takes the user straight to its key prompt', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-settings-connect-route-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const lines = ['google', 'google-test-key', 'back']
  let index = 0
  const notes: string[] = []
  const config = await runCritiqueCodeSettingsSession({
    start: 'route',
    ui: {
      async select() { return lines[index++] },
      async prompt() { return lines[index++] },
      note(message) { notes.push(message) },
    },
    env: { CRITIQUE_CODE_HOME: home },
  })
  assert.equal(config.settings?.route, 'google')
  assert.equal(config.credentials.find((item) => item.kind === 'google')?.source, 'stored')
  assert.ok(notes.some((note) => /Connect Google Gemini/.test(note)))
})

test('saving a secondary BYOK key does not clobber the configured route', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-settings-secondary-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const runLines = async (sequence: string[]) => {
    let index = 0
    return runCritiqueCodeSettingsSession({
      ui: createLineSettingsUi({
        write: () => {},
        async readLine() { return sequence[index++] },
      }),
      env: { CRITIQUE_CODE_HOME: home },
    })
  }
  const first = await runLines(['2', '3', 'sk-or-first-provider-key', '0', '0'])
  assert.equal(first.settings?.route, 'openrouter')
  const second = await runLines(['2', '4', 'sk-ant-secondary-provider-key', '0', '0'])
  assert.equal(second.settings?.route, 'openrouter')
  assert.deepEqual(second.settings?.author_model, DEFAULT_OPENROUTER_MODEL)
  assert.ok(second.credentials.some((item) => item.kind === 'anthropic' && item.source === 'stored'))
})

test('review model picker stays open to choose two review models', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-settings-review2-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const catalog = modelsForRoute('critique-inference')
  const fast = catalog.find((item) => item.value.endsWith('auto-fast'))?.value
  const best = catalog.find((item) => item.value.endsWith('auto-best'))?.value
  assert.ok(fast && best)
  const picks = ['review', fast, best, 'done', 'done']
  let index = 0
  const config = await runCritiqueCodeSettingsSession({
    ui: {
      async select() { return picks[index++] },
      async prompt() { throw new Error('prompt must not be used') },
      note() {},
    },
    env: { CRITIQUE_CODE_HOME: home },
  })
  assert.equal(config.settings?.review_models.length, 2)
  const ids = (config.settings?.review_models ?? []).map((model) => model.model_id).join(' ')
  assert.match(ids, /auto-fast/)
  assert.match(ids, /auto-best/)
})

test('local presets are surfaced in settings and saved to settings plus models.json', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-settings-local-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const selects = ['local-presets', 'ollama', 'back', 'done']
  const prompts = ['http://127.0.0.1:11434/v1', 'qwen3-coder, llama4']
  let selectIndex = 0
  let promptIndex = 0
  let homeItems: string[] = []
  const config = await runCritiqueCodeSettingsSession({
    ui: {
      async select(title, items) {
        if (title === 'CritiqueCode settings') homeItems = items.map((item) => item.value)
        return selects[selectIndex++]
      },
      async prompt() { return prompts[promptIndex++] },
      note() {},
    },
    env: { CRITIQUE_CODE_HOME: home },
  })
  assert.ok(homeItems.includes('local-presets'))
  assert.deepEqual(config.settings?.provider_presets, [{
    id: 'ollama',
    base_url: 'http://127.0.0.1:11434/v1',
    models: ['qwen3-coder', 'llama4'],
  }])
  const modelsJson = await readFile(join(home, 'models.json'), 'utf8')
  assert.match(modelsJson, /127\.0\.0\.1:11434/)
  assert.match(modelsJson, /qwen3-coder/)
})

test('custom OpenAI endpoint save rewrites models.json without storing the key there', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-settings-custom-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const selects = ['custom-openai', 'done']
  const prompts = ['https://llm.example.com/v1', 'Work gateway', 'sk-custom-endpoint-secret']
  let selectIndex = 0
  let promptIndex = 0
  const config = await runCritiqueCodeSettingsSession({
    ui: {
      async select() { return selects[selectIndex++] },
      async prompt() { return prompts[promptIndex++] },
      note() {},
    },
    env: { CRITIQUE_CODE_HOME: home },
  })
  assert.equal(config.settings?.route, 'custom-openai')
  assert.equal(config.settings?.custom_openai?.base_url, 'https://llm.example.com/v1')
  assert.ok(config.credentials.some((item) => item.kind === 'custom-openai' && item.source === 'stored'))
  const modelsJson = await readFile(join(home, 'models.json'), 'utf8')
  assert.match(modelsJson, /llm\.example\.com/)
  assert.equal(modelsJson.includes('sk-custom-endpoint-secret'), false)
})

test('vendor pi-tui loader prefers the hoisted Pi 1.10 path over the legacy nested path', async () => {
  const src = await readFile(new URL('./critique-code-settings-tui.ts', import.meta.url), 'utf8')
  const hoisted = src.indexOf("'node_modules/@earendil-works/pi-tui/dist/index.js'")
  const nested = src.indexOf("'node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/index.js'")
  assert.ok(hoisted >= 0)
  assert.ok(nested > hoisted)
})

test('readClipboardImagePaths resolves safely to image paths only', async () => {
  const paths = await readClipboardImagePaths()
  assert.ok(Array.isArray(paths))
  assert.ok(paths.every((item) => /\.(?:png|jpe?g|webp|gif)$/i.test(item)))
})

test('fetchPersonalizedOpenRouterModels from the TUI falls back to the static OpenRouter menu', async () => {
  const items = await fetchPersonalizedOpenRouterModels('sk-or-key', {
    fetch: (async () => { throw new Error('offline') }) as unknown as typeof fetch,
  })
  assert.deepEqual(items, modelsForRoute('openrouter'))
})
