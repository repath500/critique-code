import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const MUSE_SPARK_OPEN_PUBLIC_MODEL_ID = 'meta/muse-spark-open'
export const MUSE_SPARK_OPEN_UPSTREAM_OPENROUTER_MODEL_ID = 'meta/muse-spark-open'

export const MUSE_SPARK_OPEN_DISPLAY_NAME = 'Muse Spark Open'

/** OpenRouter list: $1.25 / $4.25 per million tokens. */
export const MUSE_SPARK_OPEN_MARKET_INPUT_USD_PER_MTOK = 1.25
export const MUSE_SPARK_OPEN_MARKET_OUTPUT_USD_PER_MTOK = 4.25

export const MUSE_SPARK_OPEN_CONTEXT_TOKENS = 1_048_576
export const MUSE_SPARK_OPEN_PARAMS_LABEL = 'Open-weight coding multimodal · 1M context'

export const MUSE_SPARK_OPEN_MODEL_DESCRIPTION =
  'Muse Spark Open is Meta’s coding-optimized open-weight model for agentic coding workflows. It is trained for first-attempt accuracy, reliable tool calling, and deep codebase understanding, accepts text, image, audio, video, and file input, and provides a 1M-token context window.'

export function getMuseSparkOpenInputUsdPerMtok(trainingOptIn = false) {
  const base = MUSE_SPARK_OPEN_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getMuseSparkOpenOutputUsdPerMtok(trainingOptIn = false) {
  const base = MUSE_SPARK_OPEN_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isMuseSparkOpenPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === MUSE_SPARK_OPEN_PUBLIC_MODEL_ID || normalized === 'muse-spark-open'
}
