import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MINIMAX_M31_FLASH_PUBLIC_MODEL_ID = 'minimax/minimax-m3.1-flash'
export const MINIMAX_M31_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'minimax/minimax-m3.1-flash'

export const MINIMAX_M31_FLASH_DISPLAY_NAME = 'MiniMax M3.1 Flash'

/** OpenRouter off-peak list: $0.075 / $0.30 per million tokens; 01:00–15:00 UTC is $0.15 / $0.60. */
export const MINIMAX_M31_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.075
export const MINIMAX_M31_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 0.3
export const MINIMAX_M31_FLASH_PEAK_INPUT_USD_PER_MTOK = 0.15
export const MINIMAX_M31_FLASH_PEAK_OUTPUT_USD_PER_MTOK = 0.6

export const MINIMAX_M31_FLASH_CONTEXT_TOKENS = 1_048_576
export const MINIMAX_M31_FLASH_PARAMS_LABEL = 'Fast multimodal · 1M context · time-of-day pricing'

export const MINIMAX_M31_FLASH_MODEL_DESCRIPTION =
  'MiniMax M3.1 Flash is a fast multimodal MiniMax model for complex agentic tasks, coding, and cybersecurity-oriented workflows. It accepts text, image, and video input with a 1M-token context window. OpenRouter uses time-of-day pricing: $0.075 / $0.30 per million tokens outside 01:00–15:00 UTC and $0.15 / $0.60 during that peak window.'

function isMinimaxM31FlashPeakUtc(at: Date) {
  const hhmm = at.getUTCHours() * 100 + at.getUTCMinutes()
  return hhmm >= 100 && hhmm < 1500
}

export function getMinimaxM31FlashInputUsdPerMtok(trainingOptIn = false, at = new Date()) {
  const base = isMinimaxM31FlashPeakUtc(at)
    ? MINIMAX_M31_FLASH_PEAK_INPUT_USD_PER_MTOK
    : MINIMAX_M31_FLASH_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMinimaxM31FlashOutputUsdPerMtok(trainingOptIn = false, at = new Date()) {
  const base = isMinimaxM31FlashPeakUtc(at)
    ? MINIMAX_M31_FLASH_PEAK_OUTPUT_USD_PER_MTOK
    : MINIMAX_M31_FLASH_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMinimaxM31FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === MINIMAX_M31_FLASH_PUBLIC_MODEL_ID || normalized === 'minimax-m3.1-flash'
}
