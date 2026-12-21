export const GPT_61_TERRA_PUBLIC_MODEL_ID = 'openai/gpt-6.1-terra'
export const GPT_61_TERRA_UPSTREAM_OPENROUTER_MODEL_ID = 'openai/gpt-6.1-terra'

export const GPT_61_TERRA_DISPLAY_NAME = 'GPT-6.1 Terra'

/** OpenRouter list: $1.00 / $5.00 per million tokens below 272K prompt tokens. */
export const GPT_61_TERRA_MARKET_INPUT_USD_PER_MTOK = 1.0
export const GPT_61_TERRA_MARKET_OUTPUT_USD_PER_MTOK = 5.0

export const GPT_61_TERRA_LONG_CONTEXT_PROMPT_TOKENS = 272_000
export const GPT_61_TERRA_LONG_CONTEXT_INPUT_USD_PER_MTOK = 2.0
export const GPT_61_TERRA_LONG_CONTEXT_OUTPUT_USD_PER_MTOK = 7.5

export const GPT_61_TERRA_CONTEXT_TOKENS = 1_050_000
export const GPT_61_TERRA_PARAMS_LABEL = 'Mid-tier multimodal · 1.05M context'

export const GPT_61_TERRA_MODEL_DESCRIPTION =
  'GPT-6.1 Terra is OpenAI’s mid-tier GPT-6.1 model for everyday agentic, coding, and writing work, and it is particularly strong at understanding screenshots. It accepts text, image, and file input with a 1.05M-token context window. OpenRouter list is $1.00 / $5.00 per million tokens below 272K prompt tokens, then $2.00 / $7.50. Not eligible for log-retention 75% off.'

export function getGpt61TerraInputUsdPerMtok(_trainingOptIn = false) {
  return GPT_61_TERRA_MARKET_INPUT_USD_PER_MTOK
}

export function getGpt61TerraOutputUsdPerMtok(_trainingOptIn = false) {
  return GPT_61_TERRA_MARKET_OUTPUT_USD_PER_MTOK
}

export function getGpt61TerraTieredInputUsdPerMtok(promptTokens: number) {
  return promptTokens >= GPT_61_TERRA_LONG_CONTEXT_PROMPT_TOKENS
    ? GPT_61_TERRA_LONG_CONTEXT_INPUT_USD_PER_MTOK
    : GPT_61_TERRA_MARKET_INPUT_USD_PER_MTOK
}

export function getGpt61TerraTieredOutputUsdPerMtok(promptTokens: number) {
  return promptTokens >= GPT_61_TERRA_LONG_CONTEXT_PROMPT_TOKENS
    ? GPT_61_TERRA_LONG_CONTEXT_OUTPUT_USD_PER_MTOK
    : GPT_61_TERRA_MARKET_OUTPUT_USD_PER_MTOK
}

export function isGpt61TerraPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === GPT_61_TERRA_PUBLIC_MODEL_ID ||
    normalized === 'gpt-6.1-terra' ||
    normalized === 'openai/gpt-5.6-terra' ||
    normalized === 'gpt-5.6-terra'
  )
}
