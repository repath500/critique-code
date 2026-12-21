import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  canonicalizeCritiqueInferenceBaseUrl,
  DEFAULT_CRITIQUE_INFERENCE_BASE_URL,
  defaultCritiqueCodeRuntimeSettings,
  inferenceBaseUrl,
  listCritiqueCodeCredentials,
  loadCritiqueCodeRuntimeConfig,
  maskSecret,
  preferredCritiqueCodeRoute,
  providerRouteForCredentialKind,
  removeCritiqueCodeCredential,
  saveCritiqueCodeCredential,
  saveCritiqueCodeRuntimeSettings,
} from './critique-code-runtime-config.ts'

const author = { provider: 'openrouter', family: 'deepseek', model_id: 'openrouter/deepseek/deepseek-v4-flash-0731' }

test('maskSecret never returns the raw key', () => {
  assert.equal(maskSecret('sk-or-abcdefghijklmnopqrstuvwxyz'), 'sk-o…wxyz')
  assert.equal(maskSecret('crt_key'), '••••')
  const masked = maskSecret('crt_short')
  assert.equal(masked, 'crt_…hort')
  assert.notEqual(masked, 'crt_short')
})

test('environment OpenRouter keys win over an empty auth file', () => {
  const credentials = listCritiqueCodeCredentials({
    env: { OPENROUTER_API_KEY: 'sk-or-test-openrouter-key' },
    auth: {},
  })
  assert.deepEqual(credentials, [{ kind: 'openrouter', source: 'environment', hint: 'sk-o…-key' }])
  assert.equal(preferredCritiqueCodeRoute(credentials), 'openrouter')
})

test('Critique Inference wins over OpenRouter when both credentials exist', () => {
  const credentials = listCritiqueCodeCredentials({
    env: { OPENROUTER_API_KEY: 'sk-or-test-openrouter-key', CRITIQUE_API_KEY: 'crt_live_inference_key_value' },
    auth: {},
  })
  assert.equal(preferredCritiqueCodeRoute(credentials), 'critique-inference')
})

test('Critique Inference crt_ keys prefer the Inference route when OpenRouter is absent', () => {
  const credentials = listCritiqueCodeCredentials({
    env: { CRITIQUE_API_KEY: 'crt_live_inference_key_value' },
    auth: {},
  })
  assert.equal(preferredCritiqueCodeRoute(credentials), 'critique-inference')
  assert.equal(credentials[0]?.kind, 'critique')
})

test('runtime settings and auth persist under CRITIQUE_CODE_HOME without logging secrets', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-home-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const settings = defaultCritiqueCodeRuntimeSettings('openrouter', { author })
  await saveCritiqueCodeRuntimeSettings({ home, settings })
  const auth = await saveCritiqueCodeCredential({
    home,
    kind: 'openrouter',
    key: 'sk-or-stored-secret-value',
  })
  assert.equal(auth.openrouter?.key, 'sk-or-stored-secret-value')
  const loaded = await loadCritiqueCodeRuntimeConfig({ CRITIQUE_CODE_HOME: home })
  assert.equal(loaded.settings?.route, 'openrouter')
  assert.deepEqual(loaded.settings?.author_model, author)
  assert.equal(loaded.credentials[0]?.hint.includes('stored-secret-value'), false)
  const rawAuth = await readFile(join(home, 'auth.json'), 'utf8')
  assert.match(rawAuth, /sk-or-stored-secret-value/)
  const rawSettings = await readFile(join(home, 'settings.json'), 'utf8')
  assert.equal(rawSettings.includes('sk-or-'), false)
})

test('command approval preference persists in settings', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-exec-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  await saveCritiqueCodeRuntimeSettings({
    home,
    settings: {
      ...defaultCritiqueCodeRuntimeSettings('critique-inference', { author }),
      exec_approval: 'always',
    },
  })
  const loaded = await loadCritiqueCodeRuntimeConfig({ CRITIQUE_CODE_HOME: home })
  assert.equal(loaded.settings?.exec_approval, 'always')
})

test('agent_mode plan and autonomy auto persist in settings', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-mode-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  await saveCritiqueCodeRuntimeSettings({
    home,
    settings: {
      ...defaultCritiqueCodeRuntimeSettings('openrouter', { author }),
      agent_mode: 'plan',
      autonomy: 'auto',
    },
  })
  const loaded = await loadCritiqueCodeRuntimeConfig({ CRITIQUE_CODE_HOME: home })
  assert.equal(loaded.settings?.agent_mode, 'plan')
  assert.equal(loaded.settings?.autonomy, 'auto')
})

