import 'dotenv/config'
import type { LanguageModel } from 'ai'
import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import { toCrofRequestModelId, isCrofBaseUrl } from '../models/crof-routing.ts'
import { isLlmGatewayBaseUrl, toLlmGatewayRequestModelId } from '../models/llmgateway-routing.ts'
import { toOpenRouterRequestModelId } from '../models/openrouter-routing.ts'
import type { ByokProvider } from '../secrets/user-byok.ts'
import type { OpenRouterChatSettings, OpenRouterProvider } from '@openrouter/ai-sdk-provider'

function trim(value: string | undefined | null) {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

export const DEFAULT_OPENROUTER_HTTP_REFERER = 'https://critique.sh'
export const DEFAULT_OPENROUTER_APP_TITLE = 'Critique'

export function getChatModelId() {
  return (
    trim(process.env.CRITIQUE_CHAT_MODEL) ??
    trim(process.env.CRITIQUE_OPENROUTER_SPECIALIST_MODEL) ??
    'google/gemini-3.5-flash-lite'
  )
}

export function getOpenRouterRequestConfig(args?: {
  apiKey?: string | null
  baseURL?: string | null
  byokProvider?: ByokProvider | null
}) {
  const apiKey = trim(args?.apiKey) ?? trim(process.env.OPENROUTER_API_KEY)

  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not configured.')
  }

  const baseURL =
    trim(args?.baseURL) ??
    trim(process.env.OPENROUTER_BASE_URL) ??
    'https://openrouter.ai/api/v1'
  const useCrof = args?.byokProvider === 'crof' || isCrofBaseUrl(baseURL)
  const useLlmGateway = args?.byokProvider === 'llmgateway' || isLlmGatewayBaseUrl(baseURL)
  const headers = useCrof || useLlmGateway ? {} : getOpenRouterAttributionHeaders()

  return {
    apiKey,
    baseURL,
    headers,
    byokProvider: useLlmGateway ? ('llmgateway' as const) : useCrof ? ('crof' as const) : ('openrouter' as const),
  }
}

export function getOpenRouterAttributionHeaders(args?: {
  httpReferer?: string | null
  appTitle?: string | null
  categories?: string | null
}) {
  const appTitle = args?.appTitle ?? DEFAULT_OPENROUTER_APP_TITLE
  const categories = args?.categories ?? trim(process.env.OPENROUTER_APP_CATEGORIES) ?? 'cloud-agent,programming-app'
  return {
    'HTTP-Referer': args?.httpReferer ?? DEFAULT_OPENROUTER_HTTP_REFERER,
    'X-OpenRouter-Title': appTitle,
    'X-OpenRouter-Categories': categories,
    'X-Title': appTitle,
  }
}

export function buildOpenRouterFetchHeaders(args: {
  apiKey: string
  contentType?: string
  extra?: Record<string, string>
  attribution?: Parameters<typeof getOpenRouterAttributionHeaders>[0]
}) {
  return {
    Authorization: `Bearer ${args.apiKey}`,
    'Content-Type': args.contentType ?? 'application/json',
    ...getOpenRouterAttributionHeaders(args.attribution),
    ...args.extra,
  }
}

export function getOpenRouterProvider(args?: {
  apiKey?: string | null
  baseURL?: string | null
  byokProvider?: ByokProvider | null
}): OpenRouterProvider {
  const { apiKey, baseURL, headers } = getOpenRouterRequestConfig(args)

  return createOpenRouter({
    apiKey,
    baseURL,
    compatibility: 'strict',
    headers,
  })
}

export function toByokRequestModelId(
  modelId: string | null | undefined,
  byokProvider?: ByokProvider | null,
) {
  if (byokProvider === 'crof') {
    return toCrofRequestModelId(modelId)
  }

  if (byokProvider === 'llmgateway') {
    return toLlmGatewayRequestModelId(modelId)
  }

  return toOpenRouterRequestModelId(modelId) ?? modelId
}

export function getChatModel(
  modelId = getChatModelId(),
  settings?: OpenRouterChatSettings,
  args?: {
    apiKey?: string | null
    baseURL?: string | null
    byokProvider?: ByokProvider | null
  },
): LanguageModel {
  const requestConfig = getOpenRouterRequestConfig(args)
  const requestModelId =
    toByokRequestModelId(modelId, requestConfig.byokProvider) ?? modelId
  return getOpenRouterProvider(args)(requestModelId, settings)
}
