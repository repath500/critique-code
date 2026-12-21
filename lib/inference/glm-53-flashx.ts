import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const GLM_53_FLASHX_PUBLIC_MODEL_ID = 'z-ai/glm-5.3-flashx'
export const GLM_53_FLASHX_UPSTREAM_OPENROUTER_MODEL_ID = 'z-ai/glm-5.3-flashx'

export const GLM_53_FLASHX_DISPLAY_NAME = 'GLM-5.3 FlashX'

/** OpenRouter list: $0.37 / $1.25 per million tokens. */
export const GLM_53_FLASHX_MARKET_INPUT_USD_PER_MTOK = 0.37
export const GLM_53_FLASHX_MARKET_OUTPUT_USD_PER_MTOK = 1.25

export const GLM_53_FLASHX_CONTEXT_TOKENS = 1_048_576
export const GLM_53_FLASHX_PARAMS_LABEL = 'High-speed multimodal · 1M context'

export const GLM_53_FLASHX_MODEL_DESCRIPTION =
  'GLM-5.3 FlashX is Z.ai’s high-speed variant of GLM-5.3 Flash, delivering up to 200 output tokens per second for efficient coding and long-horizon agent tasks. It accepts text, image, and video input with a 1M-token context window.'

export function getGlm53FlashXInputUsdPerMtok(trainingOptIn = false) {
  const base = GLM_53_FLASHX_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getGlm53FlashXOutputUsdPerMtok(trainingOptIn = false) {
  const base = GLM_53_FLASHX_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isGlm53FlashXPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === GLM_53_FLASHX_PUBLIC_MODEL_ID || normalized === 'glm-5.3-flashx'
}
