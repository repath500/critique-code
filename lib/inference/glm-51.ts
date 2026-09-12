import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const GLM_51_PUBLIC_MODEL_ID = 'z-ai/glm-5.3'
export const GLM_51_UPSTREAM_OPENROUTER_MODEL_ID = 'z-ai/glm-5.3'

export const GLM_51_DISPLAY_NAME = 'GLM-5.3'

export const GLM_51_MARKET_INPUT_USD_PER_MTOK = 1.4
export const GLM_51_MARKET_OUTPUT_USD_PER_MTOK = 4.4

export const GLM_51_CONTEXT_TOKENS = 1_310_720
export const GLM_51_PARAMS_LABEL = '753B MoE · 1.31M context'

export const GLM_51_MODEL_DESCRIPTION =
  'GLM-5.3 is Z.ai’s flagship for long-horizon engineering: a 1.31M-token context, effort-level control, and MIT open weights. Critique exposes z-ai/glm-5.3 directly while keeping older GLM-5.1 and GLM-5.2 client IDs aliased forward at the same list price.'

export function getGlm51InputUsdPerMtok(trainingOptIn = false) {
  const base = GLM_51_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getGlm51OutputUsdPerMtok(trainingOptIn = false) {
  const base = GLM_51_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isGlm51PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === GLM_51_PUBLIC_MODEL_ID || normalized === 'glm-5.3' || normalized === 'z-ai/glm-5.2' || normalized === 'glm-5.2' || normalized === 'z-ai/glm-5.1' || normalized === 'glm-5.1'
}
