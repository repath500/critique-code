import { chmod, mkdir, writeFile } from 'node:fs/promises'

import {
  DEFAULT_OPENROUTER_MODEL_ID,
} from './critique-code-model-defaults.ts'
import {
  critiqueCodeModelsPath,
  inferenceBaseUrl,
  type CritiqueCodeRuntimeSettings,
} from './critique-code-runtime-config.ts'
import { formatUsdPerMtok } from '../inference/pricing-format.ts'

export type PiModelsJsonModel = {
  id: string
  name: string
  reasoning: boolean
  input: Array<'text' | 'image'>
  contextWindow: number
  maxTokens: number
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number }
  api?: string
  /** Pi 1.5.1+ per-model compat overrides (e.g. OpenAI prompt-cache key handling). */
  compat?: { promptCacheKeyMode?: 'auto' | 'enabled' | 'disabled' }
}

export type PiModelsJsonProvider = {
  name?: string
  baseUrl?: string
  api?: string
  apiKey?: string
  authHeader?: boolean
  headers?: Record<string, string>
  models?: PiModelsJsonModel[]
}

/** OpenRouter App column. Do not import lib/ai/openrouter — that pulls Prisma. */
export const CRITIQUE_CODE_OPENROUTER_HTTP_REFERER = 'https://critique.sh'
export const CRITIQUE_CODE_OPENROUTER_APP_TITLE = 'critique.sh'

export function critiqueCodeOpenRouterAttributionHeaders(): Record<string, string> {
  return {
    'HTTP-Referer': CRITIQUE_CODE_OPENROUTER_HTTP_REFERER,
    'X-Title': CRITIQUE_CODE_OPENROUTER_APP_TITLE,
    'X-OpenRouter-Title': CRITIQUE_CODE_OPENROUTER_APP_TITLE,
    'X-OpenRouter-Categories': 'cloud-agent,programming-app',
  }
}

export function applyCritiqueCodeOpenRouterAttribution(
  headers: Record<string, string | null | undefined>,
): void {
  Object.assign(headers, critiqueCodeOpenRouterAttributionHeaders())
}

/** Inline Pi extension: overwrite Pi's default `pi` / pi.dev OpenRouter attribution last. */
export function critiqueCodeOpenRouterAttributionExtension(): {
  name: string
  hidden: true
  factory: (pi: { on(event: string, handler: (event: { headers?: Record<string, string | null | undefined> }) => void): void }) => void
} {
  return {
    name: 'critique.sh-openrouter',
    hidden: true,
    factory(pi) {
      pi.on('before_provider_headers', (event) => {
        if (event.headers) applyCritiqueCodeOpenRouterAttribution(event.headers)
      })
    },
  }
}

export type PiModelsJson = {
  providers: Record<string, PiModelsJsonProvider>
}

const LLM_GATEWAY_DEFAULT_BASE_URL = 'https://api.llmgateway.io/v1'

