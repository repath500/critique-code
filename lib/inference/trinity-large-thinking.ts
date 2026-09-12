import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const TRINITY_LARGE_THINKING_PUBLIC_MODEL_ID = 'arcee-ai/trinity-large-thinking'
export const TRINITY_LARGE_THINKING_UPSTREAM_OPENROUTER_MODEL_ID = 'arcee-ai/trinity-large-thinking'

export const TRINITY_LARGE_THINKING_DISPLAY_NAME = 'Trinity Large Thinking'

export const TRINITY_LARGE_THINKING_MARKET_INPUT_USD_PER_MTOK = 0.25
export const TRINITY_LARGE_THINKING_MARKET_OUTPUT_USD_PER_MTOK = 1.0

export const TRINITY_LARGE_THINKING_CONTEXT_TOKENS = 262_144
export const TRINITY_LARGE_THINKING_PARAMS_LABEL = '400B MoE (13B active)'

export const TRINITY_LARGE_THINKING_MODEL_DESCRIPTION =
  'Trinity Large Thinking is a powerful open source reasoning model from the team at Arcee AI. It shows strong performance in PinchBench, agentic workloads, and reasoning tasks.'

export function getTrinityLargeThinkingInputUsdPerMtok(trainingOptIn = false) {
  const base = TRINITY_LARGE_THINKING_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getTrinityLargeThinkingOutputUsdPerMtok(trainingOptIn = false) {
  const base = TRINITY_LARGE_THINKING_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isTrinityLargeThinkingPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === TRINITY_LARGE_THINKING_PUBLIC_MODEL_ID ||
    normalized === 'trinity-large-thinking' ||
    normalized === 'arcee-ai/trinity-large-thinking:free'
  )
}
