export type RuntimeModelRole = 'review-lead' | 'review-specialist' | 'remedy'

export type RuntimeModelDefinition = {
  id: string
  providerId: 'openrouter'
  providerLabel: string
  displayName: string
  roles: RuntimeModelRole[]
  /** Standard shelf credits after any limited-time promo ends. */
  creditFloor: number
  plan: 'standard' | 'ultra'
  /**
   * When set with `promoEndsAt` and `promoLabel`, the UI bills / displays at
   * `promoCreditFloor` until the deadline, then reverts to `creditFloor` automatically.
   */
  promoCreditFloor?: number
  /** ISO-8601 instant; inclusive promo through this moment. */
  promoEndsAt?: string
  /** Short label for UI (e.g. sale name). Shown only while promo is active. */
  promoLabel?: string
  /** Provider-sponsored route with no model-credit charge while it remains available. */
  temporaryFree?: boolean
  /** Free provider routes may retain prompts; Critique cannot promise zero-data-retention. */
  zdrGuaranteed?: false
  /** Optional UI icon override (e.g. Gemma vs generic Google) */
  iconKey?: 'gemma'
  /** Published token rates for models with a Critique-managed rate card. */
  inputUsdPerMtok?: number
  outputUsdPerMtok?: number
}

/** OpenRouter ids available to every hosted account within the free allowance. */
export const ALL_USER_HOSTED_OPENROUTER_MODEL_IDS = [
  'meta/muse-ember-1.1:free',
  'qwen/qwen3.7-flash',
  'deepseek/deepseek-v4-flash-0731',
] as const

