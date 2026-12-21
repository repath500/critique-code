export const CLAUDE_SONNET_55_PUBLIC_MODEL_ID = 'anthropic/claude-sonnet-5.5'
export const CLAUDE_SONNET_55_UPSTREAM_OPENROUTER_MODEL_ID = 'anthropic/claude-sonnet-5.5'

export const CLAUDE_SONNET_55_DISPLAY_NAME = 'Claude Sonnet 5.5'

/** OpenRouter list: $2.00 / $10.00 per million tokens. */
export const CLAUDE_SONNET_55_MARKET_INPUT_USD_PER_MTOK = 2.0
export const CLAUDE_SONNET_55_MARKET_OUTPUT_USD_PER_MTOK = 10.0

export const CLAUDE_SONNET_55_CONTEXT_TOKENS = 1_000_000
export const CLAUDE_SONNET_55_PARAMS_LABEL = 'Sonnet-class coding multimodal · 1M context'

export const CLAUDE_SONNET_55_MODEL_DESCRIPTION =
  'Claude Sonnet 5.5 is Anthropic’s Sonnet-class model for well-scoped everyday work. It is strong at building features, fixing bugs, producing tests, and coordinating coding-agent loops, with text, image, and file input and a 1M-token context window. Not eligible for log-retention 75% off.'

export function getClaudeSonnet55InputUsdPerMtok(_trainingOptIn = false) {
  return CLAUDE_SONNET_55_MARKET_INPUT_USD_PER_MTOK
}

export function getClaudeSonnet55OutputUsdPerMtok(_trainingOptIn = false) {
  return CLAUDE_SONNET_55_MARKET_OUTPUT_USD_PER_MTOK
}

export function isClaudeSonnet55PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === CLAUDE_SONNET_55_PUBLIC_MODEL_ID ||
    normalized === 'claude-sonnet-5.5' ||
    normalized === 'anthropic/claude-sonnet-5' ||
    normalized === 'claude-sonnet-5'
  )
}
