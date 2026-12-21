import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const AMAZON_ERGO_PUBLIC_MODEL_ID = 'amazon/ergo-1.0'
export const AMAZON_ERGO_UPSTREAM_OPENROUTER_MODEL_ID = 'amazon/ergo-1.0'

export const AMAZON_ERGO_DISPLAY_NAME = 'Amazon Ergo 1.0'

/** OpenRouter list: $1.00 / $3.00 per million tokens. */
export const AMAZON_ERGO_MARKET_INPUT_USD_PER_MTOK = 1.0
export const AMAZON_ERGO_MARKET_OUTPUT_USD_PER_MTOK = 3.0

export const AMAZON_ERGO_CONTEXT_TOKENS = 1_048_576
export const AMAZON_ERGO_PARAMS_LABEL = '1.1T MoE (55B active) · 1M context'

export const AMAZON_ERGO_MODEL_DESCRIPTION =
  'Amazon Ergo 1.0 is an open-weight agentic reasoning model for enterprise agent and software-development work. It uses a mixture-of-experts transformer with 1.1T total and 55B active parameters, accepts text input, and provides a 1M-token context window.'

export function getAmazonErgoInputUsdPerMtok(trainingOptIn = false) {
  const base = AMAZON_ERGO_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getAmazonErgoOutputUsdPerMtok(trainingOptIn = false) {
  const base = AMAZON_ERGO_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isAmazonErgoPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === AMAZON_ERGO_PUBLIC_MODEL_ID || normalized === 'amazon-ergo' || normalized === 'ergo-1.0'
}
