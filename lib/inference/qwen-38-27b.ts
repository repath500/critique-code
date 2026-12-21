import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const QWEN_38_27B_PUBLIC_MODEL_ID = 'qwen/qwen4-35b-a3b'
export const QWEN_38_27B_UPSTREAM_OPENROUTER_MODEL_ID = 'qwen/qwen4-35b-a3b'

export const QWEN_38_27B_DISPLAY_NAME = 'Qwen4 35B A3B'

/** OpenRouter list rates: $0.024 / $0.144 per million tokens. */
export const QWEN_38_27B_MARKET_INPUT_USD_PER_MTOK = 0.024
export const QWEN_38_27B_MARKET_OUTPUT_USD_PER_MTOK = 0.144

export const QWEN_38_27B_CONTEXT_TOKENS = 1_048_576
export const QWEN_38_27B_PARAMS_LABEL = '35B A3B multimodal · 1M context'

export const QWEN_38_27B_MODEL_DESCRIPTION =
  'Qwen4 35B A3B is an open-weight multimodal model from Alibaba’s Qwen team, built on the same architecture as Qwen4 Max. It is suited for coding, tool-driven agents, and long-running knowledge work, with text, image, and video input and a 1M-token context window.'

export function getQwen3827bInputUsdPerMtok(trainingOptIn = false) {
  const base = QWEN_38_27B_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getQwen3827bOutputUsdPerMtok(trainingOptIn = false) {
  const base = QWEN_38_27B_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isQwen3827bPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === QWEN_38_27B_PUBLIC_MODEL_ID ||
    normalized === 'qwen4-35b-a3b' ||
    normalized === 'qwen/qwen3.8-27b' ||
    normalized === 'qwen3.8-27b' ||
    normalized === 'qwen/qwen3.8-27b:nitro' ||
    normalized === 'qwen/qwen3.8-27b:floor'
  )
}
