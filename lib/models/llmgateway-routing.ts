import { normalizeRuntimeModelId } from './catalog.ts'
import { stripOpenRouterRouteSuffix } from './openrouter-routing.ts'

/** Hosted LLM Gateway OpenAI-compatible endpoint. */
export const LLMGATEWAY_DEFAULT_BASE_URL = 'https://api.llmgateway.io/v1'

export const LLMGATEWAY_BYOK_FEATURED_MODELS = [
  { id: 'gpt-5', label: 'GPT-5' },
  { id: 'gpt-4o', label: 'GPT-4o' },
  { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
  { id: 'custom/my-model', label: 'Custom provider model' },
] as const

export function isLlmGatewayBaseUrl(baseUrl: string | null | undefined) {
  const normalized = baseUrl?.trim().replace(/\/+$/, '').toLowerCase()
  return normalized === LLMGATEWAY_DEFAULT_BASE_URL || normalized?.startsWith('https://api.llmgateway.io/') === true
}

export function toLlmGatewayRequestModelId(modelId: string | null | undefined): string | null {
  if (!modelId?.trim()) return null
  const stripped = stripOpenRouterRouteSuffix(modelId.trim())
  if (!stripped) return null
  const normalized = normalizeRuntimeModelId(stripped) ?? stripped
  return normalized.replace(/^openrouter\//, '').replace(/^critique-openrouter\//, '')
}
