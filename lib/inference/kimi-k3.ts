export const KIMI_K3_PUBLIC_MODEL_ID = 'moonshotai/kimi-k3'
export const KIMI_K3_UPSTREAM_OPENROUTER_MODEL_ID = 'moonshotai/kimi-k3'

export const KIMI_K3_DISPLAY_NAME = 'Kimi K3'

/** OpenRouter list, 16 Aug 2026: $3.00 / $15.00 per million tokens. */
export const KIMI_K3_MARKET_INPUT_USD_PER_MTOK = 3.0
export const KIMI_K3_MARKET_OUTPUT_USD_PER_MTOK = 15.0

export const KIMI_K3_CONTEXT_TOKENS = 1_048_576
export const KIMI_K3_PARAMS_LABEL = '2.8T multimodal · 1M context'

export const KIMI_K3_MODEL_DESCRIPTION =
  'Kimi K3 is Moonshot AI’s 2.8T open-weight multimodal reasoning model for complex coding, knowledge work, and long-horizon agentic workflows. Strong on large repositories, tools, debugging, and iterating against images, logs, tests, and runtime feedback. 1M context; OpenRouter list is $3.00 / $15.00 per million tokens. Review catalog: 20 credits. Not eligible for log-retention 75% off.'

export function getKimiK3InputUsdPerMtok(_trainingOptIn = false) {
  return KIMI_K3_MARKET_INPUT_USD_PER_MTOK
}

export function getKimiK3OutputUsdPerMtok(_trainingOptIn = false) {
  return KIMI_K3_MARKET_OUTPUT_USD_PER_MTOK
}

export function isKimiK3PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === KIMI_K3_PUBLIC_MODEL_ID ||
    normalized === 'kimi-k3' ||
    normalized === 'moonshotai/kimi-k3:nitro' ||
    normalized === 'moonshotai/kimi-k3:floor'
  )
}
