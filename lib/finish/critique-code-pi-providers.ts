import { chmod, mkdir, writeFile } from 'node:fs/promises'

import {
  DEFAULT_OPENROUTER_MODEL_ID,
} from './critique-code-model-defaults.ts'
import {
  critiqueCodeModelsPath,
  inferenceBaseUrl,
  type CritiqueCodeRuntimeSettings,
} from './critique-code-runtime-config.ts'

export type PiModelsJsonModel = {
  id: string
  name: string
  reasoning: boolean
  input: Array<'text' | 'image'>
  contextWindow: number
  maxTokens: number
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number }
  api?: string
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
    id: 'deepseek/deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    contextWindow: 1_048_576,
    maxTokens: 384_000,
    modalities: ['text', 'image'],
  },
  { id: 'deepseek/deepseek-v4-flash-vision-exp', name: 'DeepSeek V4 Flash Vision Exp' },
  { id: 'qwen/qwen3.7-flash', name: 'Qwen3.7 Flash' },
  { id: 'inclusionai/ling-3.0-flash', name: 'Ling 3.0 Flash' },
  { id: 'moonshotai/kimi-k2.7-code', name: 'Kimi K2.7 Code' },
  { id: 'moonshotai/kimi-k2.6', name: 'Kimi K2.6' },
  { id: 'minimax/minimax-m3', name: 'MiniMax M3' },
  { id: 'kwaipilot/kat-coder-pro-v2.5', name: 'KAT-Coder Pro V2.5' },
  { id: 'bytedance-seed/seed-2.0-code', name: 'Seed 2.0 Code' },
  { id: 'z-ai/glm-5.3', name: 'GLM-5.3' },
  { id: 'z-ai/glm-5.3-flash', name: 'GLM-5.3 Flash' },
  { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B' },
  { id: 'qwen/qwen3.8-2.4t-a95b', name: 'Qwen3.8 2.4T A95B' },
  { id: 'tencent/hy3', name: 'Tencent Hy3' },
  { id: 'nvidia/nemotron-3-ultra-550b-a55b', name: 'NVIDIA Nemotron 3 Ultra' },
  { id: 'arcee-ai/trinity-large-thinking', name: 'Trinity Large Thinking' },
  { id: 'meta/muse-glimmer-30b', name: 'Muse Glimmer 30B' },
  { id: 'meta/muse-spark-1.3', name: 'Muse Spark 1.3' },
  { id: 'inception/mercury-2.5-preview', name: 'Mercury 2.5 Preview' },
  { id: 'poolside/laguna-s-2.1', name: 'Laguna S 2.1' },
  { id: 'x-ai/grok-4.6', name: 'Grok 4.6' },
  { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
  { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
  { id: 'qwen/qwen3.8-flash', name: 'Qwen3.8 Flash' },
  { id: 'qwen/qwen3.8-max', name: 'Qwen3.8 Max' },
  { id: 'tencent/hy4-preview', name: 'Tencent Hy4 Preview' },
  { id: 'anthropic/claude-fable-5.1', name: 'Claude Fable 5.1' },
  { id: 'sakana/fugu-ultra', name: 'Fugu Ultra' },
] as const

function piModel(input: {
  id: string
  name: string
  contextWindow?: number
  maxTokens?: number
  modalities?: Array<'text' | 'image'>
}): PiModelsJsonModel {
  return {
    id: input.id,
    name: input.name,
    reasoning: true,
    input: input.modalities ?? ['text'],
    contextWindow: input.contextWindow ?? 1_000_000,
    maxTokens: input.maxTokens ?? 16_384,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
}

export function critiqueInferencePiModels(): PiModelsJsonModel[] {
  return CRITIQUE_INFERENCE_STATIC_MODELS.map((offer) => piModel({
    id: offer.id,
    name: offer.name,
    contextWindow: offer.contextWindow,
    maxTokens: offer.maxTokens,
    modalities: offer.modalities,
  }))
}

export function buildCritiqueCodePiModelsJson(input: {
  env?: NodeJS.ProcessEnv
  settings?: CritiqueCodeRuntimeSettings
}): PiModelsJson {
  const env = input.env ?? process.env
  const providers: Record<string, PiModelsJsonProvider> = {
    openrouter: {
      headers: critiqueCodeOpenRouterAttributionHeaders(),
      models: [
        piModel({
          id: DEFAULT_OPENROUTER_MODEL_ID,
          name: 'DeepSeek V4.1 Flash',
          contextWindow: 1_048_576,
          maxTokens: 384_000,
          modalities: ['text', 'image'],
        }),
      ],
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
        return [piModel({ id, name: row.name?.trim() || id })]
      })
    },
  }
}

export async function writeCritiqueCodePiModelsJson(input: {
  home: string
  env?: NodeJS.ProcessEnv
  settings?: CritiqueCodeRuntimeSettings
}): Promise<string> {
  await mkdir(input.home, { recursive: true, mode: 0o700 })
  const path = critiqueCodeModelsPath(input.home)
  const json = buildCritiqueCodePiModelsJson({ env: input.env, settings: input.settings })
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
  ]
  for (const [provider, key] of pairs) {
    if (!key) continue
    await setKey.call(input.runtime, provider, key)
  }
}
