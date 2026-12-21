import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { DEFAULT_OPENROUTER_MODEL_ID } from './critique-code-model-defaults.ts'
import {
  applyCritiqueCodeOpenRouterAttribution,
  buildCritiqueCodePiModelsJson,
  CRITIQUE_CODE_OPENROUTER_APP_TITLE,
  CRITIQUE_CODE_OPENROUTER_HTTP_REFERER,
  critiqueCodeOpenRouterAttributionExtension,
  critiqueCodeOpenRouterAttributionHeaders,
  critiqueCodeOpenRouterMenuItems,
  critiqueInferencePiModels,
  critiqueInferenceProviderConfig,
  defaultMaxTokensForModel,
  fetchPersonalizedOpenRouterModels,
  syncPiRuntimeApiKeys,
  writeCritiqueCodePiModelsJson,
} from './critique-code-pi-providers.ts'

test('Pi models.json seeds multimodal OpenRouter DeepSeek V4.1 Flash and Critique Inference Auto', () => {
  const json = buildCritiqueCodePiModelsJson({
    env: { CRITIQUE_INFERENCE_BASE_URL: 'https://critique.sh/api/v1' },
  })
  assert.equal(json.providers.openrouter?.models?.some((model) => model.id === DEFAULT_OPENROUTER_MODEL_ID), true)
  assert.deepEqual(json.providers.openrouter?.models?.find((model) => model.id === DEFAULT_OPENROUTER_MODEL_ID)?.input, ['text', 'image'])
  assert.deepEqual(json.providers.openrouter?.headers, critiqueCodeOpenRouterAttributionHeaders())
  assert.equal(json.providers.openrouter?.headers?.['HTTP-Referer'], 'https://critique.sh')
  assert.equal(json.providers.openrouter?.headers?.['X-OpenRouter-Title'], 'critique.sh')
  assert.equal(json.providers.openrouter?.headers?.['X-Title'], 'critique.sh')
  assert.equal(json.providers.critique?.baseUrl, 'https://www.critique.sh/api/v1')
  assert.equal(json.providers.critique?.api, 'openai-completions')
  assert.equal(json.providers.critique?.apiKey, '$CRITIQUE_API_KEY')
  assert.equal(json.providers.critique?.authHeader, true)
  assert.equal(json.providers.critique?.models?.some((model) => model.id === 'critique/auto'), true)
  assert.equal(json.providers.critique?.models?.some((model) => model.id === 'deepseek/deepseek-v4-flash-0731'), true)
  const v41 = json.providers.critique?.models?.find((model) => model.id === 'deepseek/deepseek-v4.1-flash-1214')
  assert.deepEqual(v41?.input, ['text', 'image'])
  assert.equal(v41?.contextWindow, 1_048_576)
  assert.equal(v41?.maxTokens, 384_000)
  assert.equal(json.providers.llmgateway?.baseUrl, 'https://api.llmgateway.io/v1')
})

test('OpenRouter attribution overwrites Pi headers with critique.sh', () => {
  assert.equal(CRITIQUE_CODE_OPENROUTER_HTTP_REFERER, 'https://critique.sh')
  assert.equal(CRITIQUE_CODE_OPENROUTER_APP_TITLE, 'critique.sh')
  const headers: Record<string, string | null> = {
    'HTTP-Referer': 'https://pi.dev',
    'X-OpenRouter-Title': 'pi',
    'X-OpenRouter-Categories': 'cli-agent',
  }
  applyCritiqueCodeOpenRouterAttribution(headers)
  assert.equal(headers['HTTP-Referer'], 'https://critique.sh')
  assert.equal(headers['X-OpenRouter-Title'], 'critique.sh')
  assert.equal(headers['X-Title'], 'critique.sh')
  assert.equal(headers['X-OpenRouter-Categories'], 'cloud-agent,programming-app')

  const captured: Array<(event: { headers: Record<string, string | null> }) => void> = []
  const extension = critiqueCodeOpenRouterAttributionExtension()
  extension.factory({
    on(event, handler) {
      assert.equal(event, 'before_provider_headers')
      captured.push(handler)
    },
  })
  const live = { 'HTTP-Referer': 'https://pi.dev', 'X-OpenRouter-Title': 'pi' }
  captured[0]?.({ headers: live })
  assert.equal(live['HTTP-Referer'], 'https://critique.sh')
  assert.equal(live['X-OpenRouter-Title'], 'critique.sh')
})