const RUNTIME_MODEL_ID_ALIASES: Record<string, string> = {
  // Retired upstream ids and preview labels resolve to current OpenRouter successors.
  'kwaipilot/kat-coder-pro-v2.5': 'moonshotai/kimi-k2.7-code',
  'arcee-ai/trinity-large-thinking': 'stepfun/step-5',
  'tencent/hy3': 'tencent/hy4',
  'tencent/hy4-preview': 'tencent/hy4-flash',
  'inclusionai/ling-3.0-flash': 'inclusionai/ling-3.2-flash',
  'inclusionai/ling-3.0-flash:free': 'inclusionai/ling-3.2-flash',
  'cohere/north-mini-code:free': 'meta/muse-ember-1.1:free',
  'poolside/laguna-s-2.1:free': 'meta/muse-ember-1.1:free',
  'bytedance-seed/seed-2.0-code': 'bytedance-seed/seed-2-1-turbo',
  'xiaomi/mimo-v2.5-pro': 'xiaomi/mimo-v2.6-pro',
  'qwen/qwen3.8-max': 'qwen/qwen4-max',
  'x-ai/grok-build-0.1': 'x-ai/grok-4.7',
  'x-ai/grok-4.6': 'x-ai/grok-4.7',
  'inception/mercury-2.5-preview': 'deepseek/deepseek-v4.1-flash-1214',
  'deepseek/deepseek-v4.1-flash': 'deepseek/deepseek-v4.1-flash-1214',
  'deepseek/deepseek-v4.1-flash-1017': 'deepseek/deepseek-v4.1-flash-1214',
  'minimax/minimax-m3': 'minimax/minimax-m4',
  'z-ai/glm-5.3': 'z-ai/glm-5.4',
  'qwen/qwen3.8-27b': 'qwen/qwen4-35b-a3b',
  'moonshotai/kimi-k3': 'moonshotai/kimi-k3.1-pro',
  'google/gemini-3.8-flash': 'google/gemini-4-hydrogen',
  'sakana/fugu-ultra': 'sakana/fugu-ultra-v2',
  'openai/gpt-6-astra': 'openai/gpt-6.3-astra',
  'openai/gpt-5.6-luna': 'openai/gpt-6-luna',
  'openai/gpt-5.6-terra': 'openai/gpt-6.1-terra',
  'openai/gpt-5.6-sol': 'openai/gpt-6.2-sol',
  'openai/gpt-5.6-sol-pro': 'openai/gpt-6.2-sol-pro',
  'anthropic/claude-sonnet-5': 'anthropic/claude-sonnet-5.5',
  'anthropic/claude-opus-5': 'anthropic/claude-opus-5.5',
  'anthropic/claude-fable-5.1': 'anthropic/claude-fable-5.2',
  'google/gemini-3.1-pro-preview': 'google/gemini-4-carbon',
  'moonshotai/kimi-k2.5': 'moonshotai/kimi-k2.6',
  'moonshotai/kimi-k2.5:nitro': 'moonshotai/kimi-k2.6',
  'minimax/minimax-m2.5': 'minimax/minimax-m4',
  'minimax/minimax-m2.5:nitro': 'minimax/minimax-m4',
  'minimax/minimax-m2.7': 'minimax/minimax-m4',
  'minimax/minimax-m2.7:nitro': 'minimax/minimax-m4',
  'minimax/minimax-m2.7:floor': 'minimax/minimax-m4',
  'minimax/minimax-m3:nitro': 'minimax/minimax-m4',
  'minimax/minimax-m3:floor': 'minimax/minimax-m4',
  'stepfun/step-3.5-flash': 'stepfun/step-3.7-flash',
  'stepfun/step-3.5-flash:nitro': 'stepfun/step-3.7-flash',
  'stepfun/step-3.7-flash:nitro': 'stepfun/step-3.7-flash',
  'stepfun/step-3.7-flash:floor': 'stepfun/step-3.7-flash',
  'kwaipilot/kat-coder-pro-v2': 'moonshotai/kimi-k2.7-code',
  'kwaipilot/kat-coder-pro-v2:nitro': 'moonshotai/kimi-k2.7-code',
  'inclusionai/ling-2.6-flash': 'deepseek/deepseek-v4-flash-0731',
  'inclusionai/ling-2.6-flash:nitro': 'deepseek/deepseek-v4-flash-0731',
  'inclusionai/ring-2.6-1t': 'deepseek/deepseek-v4-pro-0813',
  'inclusionai/ring-2.6-1t:nitro': 'deepseek/deepseek-v4-pro-0813',
  'qwen/qwen3.5-397b-a17b': 'qwen/qwen4-max',
  'qwen/qwen3.5-397b-a17b:nitro': 'qwen/qwen4-max',
  'qwen/qwen3.5-27b': 'qwen/qwen3.7-plus',
  'qwen/qwen3.5-27b:nitro': 'qwen/qwen3.7-plus',
  'qwen/qwen3.6-35b-a3b': 'qwen/qwen3.7-plus',
  'qwen/qwen3.6-35b-a3b:nitro': 'qwen/qwen3.7-plus',
  'qwen/qwen3.6-max-preview': 'qwen/qwen4-max',
  'qwen/qwen3.6-max-preview:nitro': 'qwen/qwen4-max',
  'qwen/qwen3.7-max': 'qwen/qwen4-max',
  'qwen/qwen3.7-max:nitro': 'qwen/qwen4-max',
  'qwen/qwen3.6-plus': 'qwen/qwen3.7-plus',
  'qwen/qwen3.7-plus': 'qwen/qwen3.7-plus',
  'xiaomi/mimo-v2-pro': 'xiaomi/mimo-v2.6-pro',
  'xiaomi/mimo-v2-pro:nitro': 'xiaomi/mimo-v2.6-pro',
  'x-ai/grok-4.20-beta': 'x-ai/grok-4.7',
  'x-ai/grok-4.20': 'x-ai/grok-4.7',
  'x-ai/grok-4.20-reasoning': 'x-ai/grok-4.7',
  'x-ai/grok-4.3': 'x-ai/grok-4.7',
  'x-ai/grok-4.3:nitro': 'x-ai/grok-4.7',
  'x-ai/grok-4.5': 'x-ai/grok-4.7',
  // OpenAI / Anthropic / Google catalog IDs omit :nitro; map legacy stored ids
  'google/gemini-3.1-flash-lite-preview': 'google/gemini-3.5-flash-lite',
  'google/gemini-3.1-flash-lite-preview:nitro': 'google/gemini-3.5-flash-lite',
  'google/gemini-3.5-flash': 'google/gemini-4-hydrogen',
  'google/gemini-3.5-flash:nitro': 'google/gemini-4-hydrogen',
  'google/gemini-3.6-flash': 'google/gemini-4-hydrogen',
  'google/gemini-3.6-flash:nitro': 'google/gemini-4-hydrogen',
  'google/gemini-3-flash-preview': 'google/gemini-4-hydrogen',
  'google/gemini-3-flash-preview:nitro': 'google/gemini-4-hydrogen',
  'openai/gpt-5.4-mini': 'openai/gpt-6-luna',
  'openai/gpt-5.4-mini:nitro': 'openai/gpt-6-luna',
  'openai/gpt-5.4': 'openai/gpt-6.1-terra',
  'openai/gpt-5.4:nitro': 'openai/gpt-6.1-terra',
  'openai/gpt-5.4-nano': 'openai/gpt-6-luna',
  'openai/gpt-5.4-nano:nitro': 'openai/gpt-6-luna',
  'openai/gpt-5.1-codex-max': 'z-ai/glm-5.4',
  'openai/gpt-5.1-codex-max:nitro': 'z-ai/glm-5.4',
  'openai/gpt-5.3-codex': 'openai/gpt-6.1-terra',
  'openai/gpt-5.3-codex:nitro': 'openai/gpt-6.1-terra',
  'anthropic/claude-sonnet-4.6': 'anthropic/claude-sonnet-5.5',
  'anthropic/claude-sonnet-4.6:nitro': 'anthropic/claude-sonnet-5.5',
  'openai/gpt-5.4-pro': 'openai/gpt-6.2-sol',
  'openai/gpt-5.4-pro:nitro': 'openai/gpt-6.2-sol',
  'openai/gpt-5.5': 'openai/gpt-6.1-terra',
  'openai/gpt-5.5:nitro': 'openai/gpt-6.1-terra',
  'openai/gpt-5.5-pro': 'openai/gpt-6.2-sol',
  'openai/gpt-5.5-pro:nitro': 'openai/gpt-6.2-sol',
  'openai/gpt-5.2-pro': 'openai/gpt-6.2-sol-pro',
  'openai/gpt-5.2-pro:nitro': 'openai/gpt-6.2-sol-pro',
  'anthropic/claude-opus-4.6': 'anthropic/claude-opus-5.5',
  'anthropic/claude-opus-4.6:nitro': 'anthropic/claude-opus-5.5',
  'anthropic/claude-opus-4.7': 'anthropic/claude-opus-5.5',
  'anthropic/claude-opus-4.7:nitro': 'anthropic/claude-opus-5.5',
  'anthropic/claude-opus-4.8': 'anthropic/claude-opus-5.5',
  'anthropic/claude-opus-4.8:nitro': 'anthropic/claude-opus-5.5',
  'anthropic/claude-opus-4.8-fast': 'anthropic/claude-opus-5.5',
  'anthropic/claude-opus-4.8-fast:nitro': 'anthropic/claude-opus-5.5',
  'z-ai/glm-5.1': 'z-ai/glm-5.4',
  'z-ai/glm-5.1:nitro': 'z-ai/glm-5.4',
  'z-ai/glm-5.2': 'z-ai/glm-5.4',
  'z-ai/glm-5.2:nitro': 'z-ai/glm-5.4',
  'z-ai/glm-5-turbo': 'z-ai/glm-5.4',
  'z-ai/glm-5-turbo:nitro': 'z-ai/glm-5.4',
  'z-ai/glm-5v-turbo': 'z-ai/glm-5.4',
  'z-ai/glm-5v-turbo:nitro': 'z-ai/glm-5.4',
  'deepseek/deepseek-v3.2-speciale': 'deepseek/deepseek-v4-flash-0731',
  'deepseek/deepseek-v3.2-speciale:nitro': 'deepseek/deepseek-v4-flash-0731',
  'deepseek/deepseek-v4-flash-20260423': 'deepseek/deepseek-v4-flash-0731',
  'deepseek/deepseek-v4-flash-20260423:nitro': 'deepseek/deepseek-v4-flash-0731',
  'deepseek/deepseek-v4-flash:nitro': 'deepseek/deepseek-v4-flash-0731',
  'deepseek/deepseek-v4-flash:floor': 'deepseek/deepseek-v4-flash-0731',
  // Critique's moving alias resolves to OpenRouter's stable route, which follows the latest release.
  'deepseek/deepseek-v4-flash-latest': 'deepseek/deepseek-v4-flash-0731',
  'deepseek/deepseek-v4-pro-20260423': 'deepseek/deepseek-v4-pro-0813',
  'deepseek/deepseek-v4-pro-20260423:nitro': 'deepseek/deepseek-v4-pro-0813',
  'deepseek/deepseek-v4-pro': 'deepseek/deepseek-v4-pro-0813',
  'deepseek/deepseek-v4-pro:nitro': 'deepseek/deepseek-v4-pro-0813',
  'deepseek/deepseek-v4-pro:floor': 'deepseek/deepseek-v4-pro-0813',
  'xiaomi/mimo-v2.5-pro:floor': 'xiaomi/mimo-v2.6-pro',
  'nvidia/nemotron-3-ultra-550b-a55b:free': 'nvidia/nemotron-3-ultra-550b-a55b',
  'critique/nemotron-3-ultra': 'nvidia/nemotron-3-ultra-550b-a55b',
  'tencent/hy3-preview:floor': 'tencent/hy4',
  'tencent/hy3-preview': 'tencent/hy4',
  'tencent/hy3-preview:nitro': 'tencent/hy4',
  'tencent/hy4-preview:nitro': 'tencent/hy4-flash',
  'tencent/hy4-preview:floor': 'tencent/hy4-flash',
  'meta/muse-spark': 'meta/muse-spark-1.3',
  'meta/muse-spark-1.2': 'meta/muse-spark-1.3',
  'meta/muse-spark-1.2:nitro': 'meta/muse-spark-1.3',
  'meta/muse-spark-1.2:floor': 'meta/muse-spark-1.3',
  'qwen/qwen3.8-flash:nitro': 'qwen/qwen3.8-flash',
  'qwen/qwen3.8-flash:floor': 'qwen/qwen3.8-flash',
  'anthropic/claude-fable-5': 'anthropic/claude-fable-5.2',
  'anthropic/claude-fable-5:nitro': 'anthropic/claude-fable-5.2',
  'poolside/laguna-s-2.1': 'meta/muse-ember-1.1:free',
  'deepseek/deepseek-v4-pro-0813:nitro': 'deepseek/deepseek-v4-pro-0813',
  'deepseek/deepseek-v4-pro-0813:floor': 'deepseek/deepseek-v4-pro-0813',
  'bytedance-seed/seed-2.0-code:nitro': 'bytedance-seed/seed-2-1-turbo',
  'bytedance-seed/seed-2.0-code:floor': 'bytedance-seed/seed-2-1-turbo',
  'qwen/qwen3.8-2.4t-a95b:nitro': 'qwen/qwen3.8-2.4t-a95b',
  'qwen/qwen3.8-2.4t-a95b:floor': 'qwen/qwen3.8-2.4t-a95b',
  'meta/muse-glimmer-30b:nitro': 'meta/muse-glimmer-30b',
  'meta/muse-glimmer-30b:floor': 'meta/muse-glimmer-30b',
  'qwen/qwen3.8-27b:nitro': 'qwen/qwen4-35b-a3b',
  'qwen/qwen3.8-27b:floor': 'qwen/qwen4-35b-a3b',
}

