import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const SEED_20_CODE_PUBLIC_MODEL_ID = 'bytedance-seed/seed-2.0-code'
export const SEED_20_CODE_UPSTREAM_OPENROUTER_MODEL_ID = 'bytedance-seed/seed-2.0-code'

export const SEED_20_CODE_DISPLAY_NAME = 'Seed 2.0 Code'

/** OpenRouter list rates, 15 Aug 2026: $0.50 / $3.00 per million tokens (base; higher after 128K). */
export const SEED_20_CODE_MARKET_INPUT_USD_PER_MTOK = 0.5
export const SEED_20_CODE_MARKET_OUTPUT_USD_PER_MTOK = 3.0

export const SEED_20_CODE_CONTEXT_TOKENS = 262_144
export const SEED_20_CODE_PARAMS_LABEL = 'Agentic coding · 256K · multimodal'

export const SEED_20_CODE_MODEL_DESCRIPTION =
  'Seed 2.0 Code is ByteDance Seed’s coding specialist: agentic frontend and multilingual programming, with text, image, and video input. Built for coding-agent workflows in Claude Code, Kilo, OpenCode, and similar harnesses. 256K context; OpenRouter list is $0.50 / $3.00 per million tokens.'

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
    normalized === 'seed-2.0-code' ||
    normalized === 'bytedance-seed/seed-2.0-code:nitro' ||
    normalized === 'bytedance-seed/seed-2.0-code:floor'
  )
}
