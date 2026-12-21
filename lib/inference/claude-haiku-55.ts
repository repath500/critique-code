export const CLAUDE_HAIKU_55_PUBLIC_MODEL_ID = 'anthropic/claude-haiku-5.5'
export const CLAUDE_HAIKU_55_UPSTREAM_OPENROUTER_MODEL_ID = 'anthropic/claude-haiku-5.5'

export const CLAUDE_HAIKU_55_DISPLAY_NAME = 'Claude Haiku 5.5'

/** OpenRouter list: $0.10 / $0.50 per million tokens below 100K prompt tokens. */
export const CLAUDE_HAIKU_55_MARKET_INPUT_USD_PER_MTOK = 0.1
export const CLAUDE_HAIKU_55_MARKET_OUTPUT_USD_PER_MTOK = 0.5

export const CLAUDE_HAIKU_55_LONG_CONTEXT_PROMPT_TOKENS = 100_000
export const CLAUDE_HAIKU_55_LONG_CONTEXT_INPUT_USD_PER_MTOK = 0.5
export const CLAUDE_HAIKU_55_LONG_CONTEXT_OUTPUT_USD_PER_MTOK = 2.5

export const CLAUDE_HAIKU_55_CONTEXT_TOKENS = 1_000_000
export const CLAUDE_HAIKU_55_PARAMS_LABEL = 'Fast Haiku-class multimodal · 1M context'

export const CLAUDE_HAIKU_55_MODEL_DESCRIPTION =
  'Claude Haiku 5.5 is Anthropic’s small, fast model for high-volume work such as summarization, subagents, and browser use. It accepts text, image, and file input with a 1M-token context window. OpenRouter list is $0.10 / $0.50 per million tokens below 100K prompt tokens, then $0.50 / $2.50. Not eligible for log-retention 75% off.'

export function getClaudeHaiku55InputUsdPerMtok(_trainingOptIn = false) {
  return CLAUDE_HAIKU_55_MARKET_INPUT_USD_PER_MTOK
}

export function getClaudeHaiku55OutputUsdPerMtok(_trainingOptIn = false) {
  return CLAUDE_HAIKU_55_MARKET_OUTPUT_USD_PER_MTOK
}

export function getClaudeHaiku55TieredInputUsdPerMtok(promptTokens: number) {
  return promptTokens >= CLAUDE_HAIKU_55_LONG_CONTEXT_PROMPT_TOKENS
    ? CLAUDE_HAIKU_55_LONG_CONTEXT_INPUT_USD_PER_MTOK
    : CLAUDE_HAIKU_55_MARKET_INPUT_USD_PER_MTOK
}

export function getClaudeHaiku55TieredOutputUsdPerMtok(promptTokens: number) {
  return promptTokens >= CLAUDE_HAIKU_55_LONG_CONTEXT_PROMPT_TOKENS
    ? CLAUDE_HAIKU_55_LONG_CONTEXT_OUTPUT_USD_PER_MTOK
    : CLAUDE_HAIKU_55_MARKET_OUTPUT_USD_PER_MTOK
}

export function isClaudeHaiku55PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === CLAUDE_HAIKU_55_PUBLIC_MODEL_ID ||
    normalized === 'claude-haiku-5.5' ||
    normalized === 'anthropic/claude-haiku-4.5' ||
    normalized === 'claude-haiku-4.5'
  )
}
