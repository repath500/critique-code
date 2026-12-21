export const GPT_62_SOL_PUBLIC_MODEL_ID = 'openai/gpt-6.2-sol'
export const GPT_62_SOL_UPSTREAM_OPENROUTER_MODEL_ID = 'openai/gpt-6.2-sol'

export const GPT_62_SOL_DISPLAY_NAME = 'GPT-6.2 Sol'

/** OpenRouter list: $2.00 / $10.00 per million tokens below 272K prompt tokens. */
export const GPT_62_SOL_MARKET_INPUT_USD_PER_MTOK = 2.0
export const GPT_62_SOL_MARKET_OUTPUT_USD_PER_MTOK = 10.0

export const GPT_62_SOL_LONG_CONTEXT_PROMPT_TOKENS = 272_000
export const GPT_62_SOL_LONG_CONTEXT_INPUT_USD_PER_MTOK = 4.0
export const GPT_62_SOL_LONG_CONTEXT_OUTPUT_USD_PER_MTOK = 15.0

export const GPT_62_SOL_CONTEXT_TOKENS = 1_050_000
export const GPT_62_SOL_PARAMS_LABEL = 'High-end efficient multimodal · 1.05M context'

export const GPT_62_SOL_MODEL_DESCRIPTION =
  'GPT-6.2 Sol is OpenAI’s efficient high-end GPT-6.2 model for everyday agentic, coding, and professional work. It accepts text, image, and file input with a 1.05M-token context window. OpenRouter list is $2.00 / $10.00 per million tokens below 272K prompt tokens, then $4.00 / $15.00. Not eligible for log-retention 75% off.'

export function getGpt62SolInputUsdPerMtok(_trainingOptIn = false) {
  return GPT_62_SOL_MARKET_INPUT_USD_PER_MTOK
}

export function getGpt62SolOutputUsdPerMtok(_trainingOptIn = false) {
  return GPT_62_SOL_MARKET_OUTPUT_USD_PER_MTOK
}

export function getGpt62SolTieredInputUsdPerMtok(promptTokens: number) {
  return promptTokens >= GPT_62_SOL_LONG_CONTEXT_PROMPT_TOKENS
    ? GPT_62_SOL_LONG_CONTEXT_INPUT_USD_PER_MTOK
    : GPT_62_SOL_MARKET_INPUT_USD_PER_MTOK
}

export function getGpt62SolTieredOutputUsdPerMtok(promptTokens: number) {
  return promptTokens >= GPT_62_SOL_LONG_CONTEXT_PROMPT_TOKENS
    ? GPT_62_SOL_LONG_CONTEXT_OUTPUT_USD_PER_MTOK
    : GPT_62_SOL_MARKET_OUTPUT_USD_PER_MTOK
}

export function isGpt62SolPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === GPT_62_SOL_PUBLIC_MODEL_ID ||
    normalized === 'gpt-6.2-sol' ||
    normalized === 'openai/gpt-6.1-sol' ||
    normalized === 'gpt-6.1-sol' ||
    normalized === 'openai/gpt-6-sol' ||
    normalized === 'gpt-6-sol'
  )
}
