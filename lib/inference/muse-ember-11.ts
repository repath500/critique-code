export const MUSE_EMBER_11_PUBLIC_MODEL_ID = 'meta/muse-ember-1.1'
export const MUSE_EMBER_11_UPSTREAM_OPENROUTER_MODEL_ID = 'meta/muse-ember-1.1'

export const MUSE_EMBER_11_DISPLAY_NAME = 'Muse Ember 1.1'

/** OpenRouter list: $0.07 / $0.35 per million tokens. */
export const MUSE_EMBER_11_MARKET_INPUT_USD_PER_MTOK = 0.07
export const MUSE_EMBER_11_MARKET_OUTPUT_USD_PER_MTOK = 0.35

export const MUSE_EMBER_11_CONTEXT_TOKENS = 1_048_576

export function getMuseEmber11InputUsdPerMtok(_trainingOptIn = false) {
  return MUSE_EMBER_11_MARKET_INPUT_USD_PER_MTOK
}

export function getMuseEmber11OutputUsdPerMtok(_trainingOptIn = false) {
  return MUSE_EMBER_11_MARKET_OUTPUT_USD_PER_MTOK
}

/** Exact paid slug only: `meta/muse-ember-1.1:free` stays an alias of Muse Ember. */
export function isMuseEmber11PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return normalized === MUSE_EMBER_11_PUBLIC_MODEL_ID || normalized === 'muse-ember-1.1'
}