test('custom OpenAI-compatible endpoints land in models.json without storing keys', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-pi-models-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const path = await writeCritiqueCodePiModelsJson({
    home,
    settings: {
      schema_version: 'critique.code-settings.v1',
      route: 'custom-openai',
      author_model: { provider: 'custom-openai', family: 'openai', model_id: 'custom-openai/default' },
      review_models: [{ provider: 'custom-openai', family: 'openai', model_id: 'custom-openai/default' }],
      custom_openai: { id: 'work', name: 'Work gateway', base_url: 'https://llm.example.com/v1/' },
    },
  })
  const raw = await readFile(path, 'utf8')
  assert.match(raw, /Work gateway/)
  assert.match(raw, /https:\/\/llm\.example\.com\/v1/)
  assert.equal(raw.includes('sk-'), false)
})

test('sync copies Critique Inference and LLM Gateway env keys onto Pi runtime', async () => {
  const set: Array<[string, string]> = []
  await syncPiRuntimeApiKeys({
    runtime: {
      async setRuntimeApiKey(providerId, apiKey) { set.push([providerId, apiKey]) },
    },
    env: {
      CRITIQUE_API_KEY: 'crt_live_key',
      LLM_GATEWAY_API_KEY: 'lgw_live_key',
    },
  })
  assert.deepEqual(set, [
    ['critique', 'crt_live_key'],
    ['llmgateway', 'lgw_live_key'],
  ])
})

test('Inference provider config points at the OpenAI-compatible Critique base URL', () => {
  const config = critiqueInferenceProviderConfig({ CRITIQUE_INFERENCE_BASE_URL: 'http://127.0.0.1:3000/api/v1/' })
  assert.equal(config.baseUrl, 'http://127.0.0.1:3000/api/v1')
  assert.equal(config.api, 'openai-completions')
})

test('Pi providers stay off the Inference registry and Prisma chain', async () => {
  const src = await readFile(new URL('./critique-code-pi-providers.ts', import.meta.url), 'utf8')
  const imports = src
    .split('\n')
    .filter((line) => /^\s*import\s/.test(line))
    .join('\n')
  for (const forbidden of [
    'inference/registry',
    'coding-router',
    'llmgateway-routing',
    'ai/openrouter',
    'secrets/user',
    'lib/db',
    '@prisma',
    'server-only',
  ]) {
    assert.equal(imports.includes(forbidden), false, `must not import ${forbidden}`)
  }
})

test('injected OpenRouter credentials reach Pi without process environment mutation', async () => {
  const keys = new Map<string, string>()
  await syncPiRuntimeApiKeys({
    runtime: { async setRuntimeApiKey(provider, key) { keys.set(provider, key) } },
    env: { OPENROUTER_API_KEY: 'fixture-openrouter-key' },
  })
  assert.equal(keys.get('openrouter'), 'fixture-openrouter-key')
})

test('local and Azure presets are declarative, env-enabled, and keep the single custom OpenAI provider intact', async () => {
  const providers = await import('./critique-code-pi-providers.ts')
  const baseline = providers.buildCritiqueCodePiModelsJson({ env: {} })
  assert.equal('ollama' in baseline.providers, false)
  assert.equal('lmstudio' in baseline.providers, false)
  assert.equal('azure-openai' in baseline.providers, false)

  const json = providers.buildCritiqueCodePiModelsJson({
    env: {
      OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_MODELS: 'qwen3-coder, llama4',
      AZURE_OPENAI_ENDPOINT: 'https://example-resource.openai.azure.com/', AZURE_OPENAI_DEPLOYMENTS: 'gpt-5-prod',
      CRITIQUE_CODE_OPENAI_ENDPOINTS: JSON.stringify([
        { id: 'work', name: 'Work vLLM', base_url: 'https://vllm.example.com/v1', api_key_env: 'WORK_VLLM_KEY', models: ['coder-32b'] },
        { id: 'bad id!', base_url: 'https://ignored.example.com/v1' },
        { id: 'local', base_url: 'file:///etc/passwd' },
      ]),
    },
    presets: [{ id: 'lmstudio' }],
    custom_openai_endpoints: [{ id: 'second', base_url: 'http://10.0.0.5:8000/v1' }],
    settings: { custom_openai: { id: 'mine', name: 'Mine', base_url: 'https://mine.example.com/v1/' } } as never,
  })
  assert.equal(json.providers.ollama?.baseUrl, 'http://127.0.0.1:11434/v1')
  assert.deepEqual(json.providers.ollama?.models?.map((model) => model.id), ['qwen3-coder', 'llama4'])
  assert.equal(json.providers.ollama?.apiKey, 'ollama')
  assert.equal(json.providers.lmstudio?.baseUrl, 'http://127.0.0.1:1234/v1')
  assert.equal(json.providers['azure-openai']?.baseUrl, 'https://example-resource.openai.azure.com/openai/v1')
  assert.equal(json.providers['azure-openai']?.headers?.['api-key'], '$AZURE_OPENAI_API_KEY')
  assert.deepEqual(json.providers['azure-openai']?.models?.map((model) => model.id), ['gpt-5-prod'])
  assert.equal(json.providers['custom-openai-work']?.apiKey, '$WORK_VLLM_KEY')
  assert.equal(json.providers['custom-openai-work']?.name, 'Work vLLM')
  assert.equal(json.providers['custom-openai-second']?.baseUrl, 'http://10.0.0.5:8000/v1')
  assert.equal(Object.keys(json.providers).some((id) => id.includes('bad') || id === 'custom-openai-local'), false)
  // The original single custom OpenAI provider is unchanged.
  assert.equal(json.providers['custom-openai']?.baseUrl, 'https://mine.example.com/v1')
  assert.equal(json.providers['custom-openai']?.name, 'Mine')
  assert.equal(JSON.stringify(json).includes('sk-'), false)

  assert.equal(providers.normalizeOpenAiCompatibleBaseUrl('localhost:1234', { append_v1: true }), 'http://localhost:1234/v1')
  assert.equal(providers.normalizeOpenAiCompatibleBaseUrl('http://h:1/v1/', { append_v1: true }), 'http://h:1/v1')
  assert.deepEqual(providers.parseCustomOpenAiEndpoints('not json'), [])
})

