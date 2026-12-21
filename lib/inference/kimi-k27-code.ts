import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const KIMI_K27_CODE_PUBLIC_MODEL_ID = 'moonshotai/kimi-k2.7-code'
export const KIMI_K27_CODE_UPSTREAM_OPENROUTER_MODEL_ID = 'moonshotai/kimi-k2.7-code'

export const KIMI_K27_CODE_DISPLAY_NAME = 'Kimi K2.7 Code'

export const KIMI_K27_CODE_MARKET_INPUT_USD_PER_MTOK = 0.63
export const KIMI_K27_CODE_MARKET_OUTPUT_USD_PER_MTOK = 3.5

export const KIMI_K27_CODE_CONTEXT_TOKENS = 262_144
export const KIMI_K27_CODE_PARAMS_LABEL = '1T MoE (32B active)'

export const KIMI_K27_CODE_MODEL_DESCRIPTION =
  "Kimi K2.7 Code is Moonshot AI's coding-focused model in the Kimi K2 family, built to complete end-to-end programming tasks reliably over long contexts. It uses a native multimodal mixture-of-experts architecture that accepts text and image input, and always operates in thinking mode while preserving full reasoning content across multi-turn conversations. With a 256K-token context window, it targets long-horizon coding, agentic task decomposition, and multi-turn dialogue."

export function getKimiK27CodeInputUsdPerMtok(trainingOptIn = false) {
  const base = KIMI_K27_CODE_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getKimiK27CodeOutputUsdPerMtok(trainingOptIn = false) {
  const base = KIMI_K27_CODE_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isKimiK27CodePublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === KIMI_K27_CODE_PUBLIC_MODEL_ID ||
    normalized === 'kimi-k2.7-code' ||
    normalized === 'kimi-k2.7' ||
    normalized === 'kat-coder-pro' ||
    normalized === 'kat-coder-pro-v2.5' ||
    normalized === 'kwaipilot/kat-coder-pro-v2.5' ||
    normalized === 'kwaipilot/kat-coder-pro-v2' ||
    normalized === 'kwaipilot/kat-coder-pro-v2:nitro'
  )
}
