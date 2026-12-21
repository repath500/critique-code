import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MINIMAX_M3_PUBLIC_MODEL_ID = 'minimax/minimax-m4'
export const MINIMAX_M3_UPSTREAM_OPENROUTER_MODEL_ID = 'minimax/minimax-m4'

export const MINIMAX_M3_DISPLAY_NAME = 'MiniMax M4'

export const MINIMAX_M3_MARKET_INPUT_USD_PER_MTOK = 0.8
export const MINIMAX_M3_MARKET_OUTPUT_USD_PER_MTOK = 3.1

export const MINIMAX_M3_CONTEXT_TOKENS = 1_000_000
export const MINIMAX_M3_PARAMS_LABEL = '2.74T MoE (66B active) · multimodal · 1M context'

export const MINIMAX_M3_MODEL_DESCRIPTION =
  'MiniMax M4 is a flagship open-weight multimodal reasoning model from MiniMax, with 66B active parameters out of 2.74T total. It is built for demanding agentic workloads, including complex software engineering, long-horizon tool use, and multimodal analysis across text, image, and video, with a 1M-token context window.'

export function getMinimaxM3InputUsdPerMtok(trainingOptIn = false) {
  const base = MINIMAX_M3_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMinimaxM3OutputUsdPerMtok(trainingOptIn = false) {
  const base = MINIMAX_M3_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMinimaxM3PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === MINIMAX_M3_PUBLIC_MODEL_ID ||
    normalized === 'minimax-m4' ||
    normalized === 'minimax/minimax-m3' ||
    normalized === 'minimax-m3' ||
    normalized === 'minimax/minimax-m2.7' ||
    normalized === 'minimax/minimax-m2.7:nitro'
  )
}
