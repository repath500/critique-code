export const FUGU_ULTRA_PUBLIC_MODEL_ID = 'sakana/fugu-ultra-v2'
export const FUGU_ULTRA_UPSTREAM_OPENROUTER_MODEL_ID = 'sakana/fugu-ultra-v2'

export const FUGU_ULTRA_DISPLAY_NAME = 'Fugu Ultra v2'

/** OpenRouter list: $5.00 / $30.00 per million tokens below 272K prompt tokens. */
export const FUGU_ULTRA_MARKET_INPUT_USD_PER_MTOK = 5.0
export const FUGU_ULTRA_MARKET_OUTPUT_USD_PER_MTOK = 30.0

export const FUGU_ULTRA_LONG_CONTEXT_PROMPT_TOKENS = 272_000
export const FUGU_ULTRA_LONG_CONTEXT_INPUT_USD_PER_MTOK = 10.0
export const FUGU_ULTRA_LONG_CONTEXT_OUTPUT_USD_PER_MTOK = 45.0

export const FUGU_ULTRA_CONTEXT_TOKENS = 1_000_000
export const FUGU_ULTRA_PARAMS_LABEL = 'Multi-agent orchestration · 1M'

export const FUGU_ULTRA_MODEL_DESCRIPTION =
  'Fugu Ultra v2 is Sakana AI’s higher-performance Fugu model: a learned multi-agent orchestration system rather than a single monolithic net. Built for complex multi-step reasoning, coding, and agentic workflows, with tool calling and configurable reasoning. 1M context; OpenRouter list is $5.00 / $30.00 per million tokens. Prompts at or above 272K tokens bill at $10.00 / $45.00 per million tokens. Not eligible for log-retention 75% off.'

export function getFuguUltraInputUsdPerMtok(_trainingOptIn = false) {
  return FUGU_ULTRA_MARKET_INPUT_USD_PER_MTOK
}

export function getFuguUltraOutputUsdPerMtok(_trainingOptIn = false) {
  return FUGU_ULTRA_MARKET_OUTPUT_USD_PER_MTOK
}

export function getFuguUltraTieredInputUsdPerMtok(promptTokens: number) {
  return promptTokens >= FUGU_ULTRA_LONG_CONTEXT_PROMPT_TOKENS
    ? FUGU_ULTRA_LONG_CONTEXT_INPUT_USD_PER_MTOK
    : FUGU_ULTRA_MARKET_INPUT_USD_PER_MTOK
}

export function getFuguUltraTieredOutputUsdPerMtok(promptTokens: number) {
  return promptTokens >= FUGU_ULTRA_LONG_CONTEXT_PROMPT_TOKENS
    ? FUGU_ULTRA_LONG_CONTEXT_OUTPUT_USD_PER_MTOK
    : FUGU_ULTRA_MARKET_OUTPUT_USD_PER_MTOK
}

export function isFuguUltraPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === FUGU_ULTRA_PUBLIC_MODEL_ID ||
    normalized === 'fugu-ultra-v2' ||
    normalized === 'sakana/fugu-ultra' ||
    normalized === 'fugu-ultra' ||
    normalized === 'sakana/fugu-ultra:nitro' ||
    normalized === 'sakana/fugu-ultra:floor'
  )
}
