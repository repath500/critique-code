export const GPT_63_ASTRA_PUBLIC_MODEL_ID = 'openai/gpt-6.3-astra'
export const GPT_63_ASTRA_UPSTREAM_OPENROUTER_MODEL_ID = 'openai/gpt-6.3-astra'

export const GPT_63_ASTRA_DISPLAY_NAME = 'GPT-6.3 Astra'

/** OpenRouter list: $8.00 / $40.00 per million tokens below 272K prompt tokens. */
export const GPT_63_ASTRA_MARKET_INPUT_USD_PER_MTOK = 8.0
export const GPT_63_ASTRA_MARKET_OUTPUT_USD_PER_MTOK = 40.0

export const GPT_63_ASTRA_LONG_CONTEXT_PROMPT_TOKENS = 272_000
export const GPT_63_ASTRA_LONG_CONTEXT_INPUT_USD_PER_MTOK = 16.0
export const GPT_63_ASTRA_LONG_CONTEXT_OUTPUT_USD_PER_MTOK = 60.0

export const GPT_63_ASTRA_CONTEXT_TOKENS = 1_050_000
export const GPT_63_ASTRA_PARAMS_LABEL = 'OpenAI flagship · audio multimodal · 1.05M context'

export const GPT_63_ASTRA_MODEL_DESCRIPTION =
  'GPT-6.3 Astra is OpenAI’s flagship GPT-6.3 model for the hardest agentic coding, frontend and physical engineering, and professional work. It accepts text, image, file, and audio input with a 1.05M-token context window. OpenRouter list is $8.00 / $40.00 per million tokens below 272K prompt tokens, then $16.00 / $60.00. Not eligible for log-retention 75% off.'

export function getGpt63AstraInputUsdPerMtok(_trainingOptIn = false) {
  return GPT_63_ASTRA_MARKET_INPUT_USD_PER_MTOK
}

export function getGpt63AstraOutputUsdPerMtok(_trainingOptIn = false) {
  return GPT_63_ASTRA_MARKET_OUTPUT_USD_PER_MTOK
}

export function getGpt63AstraTieredInputUsdPerMtok(promptTokens: number) {
  return promptTokens >= GPT_63_ASTRA_LONG_CONTEXT_PROMPT_TOKENS
    ? GPT_63_ASTRA_LONG_CONTEXT_INPUT_USD_PER_MTOK
    : GPT_63_ASTRA_MARKET_INPUT_USD_PER_MTOK
}

export function getGpt63AstraTieredOutputUsdPerMtok(promptTokens: number) {
  return promptTokens >= GPT_63_ASTRA_LONG_CONTEXT_PROMPT_TOKENS
    ? GPT_63_ASTRA_LONG_CONTEXT_OUTPUT_USD_PER_MTOK
    : GPT_63_ASTRA_MARKET_OUTPUT_USD_PER_MTOK
}

export function isGpt63AstraPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === GPT_63_ASTRA_PUBLIC_MODEL_ID ||
    normalized === 'gpt-6.3-astra' ||
    normalized === 'openai/gpt-6.2-astra' ||
    normalized === 'gpt-6.2-astra' ||
    normalized === 'openai/gpt-6-astra' ||
    normalized === 'gpt-6-astra'
  )
}