test('saving a Critique machine key keeps other stored keys and hydrates env on load', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-trusted-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  await saveCritiqueCodeCredential({ home, kind: 'openrouter', key: 'sk-or-keep-me' })
  await saveCritiqueCodeCredential({ home, kind: 'critique', key: 'crt_trusted_device' })
  const env: NodeJS.ProcessEnv = { CRITIQUE_CODE_HOME: home }
  const loaded = await loadCritiqueCodeRuntimeConfig(env)
  assert.equal(loaded.auth.openrouter?.key, 'sk-or-keep-me')
  assert.equal(loaded.auth.critique?.key, 'crt_trusted_device')
  assert.equal(env.CRITIQUE_API_KEY, 'crt_trusted_device')
  assert.equal(env.OPENROUTER_API_KEY, 'sk-or-keep-me')
})

test('Inference API traffic uses www so apex 307s do not strip Authorization', () => {
  assert.equal(DEFAULT_CRITIQUE_INFERENCE_BASE_URL, 'https://www.critique.sh/api/v1')
  assert.equal(inferenceBaseUrl({}), 'https://www.critique.sh/api/v1')
  assert.equal(canonicalizeCritiqueInferenceBaseUrl('https://critique.sh/api/v1/'), 'https://www.critique.sh/api/v1')
  assert.equal(inferenceBaseUrl({ CRITIQUE_INFERENCE_BASE_URL: 'https://critique.sh/api/v1' }), 'https://www.critique.sh/api/v1')
  assert.equal(inferenceBaseUrl({ CRITIQUE_INFERENCE_BASE_URL: 'http://127.0.0.1:3000/api/v1/' }), 'http://127.0.0.1:3000/api/v1')
})

test('saved Inference route without a Critique key is not preferred', () => {
  const credentials = listCritiqueCodeCredentials({
    env: { OPENROUTER_API_KEY: 'sk-or-test-openrouter-key' },
    auth: {},
  })
  assert.equal(
    preferredCritiqueCodeRoute(credentials, defaultCritiqueCodeRuntimeSettings('critique-inference', { author })),
    'openrouter',
  )
})

test('direct provider credentials map to selectable routes', () => {
  for (const kind of ['google', 'xai', 'groq', 'deepseek'] as const) {
    assert.equal(providerRouteForCredentialKind(kind), kind)
    assert.equal(preferredCritiqueCodeRoute([{ kind, source: 'environment', hint: '••••' }]), kind)
  }
})

test('provider presets persist in settings and invalid entries are dropped', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-presets-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  await saveCritiqueCodeRuntimeSettings({
    home,
    settings: {
      ...defaultCritiqueCodeRuntimeSettings('openrouter', { author }),
      provider_presets: [
        { id: 'ollama', base_url: 'http://127.0.0.1:11434/v1', models: ['qwen3-coder', 'llama4', 'qwen3-coder'] },
        { id: 'not-a-preset' } as never,
      ],
    },
  })
  const loaded = await loadCritiqueCodeRuntimeConfig({ CRITIQUE_CODE_HOME: home })
  assert.deepEqual(loaded.settings?.provider_presets, [{
    id: 'ollama',
    base_url: 'http://127.0.0.1:11434/v1',
    models: ['qwen3-coder', 'llama4'],
  }])
})

test('stored credentials keep their source after env hydration and can be removed cleanly', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-remove-key-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const env: NodeJS.ProcessEnv = { CRITIQUE_CODE_HOME: home }
  await saveCritiqueCodeCredential({ home, kind: 'google', key: 'google-stored-key' })
  const first = await loadCritiqueCodeRuntimeConfig(env)
  assert.equal(first.credentials.find((item) => item.kind === 'google')?.source, 'stored')
  assert.equal(env.GEMINI_API_KEY, 'google-stored-key')
  const second = await loadCritiqueCodeRuntimeConfig(env)
  assert.equal(second.credentials.find((item) => item.kind === 'google')?.source, 'stored')
  await removeCritiqueCodeCredential({ home, kind: 'google', auth: second.auth, env })
  assert.equal(env.GEMINI_API_KEY, undefined)
  assert.equal((await loadCritiqueCodeRuntimeConfig(env)).credentials.some((item) => item.kind === 'google'), false)
})
