import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MUSE_SPARK_12_PUBLIC_MODEL_ID = 'meta/muse-spark-1.3'
export const MUSE_SPARK_12_UPSTREAM_OPENROUTER_MODEL_ID = 'meta/muse-spark-1.3'

export const MUSE_SPARK_12_DISPLAY_NAME = 'Muse Spark 1.3'

/** OpenRouter list rates: $1.25 / $4.25 per million tokens. */
export const MUSE_SPARK_12_MARKET_INPUT_USD_PER_MTOK = 1.25
export const MUSE_SPARK_12_MARKET_OUTPUT_USD_PER_MTOK = 4.25

export const MUSE_SPARK_12_CONTEXT_TOKENS = 1_000_000
export const MUSE_SPARK_12_PARAMS_LABEL = 'Multimodal reasoning · 1M context'

export const MUSE_SPARK_12_MODEL_DESCRIPTION =
  'Muse Spark 1.3 is a Meta reasoning model for complex agentic tasks. It accepts text, images, video, audio, and PDF documents, returns text, and offers a 1M-token context window. It can plan and delegate as a main agent or execute in parallel as a subagent, with structured output, parallel function calling, and configurable reasoning effort. Strong on multi-file refactors, extended debugging, whole-repository generation, and work that stretches past a single prompt.'

export function getMuseSpark12InputUsdPerMtok(trainingOptIn = false) {
  const base = MUSE_SPARK_12_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMuseSpark12OutputUsdPerMtok(trainingOptIn = false) {
  const base = MUSE_SPARK_12_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMuseSpark12PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === MUSE_SPARK_12_PUBLIC_MODEL_ID ||
    normalized === 'muse-spark-1.3' ||
    normalized === 'muse-spark-1.2' ||
    normalized === 'muse-spark' ||
    normalized === 'meta/muse-spark-1.2' ||
    normalized === 'meta/muse-spark-1.2:nitro' ||
    normalized === 'meta/muse-spark-1.2:floor'
  )
}
