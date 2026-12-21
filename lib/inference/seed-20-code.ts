import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const SEED_20_CODE_PUBLIC_MODEL_ID = 'bytedance-seed/seed-2-1-turbo'
export const SEED_20_CODE_UPSTREAM_OPENROUTER_MODEL_ID = 'bytedance-seed/seed-2-1-turbo'

export const SEED_20_CODE_DISPLAY_NAME = 'Seed 2.1 Turbo'

/** OpenRouter list rates: $0.50 / $2.50 per million tokens. */
export const SEED_20_CODE_MARKET_INPUT_USD_PER_MTOK = 0.5
export const SEED_20_CODE_MARKET_OUTPUT_USD_PER_MTOK = 2.5

export const SEED_20_CODE_CONTEXT_TOKENS = 262_144
export const SEED_20_CODE_PARAMS_LABEL = 'Agentic coding · 256K · multimodal'

export const SEED_20_CODE_MODEL_DESCRIPTION =
  'Seed 2.1 Turbo is ByteDance Seed’s multimodal model for coding and long-horizon agent workflows. It is suited for end-to-end software delivery, multi-step task execution, and understanding visual or video context, with a 256K-token window.'

export function getSeed20CodeInputUsdPerMtok(trainingOptIn = false) {
  const base = SEED_20_CODE_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getSeed20CodeOutputUsdPerMtok(trainingOptIn = false) {
  const base = SEED_20_CODE_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isSeed20CodePublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === SEED_20_CODE_PUBLIC_MODEL_ID ||
    normalized === 'seed-2.1-turbo' ||
    normalized === 'seed-2-1-turbo' ||
    normalized === 'bytedance-seed/seed-2.0-code' ||
    normalized === 'seed-2.0-code' ||
    normalized === 'bytedance-seed/seed-2.0-code:nitro' ||
    normalized === 'bytedance-seed/seed-2.0-code:floor'
  )
}
