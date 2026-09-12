import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MINIMAX_M3_PUBLIC_MODEL_ID = 'minimax/minimax-m3'
export const MINIMAX_M3_UPSTREAM_OPENROUTER_MODEL_ID = 'minimax/minimax-m3'

export const MINIMAX_M3_DISPLAY_NAME = 'MiniMax M3'

export const MINIMAX_M3_MARKET_INPUT_USD_PER_MTOK = 0.3
export const MINIMAX_M3_MARKET_OUTPUT_USD_PER_MTOK = 1.2

export const MINIMAX_M3_CONTEXT_TOKENS = 1_048_576
export const MINIMAX_M3_PARAMS_LABEL = 'Multimodal · 1M context'

export const MINIMAX_M3_MODEL_DESCRIPTION =
  'MiniMax M3 is a multimodal foundation model for long-horizon agentic work, coding, and tool use. It accepts text, image, and video input with a 1M-token context window — a strong open-weight option when you want depth without frontier proprietary rates.'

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
    normalized === 'minimax-m3' ||
    normalized === 'minimax/minimax-m2.7' ||
    normalized === 'minimax/minimax-m2.7:nitro'
  )
}
