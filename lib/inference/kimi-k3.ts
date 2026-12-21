export const KIMI_K3_PUBLIC_MODEL_ID = 'moonshotai/kimi-k3.1-pro'
export const KIMI_K3_UPSTREAM_OPENROUTER_MODEL_ID = 'moonshotai/kimi-k3.1-pro'

export const KIMI_K3_DISPLAY_NAME = 'Kimi K3.1 Pro'

/** OpenRouter list: $0.23 / $8.10 per million tokens. */
export const KIMI_K3_MARKET_INPUT_USD_PER_MTOK = 0.23
export const KIMI_K3_MARKET_OUTPUT_USD_PER_MTOK = 8.1

export const KIMI_K3_CONTEXT_TOKENS = 1_048_576
export const KIMI_K3_PARAMS_LABEL = 'Open-weight multimodal · 1M context'

export const KIMI_K3_MODEL_DESCRIPTION =
  'Kimi K3.1 Pro is Moonshot AI’s flagship open-weight multimodal reasoning model and the post-trained successor to Kimi K3. It is built for long-horizon coding, 3D and visual reasoning, agentic workflows, and complex knowledge work, with a 1M-token context window. Not eligible for log-retention 75% off.'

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
    normalized === 'kimi-k3.1-pro' ||
    normalized === 'moonshotai/kimi-k3' ||
    normalized === 'kimi-k3' ||
    normalized === 'moonshotai/kimi-k3:nitro' ||
    normalized === 'moonshotai/kimi-k3:floor'
  )
}
