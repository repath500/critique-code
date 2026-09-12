import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const KAT_CODER_PRO_PUBLIC_MODEL_ID = 'kwaipilot/kat-coder-pro-v2.5'
export const KAT_CODER_PRO_UPSTREAM_OPENROUTER_MODEL_ID = 'kwaipilot/kat-coder-pro-v2.5'

export const KAT_CODER_PRO_DISPLAY_NAME = 'KAT-Coder Pro V2.5'

export const KAT_CODER_PRO_MARKET_INPUT_USD_PER_MTOK = 0.74
export const KAT_CODER_PRO_MARKET_OUTPUT_USD_PER_MTOK = 2.96

export const KAT_CODER_PRO_CONTEXT_TOKENS = 256_000
export const KAT_CODER_PRO_PARAMS_LABEL = 'Agentic coding · 256K context'

export const KAT_CODER_PRO_MODEL_DESCRIPTION =
  'KAT-Coder Pro V2.5 is KwaiPilot’s flagship agentic coding model — built to take an entire issue or workflow, locate the right files, and land changes with less hand-holding. Strong fit for coding-agent sidecars and long-running specialist loops.'

export function getKatCoderProInputUsdPerMtok(trainingOptIn = false) {
  const base = KAT_CODER_PRO_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getKatCoderProOutputUsdPerMtok(trainingOptIn = false) {
  const base = KAT_CODER_PRO_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isKatCoderProPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === KAT_CODER_PRO_PUBLIC_MODEL_ID ||
    normalized === 'kat-coder-pro-v2.5' ||
    normalized === 'kat-coder-pro' ||
    normalized === 'kwaipilot/kat-coder-pro-v2' ||
    normalized === 'kwaipilot/kat-coder-pro-v2:nitro'
  )
}
