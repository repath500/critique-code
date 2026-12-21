import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_GOOGLE_MODEL,
  DEFAULT_GROQ_MODEL,
  DEFAULT_INFERENCE_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_XAI_MODEL,
  contextWindowForModel,
  defaultModelForRoute,
  modelFromInferenceSelection,
  modelsFromRuntimeConfig,
  resolveHarnessModels,
} from './critique-code-model-defaults.ts'
import {
  defaultCritiqueCodeRuntimeSettings,
  saveCritiqueCodeCredential,
  saveCritiqueCodeRuntimeSettings,
} from './critique-code-runtime-config.ts'

test('OpenRouter is the default when an OpenRouter key is present', () => {
  assert.deepEqual(modelsFromRuntimeConfig({
    role: 'author',
    config: {
      settings: undefined,
      credentials: [{ kind: 'openrouter', source: 'environment', hint: 'sk-o…key' }],
    },
  }), [DEFAULT_OPENROUTER_MODEL])
})

test('Critique Inference Auto is the default when only a crt_ key is present', () => {
  assert.deepEqual(modelsFromRuntimeConfig({
    role: 'author',
    config: {
      settings: undefined,
      credentials: [{ kind: 'critique', source: 'stored', hint: 'crt_…alue' }],
    },
  }), [DEFAULT_INFERENCE_MODEL])
})

test('device approval model ids map onto Critique Inference, not OpenRouter', () => {
  assert.deepEqual(modelFromInferenceSelection(undefined), DEFAULT_INFERENCE_MODEL)
  assert.deepEqual(modelFromInferenceSelection('auto'), DEFAULT_INFERENCE_MODEL)
  assert.deepEqual(modelFromInferenceSelection('critique/auto'), DEFAULT_INFERENCE_MODEL)
  assert.equal(modelFromInferenceSelection('deepseek/deepseek-v4-flash').model_id, 'critique/deepseek/deepseek-v4-flash')
  assert.equal(modelFromInferenceSelection('deepseek/deepseek-v4-flash').provider, 'critique')
})

test('explicit models beat defaults and empty credentials stay empty', () => {
  const explicit = [{ provider: 'anthropic', family: 'claude', model_id: 'anthropic/claude-sonnet-4.6' }]
  assert.deepEqual(modelsFromRuntimeConfig({
    explicit,
    role: 'author',
    config: {
      settings: undefined,
      credentials: [{ kind: 'openrouter', source: 'environment', hint: 'sk-o…key' }],
    },
  }), explicit)
  assert.deepEqual(modelsFromRuntimeConfig({
    role: 'review',
    config: { settings: undefined, credentials: [] },
  }), [])
})

test('saved Inference settings require a stored Critique machine key', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-models-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  await saveCritiqueCodeRuntimeSettings({
    home,
    settings: defaultCritiqueCodeRuntimeSettings('critique-inference', { author: DEFAULT_INFERENCE_MODEL }),
  })
  await saveCritiqueCodeCredential({ home, kind: 'openrouter', key: 'sk-or-not-used-for-route' })
  await saveCritiqueCodeCredential({ home, kind: 'critique', key: 'crt_trusted_device_key' })
  const models = await resolveHarnessModels({
    role: 'author',
    env: { CRITIQUE_CODE_HOME: home, OPENROUTER_API_KEY: 'sk-or-env' },
  })
  assert.deepEqual(models, [DEFAULT_INFERENCE_MODEL])
})

test('Inference settings without a machine key do not start a doomed author session', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-models-missing-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  await saveCritiqueCodeRuntimeSettings({
    home,
    settings: defaultCritiqueCodeRuntimeSettings('critique-inference', { author: DEFAULT_INFERENCE_MODEL }),
  })
  const models = await resolveHarnessModels({
    role: 'author',
    env: { CRITIQUE_CODE_HOME: home, OPENROUTER_API_KEY: 'sk-or-env' },
  })
  assert.deepEqual(models, [DEFAULT_OPENROUTER_MODEL])
})

test('direct providers have defaults that resolve to their own Pi provider', () => {
  assert.deepEqual(defaultModelForRoute('google'), DEFAULT_GOOGLE_MODEL)
  assert.deepEqual(defaultModelForRoute('xai'), DEFAULT_XAI_MODEL)
  assert.deepEqual(defaultModelForRoute('groq'), DEFAULT_GROQ_MODEL)
  assert.deepEqual(defaultModelForRoute('deepseek'), DEFAULT_DEEPSEEK_MODEL)
})

test('contextWindowForModel resolves frontier and fallback context budgets', () => {
  assert.equal(contextWindowForModel('openai/gpt-6.3-astra'), 1_050_000)
  assert.equal(contextWindowForModel('openrouter/openai/gpt-6.2-sol'), 1_050_000)
  assert.equal(contextWindowForModel('openai/gpt-6.4-foo'), 1_050_000)
  assert.equal(contextWindowForModel('anthropic/claude-opus-5.5'), 1_000_000)
  assert.equal(contextWindowForModel('anthropic/claude-sonnet-5-5'), 1_000_000)
  assert.equal(contextWindowForModel('anthropic/claude-haiku-5.5'), 1_000_000)
  assert.equal(contextWindowForModel('anthropic/claude-fable-5.2'), 1_000_000)
  assert.equal(contextWindowForModel('google/gemini-4-neon'), 1_048_576)
  assert.equal(contextWindowForModel('google/gemini-4-hydrogen'), 1_048_576)
  assert.equal(contextWindowForModel('google/gemini-4-carbon'), 1_048_576)
  assert.equal(contextWindowForModel('deepseek/deepseek-v4-flash'), 1_048_576)
  assert.equal(contextWindowForModel('openrouter/deepseek/deepseek-v4.1-flash-1214'), 1_048_576)
  assert.equal(contextWindowForModel('xai/grok-4.7'), 500_000)
  assert.equal(contextWindowForModel('x-ai/grok-4.7'), 500_000)
  assert.equal(contextWindowForModel('unknown/model-x'), 200_000)
})
