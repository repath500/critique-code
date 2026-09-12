export const GROK_46_PUBLIC_MODEL_ID = 'x-ai/grok-4.6'
export const GROK_46_UPSTREAM_OPENROUTER_MODEL_ID = 'x-ai/grok-4.6'

export const GROK_46_DISPLAY_NAME = 'Grok 4.6'

/** OpenRouter list, 16 Aug 2026: $2.00 / $6.00 per million tokens below 200K prompt tokens. */
export const GROK_46_MARKET_INPUT_USD_PER_MTOK = 2.0
export const GROK_46_MARKET_OUTPUT_USD_PER_MTOK = 6.0

export const GROK_46_CONTEXT_TOKENS = 500_000
export const GROK_46_PARAMS_LABEL = 'Frontier · 500K context'

export const GROK_46_MODEL_DESCRIPTION =
  'Grok 4.6 is xAI’s flagship for coding, knowledge work, and STEM. Text, image, and file in; text out; 500K context. OpenRouter list is $2.00 / $6.00 per million tokens. Prompts at or above 200K tokens bill $4.00 / $12.00 for the whole request. Not eligible for log-retention 75% off.'

export function getGrok46InputUsdPerMtok(_trainingOptIn = false) {
  return GROK_46_MARKET_INPUT_USD_PER_MTOK
}

export function getGrok46OutputUsdPerMtok(_trainingOptIn = false) {
  return GROK_46_MARKET_OUTPUT_USD_PER_MTOK
}

export function isGrok46PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === GROK_46_PUBLIC_MODEL_ID ||
    normalized === 'grok-4.6' ||
    normalized === 'x-ai/grok-4.6:nitro' ||
    normalized === 'x-ai/grok-4.6:floor'
  )
}
