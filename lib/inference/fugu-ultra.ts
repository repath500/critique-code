export const FUGU_ULTRA_PUBLIC_MODEL_ID = 'sakana/fugu-ultra'
export const FUGU_ULTRA_UPSTREAM_OPENROUTER_MODEL_ID = 'sakana/fugu-ultra'

export const FUGU_ULTRA_DISPLAY_NAME = 'Fugu Ultra'

/** OpenRouter list, 16 Aug 2026: $5.00 / $30.00 per million tokens below 272K prompt tokens. */
export const FUGU_ULTRA_MARKET_INPUT_USD_PER_MTOK = 5.0
export const FUGU_ULTRA_MARKET_OUTPUT_USD_PER_MTOK = 30.0

export const FUGU_ULTRA_CONTEXT_TOKENS = 1_000_000
export const FUGU_ULTRA_PARAMS_LABEL = 'Multi-agent orchestration · 1M'

export const FUGU_ULTRA_MODEL_DESCRIPTION =
  'Fugu Ultra is Sakana AI’s higher-performance Fugu model: a learned multi-agent orchestration system rather than a single monolithic net. Built for complex multi-step reasoning, coding, and agentic workflows, with tool calling and configurable reasoning. 1M context; OpenRouter list is $5.00 / $30.00 per million tokens. Prompts above 272K tokens bill $10.00 / $45.00. Review catalog: 40 credits. Not eligible for log-retention 75% off.'

export function getFuguUltraInputUsdPerMtok(_trainingOptIn = false) {
  return FUGU_ULTRA_MARKET_INPUT_USD_PER_MTOK
}

export function getFuguUltraOutputUsdPerMtok(_trainingOptIn = false) {
  return FUGU_ULTRA_MARKET_OUTPUT_USD_PER_MTOK
}

export function isFuguUltraPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === FUGU_ULTRA_PUBLIC_MODEL_ID ||
    normalized === 'fugu-ultra' ||
    normalized === 'sakana/fugu-ultra:nitro' ||
    normalized === 'sakana/fugu-ultra:floor'
  )
}
