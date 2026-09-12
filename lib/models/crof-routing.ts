import { normalizeRuntimeModelId } from './catalog.ts'
import { stripOpenRouterRouteSuffix } from './openrouter-routing.ts'

/**
 * CrofAI (nahcrof) exposes an OpenAI-compatible API. v1 and v2 are equivalent;
 * v1 is the conventional choice. See https://github.com/nahcrof-code/crofAI
 */
export const CROF_DEFAULT_BASE_URL = 'https://crof.ai/v1'

/** Legacy alias; prefer {@link CROF_DEFAULT_BASE_URL}. */
export const CROF_LEGACY_BASE_URL = 'https://crof.ai/v2'

/** Separate Anthropic-shaped endpoint — not wired through Critique BYOK yet. */
export const CROF_ANTHROPIC_BASE_URL = 'https://anthropic.nahcrof.com'

/**
 * Maps Critique / OpenRouter catalog ids to Crof model slugs.
 * Crof hosts OSS weights directly (kimi-k2.6, deepseek-v4-flash, …) without
 * the vendor prefix OpenRouter uses (moonshotai/kimi-k2.6).
 */
export const OPENROUTER_TO_CROF_MODEL_IDS: Record<string, string> = {
  'xiaomi/mimo-v2.5-pro': 'mimo-v2.5-pro',
  'deepseek/deepseek-v4-flash': 'deepseek-v4-flash',
  'deepseek/deepseek-v4-pro': 'deepseek-v4-pro',
  'inclusionai/ling-2.6-flash': 'deepseek-v4-flash',
  'inclusionai/ring-2.6-1t': 'deepseek-v4-pro',
  'minimax/minimax-m2.5': 'minimax-m2.5',
  'moonshotai/kimi-k2.6': 'kimi-k2.6',
  'moonshotai/kimi-k2.5': 'kimi-k2.5',
  'z-ai/glm-5.2': 'glm-5.2',
  'z-ai/glm-5.1': 'glm-5.2',
  'z-ai/glm-5-turbo': 'glm-5.2',
  'z-ai/glm-5v-turbo': 'glm-5.2',
  'qwen/qwen3.7-max': 'qwen3.5-397b-a17b',
  'qwen/qwen3.7-plus': 'qwen3.6-27b',
  'qwen/qwen3.5-397b-a17b': 'qwen3.5-397b-a17b',
  'deepseek/deepseek-v3.2-speciale': 'deepseek-v3.2',
}

/**
 * Crof-native slugs currently surfaced in Settings. Review/model pickers stay
 * OpenRouter-shaped and are filtered through OPENROUTER_TO_CROF_MODEL_IDS.
 */
export const CROF_BYOK_FEATURED_MODELS = [
  { id: 'minimax-m2.5', label: 'MiniMax M2.5' },
  { id: 'qwen3.6-27b', label: 'Qwen3.6 27B' },
  { id: 'qwen3.5-397b-a17b', label: 'Qwen3.5 397B A17B' },
  { id: 'qwen3.5-9b', label: 'Qwen3.5 9B' },
  { id: 'mimo-v2.5-pro', label: 'MiMo v2.5 Pro' },
  { id: 'glm-5.2', label: 'GLM 5.2' },
  { id: 'glm-4.7', label: 'GLM 4.7' },
  { id: 'glm-4.7-flash', label: 'GLM 4.7 Flash' },
  { id: 'kimi-k2.6', label: 'Kimi K2.6' },
  { id: 'kimi-k2.5', label: 'Kimi K2.5' },
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
  { id: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash' },
] as const

export function isCrofBaseUrl(baseUrl: string | null | undefined) {
  const normalized = baseUrl?.trim().replace(/\/+$/, '').toLowerCase()
  if (!normalized) {
    return false
  }
  return (
    normalized === CROF_DEFAULT_BASE_URL ||
    normalized === CROF_LEGACY_BASE_URL ||
    normalized.startsWith('https://crof.ai/')
  )
}

export function normalizeCrofCatalogModelId(modelId: string | null | undefined): string | null {
  if (!modelId?.trim()) {
    return null
  }

  const stripped = stripOpenRouterRouteSuffix(modelId.trim())
  if (!stripped) {
    return null
  }

  // Check legacy Crof ids before the managed catalog normalizes them to a
  // newer indirect OpenRouter release. Crof's own offer shelf is separate.
  if (OPENROUTER_TO_CROF_MODEL_IDS[stripped]) {
    return OPENROUTER_TO_CROF_MODEL_IDS[stripped]
  }

  const normalized = normalizeRuntimeModelId(stripped) ?? stripped
  if (OPENROUTER_TO_CROF_MODEL_IDS[normalized]) {
    return OPENROUTER_TO_CROF_MODEL_IDS[normalized]
  }

  // Already a bare Crof slug (no slash) — pass through.
  if (!normalized.includes('/')) {
    return normalized
  }

  return null
}

export function toCrofRequestModelId(modelId: string | null | undefined): string | null {
  return normalizeCrofCatalogModelId(modelId)
}

export function isCrofSupportedCatalogModel(modelId: string | null | undefined) {
  return normalizeCrofCatalogModelId(modelId) !== null
}
