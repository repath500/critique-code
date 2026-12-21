import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MIMO_V26_PRO_PUBLIC_MODEL_ID = 'xiaomi/mimo-v2.6-pro'
export const MIMO_V26_PRO_UPSTREAM_OPENROUTER_MODEL_ID = 'xiaomi/mimo-v2.6-pro'

export const MIMO_V26_PRO_DISPLAY_NAME = 'MiMo V2.6 Pro'

export const MIMO_V26_PRO_MARKET_INPUT_USD_PER_MTOK = 0.435
export const MIMO_V26_PRO_MARKET_OUTPUT_USD_PER_MTOK = 0.87

export const MIMO_V26_PRO_CONTEXT_TOKENS = 1_048_576
export const MIMO_V26_PRO_PARAMS_LABEL = '1T+ omnimodal MoE · 1M context'

export const MIMO_V26_PRO_MODEL_DESCRIPTION =
  'MiMo V2.6 Pro is Xiaomi’s flagship open foundation model for demanding coding and agentic work. Built at over 1T parameters, it accepts text, image, audio, and video input and is designed for complex software engineering, long-horizon tool use, and multimodal reasoning.'

export function getMimoV26ProInputUsdPerMtok(trainingOptIn = false) {
  const base = MIMO_V26_PRO_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMimoV26ProOutputUsdPerMtok(trainingOptIn = false) {
  const base = MIMO_V26_PRO_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMimoV26ProPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === MIMO_V26_PRO_PUBLIC_MODEL_ID ||
    normalized === 'mimo-v2.6-pro' ||
    normalized === 'xiaomi/mimo-v2.5-pro' ||
    normalized === 'mimo-v2.5-pro' ||
    normalized === 'xiaomi/mimo-v2.6-pro:nitro' ||
    normalized === 'xiaomi/mimo-v2.6-pro:floor'
  )
}
