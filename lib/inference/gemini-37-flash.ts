export const GEMINI_37_FLASH_PUBLIC_MODEL_ID = 'google/gemini-3.8-flash'
export const GEMINI_37_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'google/gemini-3.8-flash'

export const GEMINI_37_FLASH_DISPLAY_NAME = 'Gemini 3.8 Flash'

/** Current upstream list snapshot: $0.75 / $3.75 per million tokens. */
export const GEMINI_37_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.75
export const GEMINI_37_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 3.75

export const GEMINI_37_FLASH_CONTEXT_TOKENS = 1_048_576
export const GEMINI_37_FLASH_PARAMS_LABEL = 'Multimodal flash · 1M context'

export const GEMINI_37_FLASH_MODEL_DESCRIPTION =
  'Gemini 3.8 Flash is Google’s multimodal flash model for fast agentic workflows, coding, and multi-step reasoning. Text, image, video, audio, and file in; text out; 1M context. Not eligible for log-retention 75% off.'

export function getGemini37FlashInputUsdPerMtok(_trainingOptIn = false) {
  return GEMINI_37_FLASH_MARKET_INPUT_USD_PER_MTOK
}

export function getGemini37FlashOutputUsdPerMtok(_trainingOptIn = false) {
  return GEMINI_37_FLASH_MARKET_OUTPUT_USD_PER_MTOK
}

export function isGemini37FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === GEMINI_37_FLASH_PUBLIC_MODEL_ID ||
    normalized === 'gemini-3.8-flash' ||
    normalized === 'gemini-3.7-flash' ||
    normalized === 'google/gemini-3.6-flash' ||
    normalized === 'google/gemini-3.6-flash:nitro' ||
    normalized === 'google/gemini-3.7-flash:nitro' ||
    normalized === 'google/gemini-3.7-flash:floor'
  )
}