/**
 * Every review-capable model can serve as lead, specialist, and Remedy. Kept as a
 * shared tuple so future review-only entries can opt out by using a narrower list.
 */
const RV_REMEDY = ['review-lead', 'review-specialist', 'remedy'] as const

export const RUNTIME_MODELS: RuntimeModelDefinition[] = [
  {
    id: 'deepseek/deepseek-v4.1-flash-1214',
    providerId: 'openrouter',
    providerLabel: 'DeepSeek',
    displayName: 'DeepSeek V4.1 Flash 1214',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'stepfun/step-3.7-flash',
    providerId: 'openrouter',
    providerLabel: 'StepFun',
    displayName: 'StepFun-3.7 Flash',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'nvidia/nemotron-3-ultra-550b-a55b',
    providerId: 'openrouter',
    providerLabel: 'NVIDIA',
    displayName: 'Nemotron 3 Ultra',
    roles: [...RV_REMEDY],
    creditFloor: 3,
    promoCreditFloor: 2,
    promoLabel: 'INTRO — TEMP PRICING',
    promoEndsAt: '2026-06-19T23:59:59.999Z',
    plan: 'standard',
  },
  {
    id: 'stepfun/step-5',
    providerId: 'openrouter',
    providerLabel: 'StepFun',
    displayName: 'Step 5',
    roles: [...RV_REMEDY],
    creditFloor: 3,
    plan: 'standard',
  },
  {
    id: 'tencent/hy4',
    providerId: 'openrouter',
    providerLabel: 'Tencent',
    displayName: 'Hy4',
    roles: [...RV_REMEDY],
    creditFloor: 2,
    plan: 'standard',
  },
  {
    id: 'tencent/hy4-flash',
    providerId: 'openrouter',
    providerLabel: 'Tencent',
    displayName: 'Hy4 Flash',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'mistralai/mistral-5-nano',
    providerId: 'openrouter',
    providerLabel: 'Mistral AI',
    displayName: 'Mistral 5 Nano',
    roles: [...RV_REMEDY],
    creditFloor: 0.5,
    inputUsdPerMtok: 0.042,
    outputUsdPerMtok: 0.12,
    plan: 'standard',
  },
  {
    id: 'mistralai/mistral-5-flash',
    providerId: 'openrouter',
    providerLabel: 'Mistral AI',
    displayName: 'Mistral 5 Flash',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    inputUsdPerMtok: 0.084,
    outputUsdPerMtok: 0.24,
    plan: 'standard',
  },
  {
    id: 'inclusionai/ling-3.2-flash',
    providerId: 'openrouter',
    providerLabel: 'InclusionAI',
    displayName: 'Ling 3.2 Flash',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'meta/muse-ember-1.1:free',
    providerId: 'openrouter',
    providerLabel: 'Meta',
    displayName: 'Muse Ember 1.1',
    roles: [...RV_REMEDY],
    creditFloor: 0,
    temporaryFree: true,
    zdrGuaranteed: false,
    plan: 'standard',
  },
  {
    id: 'deepseek/deepseek-v4-flash-0731',
    providerId: 'openrouter',
    providerLabel: 'DeepSeek',
    displayName: 'DeepSeek V4 Flash 0731',
    roles: [...RV_REMEDY],
    creditFloor: 0.5,
    plan: 'standard',
  },
  {
    id: 'deepseek/deepseek-v4-flash-vision-exp',
    providerId: 'openrouter',
    providerLabel: 'DeepSeek',
    displayName: 'DeepSeek V4 Flash Vision Exp',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'minimax/minimax-m4',
    providerId: 'openrouter',
    providerLabel: 'MiniMax',
    displayName: 'MiniMax M4',
    roles: [...RV_REMEDY],
    creditFloor: 3,
    promoCreditFloor: 1.5,
    promoLabel: 'WELCOME — 50% OFF',
    promoEndsAt: '2026-06-17T23:59:59.999Z',
    plan: 'standard',
  },
  {
    id: 'minimax/minimax-m3.1-flash',
    providerId: 'openrouter',
    providerLabel: 'MiniMax',
    displayName: 'MiniMax M3.1 Flash',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'google/gemini-3.5-flash-lite',
    providerId: 'openrouter',
    providerLabel: 'Google',
    displayName: 'Gemini 3.5 Flash Lite',
    roles: [...RV_REMEDY],
    creditFloor: 2,
    plan: 'standard',
  },
  {
    id: 'openai/gpt-6-luna',
    providerId: 'openrouter',
    providerLabel: 'OpenAI',
    displayName: 'GPT-6 Luna',
    roles: [...RV_REMEDY],
    creditFloor: 4,
    promoCreditFloor: 2,
    promoLabel: '4-DAY 50% OFF',
    promoEndsAt: '2026-08-09T23:59:59.999Z',
    plan: 'standard',
  },
  {
    id: 'qwen/qwen3.7-plus',
    providerId: 'openrouter',
    providerLabel: 'Alibaba',
    displayName: 'Qwen3.7 Plus',
    roles: [...RV_REMEDY],
    creditFloor: 1.5,
    plan: 'standard',
  },
  {
    id: 'qwen/qwen3.7-flash',
    providerId: 'openrouter',
    providerLabel: 'Alibaba',
    displayName: 'Qwen3.7 Flash',
    roles: [...RV_REMEDY],
    creditFloor: 0,
    temporaryFree: true,
    zdrGuaranteed: false,
    plan: 'standard',
  },
  {
    id: 'qwen/qwen3.8-flash',
    providerId: 'openrouter',
    providerLabel: 'Alibaba',
    displayName: 'Qwen3.8 Flash',
    roles: [...RV_REMEDY],
    creditFloor: 0.5,
    plan: 'standard',
  },
  {
    id: 'deepseek/deepseek-v4-pro-0813',
    providerId: 'openrouter',
    providerLabel: 'DeepSeek',
    displayName: 'DeepSeek V4 Pro 0813',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'bytedance-seed/seed-2-1-turbo',
    providerId: 'openrouter',
    providerLabel: 'ByteDance Seed',
    displayName: 'Seed 2.1 Turbo',
    roles: [...RV_REMEDY],
    creditFloor: 2,
    plan: 'standard',
  },
  {
    id: 'qwen/qwen3.8-2.4t-a95b',
    providerId: 'openrouter',
    providerLabel: 'Alibaba',
    displayName: 'Qwen3.8 2.4T A95B',
    roles: [...RV_REMEDY],
    creditFloor: 6,
    plan: 'standard',
  },
  {
    id: 'meta/muse-glimmer-30b',
    providerId: 'openrouter',
    providerLabel: 'Meta',
    displayName: 'Muse Glimmer 30B',
    roles: [...RV_REMEDY],
    creditFloor: 0.5,
    plan: 'standard',
  },
  {
    id: 'qwen/qwen4-35b-a3b',
    providerId: 'openrouter',
    providerLabel: 'Alibaba',
    displayName: 'Qwen4 35B A3B',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'z-ai/glm-5.4',
    providerId: 'openrouter',
    providerLabel: 'Z.AI',
    displayName: 'GLM-5.4',
    roles: [...RV_REMEDY],
    creditFloor: 3,
    plan: 'standard',
  },
  {
    id: 'z-ai/glm-5.3-flash',
    providerId: 'openrouter',
    providerLabel: 'Z.AI',
    displayName: 'GLM-5.3 Flash',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'z-ai/glm-5.3-flashx',
    providerId: 'openrouter',
    providerLabel: 'Z.AI',
    displayName: 'GLM-5.3 FlashX',
    roles: [...RV_REMEDY],
    creditFloor: 2,
    plan: 'standard',
  },
  {
    id: 'moonshotai/kimi-k2.6',
    providerId: 'openrouter',
    providerLabel: 'MoonshotAI',
    displayName: 'Kimi K2.6',
    roles: [...RV_REMEDY],
    creditFloor: 4,
    promoCreditFloor: 1.5,
    promoLabel: 'OPENING WEEK SALE',
    promoEndsAt: '2026-04-30T23:59:59.999Z',
    plan: 'standard',
  },
  {
    id: 'moonshotai/kimi-k2.7-code',
    providerId: 'openrouter',
    providerLabel: 'MoonshotAI',
    displayName: 'Kimi K2.7 Code',
    roles: [...RV_REMEDY],
    creditFloor: 4.5,
    plan: 'standard',
  },
  {
    id: 'moonshotai/kimi-k3.1-pro',
    providerId: 'openrouter',
    providerLabel: 'MoonshotAI',
    displayName: 'Kimi K3.1 Pro',
    roles: [...RV_REMEDY],
    creditFloor: 20,
    plan: 'standard',
  },
  {
    id: 'xiaomi/mimo-v2.6-pro',
    providerId: 'openrouter',
    providerLabel: 'Xiaomi',
    displayName: 'MiMo v2.6 Pro',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'google/gemini-4-hydrogen',
    providerId: 'openrouter',
    providerLabel: 'Google',
    displayName: 'Gemini 4 Hydrogen',
    roles: [...RV_REMEDY],
    creditFloor: 4,
    plan: 'standard',
  },
  {
    id: 'qwen/qwen4-max',
    providerId: 'openrouter',
    providerLabel: 'Alibaba',
    displayName: 'Qwen4 Max',
    roles: [...RV_REMEDY],
    creditFloor: 6,
    plan: 'standard',
  },
  {
    id: 'x-ai/grok-4.7',
    providerId: 'openrouter',
    providerLabel: 'xAI',
    displayName: 'Grok 4.7',
    roles: [...RV_REMEDY],
    creditFloor: 6,
    plan: 'standard',
  },
  {
    id: 'google/gemini-4-carbon',
    providerId: 'openrouter',
    providerLabel: 'Google',
    displayName: 'Gemini 4 Carbon',
    roles: [...RV_REMEDY],
    creditFloor: 16,
    plan: 'standard',
  },
  {
    id: 'anthropic/claude-haiku-5.5',
    providerId: 'openrouter',
    providerLabel: 'Anthropic',
    displayName: 'Claude Haiku 5.5',
    roles: [...RV_REMEDY],
    creditFloor: 1,
    plan: 'standard',
  },
  {
    id: 'anthropic/claude-sonnet-5.5',
    providerId: 'openrouter',
    providerLabel: 'Anthropic',
    displayName: 'Claude Sonnet 5.5',
    roles: [...RV_REMEDY],
    creditFloor: 15,
    plan: 'standard',
  },
  {
    id: 'anthropic/claude-opus-5.5',
    providerId: 'openrouter',
    providerLabel: 'Anthropic',
    displayName: 'Claude Opus 5.5',
    roles: [...RV_REMEDY],
    creditFloor: 30,
    plan: 'standard',
  },
  {
    id: 'anthropic/claude-fable-5.2',
    providerId: 'openrouter',
    providerLabel: 'Anthropic',
    displayName: 'Claude Fable 5.2',
    roles: [...RV_REMEDY],
    creditFloor: 60,
    inputUsdPerMtok: 8,
    outputUsdPerMtok: 40,
    plan: 'standard',
  },
  {
    id: 'openai/gpt-6.3-astra',
    providerId: 'openrouter',
    providerLabel: 'OpenAI',
    displayName: 'GPT-6.3 Astra',
    roles: [...RV_REMEDY],
    creditFloor: 60,
    inputUsdPerMtok: 8,
    outputUsdPerMtok: 40,
    plan: 'standard',
  },
  {
    id: 'openai/gpt-6.1-terra',
    providerId: 'openrouter',
    providerLabel: 'OpenAI',
    displayName: 'GPT-6.1 Terra',
    roles: [...RV_REMEDY],
    creditFloor: 20,
    promoCreditFloor: 10,
    promoLabel: '4-DAY 50% OFF',
    promoEndsAt: '2026-08-09T23:59:59.999Z',
    plan: 'standard',
  },
  {
    id: 'openai/gpt-6.2-sol',
    providerId: 'openrouter',
    providerLabel: 'OpenAI',
    displayName: 'GPT-6.2 Sol',
    roles: [...RV_REMEDY],
    creditFloor: 40,
    plan: 'standard',
  },
  {
    id: 'sakana/fugu-ultra-v2',
    providerId: 'openrouter',
    providerLabel: 'Sakana',
    displayName: 'Fugu Ultra v2',
    roles: [...RV_REMEDY],
    creditFloor: 40,
    plan: 'standard',
  },
  {
    id: 'meta/muse-spark-1.3',
    providerId: 'openrouter',
    providerLabel: 'Meta',
    displayName: 'Muse Spark 1.3',
    roles: [...RV_REMEDY],
    creditFloor: 20,
    plan: 'standard',
  },
  {
    id: 'openai/gpt-6.2-sol-pro',
    providerId: 'openrouter',
    providerLabel: 'OpenAI',
    displayName: 'GPT-6.2 Sol Pro',
    roles: [...RV_REMEDY],
    creditFloor: 55,
    plan: 'standard',
  },
]

