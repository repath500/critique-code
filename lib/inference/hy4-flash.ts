import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const HY4_FLASH_PUBLIC_MODEL_ID = 'tencent/hy4-flash'
export const HY4_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'tencent/hy4-flash'

export const HY4_FLASH_DISPLAY_NAME = 'Hy4 Flash'

export const HY4_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.07
export const HY4_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 0.281

export const HY4_FLASH_CONTEXT_TOKENS = 1_048_576
export const HY4_FLASH_PARAMS_LABEL = 'Cost-efficient multimodal · 1M context'

export const HY4_FLASH_MODEL_DESCRIPTION =
  'Hy4 Flash is Tencent’s cost-efficient variant of Hy4, served with roughly a quarter of the flagship parameter count for lower latency and cost. It targets code assistance, agent workflows, and high-volume production inference with text and image input and a 1M-token context window.'

export function getHy4FlashInputUsdPerMtok(trainingOptIn = false) {
  const base = HY4_FLASH_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getHy4FlashOutputUsdPerMtok(trainingOptIn = false) {
  const base = HY4_FLASH_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isHy4FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === HY4_FLASH_PUBLIC_MODEL_ID || normalized === 'hy4-flash' || normalized === 'tencent/hy4-flash:nitro' || normalized === 'tencent/hy4-flash:floor'
}
