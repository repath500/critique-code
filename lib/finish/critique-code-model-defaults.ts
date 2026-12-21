import { approvalSettings, resolveApprovalPolicy } from './critique-code-approval-policy.ts'
import type { SpecialistModelIdentity } from '@critique/protocol'

import { parseCritiqueCodeModels } from './critique-code-kernel.ts'
import {
  CRITIQUE_CODE_PROVIDER_ROUTES,
  loadCritiqueCodeRuntimeConfig,
  preferredCritiqueCodeRoute,
  hasCredentialForRoute,
  type CritiqueCodeProviderRoute,
  type CritiqueCodeRuntimeConfig,
  type CritiqueCodeRuntimeSettings,
} from './critique-code-runtime-config.ts'

/** OpenRouter GA DeepSeek V4.1 Flash. Pi model_id is provider/id. */
export const DEFAULT_OPENROUTER_MODEL_ID = 'deepseek/deepseek-v4.1-flash-1214'
export const DEFAULT_OPENROUTER_PI_MODEL_ID = `openrouter/${DEFAULT_OPENROUTER_MODEL_ID}`

export const DEFAULT_OPENROUTER_MODEL: SpecialistModelIdentity = {
  provider: 'openrouter',
  family: 'deepseek',
  model_id: DEFAULT_OPENROUTER_PI_MODEL_ID,
}

export const DEFAULT_INFERENCE_MODEL: SpecialistModelIdentity = {
  provider: 'critique',
  family: 'auto',
  model_id: 'critique/critique/auto',
}

export const DEFAULT_ANTHROPIC_MODEL: SpecialistModelIdentity = {
  provider: 'anthropic',
  family: 'claude',
  model_id: 'anthropic/claude-sonnet-4-6',
}

export const DEFAULT_OPENAI_MODEL: SpecialistModelIdentity = {
  provider: 'openai',
  family: 'gpt',
  model_id: 'openai/gpt-5.4',
}

export const DEFAULT_GOOGLE_MODEL: SpecialistModelIdentity = {
  provider: 'google',
  family: 'gemini',
  model_id: 'google/gemini-3.5-flash',
}

export const DEFAULT_XAI_MODEL: SpecialistModelIdentity = {
  provider: 'xai',
  family: 'grok',
  model_id: 'xai/grok-4.3',
}

export const DEFAULT_GROQ_MODEL: SpecialistModelIdentity = {
  provider: 'groq',
  family: 'openai',
  model_id: 'groq/openai/gpt-oss-120b',
}

export const DEFAULT_DEEPSEEK_MODEL: SpecialistModelIdentity = {
  provider: 'deepseek',
  family: 'deepseek',
  model_id: 'deepseek/deepseek-v4-flash',
}

export const DEFAULT_LLM_GATEWAY_MODEL: SpecialistModelIdentity = {
  provider: 'llmgateway',
  family: 'openai',
  model_id: 'llmgateway/gpt-5',
}

export const DEFAULT_VERCEL_AI_GATEWAY_MODEL: SpecialistModelIdentity = {
  provider: 'vercel-ai-gateway',
  family: 'openai',
  model_id: 'vercel-ai-gateway/openai/gpt-5.4',
}

/** Device approval and Inference catalog ids (`deepseek/…`, `auto`, `critique/auto`). */
export function modelFromInferenceSelection(id: string | undefined): SpecialistModelIdentity {
  const raw = id?.trim()
  if (!raw || raw === 'auto') return DEFAULT_INFERENCE_MODEL
  try {
    const parsed = parseCritiqueCodeModels(raw.startsWith('critique/') ? raw : `critique/${raw}`)[0]
    if (parsed?.provider === 'critique') return parsed
  } catch {
    // Fall through to the Inference Auto default.
  }
  return DEFAULT_INFERENCE_MODEL
}

export function defaultModelForRoute(route: CritiqueCodeProviderRoute): SpecialistModelIdentity {
  if (route === 'critique-inference') return DEFAULT_INFERENCE_MODEL
  if (route === 'anthropic') return DEFAULT_ANTHROPIC_MODEL
  if (route === 'openai') return DEFAULT_OPENAI_MODEL
  if (route === 'google') return DEFAULT_GOOGLE_MODEL
  if (route === 'xai') return DEFAULT_XAI_MODEL
  if (route === 'groq') return DEFAULT_GROQ_MODEL
  if (route === 'deepseek') return DEFAULT_DEEPSEEK_MODEL
  if (route === 'llmgateway') return DEFAULT_LLM_GATEWAY_MODEL
  if (route === 'vercel-ai-gateway') return DEFAULT_VERCEL_AI_GATEWAY_MODEL
  if (route === 'custom-openai') {
    return { provider: 'custom-openai', family: 'openai', model_id: 'custom-openai/default' }
  }
  return DEFAULT_OPENROUTER_MODEL
}