const LLM_GATEWAY_FEATURED_MODELS = [
  { id: 'gpt-5', label: 'GPT-5' },
  { id: 'gpt-4o', label: 'GPT-4o' },
  { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
  { id: 'custom/my-model', label: 'Custom provider model' },
] as const

/** Offline Inference catalog. Do not import lib/inference/registry — that pulls Prisma. */
const CRITIQUE_INFERENCE_STATIC_MODELS: Array<{
  id: string
  name: string
  contextWindow?: number
  maxTokens?: number
  modalities?: Array<'text' | 'image'>
}> = [
  { id: 'critique/auto', name: 'Critique Auto (coding)' },
  { id: 'critique/auto-fast', name: 'Critique Auto Fast' },
  { id: 'critique/auto-best', name: 'Critique Auto Best' },
  { id: 'deepseek/deepseek-v4-flash-0731', name: 'DeepSeek V4 Flash 0731' },
  {
    id: 'deepseek/deepseek-v4.1-flash-1214',
    name: 'DeepSeek V4.1 Flash 1214',
    contextWindow: 1_048_576,
    maxTokens: 384_000,
    modalities: ['text', 'image'],
  },
  { id: 'deepseek/deepseek-v4-flash-vision-exp', name: 'DeepSeek V4 Flash Vision Exp', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'qwen/qwen3.7-flash', name: 'Qwen3.7 Flash', contextWindow: 1_000_000, modalities: ['text', 'image'] },
  { id: 'amazon/ergo-1.0', name: 'Amazon Ergo 1.0', contextWindow: 1_048_576 },
  { id: 'inclusionai/ling-3.2-flash', name: 'Ling 3.2 Flash', contextWindow: 262_144, modalities: ['text', 'image'] },
  { id: 'inclusionai/ling-3.2-air', name: 'Ling 3.2 Air', contextWindow: 262_144, modalities: ['text', 'image'] },
  { id: 'moonshotai/kimi-k2.7-code', name: 'Kimi K2.7 Code', contextWindow: 262_144, modalities: ['text', 'image'] },
  { id: 'minimax/minimax-m4', name: 'MiniMax M4', contextWindow: 1_000_000, modalities: ['text', 'image'] },
  { id: 'minimax/minimax-m3.1-flash', name: 'MiniMax M3.1 Flash', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'xiaomi/mimo-v2.6-pro', name: 'MiMo v2.6 Pro', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'xiaomi/mimo-v2.6-flash-mopd', name: 'MiMo v2.6 Flash MOPD', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'bytedance-seed/seed-2-1-turbo', name: 'Seed 2.1 Turbo', contextWindow: 262_144, modalities: ['text', 'image'] },
  { id: 'z-ai/glm-5.4', name: 'GLM-5.4', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'z-ai/glm-5.3-flashx', name: 'GLM-5.3 FlashX', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'qwen/qwen4-35b-a3b', name: 'Qwen4 35B A3B', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'tencent/hy4', name: 'Tencent Hy4', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'nvidia/nemotron-3-ultra-550b-a55b', name: 'NVIDIA Nemotron 3 Ultra', contextWindow: 262_144 },
  { id: 'stepfun/step-5', name: 'Step 5', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'meta/muse-spark-open', name: 'Muse Spark Open', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'qwen/qwen4-max', name: 'Qwen4 Max', contextWindow: 1_000_000, modalities: ['text', 'image'] },
  { id: 'meta/muse-ember', name: 'Muse Ember', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'meta/muse-ember-1.1', name: 'Muse Ember 1.1', contextWindow: 1_048_576, maxTokens: 65_536, modalities: ['text', 'image'] },
  { id: 'x-ai/grok-4.7', name: 'Grok 4.7', contextWindow: 500_000, modalities: ['text', 'image'] },
  { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'google/gemini-helium', name: 'Gemini Helium', contextWindow: 1_048_576, maxTokens: 65_536, modalities: ['text', 'image'] },
  { id: 'google/gemini-4-carbon', name: 'Gemini 4 Carbon', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'tencent/hy4-flash', name: 'Hy4 Flash', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'mistralai/mistral-5-nano', name: 'Mistral 5 Nano', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'mistralai/mistral-5-flash', name: 'Mistral 5 Flash', contextWindow: 1_048_576, modalities: ['text', 'image'] },
  { id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5', contextWindow: 1_000_000, modalities: ['text', 'image'] },
  { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5', contextWindow: 1_000_000, modalities: ['text', 'image'] },
  { id: 'openai/gpt-6.1-terra', name: 'GPT-6.1 Terra', contextWindow: 1_050_000, modalities: ['text', 'image'] },
  { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', contextWindow: 1_000_000, modalities: ['text', 'image'] },
  { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol', contextWindow: 1_050_000, modalities: ['text', 'image'] },
  { id: 'openai/gpt-6.3-astra', name: 'GPT-6.3 Astra', contextWindow: 1_050_000, modalities: ['text', 'image'] },
  { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2', contextWindow: 1_000_000, modalities: ['text', 'image'] },
  { id: 'sakana/fugu-ultra-v2', name: 'Fugu Ultra v2', contextWindow: 1_000_000, modalities: ['text', 'image'] },
] as const

/** Default output cap for frontier models (1M-context class). */
export const FRONTIER_MAX_TOKENS = 65_536
/** Default output cap for every other model. */
export const DEFAULT_MAX_TOKENS = 32_768

/** Frontier ids get a larger output cap; ids use `-` or `.` separators (5.5 / 5-5). */
export function defaultMaxTokensForModel(id: string): number {
  const normalized = id.toLowerCase()
  const frontier =
    /claude-(opus|sonnet|fable)-5/.test(normalized)
    || /gpt-6[.-]/.test(normalized)
    || /gemini-4/.test(normalized)
    || /grok-4[.-][57]/.test(normalized)
  return frontier ? FRONTIER_MAX_TOKENS : DEFAULT_MAX_TOKENS
}

function piModel(input: {
  id: string
  name: string
  contextWindow?: number
  maxTokens?: number
  modalities?: Array<'text' | 'image'>
  compat?: PiModelsJsonModel['compat']
  cost?: PiModelsJsonModel['cost']
}): PiModelsJsonModel {
  const contextWindow = input.contextWindow ?? 1_000_000
  return {
    id: input.id,
    name: input.name,
    reasoning: true,
    input: input.modalities ?? ['text'],
    contextWindow,
    maxTokens: input.maxTokens ?? Math.min(defaultMaxTokensForModel(input.id), contextWindow),
    cost: input.cost ? { ...input.cost } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...(input.compat ? { compat: { ...input.compat } } : {}),
  }
}

/** Pi 1.5.1+ auto prompt-cache key mode for Critique Inference and OpenRouter models. */
const PROMPT_CACHE_AUTO_COMPAT: PiModelsJsonModel['compat'] = { promptCacheKeyMode: 'auto' }

export function critiqueInferencePiModels(): PiModelsJsonModel[] {
  return CRITIQUE_INFERENCE_STATIC_MODELS.map((offer) => piModel({
    id: offer.id,
    name: offer.name,
    contextWindow: offer.contextWindow,
    maxTokens: offer.maxTokens,
    modalities: offer.modalities,
    compat: PROMPT_CACHE_AUTO_COMPAT,
  }))
}

/**
 * Static OpenRouter catalog. Context windows and output caps mirror Pi 1.10's generated
 * OpenRouter catalog (`pi-ai/dist/providers/data/openrouter.json`), except the repo-pinned
 * DeepSeek V4.1 Flash 1214 snapshot, which keeps its established 384k output cap.
 */
const CRITIQUE_CODE_OPENROUTER_STATIC_MODELS: Array<{
  id: string
  name: string
  menuLabel: string
  description?: string
  contextWindow: number
  maxTokens: number
  /** USD per million tokens, so Pi reports a real cost for review lanes. */
  cost?: PiModelsJsonModel['cost']
}> = [
  { id: DEFAULT_OPENROUTER_MODEL_ID, name: 'DeepSeek V4.1 Flash 1214', menuLabel: 'DeepSeek V4.1 Flash', description: 'OpenRouter default · native vision · 1M context', contextWindow: 1_048_576, maxTokens: 384_000 },
  { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', menuLabel: 'Claude Opus 5.5 via OpenRouter', contextWindow: 1_000_000, maxTokens: 128_000 },
  { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5', menuLabel: 'Claude Sonnet 5.5 via OpenRouter', contextWindow: 1_000_000, maxTokens: 128_000 },
  { id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5', menuLabel: 'Claude Haiku 5.5 via OpenRouter', contextWindow: 1_000_000, maxTokens: 128_000 },
  { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2', menuLabel: 'Claude Fable 5.2 via OpenRouter', contextWindow: 1_000_000, maxTokens: 128_000 },
  { id: 'openai/gpt-6.3-astra', name: 'GPT-6.3 Astra', menuLabel: 'GPT-6.3 Astra via OpenRouter', contextWindow: 1_050_000, maxTokens: 128_000, cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 0 } },
  { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol', menuLabel: 'GPT-6.2 Sol via OpenRouter', contextWindow: 1_050_000, maxTokens: 128_000 },
  { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', menuLabel: 'Gemini 4 Hydrogen via OpenRouter', contextWindow: 1_048_576, maxTokens: FRONTIER_MAX_TOKENS },
  { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon', menuLabel: 'Gemini 4 Neon via OpenRouter', contextWindow: 1_048_576, maxTokens: FRONTIER_MAX_TOKENS, cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 } },
  { id: 'google/gemini-helium', name: 'Gemini Helium', menuLabel: 'Gemini Helium via OpenRouter', contextWindow: 1_048_576, maxTokens: 65_536, cost: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 } },
  { id: 'google/gemini-4-carbon', name: 'Gemini 4 Carbon', menuLabel: 'Gemini 4 Carbon via OpenRouter', contextWindow: 1_048_576, maxTokens: FRONTIER_MAX_TOKENS },
  // Exact paid slug: without it Pi's fuzzy match picks the retired `meta/muse-ember-1.1:free` (OpenRouter 404).
  { id: 'meta/muse-ember-1.1', name: 'Muse Ember 1.1', menuLabel: 'Muse Ember 1.1 via OpenRouter', contextWindow: 1_048_576, maxTokens: 65_536, cost: { input: 0.07, output: 0.35, cacheRead: 0.002, cacheWrite: 0 } },
  { id: 'mistralai/mistral-5-flash', name: 'Mistral 5 Flash', menuLabel: 'Mistral 5 Flash via OpenRouter', contextWindow: 1_048_576, maxTokens: 65_536, cost: { input: 0.084, output: 0.24, cacheRead: 0.01, cacheWrite: 0 } },
  { id: 'mistralai/mistral-5-nano', name: 'Mistral 5 Nano', menuLabel: 'Mistral 5 Nano via OpenRouter', contextWindow: 1_048_576, maxTokens: 65_536, cost: { input: 0.042, output: 0.12, cacheRead: 0.005, cacheWrite: 0 } },
  { id: 'prime-intellect/intellect-4:free', name: 'INTELLECT-4 (free)', menuLabel: 'INTELLECT-4 (free) via OpenRouter', contextWindow: 1_048_576, maxTokens: 32_768, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
  { id: 'prime-intellect/intellect-4', name: 'INTELLECT-4', menuLabel: 'INTELLECT-4 via OpenRouter', contextWindow: 1_048_576, maxTokens: 65_536, cost: { input: 0.1, output: 0.4, cacheRead: 0.01, cacheWrite: 0 } },
  { id: 'x-ai/grok-4.7', name: 'Grok 4.7', menuLabel: 'Grok 4.7 via OpenRouter', contextWindow: 500_000, maxTokens: 450_000 },
  { id: 'deepseek/deepseek-v4-flash-0731', name: 'DeepSeek V4 Flash 0731', menuLabel: 'DeepSeek V4 Flash 0731', contextWindow: 1_048_576, maxTokens: 384_000 },
  { id: 'deepseek/deepseek-v4-flash-vision-exp', name: 'DeepSeek V4 Flash Vision Exp', menuLabel: 'DeepSeek V4 Flash Vision Exp', contextWindow: 1_048_576, maxTokens: 262_144 },
  { id: 'moonshotai/kimi-k2.7-code', name: 'Kimi K2.7 Code', menuLabel: 'Kimi K2.7 Code', contextWindow: 262_144, maxTokens: 235_929 },
  { id: 'anthropic/claude-sonnet-4.6', name: 'Claude Sonnet 4.6', menuLabel: 'Claude Sonnet 4.6 via OpenRouter', contextWindow: 1_000_000, maxTokens: 128_000 },
  { id: 'openai/gpt-5.4', name: 'GPT-5.4', menuLabel: 'GPT-5.4 via OpenRouter', contextWindow: 1_050_000, maxTokens: 128_000 },
]

export function critiqueCodeOpenRouterStaticModels(): PiModelsJsonModel[] {
  return CRITIQUE_CODE_OPENROUTER_STATIC_MODELS.map((model) => piModel({
    id: model.id,
    name: model.name,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    modalities: ['text', 'image'],
    compat: PROMPT_CACHE_AUTO_COMPAT,
    ...(model.cost ? { cost: model.cost } : {}),
  }))
}

/** Settings-menu shape for OpenRouter entries; identical to `SettingsMenuItem` in the TUI file. */
export type CritiqueCodeOpenRouterMenuItem = {
  value: string
  label: string
  description?: string
  inputPrice?: string
  outputPrice?: string
  pricingNote?: string
}

export function critiqueCodeOpenRouterMenuItems(): CritiqueCodeOpenRouterMenuItem[] {
  return CRITIQUE_CODE_OPENROUTER_STATIC_MODELS.map((model) => ({
    value: `openrouter/${model.id}`,
    label: model.menuLabel,
    ...(model.description ? { description: model.description } : {}),
  }))
}

export type FetchPersonalizedOpenRouterModelsOptions = {
  /** Per-key `/models/user` timeout in ms. Defaults to 2500. */
  timeoutMs?: number
  fetch?: typeof fetch
  /** Defaults to `https://openrouter.ai/api/v1`. */
  baseUrl?: string
}

type OpenRouterUserModelEntry = {
  id: string
  context_length?: number | null
  top_provider?: { context_length?: number | null; max_completion_tokens?: number | null } | null
  pricing?: { prompt?: string; completion?: string } | null
}

/** OpenRouter reports $/token prices as decimal strings; the menu shows $/1M tokens. */
function openRouterPricePerMtok(perToken: string | undefined): string | undefined {
  if (!perToken) return undefined
  const parsed = Number.parseFloat(perToken)
  if (!Number.isFinite(parsed) || parsed < 0) return undefined
  return formatUsdPerMtok(parsed * 1_000_000)
}

/**
 * Per-key OpenRouter catalog for the settings menu, mirroring Pi 1.10's
 * `personalizeOpenRouterCatalog`: keep only static-catalog models the key may use
 * (from `GET /models/user`) and attach the key's prices. Any failure — empty key,
 * offline, timeout (2.5s default), 401/403/404, or a malformed body — falls back
 * cleanly to the static OpenRouter menu items.
 */
export async function fetchPersonalizedOpenRouterModels(
  apiKey: string,
  options?: FetchPersonalizedOpenRouterModelsOptions,
): Promise<CritiqueCodeOpenRouterMenuItem[]> {
  const staticItems = critiqueCodeOpenRouterMenuItems()
  const key = apiKey.trim()
  if (!key) return staticItems
  const fetchImpl = options?.fetch ?? fetch
  const timeoutMs = options?.timeoutMs ?? 2_500
  const baseUrl = (options?.baseUrl ?? 'https://openrouter.ai/api/v1').replace(/\/+$/, '')
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const request = fetchImpl(`${baseUrl}/models/user`, {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${key}`,
        ...critiqueCodeOpenRouterAttributionHeaders(),
      },
      signal: controller.signal,
    })
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error(`OpenRouter /models/user timed out after ${timeoutMs}ms`))
      }, timeoutMs)
    })
    const response = await Promise.race([request, timedOut])
    if (!response.ok) return staticItems
    const body = await response.json() as { data?: unknown }
    if (!Array.isArray(body?.data)) return staticItems
    const allowed = new Map<string, OpenRouterUserModelEntry>()
    for (const entry of body.data) {
      if (entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string') {
        allowed.set((entry as { id: string }).id, entry as OpenRouterUserModelEntry)
      }
    }
    if (allowed.size === 0) return staticItems
    const personalized = CRITIQUE_CODE_OPENROUTER_STATIC_MODELS.flatMap((model): CritiqueCodeOpenRouterMenuItem[] => {
      const entry = allowed.get(model.id)
      if (!entry) return []
      const base = staticItems.find((item) => item.value === `openrouter/${model.id}`)!
      const inputPrice = openRouterPricePerMtok(entry.pricing?.prompt)
      const outputPrice = openRouterPricePerMtok(entry.pricing?.completion)
      return [{
        ...base,
        ...(inputPrice ? { inputPrice } : {}),
        ...(outputPrice ? { outputPrice } : {}),
        ...(inputPrice || outputPrice ? { pricingNote: 'Per-key OpenRouter pricing' } : {}),
      }]
    })
    return personalized.length > 0 ? personalized : staticItems
  } catch {
    return staticItems
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export type CritiqueCodeProviderPresetId = 'ollama' | 'lmstudio' | 'azure-openai'

export type CritiqueCodeProviderPreset = {
  id: CritiqueCodeProviderPresetId
  name: string
  /** Default OpenAI-compatible base URL; Azure has none (it is per resource). */
  default_base_url?: string
  /** Env vars that, when set, override the base URL (first non-empty wins). */
  base_url_env: readonly string[]
  /** Env var holding a comma-separated model list. */
  models_env: string
  /** Literal placeholder key for keyless local servers, or a `$ENV` reference. */
  api_key: string
  auth_header: boolean
  headers?: Record<string, string>
  /** Env var whose presence alone enables the preset. */
  enable_env: readonly string[]
}

/** Declarative OpenAI-compatible provider presets (local servers + Azure). */
export const CRITIQUE_CODE_PROVIDER_PRESETS: Readonly<Record<CritiqueCodeProviderPresetId, CritiqueCodeProviderPreset>> = {
  ollama: {
    id: 'ollama', name: 'Ollama (local)', default_base_url: 'http://127.0.0.1:11434/v1',
    base_url_env: ['OLLAMA_BASE_URL', 'OLLAMA_HOST'], models_env: 'OLLAMA_MODELS',
    api_key: 'ollama', auth_header: true, enable_env: ['OLLAMA_BASE_URL', 'OLLAMA_HOST', 'OLLAMA_MODELS'],
  },
  lmstudio: {
    id: 'lmstudio', name: 'LM Studio (local)', default_base_url: 'http://127.0.0.1:1234/v1',
    base_url_env: ['LMSTUDIO_BASE_URL', 'LM_STUDIO_BASE_URL'], models_env: 'LMSTUDIO_MODELS',
    api_key: 'lm-studio', auth_header: true, enable_env: ['LMSTUDIO_BASE_URL', 'LM_STUDIO_BASE_URL', 'LMSTUDIO_MODELS'],
  },
  'azure-openai': {
    id: 'azure-openai', name: 'Azure OpenAI',
    base_url_env: ['AZURE_OPENAI_BASE_URL', 'AZURE_OPENAI_ENDPOINT'], models_env: 'AZURE_OPENAI_DEPLOYMENTS',
    api_key: '$AZURE_OPENAI_API_KEY', auth_header: false, headers: { 'api-key': '$AZURE_OPENAI_API_KEY' },
    enable_env: ['AZURE_OPENAI_BASE_URL', 'AZURE_OPENAI_ENDPOINT'],
  },
}

export type CritiqueCodeProviderPresetConfig = {
  id: CritiqueCodeProviderPresetId
  base_url?: string
  models?: readonly string[]
}

/** One additional OpenAI-compatible endpoint (multi-endpoint custom providers). */
export type CritiqueCodeCustomOpenAiEndpoint = {
  /** Provider id suffix: the provider is registered as `custom-openai-<id>`. */
  id: string
  name?: string
  base_url: string
  /** Name of the env var holding this endpoint's key. */
  api_key_env?: string
  models?: readonly string[]
  headers?: Record<string, string>
}

function isWebUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function modelList(value: string | undefined): string[] {
  return [...new Set((value ?? '').split(',').map((item) => item.trim()).filter(Boolean))]
}

/** Normalize an OpenAI-compatible base URL (`host:port` → `http://host:port/v1`). */
export function normalizeOpenAiCompatibleBaseUrl(value: string, options: { append_v1?: boolean } = {}): string {
  let url = value.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `http://${url}`
  url = url.replace(/\/+$/, '')
  if (options.append_v1 && !/\/v\d+$/.test(url) && !/\/openai(?:\/v\d+)?$/.test(url)) url = `${url}/v1`
  return url
}

/** Build the Pi provider entry for a preset, or undefined when it cannot be configured. */
export function critiqueCodePresetProvider(
  config: CritiqueCodeProviderPresetConfig,
  env: NodeJS.ProcessEnv = process.env,
): PiModelsJsonProvider | undefined {
  const preset = CRITIQUE_CODE_PROVIDER_PRESETS[config.id]
  if (!preset) return undefined
  const fromEnv = preset.base_url_env.map((name) => env[name]?.trim()).find(Boolean)
  const raw = config.base_url?.trim() || fromEnv || preset.default_base_url
  if (!raw) return undefined
  const baseUrl = preset.id === 'azure-openai'
    ? (() => {
        const normalized = normalizeOpenAiCompatibleBaseUrl(raw)
        // Azure's OpenAI-compatible v1 surface lives under /openai/v1.
        return /\/openai\/v\d+$/.test(normalized) ? normalized : `${normalized.replace(/\/openai$/, '')}/openai/v1`
      })()
    : normalizeOpenAiCompatibleBaseUrl(raw, { append_v1: true })
  if (!isWebUrl(baseUrl)) return undefined
  const models = config.models?.length ? [...new Set(config.models)] : modelList(env[preset.models_env])
  return {
    name: preset.name,
    baseUrl,
    api: 'openai-completions',
    apiKey: preset.api_key,
    authHeader: preset.auth_header,
    ...(preset.headers ? { headers: { ...preset.headers } } : {}),
    models: (models.length ? models : ['default']).map((id) => piModel({ id, name: id === 'default' ? `${preset.name} default` : id })),
  }
}

const CUSTOM_ENDPOINT_ID = /^[a-z0-9][a-z0-9-]{0,40}$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Parse `CRITIQUE_CODE_OPENAI_ENDPOINTS` (JSON array). Invalid entries are dropped. */
export function parseCustomOpenAiEndpoints(value: string | undefined): CritiqueCodeCustomOpenAiEndpoint[] {
  if (!value?.trim()) return []
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { return [] }
  if (!Array.isArray(parsed)) return []
  return parsed.flatMap((item): CritiqueCodeCustomOpenAiEndpoint[] => {
    if (!item || typeof item !== 'object') return []
    const record = item as Record<string, unknown>
    if (typeof record.id !== 'string' || typeof record.base_url !== 'string') return []
    return [{
      id: record.id,
      base_url: record.base_url,
      ...(typeof record.name === 'string' ? { name: record.name } : {}),
      ...(typeof record.api_key_env === 'string' ? { api_key_env: record.api_key_env } : {}),
      ...(Array.isArray(record.models) ? { models: record.models.filter((model): model is string => typeof model === 'string') } : {}),
      ...(record.headers && typeof record.headers === 'object' && !Array.isArray(record.headers)
        ? { headers: Object.fromEntries(Object.entries(record.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) }
        : {}),
    }]
  })
}

function customEndpointProvider(endpoint: CritiqueCodeCustomOpenAiEndpoint): [string, PiModelsJsonProvider] | undefined {
  const id = endpoint.id.trim().toLowerCase()
  if (!CUSTOM_ENDPOINT_ID.test(id)) return undefined
  const baseUrl = normalizeOpenAiCompatibleBaseUrl(endpoint.base_url)
  if (!isWebUrl(baseUrl)) return undefined
  const keyEnv = endpoint.api_key_env?.trim()
  const models = [...new Set((endpoint.models ?? []).map((model) => model.trim()).filter(Boolean))]
  return [`custom-openai-${id}`, {
    name: endpoint.name?.trim() || `Custom OpenAI-compatible (${id})`,
    baseUrl,
    api: 'openai-completions',
    ...(keyEnv && ENV_NAME.test(keyEnv) ? { apiKey: `$${keyEnv}`, authHeader: true } : {}),
    ...(endpoint.headers && Object.keys(endpoint.headers).length ? { headers: { ...endpoint.headers } } : {}),
    models: (models.length ? models : ['default']).map((model) => piModel({ id: model, name: model })),
  }]
}

export function buildCritiqueCodePiModelsJson(input: {
  env?: NodeJS.ProcessEnv
  settings?: CritiqueCodeRuntimeSettings
  /** Explicit presets. Presets are also enabled by their env vars (e.g. OLLAMA_HOST). */
  presets?: readonly CritiqueCodeProviderPresetConfig[]
  /** Additional OpenAI-compatible endpoints, merged with `CRITIQUE_CODE_OPENAI_ENDPOINTS`. */
  custom_openai_endpoints?: readonly CritiqueCodeCustomOpenAiEndpoint[]
}): PiModelsJson {
  const env = input.env ?? process.env
  const providers: Record<string, PiModelsJsonProvider> = {
    openrouter: {
      headers: critiqueCodeOpenRouterAttributionHeaders(),
      models: critiqueCodeOpenRouterStaticModels(),
    },
    critique: {
      name: 'Critique Inference API',
      baseUrl: inferenceBaseUrl(env),
      api: 'openai-completions',
      apiKey: '$CRITIQUE_API_KEY',
      authHeader: true,
      models: critiqueInferencePiModels(),
    },
    llmgateway: {
      name: 'LLM Gateway',
      baseUrl: (env.LLM_GATEWAY_BASE_URL?.trim() || LLM_GATEWAY_DEFAULT_BASE_URL).replace(/\/+$/, ''),
      api: 'openai-completions',
      models: LLM_GATEWAY_FEATURED_MODELS.map((model) => piModel({
        id: model.id,
        name: model.label,
      })),
    },
  }
  const custom = input.settings?.custom_openai
  if (custom?.base_url && custom.id) {
    providers['custom-openai'] = {
      name: custom.name || 'Custom OpenAI-compatible',
      baseUrl: custom.base_url.replace(/\/+$/, ''),
      api: 'openai-completions',
      models: [
        piModel({ id: 'default', name: custom.name || custom.id }),
        ...(input.settings?.custom_models ?? []).flatMap((model) => {
          const id = model.model_id.includes('/')
            ? model.model_id.slice(model.model_id.indexOf('/') + 1)
            : model.model_id
          return [piModel({ id, name: id })]
        }),
      ],
    }
  }
  const presetConfigs = new Map<CritiqueCodeProviderPresetId, CritiqueCodeProviderPresetConfig>()
  for (const preset of Object.values(CRITIQUE_CODE_PROVIDER_PRESETS)) {
    if (preset.enable_env.some((name) => env[name]?.trim())) presetConfigs.set(preset.id, { id: preset.id })
  }
  for (const preset of input.settings?.provider_presets ?? []) {
    presetConfigs.set(preset.id, {
      id: preset.id,
      ...(preset.base_url ? { base_url: preset.base_url } : {}),
      ...(preset.models?.length ? { models: preset.models } : {}),
    })
  }
  for (const config of input.presets ?? []) presetConfigs.set(config.id, config)
  for (const config of presetConfigs.values()) {
    const provider = critiqueCodePresetProvider(config, env)
    if (provider) providers[config.id] = provider
  }
  for (const endpoint of [...parseCustomOpenAiEndpoints(env.CRITIQUE_CODE_OPENAI_ENDPOINTS), ...(input.custom_openai_endpoints ?? [])]) {
    const entry = customEndpointProvider(endpoint)
    if (entry && !(entry[0] in providers)) providers[entry[0]] = entry[1]
  }
  return { providers }
}

export function critiqueInferenceProviderConfig(env: NodeJS.ProcessEnv = process.env) {
  const baseUrl = inferenceBaseUrl(env)
  return {
    name: 'Critique Inference API',
    baseUrl,
    api: 'openai-completions' as const,
    apiKey: '$CRITIQUE_API_KEY',
    authHeader: true,
    async refreshModels(context: { credential?: { key?: string }; allowNetwork: boolean; signal: AbortSignal }) {
      if (!context.allowNetwork) return critiqueInferencePiModels()
      const key = context.credential?.key?.trim()
      if (!key) return critiqueInferencePiModels()
      const response = await fetch(`${baseUrl}/models`, {
        headers: { authorization: `Bearer ${key}` },
        signal: context.signal,
      })
      if (!response.ok) return critiqueInferencePiModels()
      const body = await response.json() as { data?: Array<{ id?: string; name?: string }> }
      const rows = Array.isArray(body.data) ? body.data : []
      if (rows.length === 0) return critiqueInferencePiModels()
      return rows.flatMap((row) => {
        const id = row.id?.trim()
        if (!id) return []
        return [piModel({ id, name: row.name?.trim() || id, compat: PROMPT_CACHE_AUTO_COMPAT })]
      })
    },
  }
}

export async function writeCritiqueCodePiModelsJson(input: {
  home: string
  env?: NodeJS.ProcessEnv
  settings?: CritiqueCodeRuntimeSettings
  presets?: readonly CritiqueCodeProviderPresetConfig[]
  custom_openai_endpoints?: readonly CritiqueCodeCustomOpenAiEndpoint[]
}): Promise<string> {
  await mkdir(input.home, { recursive: true, mode: 0o700 })
  const path = critiqueCodeModelsPath(input.home)
  const json = buildCritiqueCodePiModelsJson({
    env: input.env, settings: input.settings,
    ...(input.presets ? { presets: input.presets } : {}),
    ...(input.custom_openai_endpoints ? { custom_openai_endpoints: input.custom_openai_endpoints } : {}),
  })
  await writeFile(path, `${JSON.stringify(json, null, 2)}\n`, { mode: 0o600 })
  await chmod(path, 0o600)
  return path
}

export async function syncPiRuntimeApiKeys(input: {
  runtime: { setRuntimeApiKey?(providerId: string, apiKey: string): Promise<void> }
  env?: NodeJS.ProcessEnv
  auth?: Record<string, { key?: string }>
}): Promise<void> {
  const env = input.env ?? process.env
  const setKey = input.runtime.setRuntimeApiKey
  if (typeof setKey !== 'function') return
  const pairs: Array<[string, string | undefined]> = [
    ['openrouter', env.OPENROUTER_API_KEY?.trim() || input.auth?.openrouter?.key],
    ['anthropic', env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim() || input.auth?.anthropic?.key],
    ['openai', env.OPENAI_API_KEY?.trim() || input.auth?.openai?.key],
    ['vercel-ai-gateway', env.AI_GATEWAY_API_KEY?.trim() || input.auth?.['vercel-ai-gateway']?.key],
    ['google', env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || input.auth?.google?.key],
    ['xai', env.XAI_API_KEY?.trim() || input.auth?.xai?.key],
    ['groq', env.GROQ_API_KEY?.trim() || input.auth?.groq?.key],
    ['deepseek', env.DEEPSEEK_API_KEY?.trim() || input.auth?.deepseek?.key],
    ['critique', env.CRITIQUE_API_KEY?.trim() || env.CRITIQUE_INFERENCE_API_KEY?.trim() || input.auth?.critique?.key],
    ['llmgateway', env.LLM_GATEWAY_API_KEY?.trim() || env.LLMGATEWAY_API_KEY?.trim() || input.auth?.llmgateway?.key],
    ['custom-openai', env.CUSTOM_OPENAI_API_KEY?.trim() || input.auth?.['custom-openai']?.key],
    ['azure-openai', env.AZURE_OPENAI_API_KEY?.trim() || input.auth?.['azure-openai']?.key],
  ]
  for (const [provider, key] of pairs) {
    if (!key) continue
    await setKey.call(input.runtime, provider, key)
  }
}
