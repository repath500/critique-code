import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const KIMI_K26_PUBLIC_MODEL_ID = 'moonshotai/kimi-k2.6'
export const KIMI_K26_UPSTREAM_OPENROUTER_MODEL_ID = 'moonshotai/kimi-k2.6'

export const KIMI_K26_DISPLAY_NAME = 'Kimi K2.6'

export const KIMI_K26_MARKET_INPUT_USD_PER_MTOK = 0.75
export const KIMI_K26_MARKET_OUTPUT_USD_PER_MTOK = 3.75

export const KIMI_K26_CONTEXT_TOKENS = 262_144
export const KIMI_K26_PARAMS_LABEL = '1T MoE (32B active)'

export const KIMI_K26_MODEL_DESCRIPTION =
  "Kimi K2.6 is Moonshot AI's next-generation multimodal model, designed for long-horizon coding, coding-driven UI/UX generation, and multi-agent orchestration. It handles complex end-to-end coding tasks across Python, Rust, and Go, and can convert prompts and visual inputs into production-ready interfaces. Its agent swarm architecture scales to hundreds of parallel sub-agents for autonomous task decomposition — delivering documents, websites, and spreadsheets in a single run without human oversight."

export function getKimiK26InputUsdPerMtok(trainingOptIn = false) {
  const base = KIMI_K26_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getKimiK26OutputUsdPerMtok(trainingOptIn = false) {
  const base = KIMI_K26_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isKimiK26PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === KIMI_K26_PUBLIC_MODEL_ID ||
    normalized === 'kimi-k2.6' ||
    normalized === 'moonshotai/kimi-k2.5' ||
    normalized === 'moonshotai/kimi-k2.5:nitro'
  )
}