test('frontier models get raised maxTokens and other models default to 32768', () => {
  const models = critiqueInferencePiModels()
  const byId = (id: string) => models.find((model) => model.id === id)
  for (const id of [
    'anthropic/claude-opus-5.5',
    'anthropic/claude-sonnet-5.5',
    'anthropic/claude-fable-5.2',
    'openai/gpt-6.3-astra',
    'openai/gpt-6.2-sol',
    'openai/gpt-6.1-terra',
    'google/gemini-4-hydrogen',
    'google/gemini-4-neon',
    'x-ai/grok-4.7',
  ]) {
    const model = byId(id)
    assert.ok(model, id)
    assert.ok((model?.maxTokens ?? 0) >= 65_536, `${id} maxTokens ${model?.maxTokens}`)
  }
  assert.equal(byId('critique/auto')?.maxTokens, 32_768)
  // Dash-separated BYOK ids (settings catalog values) count as frontier too.
  assert.ok(defaultMaxTokensForModel('anthropic/claude-opus-5-5') >= 65_536)
  assert.ok(defaultMaxTokensForModel('anthropic/claude-fable-5-2') >= 65_536)
  assert.ok(defaultMaxTokensForModel('google/gemini-4-carbon') >= 65_536)
  assert.equal(defaultMaxTokensForModel('openai/gpt-5.4'), 32_768)
  assert.equal(defaultMaxTokensForModel('anthropic/claude-sonnet-4-6'), 32_768)
})

test('presets persisted in settings land in models.json without env vars', () => {
  const json = buildCritiqueCodePiModelsJson({
    env: {},
    settings: {
      provider_presets: [{ id: 'ollama', base_url: 'http://127.0.0.1:11434/v1', models: ['qwen3-coder'] }],
    } as never,
  })
  assert.equal(json.providers.ollama?.baseUrl, 'http://127.0.0.1:11434/v1')
  assert.deepEqual(json.providers.ollama?.models?.map((model) => model.id), ['qwen3-coder'])
})

