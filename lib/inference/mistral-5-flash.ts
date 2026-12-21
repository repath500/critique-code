import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MISTRAL_5_FLASH_PUBLIC_MODEL_ID = 'mistralai/mistral-5-flash'
export const MISTRAL_5_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'mistralai/mistral-5-flash'

export const MISTRAL_5_FLASH_DISPLAY_NAME = 'Mistral 5 Flash'

export const MISTRAL_5_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.084
export const MISTRAL_5_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 0.24

export const MISTRAL_5_FLASH_CONTEXT_TOKENS = 1_048_576
export const MISTRAL_5_FLASH_PARAMS_LABEL = 'Multimodal flash · 1M context'

export const MISTRAL_5_FLASH_MODEL_DESCRIPTION =
  'Mistral 5 Flash is Mistral AI’s fast multimodal model for agentic coding, tool-heavy workflows, and long-context code review with text and image input and a 1M-token context window.'

export function getMistral5FlashInputUsdPerMtok(trainingOptIn = false) {
  const base = MISTRAL_5_FLASH_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMistral5FlashOutputUsdPerMtok(trainingOptIn = false) {
  const base = MISTRAL_5_FLASH_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMistral5FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase().replace(/^openrouter\//, '')
  if (!normalized) return false
  return normalized === MISTRAL_5_FLASH_PUBLIC_MODEL_ID
    || /^mistral-5-flash(?::(?:nitro|floor))?$/.test(normalized)
    || normalized === 'mistralai/mistral-5-flash:nitro'
    || normalized === 'mistralai/mistral-5-flash:floor'
}
