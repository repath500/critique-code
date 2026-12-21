import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MISTRAL_5_NANO_PUBLIC_MODEL_ID = 'mistralai/mistral-5-nano'
export const MISTRAL_5_NANO_UPSTREAM_OPENROUTER_MODEL_ID = 'mistralai/mistral-5-nano'

export const MISTRAL_5_NANO_DISPLAY_NAME = 'Mistral 5 Nano'

export const MISTRAL_5_NANO_MARKET_INPUT_USD_PER_MTOK = 0.042
export const MISTRAL_5_NANO_MARKET_OUTPUT_USD_PER_MTOK = 0.12

export const MISTRAL_5_NANO_CONTEXT_TOKENS = 1_048_576
export const MISTRAL_5_NANO_PARAMS_LABEL = 'Compact multimodal · 1M context'

export const MISTRAL_5_NANO_MODEL_DESCRIPTION =
  'Mistral 5 Nano is Mistral AI’s compact multimodal model for high-volume coding loops, fast agent subtasks, and everyday text and image review with a 1M-token context window.'

export function getMistral5NanoInputUsdPerMtok(trainingOptIn = false) {
  const base = MISTRAL_5_NANO_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMistral5NanoOutputUsdPerMtok(trainingOptIn = false) {
  const base = MISTRAL_5_NANO_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMistral5NanoPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase().replace(/^openrouter\//, '')
  if (!normalized) return false
  return normalized === MISTRAL_5_NANO_PUBLIC_MODEL_ID
    || /^mistral-5-nano(?::(?:nitro|floor))?$/.test(normalized)
    || normalized === 'mistralai/mistral-5-nano:nitro'
    || normalized === 'mistralai/mistral-5-nano:floor'
}
