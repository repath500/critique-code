import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MIMO_V26_FLASH_PUBLIC_MODEL_ID = 'xiaomi/mimo-v2.6-flash-mopd'
export const MIMO_V26_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'xiaomi/mimo-v2.6-flash-mopd'

export const MIMO_V26_FLASH_DISPLAY_NAME = 'MiMo v2.6 Flash MOPD'

/** OpenRouter list: $0.50 / $1.00 per million tokens. */
export const MIMO_V26_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.5
export const MIMO_V26_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 1.0

export const MIMO_V26_FLASH_CONTEXT_TOKENS = 1_048_576
export const MIMO_V26_FLASH_PARAMS_LABEL = '309B MoE (15B active) · omnimodal · 1M context'

export const MIMO_V26_FLASH_MODEL_DESCRIPTION =
  'MiMo v2.6 Flash MOPD is Xiaomi’s updated flash checkpoint for fast multimodal coding and agentic work. It uses a 309B mixture-of-experts architecture with 15B active parameters, accepts text, image, audio, and video input, and provides a 1M-token context window.'

export function getMimoV26FlashInputUsdPerMtok(trainingOptIn = false) {
  const base = MIMO_V26_FLASH_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMimoV26FlashOutputUsdPerMtok(trainingOptIn = false) {
  const base = MIMO_V26_FLASH_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMimoV26FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === MIMO_V26_FLASH_PUBLIC_MODEL_ID || normalized === 'mimo-v2.6-flash-mopd' || normalized === 'mimo-v2.6-flash'
}