export function piModelId(model: SpecialistModelIdentity): string {
  return model.model_id.includes('/') ? model.model_id : `${model.provider}/${model.model_id}`
}

export function modelsFromRuntimeConfig(input: {
  explicit?: readonly SpecialistModelIdentity[]
  envValue?: string
  role: 'author' | 'review'
  config: Pick<CritiqueCodeRuntimeConfig, 'settings' | 'credentials'>
}): SpecialistModelIdentity[] {
  if (input.explicit && input.explicit.length > 0) return [...input.explicit]
  if (input.envValue?.trim()) return parseCritiqueCodeModels(input.envValue)
  const settings = input.config.settings
  if (settings && hasCredentialForRoute(input.config.credentials, settings.route)) {
    if (input.role === 'author') return [settings.author_model]
    return settings.review_models.length > 0 ? [...settings.review_models] : [settings.author_model]
  }
  if (input.config.credentials.length === 0) return []
  const route = preferredCritiqueCodeRoute(input.config.credentials, settings)
  if (!route) return []
  return [defaultModelForRoute(route)]
}

export async function resolveHarnessModels(input: {
  explicit?: readonly SpecialistModelIdentity[]
  env?: NodeJS.ProcessEnv
  envKey?: 'CRITIQUE_CODE_MODELS' | 'CRITIQUE_CODE_AUTHOR_MODELS' | 'CRITIQUE_CODE_ADJUDICATOR_MODELS'
  role: 'author' | 'review'
  config?: CritiqueCodeRuntimeConfig
}): Promise<SpecialistModelIdentity[]> {
  const env = input.env ?? process.env
  if (input.explicit && input.explicit.length > 0) return [...input.explicit]
  const named = input.envKey
    ?? (input.role === 'author' ? 'CRITIQUE_CODE_AUTHOR_MODELS' : 'CRITIQUE_CODE_MODELS')
  if (env[named]?.trim()) return parseCritiqueCodeModels(env[named])
  if (input.role === 'author' && env.CRITIQUE_CODE_MODELS?.trim()) {
    return parseCritiqueCodeModels(env.CRITIQUE_CODE_MODELS)
  }
  if (named === 'CRITIQUE_CODE_ADJUDICATOR_MODELS' && env.CRITIQUE_CODE_MODELS?.trim()) {
    return parseCritiqueCodeModels(env.CRITIQUE_CODE_MODELS)
  }
  const config = input.config ?? await loadCritiqueCodeRuntimeConfig(env)
  return modelsFromRuntimeConfig({
    role: input.role,
    config,
  })
}

export function settingsFromSelection(input: {
  route: CritiqueCodeProviderRoute
  author: SpecialistModelIdentity
  review?: SpecialistModelIdentity[]
  exec_approval?: CritiqueCodeRuntimeSettings['exec_approval']
  agent_mode?: CritiqueCodeRuntimeSettings['agent_mode']
  autonomy?: CritiqueCodeRuntimeSettings['autonomy']
  custom_openai?: CritiqueCodeRuntimeSettings['custom_openai']
  custom_models?: SpecialistModelIdentity[]
}): CritiqueCodeRuntimeSettings {
  return {
    schema_version: 'critique.code-settings.v1',
    route: input.route,
    author_model: input.author,
    review_models: input.review ?? [input.author],
    ...((input.exec_approval || input.autonomy) ? approvalSettings(resolveApprovalPolicy(input)) : {}),
    ...(input.agent_mode ? { agent_mode: input.agent_mode } : {}),

    ...(input.custom_openai ? { custom_openai: input.custom_openai } : {}),
    ...(input.custom_models && input.custom_models.length > 0 ? { custom_models: input.custom_models } : {}),
  }
}

export function routeForModel(model: SpecialistModelIdentity): CritiqueCodeProviderRoute {
  if (model.provider === 'critique') return 'critique-inference'
  return CRITIQUE_CODE_PROVIDER_ROUTES.find((route) => route === model.provider) ?? 'custom-openai'
}

/** Known context window sizes for accurate `/context` budget reporting. */
export function contextWindowForModel(modelId: string): number {
  const lower = modelId.toLowerCase()
  if (/gpt-6\.\d/.test(lower)) return 1_050_000
  if (/gemini-4|deepseek-v4|minimax-m3\.1|minimax-m4|glm-5\.|qwen4|step-5|muse-/.test(lower)) return 1_048_576
  if (/claude-(?:opus|sonnet|haiku|fable)-5|critique\/auto/.test(lower)) return 1_000_000
  if (/grok-4[.-](?:5|6|7)/.test(lower)) return 500_000
  if (/kimi-k2\.7|seed-2|nemotron-3|ling-3/.test(lower)) return 262_144
  return 200_000
}
