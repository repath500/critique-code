import { normalizeRuntimeModelId } from './catalog.ts'

/** OpenRouter route suffixes (see https://openrouter.ai/docs/guides/routing/provider-selection). */
export type OpenRouterRouteSuffix = 'floor' | 'nitro'

const ROUTE_SUFFIX_PATTERN = /:(?:floor|nitro)$/i

/**
 * Catalog models that should always request OpenRouter's cheapest provider lane
 * (`:floor` ≡ `provider.sort: "price"`).
 */
export const OPENROUTER_PRICE_FLOOR_MODEL_IDS = new Set([
  'deepseek/deepseek-v4-flash-0731',
  'deepseek/deepseek-v4-flash-vision-exp',
  'deepseek/deepseek-v4.1-flash',
  'deepseek/deepseek-v4-pro-0813',
  'xiaomi/mimo-v2.5-pro',
  'minimax/minimax-m3',
])

export function stripOpenRouterRouteSuffix(modelId: string | null | undefined): string | null {
  if (!modelId?.trim()) {
    return null
  }

  return modelId.trim().replace(ROUTE_SUFFIX_PATTERN, '')
}

export function toOpenRouterRequestModelId(modelId: string | null | undefined): string | null {
  const stripped = stripOpenRouterRouteSuffix(modelId)
  if (!stripped) {
    return null
  }

  const normalized = normalizeRuntimeModelId(stripped) ?? stripped
  if (OPENROUTER_PRICE_FLOOR_MODEL_IDS.has(normalized)) {
    return `${normalized}:floor`
  }

  return normalized
}