test('models.json OpenRouter and Critique Inference catalogs carry frontier windows and auto prompt-cache compat', () => {
  const json = buildCritiqueCodePiModelsJson({ env: {} })
  const expectedOpenRouter: Array<[string, number, number]> = [
    ['deepseek/deepseek-v4.1-flash-1214', 1_048_576, 384_000],
    ['openai/gpt-6.3-astra', 1_050_000, 128_000],
    ['openai/gpt-6.2-sol', 1_050_000, 128_000],
    ['anthropic/claude-opus-5.5', 1_000_000, 128_000],
    ['anthropic/claude-sonnet-5.5', 1_000_000, 128_000],
    ['anthropic/claude-haiku-5.5', 1_000_000, 128_000],
    ['anthropic/claude-fable-5.2', 1_000_000, 128_000],
    // Gemini 4 output is capped below Pi's generated 943,718 so OpenRouter's credit check does not 402.
    ['google/gemini-4-hydrogen', 1_048_576, 65_536],
    ['google/gemini-4-neon', 1_048_576, 65_536],
    ['google/gemini-helium', 1_048_576, 65_536],
    ['google/gemini-4-carbon', 1_048_576, 65_536],
    ['meta/muse-ember-1.1', 1_048_576, 65_536],
    ['x-ai/grok-4.7', 500_000, 450_000],
  ]
  for (const [id, contextWindow, maxTokens] of expectedOpenRouter) {
    const model = json.providers.openrouter?.models?.find((item) => item.id === id)
    assert.ok(model, id)
    assert.equal(model?.contextWindow, contextWindow, id)
    assert.equal(model?.maxTokens, maxTokens, id)
    assert.equal(model?.compat?.promptCacheKeyMode, 'auto', id)
  }
  // Review-profile models carry list prices so Pi reports real cost instead of $0.
  const ember = json.providers.openrouter?.models?.find((item) => item.id === 'meta/muse-ember-1.1')
  assert.deepEqual(ember?.cost, { input: 0.07, output: 0.35, cacheRead: 0.002, cacheWrite: 0 })
  assert.equal(json.providers.openrouter?.models?.find((item) => item.id === 'google/gemini-helium')?.cost.input, 1.5)
  assert.equal(json.providers.openrouter?.models?.find((item) => item.id === 'google/gemini-4-neon')?.cost.output, 15)
  const carbon = json.providers.critique?.models?.find((model) => model.id === 'google/gemini-4-carbon')
  assert.ok(carbon)
  assert.equal(carbon?.contextWindow, 1_048_576)
  assert.equal(carbon?.compat?.promptCacheKeyMode, 'auto')
  assert.ok((json.providers.critique?.models ?? []).every((model) => model.compat?.promptCacheKeyMode === 'auto'))
})

test('fetchPersonalizedOpenRouterModels filters the static catalog to the per-key list with prices', async () => {
  let seenUrl = ''
  let seenAuth = ''
  const items = await fetchPersonalizedOpenRouterModels('sk-or-personal-key', {
    fetch: (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      seenUrl = String(url)
      seenAuth = init?.headers?.authorization ?? ''
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: 'x-ai/grok-4.7', context_length: 500_000, pricing: { prompt: '0.000001', completion: '0.000002' } },
            { id: 'some/not-in-static-catalog', pricing: { prompt: '0.000001', completion: '0.000001' } },
          ],
        }),
      }
    }) as unknown as typeof fetch,
  })
  assert.equal(seenUrl, 'https://openrouter.ai/api/v1/models/user')
  assert.equal(seenAuth, 'Bearer sk-or-personal-key')
  assert.deepEqual(items.map((item) => item.value), ['openrouter/x-ai/grok-4.7'])
  assert.equal(items[0]?.inputPrice, '$1.00')
  assert.equal(items[0]?.outputPrice, '$2.00')
})

test('fetchPersonalizedOpenRouterModels falls back to the static list on auth failure, errors, timeout, and empty keys', async () => {
  const staticItems = critiqueCodeOpenRouterMenuItems()
  const unauthorized = await fetchPersonalizedOpenRouterModels('bad-key', {
    fetch: (async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch,
  })
  assert.deepEqual(unauthorized, staticItems)
  const throwing = await fetchPersonalizedOpenRouterModels('sk-or-key', {
    fetch: (async () => { throw new Error('offline') }) as unknown as typeof fetch,
  })
  assert.deepEqual(throwing, staticItems)
  const timedOut = await fetchPersonalizedOpenRouterModels('sk-or-key', {
    timeoutMs: 10,
    fetch: (async () => new Promise(() => {})) as unknown as typeof fetch,
  })
  assert.deepEqual(timedOut, staticItems)
  let called = false
  const emptyKey = await fetchPersonalizedOpenRouterModels('  ', {
    fetch: (async () => { called = true; throw new Error('must not fetch') }) as unknown as typeof fetch,
  })
  assert.deepEqual(emptyKey, staticItems)
  assert.equal(called, false)
})

test('Azure OpenAI keys sync onto the Pi runtime', async () => {
  const set: Array<[string, string]> = []
  await syncPiRuntimeApiKeys({
    runtime: { async setRuntimeApiKey(providerId, apiKey) { set.push([providerId, apiKey]) } },
    env: { AZURE_OPENAI_API_KEY: 'azure-fixture' },
  })
  assert.deepEqual(set, [['azure-openai', 'azure-fixture']])
})
