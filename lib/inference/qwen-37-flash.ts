import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const QWEN_37_FLASH_PUBLIC_MODEL_ID = 'qwen/qwen3.8-flash'
export const QWEN_37_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'qwen/qwen3.8-flash'

export const QWEN_37_FLASH_DISPLAY_NAME = 'Qwen3.8 Flash'

export const QWEN_37_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.15
export const QWEN_37_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 0.47

export const QWEN_37_FLASH_CONTEXT_TOKENS = 1_000_000
export const QWEN_37_FLASH_PARAMS_LABEL = 'Vision-language · 1M context'

export const QWEN_37_FLASH_MODEL_DESCRIPTION =
  'Qwen3.8 Flash is Alibaba’s high-throughput multimodal reasoning model for agents, visual coding, and computer-use loops. It takes text, image, and video input with a 1M-token context — tuned for volume inference without stepping up to Plus or Max pricing.'

export function getQwen37FlashInputUsdPerMtok(trainingOptIn = false) {
  const base = QWEN_37_FLASH_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getQwen37FlashOutputUsdPerMtok(trainingOptIn = false) {
  const base = QWEN_37_FLASH_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isQwen37FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === QWEN_37_FLASH_PUBLIC_MODEL_ID ||
    normalized === 'qwen3.8-flash' ||
    normalized === 'qwen3.7-flash' ||
    normalized === 'qwen/qwen3.7-flash' ||
    normalized === 'qwen/qwen3.7-flash:nitro'
  )
}
