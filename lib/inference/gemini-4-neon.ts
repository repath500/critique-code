export const GEMINI_4_NEON_PUBLIC_MODEL_ID = 'google/gemini-4-neon'
export const GEMINI_4_NEON_UPSTREAM_OPENROUTER_MODEL_ID = 'google/gemini-4-neon'

export const GEMINI_4_NEON_DISPLAY_NAME = 'Gemini 4 Neon'

/** OpenRouter list: $3.00 / $15.00 per million tokens. */
export const GEMINI_4_NEON_MARKET_INPUT_USD_PER_MTOK = 3.0
export const GEMINI_4_NEON_MARKET_OUTPUT_USD_PER_MTOK = 15.0

export const GEMINI_4_NEON_CONTEXT_TOKENS = 1_048_576
export const GEMINI_4_NEON_PARAMS_LABEL = 'Mid-priced coding multimodal · 1M context'

export const GEMINI_4_NEON_MODEL_DESCRIPTION =
  'Gemini 4 Neon is Google’s fast, mid-priced Gemini 4 model for coding and agentic work. It targets repository and terminal coding, web development, debugging, and multimodal agent loops, with text, image, audio, video, and file input and a 1M-token context window. Not eligible for log-retention 75% off.'

export function getGemini4NeonInputUsdPerMtok(_trainingOptIn = false) {
  return GEMINI_4_NEON_MARKET_INPUT_USD_PER_MTOK
}

export function getGemini4NeonOutputUsdPerMtok(_trainingOptIn = false) {
  return GEMINI_4_NEON_MARKET_OUTPUT_USD_PER_MTOK
}

export function isGemini4NeonPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === GEMINI_4_NEON_PUBLIC_MODEL_ID || normalized === 'gemini-4-neon'
}

