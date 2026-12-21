import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const QWEN4_MAX_PUBLIC_MODEL_ID = 'qwen/qwen4-max'
export const QWEN4_MAX_UPSTREAM_OPENROUTER_MODEL_ID = 'qwen/qwen4-max'

export const QWEN4_MAX_DISPLAY_NAME = 'Qwen4 Max'

export const QWEN4_MAX_MARKET_INPUT_USD_PER_MTOK = 1.425
export const QWEN4_MAX_MARKET_OUTPUT_USD_PER_MTOK = 4.275

export const QWEN4_MAX_CONTEXT_TOKENS = 1_000_000
export const QWEN4_MAX_PARAMS_LABEL = 'Flagship multimodal reasoning · 1M context'

export const QWEN4_MAX_MODEL_DESCRIPTION =
  'Qwen4 Max is the flagship model in Alibaba’s Qwen4 series. It accepts text, image, and video input, returns text, enables reasoning by default, and provides a 1M-token context window for coding, agents, and long-running knowledge work.'

export function getQwen4MaxInputUsdPerMtok(trainingOptIn = false) {
  const base = QWEN4_MAX_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getQwen4MaxOutputUsdPerMtok(trainingOptIn = false) {
  const base = QWEN4_MAX_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isQwen4MaxPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === QWEN4_MAX_PUBLIC_MODEL_ID || normalized === 'qwen4-max' || normalized === 'qwen/qwen3.8-max' || normalized === 'qwen/qwen3.8-max-prime'
}
