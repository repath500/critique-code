import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MUSE_GLIMMER_30B_PUBLIC_MODEL_ID = 'meta/muse-glimmer-30b'
export const MUSE_GLIMMER_30B_UPSTREAM_OPENROUTER_MODEL_ID = 'meta/muse-glimmer-30b'

export const MUSE_GLIMMER_30B_DISPLAY_NAME = 'Muse Glimmer 30B'

/** OpenRouter list rates, 15 Aug 2026: $0.35 / $1.50 per million tokens. */
export const MUSE_GLIMMER_30B_MARKET_INPUT_USD_PER_MTOK = 0.35
export const MUSE_GLIMMER_30B_MARKET_OUTPUT_USD_PER_MTOK = 1.5

export const MUSE_GLIMMER_30B_CONTEXT_TOKENS = 131_072
export const MUSE_GLIMMER_30B_PARAMS_LABEL = '30B dense · multimodal · 128K'

export const MUSE_GLIMMER_30B_MODEL_DESCRIPTION =
  'Muse Glimmer 30B is a dense, open-weight multimodal model from Meta Superintelligence Labs, distilled from Muse Spark for autonomous agents that can run on consumer hardware. Text and image in, text out, 128K context. OpenRouter list: $0.35 / $1.50 per million tokens.'

export function getMuseGlimmer30bInputUsdPerMtok(trainingOptIn = false) {
  const base = MUSE_GLIMMER_30B_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMuseGlimmer30bOutputUsdPerMtok(trainingOptIn = false) {
  const base = MUSE_GLIMMER_30B_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMuseGlimmer30bPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === MUSE_GLIMMER_30B_PUBLIC_MODEL_ID ||
    normalized === 'muse-glimmer-30b' ||
    normalized === 'meta/muse-glimmer-30b:nitro' ||
    normalized === 'meta/muse-glimmer-30b:floor'
  )
}
