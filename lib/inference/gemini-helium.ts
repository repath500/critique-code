export const GEMINI_HELIUM_PUBLIC_MODEL_ID = 'google/gemini-helium'
export const GEMINI_HELIUM_UPSTREAM_OPENROUTER_MODEL_ID = 'google/gemini-helium'

export const GEMINI_HELIUM_DISPLAY_NAME = 'Gemini Helium'

/** OpenRouter list: $1.50 / $7.50 per million tokens. */
export const GEMINI_HELIUM_MARKET_INPUT_USD_PER_MTOK = 1.5
export const GEMINI_HELIUM_MARKET_OUTPUT_USD_PER_MTOK = 7.5

export const GEMINI_HELIUM_CONTEXT_TOKENS = 1_048_576
export const GEMINI_HELIUM_PARAMS_LABEL = 'Balanced coding multimodal · 1M context'

export const GEMINI_HELIUM_MODEL_DESCRIPTION =
  'Gemini Helium is Google’s balanced Gemini model for everyday coding and agentic work. It sits between Gemini 4 Hydrogen and Gemini 4 Neon on price, handles repository coding, debugging, and multi-step tool use, and accepts text, image, audio, video, and file input with a 1M-token context window. Not eligible for log-retention 75% off.'

export function getGeminiHeliumInputUsdPerMtok(_trainingOptIn = false) {
  return GEMINI_HELIUM_MARKET_INPUT_USD_PER_MTOK
}

export function getGeminiHeliumOutputUsdPerMtok(_trainingOptIn = false) {
  return GEMINI_HELIUM_MARKET_OUTPUT_USD_PER_MTOK
}

export function isGeminiHeliumPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === GEMINI_HELIUM_PUBLIC_MODEL_ID || normalized === 'gemini-helium'
}
