export const CLAUDE_OPUS_55_PUBLIC_MODEL_ID = 'anthropic/claude-opus-5.5'
export const CLAUDE_OPUS_55_UPSTREAM_OPENROUTER_MODEL_ID = 'anthropic/claude-opus-5.5'

export const CLAUDE_OPUS_55_DISPLAY_NAME = 'Claude Opus 5.5'

/** OpenRouter list: $4.00 / $20.00 per million tokens. */
export const CLAUDE_OPUS_55_MARKET_INPUT_USD_PER_MTOK = 4.0
export const CLAUDE_OPUS_55_MARKET_OUTPUT_USD_PER_MTOK = 20.0

export const CLAUDE_OPUS_55_CONTEXT_TOKENS = 1_000_000
export const CLAUDE_OPUS_55_PARAMS_LABEL = 'Flagship coding multimodal · 1M context'

export const CLAUDE_OPUS_55_MODEL_DESCRIPTION =
  'Claude Opus 5.5 is Anthropic’s flagship model for demanding reasoning, coding, and long-horizon agentic work. It is particularly strong at multi-step changes in large codebases, code review, and tool-using repair loops, with text, image, and file input and a 1M-token context window. Not eligible for log-retention 75% off.'

export function getClaudeOpus55InputUsdPerMtok(_trainingOptIn = false) {
  return CLAUDE_OPUS_55_MARKET_INPUT_USD_PER_MTOK
}

export function getClaudeOpus55OutputUsdPerMtok(_trainingOptIn = false) {
  return CLAUDE_OPUS_55_MARKET_OUTPUT_USD_PER_MTOK
}

export function isClaudeOpus55PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === CLAUDE_OPUS_55_PUBLIC_MODEL_ID ||
    normalized === 'claude-opus-5.5' ||
    normalized === 'anthropic/claude-opus-5' ||
    normalized === 'claude-opus-5'
  )
}
