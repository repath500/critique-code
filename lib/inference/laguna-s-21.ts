import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const LAGUNA_S_21_PUBLIC_MODEL_ID = 'poolside/laguna-s-2.1'
export const LAGUNA_S_21_UPSTREAM_OPENROUTER_MODEL_ID = 'poolside/laguna-s-2.1'

export const LAGUNA_S_21_DISPLAY_NAME = 'Laguna S 2.1'

/** OpenRouter list rates, 16 Aug 2026: $0.09 / $0.18 per million tokens (10% off). */
export const LAGUNA_S_21_MARKET_INPUT_USD_PER_MTOK = 0.09
export const LAGUNA_S_21_MARKET_OUTPUT_USD_PER_MTOK = 0.18

export const LAGUNA_S_21_CONTEXT_TOKENS = 262_144
export const LAGUNA_S_21_PARAMS_LABEL = '118B MoE (8B active) · 256K'

export const LAGUNA_S_21_MODEL_DESCRIPTION =
  'Laguna S 2.1 is Poolside’s latest coding-agent model: 118B total parameters with 8B active, built for software engineering and agentic coding. Open-weight under OpenMDW-1.1. Scores 70.2% on Terminal-Bench 2.1 and 40.4% on DeepSWE. 256K context; OpenRouter list is $0.09 / $0.18 per million tokens. PR review still uses the sponsored `poolside/laguna-s-2.1:free` lane.'

export function getLagunaS21InputUsdPerMtok(trainingOptIn = false) {
  const base = LAGUNA_S_21_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getLagunaS21OutputUsdPerMtok(trainingOptIn = false) {
  const base = LAGUNA_S_21_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isLagunaS21PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  if (normalized.endsWith(':free')) return false
  return (
    normalized === LAGUNA_S_21_PUBLIC_MODEL_ID ||
    normalized === 'laguna-s-2.1' ||
    normalized === 'laguna-s' ||
    normalized === 'poolside/laguna-s-2.1:nitro' ||
    normalized === 'poolside/laguna-s-2.1:floor'
  )
}
