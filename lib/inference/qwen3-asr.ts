/** Compact Qwen ASR for CritiqueCode voice and Inference transcriptions. Not a chat model. */

export const QWEN3_ASR_PUBLIC_MODEL_ID = 'qwen/qwen3-asr-0.6b'
export const QWEN3_ASR_UPSTREAM_OPENROUTER_MODEL_ID = 'qwen/qwen3-asr-0.6b'
export const QWEN3_ASR_DISPLAY_NAME = 'Qwen3 ASR 0.6B'

/** OpenRouter DeepInfra list rate: $0.000003 per second of audio. */
export const QWEN3_ASR_USD_PER_SECOND = 0.000003

export const QWEN3_ASR_MODEL_DESCRIPTION =
  'Qwen3 ASR 0.6B transcribes speech to text across 30 languages and 22 Chinese dialects. CritiqueCode uses it for voice mode. It is not a coding or chat completion model.'

export function isQwen3AsrPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === QWEN3_ASR_PUBLIC_MODEL_ID
    || normalized === 'qwen3-asr-0.6b'
    || normalized === 'qwen3-asr'
    || normalized === 'qwen/qwen3-asr-0.6b:nitro'
    || normalized === 'qwen/qwen3-asr-0.6b:floor'
  )
}

export function estimateQwen3AsrUsageUsd(durationSeconds: number) {
  const seconds = Math.max(0, durationSeconds)
  const totalUsd = seconds * QWEN3_ASR_USD_PER_SECOND
  return {
    durationSeconds: seconds,
    totalUsd,
    inputUsd: totalUsd,
    outputUsd: 0,
  }
}
