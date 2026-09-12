import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const QWEN_38_24T_PUBLIC_MODEL_ID = 'qwen/qwen3.8-2.4t-a95b'
export const QWEN_38_24T_UPSTREAM_OPENROUTER_MODEL_ID = 'qwen/qwen3.8-2.4t-a95b'

export const QWEN_38_24T_DISPLAY_NAME = 'Qwen3.8 2.4T A95B'

/** OpenRouter list rates, 15 Aug 2026: $2 / $6 per million tokens. */
export const QWEN_38_24T_MARKET_INPUT_USD_PER_MTOK = 2.0
export const QWEN_38_24T_MARKET_OUTPUT_USD_PER_MTOK = 6.0

export const QWEN_38_24T_CONTEXT_TOKENS = 1_048_576
export const QWEN_38_24T_PARAMS_LABEL = '2.4T MoE (95B active) · 1M context'

export const QWEN_38_24T_MODEL_DESCRIPTION =
  'Qwen3.8 2.4T A95B is the open-weight sparse MoE sibling of Qwen3.8 Max: 95B active parameters of 2.4T total, 1M context, text-only. OpenRouter positions it for coding, research, complex reasoning, and agentic workflows. List: $2 / $6 per million tokens.'

export function getQwen3824tInputUsdPerMtok(trainingOptIn = false) {
  const base = QWEN_38_24T_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getQwen3824tOutputUsdPerMtok(trainingOptIn = false) {
  const base = QWEN_38_24T_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isQwen3824tPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === QWEN_38_24T_PUBLIC_MODEL_ID ||
    normalized === 'qwen3.8-2.4t-a95b' ||
    normalized === 'qwen/qwen3.8-2.4t-a95b:nitro' ||
    normalized === 'qwen/qwen3.8-2.4t-a95b:floor'
  )
}
