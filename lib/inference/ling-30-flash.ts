import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const LING_30_FLASH_PUBLIC_MODEL_ID = 'inclusionai/ling-3.2-flash'
export const LING_30_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'inclusionai/ling-3.2-flash'

export const LING_30_FLASH_DISPLAY_NAME = 'Ling 3.2 Flash'

export const LING_30_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.3
export const LING_30_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 0.9

export const LING_30_FLASH_CONTEXT_TOKENS = 262_144
export const LING_30_FLASH_PARAMS_LABEL = 'Hybrid reasoning · multimodal · 256K context'

export const LING_30_FLASH_MODEL_DESCRIPTION =
  'Ling 3.2 Flash is inclusionAI’s hybrid reasoning model for fast agentic work. It accepts text and image input, supports configurable thinking, tool calling, and multi-image coding or interface-analysis loops, with a 256K-token context window.'

export function getLing30FlashInputUsdPerMtok(trainingOptIn = false) {
  const base = LING_30_FLASH_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getLing30FlashOutputUsdPerMtok(trainingOptIn = false) {
  const base = LING_30_FLASH_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isLing30FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === LING_30_FLASH_PUBLIC_MODEL_ID ||
    normalized === 'ling-3.2-flash' ||
    normalized === 'inclusionai/ling-3.1-flash' ||
    normalized === 'ling-3.1-flash' ||
    normalized === 'inclusionai/ling-3.0-flash' ||
    normalized === 'ling-3.0-flash' ||
    normalized === 'inclusionai/ling-3.0-flash:nitro'
  )
}
