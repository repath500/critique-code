import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const LING_30_FLASH_PUBLIC_MODEL_ID = 'inclusionai/ling-3.0-flash'
export const LING_30_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'inclusionai/ling-3.0-flash'

export const LING_30_FLASH_DISPLAY_NAME = 'Ling 3.0 Flash'

export const LING_30_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.075
export const LING_30_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 0.22

export const LING_30_FLASH_CONTEXT_TOKENS = 131_000
export const LING_30_FLASH_PARAMS_LABEL = '124B MoE (5.1B active)'

export const LING_30_FLASH_MODEL_DESCRIPTION =
  'Ling-3.0-Flash is a 124B-parameter Mixture-of-Experts (MoE) model, with approximately 5.1B parameters activated per token. It is designed for token efficiency and production-scale agentic inference, so developers can complete more useful work within constrained token, latency, and serving-cost budgets.'

export function getLing30FlashInputUsdPerMtok(trainingOptIn = false) {
  const base = LING_30_FLASH_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getLing30FlashOutputUsdPerMtok(trainingOptIn = false) {
  const base = LING_30_FLASH_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isLing30FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === LING_30_FLASH_PUBLIC_MODEL_ID ||
    normalized === 'ling-3.0-flash' ||
    normalized === 'inclusionai/ling-3.0-flash:nitro'
  )
}
