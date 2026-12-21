import type { CodingRouteDecision } from './coding-router-types.ts'

const CACHE_CONTROL = { type: 'ephemeral' } as const

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

export function extractOpenRouterProvider(payload: Record<string, unknown>): string | null {
  const provider = payload.provider
  if (typeof provider === 'string') {
    const trimmed = provider.trim().slice(0, 80)
    return trimmed || null
  }
  const record = asRecord(provider)
  const name = record?.name
  if (typeof name === 'string') {
    const trimmed = name.trim().slice(0, 80)
    return trimmed || null
  }
  return null
}

export function toOpenRouterRoutedModelId(decision: CodingRouteDecision): string {
  if (decision.cache === 'hit') return decision.primary
  const toolHeavy = decision.needs.toolCalling >= 0.55 || decision.task === 'agent' || decision.task === 'reason'
  if (decision.objective === 'fast' && !toolHeavy) {
    return `${decision.primary}:nitro`
  }
  return decision.primary
}

function withCacheControl(content: unknown): unknown {
  if (typeof content === 'string') {
    return [{ type: 'text', text: content, cache_control: CACHE_CONTROL }]
  }
  if (!Array.isArray(content) || content.length === 0) return content
  return content.map((part, index) => {
    if (index !== content.length - 1) return part
    if (typeof part === 'string') {
      return { type: 'text', text: part, cache_control: CACHE_CONTROL }
    }
    const record = asRecord(part)
    if (!record) return part
    // Preserve any client-supplied cache_control (including custom TTLs).
    if (record.cache_control !== undefined) return record
    return { ...record, cache_control: CACHE_CONTROL }
  })
}

function applyPromptCacheControl(body: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(body.messages) || body.messages.length === 0) return body
  const targets = new Set<number>()
  for (let index = 0; index < body.messages.length; index += 1) {
    const role = asRecord(body.messages[index])?.role
    if (role === 'system' || role === 'developer') targets.add(index)
  }
  // Place a stable conversation prefix breakpoint: on 1–2 message requests mark the last message;
  // on multi-turn histories mark the penultimate turn (stable prefix) so long agent loops get
  // cache reads instead of repeated cache writes on the changing last message.
  if (body.messages.length <= 2) {
    targets.add(body.messages.length - 1)
  } else {
    targets.add(body.messages.length - 2)
  }

  const messages = body.messages.map((raw, index) => {
    if (!targets.has(index)) return raw
    const message = asRecord(raw)
    if (!message) return raw
    return { ...message, content: withCacheControl(message.content) }
  })
  return { ...body, messages }
}

export type CodingRouterProviderOverrides = {
  order?: string[]
  ignore?: string[]
  zdr?: boolean
}

export function parseProviderRoutingHeaders(request?: Request): CodingRouterProviderOverrides | null {
  if (!request) return null
  const orderHeader = request.headers.get('x-critique-provider-order')?.trim()
  const ignoreHeader = request.headers.get('x-critique-provider-ignore')?.trim()
  const zdrHeader = request.headers.get('x-critique-zdr')?.trim().toLowerCase()

  const order = orderHeader
    ? orderHeader.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined
  const ignore = ignoreHeader
    ? ignoreHeader.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined
  const zdr = zdrHeader === 'true' || zdrHeader === '1' ? true : undefined

  if (!order?.length && !ignore?.length && !zdr) return null
  return {
    ...(order?.length ? { order } : {}),
    ...(ignore?.length ? { ignore } : {}),
    ...(zdr ? { zdr } : {}),
  }
}

export function applyCodingRouteToChatPayload(
  body: Record<string, unknown>,
  decision: CodingRouteDecision,
  overrides?: CodingRouterProviderOverrides | null,
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...body,
    model: toOpenRouterRoutedModelId(decision),
  }

  if (decision.cache === 'hit') {
    delete next.models
  } else if (decision.fallbacks.length > 0) {
    next.models = decision.fallbacks
  } else {
    delete next.models
  }

  const existingProvider = asRecord(body.provider)
  if (decision.provider) {
    next.provider = {
      ...(existingProvider ?? {}),
      order: overrides?.order ?? [decision.provider],
      allow_fallbacks: decision.cache !== 'hit',
      ...(overrides?.ignore ? { ignore: overrides.ignore } : {}),
      ...(overrides?.zdr ? { data_collection: 'deny' } : {}),
    }
  } else if (overrides) {
    next.provider = {
      ...(existingProvider ?? {}),
      ...(overrides.order ? { order: overrides.order } : {}),
      ...(overrides.ignore ? { ignore: overrides.ignore } : {}),
      ...(overrides.zdr ? { data_collection: 'deny' } : {}),
    }
  }

  return applyPromptCacheControl(next)
}

export function codingRouterResponseHeaders(decision: CodingRouteDecision): Record<string, string> {
  return {
    'X-Critique-Router': 'coding-auto',
    'X-Critique-Router-Task': decision.task,
    'X-Critique-Router-Objective': decision.objective,
    'X-Critique-Routed-Model': decision.primary,
    'X-Critique-Router-Confidence': decision.confidence.toFixed(2),
    'X-Critique-Router-Brain': decision.brain,
    'X-Critique-Router-Session': decision.sessionId,
    'X-Critique-Router-Rung': decision.rung,
    'X-Critique-Router-Escalated': decision.escalated ? 'true' : 'false',
    'X-Critique-Router-Cache': decision.cache,
    ...(decision.provider ? { 'X-Critique-Router-Provider': decision.provider } : {}),
  }
}
