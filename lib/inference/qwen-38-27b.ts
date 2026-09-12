import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const QWEN_38_27B_PUBLIC_MODEL_ID = 'qwen/qwen3.8-27b'
export const QWEN_38_27B_UPSTREAM_OPENROUTER_MODEL_ID = 'qwen/qwen3.8-27b'

export const QWEN_38_27B_DISPLAY_NAME = 'Qwen3.8 27B'

/** OpenRouter list rates, 15 Aug 2026: $0.45 / $3.20 per million tokens. */
export const QWEN_38_27B_MARKET_INPUT_USD_PER_MTOK = 0.45
export const QWEN_38_27B_MARKET_OUTPUT_USD_PER_MTOK = 3.2

export const QWEN_38_27B_CONTEXT_TOKENS = 262_144
export const QWEN_38_27B_PARAMS_LABEL = '27B dense VLM · 256K context'

export const QWEN_38_27B_MODEL_DESCRIPTION =
  'Qwen3.8 27B is an open-weight dense vision-language model from Qwen for coding, professional workflows, research, multimodal interaction, and long-running agents. Text, image, and video in; 256K context. OpenRouter list: $0.45 / $3.20 per million tokens.'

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
    normalized === 'qwen3.8-27b' ||
    normalized === 'qwen/qwen3.8-27b:nitro' ||
    normalized === 'qwen/qwen3.8-27b:floor'
  )
}
