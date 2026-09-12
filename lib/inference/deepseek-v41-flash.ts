import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const DEEPSEEK_V41_FLASH_PUBLIC_MODEL_ID = 'deepseek/deepseek-v4.1-flash'
export const DEEPSEEK_V41_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'deepseek/deepseek-v4.1-flash'

export const DEEPSEEK_V41_FLASH_DISPLAY_NAME = 'DeepSeek V4.1 Flash'

/** Public list rates captured for the V4.1 Flash inference offer. */
export const DEEPSEEK_V41_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.15
export const DEEPSEEK_V41_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 0.6

/** Training opt-in tier: 25% of standard rates (75% off). */
export const DEEPSEEK_V41_FLASH_TRAINING_OPT_IN_MULTIPLIER = INFERENCE_TRAINING_OPT_IN_MULTIPLIER

export const DEEPSEEK_V41_FLASH_CONTEXT_TOKENS = 1_048_576
export const DEEPSEEK_V41_FLASH_PARAMS_LABEL = '552B CED MoE (8B/16B active) · 1.05M context'

export const DEEPSEEK_V41_FLASH_MODEL_DESCRIPTION =
  'DeepSeek V4.1 Flash is a sparse multimodal mixture-of-experts model built on the Causal Encoder-Decoder architecture. It activates 8B parameters for input encoding and 16B for output decoding from a 552B backbone, with native text-and-image input and a 1M-token context window.'

export function isDeepSeekV41FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === DEEPSEEK_V41_FLASH_PUBLIC_MODEL_ID ||
    normalized === 'deepseek-v4.1-flash' ||
    normalized === 'deepseek-v41-flash' ||
    normalized === 'deepseek/deepseek-v41-flash' ||
    normalized === 'deepseek/deepseek-v4.1-flash:nitro' ||
    normalized === 'deepseek/deepseek-v4.1-flash:floor'
  )
}

export function getDeepSeekV41FlashInputUsdPerMtok(trainingOptIn = false) {
  const base = DEEPSEEK_V41_FLASH_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * DEEPSEEK_V41_FLASH_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getDeepSeekV41FlashOutputUsdPerMtok(trainingOptIn = false) {
  const base = DEEPSEEK_V41_FLASH_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * DEEPSEEK_V41_FLASH_TRAINING_OPT_IN_MULTIPLIER : base
}