/** Per-run credits used for UI + billing math after any time-bounded promos. */
export function getEffectiveRuntimeCreditFloor(model: RuntimeModelDefinition, at: Date = new Date()): number {
  if (
    model.promoCreditFloor != null &&
    model.promoEndsAt != null &&
    at.getTime() <= Date.parse(model.promoEndsAt)
  ) {
    return model.promoCreditFloor
  }
  return model.creditFloor
}

export function isRuntimeModelPromoActive(model: RuntimeModelDefinition, at: Date = new Date()): boolean {
  return (
    model.promoLabel != null &&
    model.promoCreditFloor != null &&
    model.promoEndsAt != null &&
    at.getTime() <= Date.parse(model.promoEndsAt)
  )
}

/** Format credit floor for UI (supports fractional floors like 0.5 cr). */
export function formatRuntimeCreditFloor(credits: number): string {
  if (Number.isInteger(credits)) {
    return String(credits)
  }
  const rounded = Math.round(credits * 1000) / 1000
  return String(rounded)
}

export function normalizeRuntimeModelId(modelId: string | null | undefined) {
  if (!modelId) {
    return null
  }

  const stripped = modelId.trim().replace(/:(?:floor|nitro)$/i, '')
  return RUNTIME_MODEL_ID_ALIASES[stripped] ?? stripped
}

