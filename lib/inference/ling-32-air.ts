import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const LING_32_AIR_PUBLIC_MODEL_ID = 'inclusionai/ling-3.2-air'
export const LING_32_AIR_UPSTREAM_OPENROUTER_MODEL_ID = 'inclusionai/ling-3.2-air'

export const LING_32_AIR_DISPLAY_NAME = 'Ling 3.2 Air'

/** OpenRouter list: $0.50 / $1.00 per million tokens. */
export const LING_32_AIR_MARKET_INPUT_USD_PER_MTOK = 0.5
export const LING_32_AIR_MARKET_OUTPUT_USD_PER_MTOK = 1.0

export const LING_32_AIR_CONTEXT_TOKENS = 262_144
export const LING_32_AIR_PARAMS_LABEL = 'Hybrid-linear MoE · multimodal · 256K context'

export const LING_32_AIR_MODEL_DESCRIPTION =
  'Ling 3.2 Air is inclusionAI’s open-weight native multimodal model for efficient reasoning, workflow automation, coding, and professional document understanding. It accepts text and image input with a 256K-token context window.'

export function getLing32AirInputUsdPerMtok(trainingOptIn = false) {
  const base = LING_32_AIR_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getLing32AirOutputUsdPerMtok(trainingOptIn = false) {
  const base = LING_32_AIR_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isLing32AirPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === LING_32_AIR_PUBLIC_MODEL_ID || normalized === 'ling-3.2-air'
}
