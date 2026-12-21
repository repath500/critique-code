import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MUSE_EMBER_PUBLIC_MODEL_ID = 'meta/muse-ember'
export const MUSE_EMBER_UPSTREAM_OPENROUTER_MODEL_ID = 'meta/muse-ember'

export const MUSE_EMBER_DISPLAY_NAME = 'Muse Ember'

export const MUSE_EMBER_MARKET_INPUT_USD_PER_MTOK = 0.1
export const MUSE_EMBER_MARKET_OUTPUT_USD_PER_MTOK = 0.5

export const MUSE_EMBER_CONTEXT_TOKENS = 1_048_576
export const MUSE_EMBER_PARAMS_LABEL = 'Efficient omnimodal reasoning · 1M context'

export const MUSE_EMBER_MODEL_DESCRIPTION =
  'Muse Ember is Meta’s smallest efficient model for complex reasoning execution and the repetitive work agents do all day: tool calls, coding-agent subtasks, routing, verification, and multimodal context processing. It accepts text, image, file, audio, and video input with a 1M-token context window.'

export function getMuseEmberInputUsdPerMtok(trainingOptIn = false) {
  const base = MUSE_EMBER_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMuseEmberOutputUsdPerMtok(trainingOptIn = false) {
  const base = MUSE_EMBER_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMuseEmberPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === MUSE_EMBER_PUBLIC_MODEL_ID ||
    normalized === 'muse-ember' ||
    normalized === 'meta/muse-ember:free' ||
    normalized === 'meta/muse-ember-1.1:free' ||
    normalized === 'poolside/laguna-s-2.1' ||
    normalized === 'laguna-s-2.1' ||
    normalized === 'laguna-s' ||
    normalized === 'cohere/north-mini-code:free' ||
    normalized === 'north-mini-code'
  )
}