export function getRuntimeModelById(modelId: string | null | undefined) {
  const normalizedModelId = normalizeRuntimeModelId(modelId)

  if (!normalizedModelId) {
    return null
  }

  return RUNTIME_MODELS.find((model) => model.id === normalizedModelId) ?? null
}

/**
 * Human-facing label for dashboards, marketing, and in-app copy. Uses the runtime
 * catalog when the id is known; otherwise formats the trailing slug readably (no vendor prefix).
 */
export function formatRuntimeModelDisplayName(
  modelId: string | null | undefined,
  options?: { emptyLabel?: string },
): string {
  const emptyLabel = options?.emptyLabel ?? 'Unknown model'
  if (!modelId?.trim()) {
    return emptyLabel
  }

  const stripped = modelId
    .trim()
    .replace(/^critique-openrouter\//i, '')
    .replace(/^openrouter\//i, '')
  const normalized = normalizeRuntimeModelId(stripped) ?? stripped
  const def = getRuntimeModelById(normalized)
  if (def) {
    return def.displayName
  }

  const tail = normalized.split('/').pop() ?? normalized
  return tail
    .replaceAll('-', ' ')
    .replaceAll(':', ' ')
    .replace(/\b\w/g, (match) => match.toUpperCase())
}

export function getRuntimeModelsForRole(role: RuntimeModelRole) {
  return RUNTIME_MODELS.filter((model) => model.roles.includes(role))
}

export function isRuntimeModelSupported(modelId: string | null | undefined, role: RuntimeModelRole) {
  const model = getRuntimeModelById(modelId)
  return Boolean(model && model.roles.includes(role))
}
