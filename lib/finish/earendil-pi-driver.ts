import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  PiBeforeToolCall,
  PiKernelDriver,
  PiKernelEvent,
  PiKernelSession,
  PiKernelSessionRequest,
  PiKernelTurnResult,
  PiKernelUsage,
  PiProviderGeneration,
} from './pi-session-harness.ts'
import { critiqueCodeOpenRouterAttributionExtension } from './critique-code-pi-providers.ts'
import type { EgressController } from './egress-controller.ts'
import { resolvePiCodemodeExtension } from './pi-codemode-policy.ts'
import { createPiSessionManagerForRole, type PiSessionManagerApi } from './pi-session-persistence.ts'

type UnknownRecord = Record<string, unknown>

type PiSdkModule = {
  createAgentSession(options: UnknownRecord): Promise<{ session: PiSdkSession }>
  DefaultResourceLoader: new (options: UnknownRecord) => { reload(): Promise<void> }
  SettingsManager: { inMemory(options: UnknownRecord): unknown }
  SessionManager: PiSessionManagerApi
  defineTool(definition: UnknownRecord): unknown
  createCodemodeExtension?(options?: UnknownRecord): unknown
}

type PiSdkSession = {
  sessionId?: string
  messages?: unknown[]
  sessionManager?: { getEntries?(): unknown[] }
  prompt(prompt: string, options?: { images?: Array<{ type: 'image'; data: string; mimeType: string }>; streamingBehavior?: 'steer' | 'followUp' }): Promise<void>
  subscribe(listener: (event: UnknownRecord) => void): () => void
  abort(): Promise<void>
  dispose(): void
  steer?(prompt: string): Promise<unknown>
  followUp?(prompt: string): Promise<unknown>
  setThinkingLevel?(level: string): void
  setModel?(model: unknown): Promise<void>
  compact?(instructions?: string): Promise<unknown>
  setActiveToolsByName?(toolNames: string[]): void
}

type TypeBoxModule = {
  Type: { Unsafe(schema: UnknownRecord): unknown }
}

export type PiResolvedModel = {
  model: unknown
  model_runtime?: unknown
}

export type EarendilPiDriverOptions = {
  resolve_model(model: string): Promise<PiResolvedModel> | PiResolvedModel
  thinking_level?: (role: PiKernelSessionRequest['role']) => 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'
  load_sdk?: () => Promise<unknown>
  load_typebox?: () => Promise<unknown>
  egress: EgressController
}

export type ResolveEarendilPiModelOptions = {
  load_sdk?: () => Promise<unknown>
  load_model_runtime?: () => Promise<unknown>
  env?: NodeJS.ProcessEnv
}

type ModelRuntimeCtor = {
  create(options?: UnknownRecord): Promise<unknown>
}

const modelRuntimeCache = new WeakMap<ModelRuntimeCtor, Map<string, Promise<unknown>>>()
const modelRuntimeCacheMaps = new Set<Map<string, Promise<unknown>>>()

/** Copy freshly stored API keys and models.json onto any cached Pi ModelRuntime. Call after /login or /keys. */
export async function refreshCritiqueCodePiRuntimeAuth(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { loadCritiqueCodeRuntimeConfig } = await import('./critique-code-runtime-config.ts')
  const { syncPiRuntimeApiKeys, writeCritiqueCodePiModelsJson } = await import('./critique-code-pi-providers.ts')
  const config = await loadCritiqueCodeRuntimeConfig(env)
  await writeCritiqueCodePiModelsJson({
    home: config.home,
    env,
    ...(config.settings ? { settings: config.settings } : {}),
  }).catch(() => undefined)
  const runtimes: Promise<unknown>[] = []
  for (const byKey of modelRuntimeCacheMaps) {
    for (const pending of byKey.values()) runtimes.push(pending)
  }
  await Promise.all(runtimes.map(async (pending) => {
    const runtime = await pending.catch(() => undefined)
    if (!runtime) return
    await syncPiRuntimeApiKeys({
      runtime: runtime as { setRuntimeApiKey?(providerId: string, apiKey: string): Promise<void> },
      env,
      auth: config.auth,
    })
  }))
}

/** Dispose and clear cached Pi ModelRuntime instances (e.g. after custom endpoint changes). */
export async function invalidateCritiqueCodePiRuntimeCache(): Promise<void> {
  const pending: Promise<unknown>[] = []
  for (const byKey of modelRuntimeCacheMaps) {
    for (const entry of byKey.values()) pending.push(entry)
    byKey.clear()
  }
  await Promise.all(pending.map(async (entry) => {
    const runtime = await entry.catch(() => undefined) as { dispose?: () => Promise<void> | void } | undefined
    await runtime?.dispose?.()
  }))
}

/** Pi 1.10 default built-ins. `tools` is an exclusive allowlist; this denylist is belt-and-suspenders. */
const PI_BUILTIN_TOOL_NAMES = ['bash', 'powershell', 'edit', 'write', 'read', 'grep', 'find', 'ls']

function beforeToolCallExtension(gate: PiBeforeToolCall): {
  name: string
  hidden: true
  factory: (pi: {
    on(
      event: string,
      handler: (event: UnknownRecord) => Promise<{ block?: boolean; reason?: string; terminate?: boolean } | undefined>,
    ): void
  }) => void
} {
  return {
    name: 'critique.sh-before-tool-call',
    hidden: true,
    factory(pi) {
      pi.on('tool_call', async (event) => {
        const decision = await gate({
          tool_name: String(event.toolName ?? ''),
          ...(typeof event.toolCallId === 'string' ? { tool_call_id: event.toolCallId } : {}),
          args: event.input,
        })
        if (!decision) return undefined
        const result: { block?: boolean; reason?: string; terminate?: boolean } = {}
        if (decision.block !== undefined) result.block = decision.block
        if (decision.reason !== undefined) result.reason = decision.reason
        if (decision.terminate !== undefined) result.terminate = decision.terminate
        return Object.keys(result).length > 0 ? result : undefined
      })
    },
  }
}

function moduleRecord(value: unknown, name: string): UnknownRecord {
  if (!value || typeof value !== 'object') throw new Error(`${name} did not load a module object.`)
  return value as UnknownRecord
}

function sdkModule(value: unknown): PiSdkModule {
  const row = moduleRecord(value, 'Pi SDK')
  if (typeof row.createAgentSession !== 'function'
    || typeof row.DefaultResourceLoader !== 'function'
    || !row.SettingsManager
    || !row.SessionManager
    || typeof row.defineTool !== 'function') {
    throw new Error('Installed Pi SDK does not expose the required CritiqueCode session surface.')
  }
  return row as PiSdkModule
}

function typeBoxModule(value: unknown): TypeBoxModule {
  const row = moduleRecord(value, 'TypeBox')
  const type = row.Type as UnknownRecord | undefined
  if (!type || typeof type.Unsafe !== 'function') throw new Error('Installed TypeBox does not expose Type.Unsafe.')
  return row as TypeBoxModule
}

const DRIVER_DIR = dirname(fileURLToPath(import.meta.url))
const VENDOR_ENTRIES: Record<string, readonly string[]> = {
  '@earendil-works/pi-coding-agent': ['node_modules/@earendil-works/pi-coding-agent/dist/index.js'],
  '@earendil-works/pi-tui': [
    'node_modules/@earendil-works/pi-tui/dist/index.js',
    'node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/index.js',
  ],
  '@earendil-works/pi-ai': [
    'node_modules/@earendil-works/pi-ai/dist/index.js',
  ],
  'typebox': ['node_modules/typebox/build/index.mjs'],
}

function vendorRoots(): string[] {
  return [
    join(DRIVER_DIR, '../../packages/critique-code/.vendor'),
    join(DRIVER_DIR, '../../packages/critique-code'),
  ]
}

async function dynamicImport(specifier: string): Promise<unknown> {
  try {
    return await import(specifier)
  } catch (error) {
    const relatives = VENDOR_ENTRIES[specifier]
    if (!relatives) throw error
    for (const root of vendorRoots()) {
      for (const relative of relatives) {
        const candidate = join(root, relative)
        if (!existsSync(candidate)) continue
        return import(pathToFileURL(candidate).href)
      }
    }
    throw error
  }
}

function modelRuntimeCtor(value: unknown, name: string): ModelRuntimeCtor {
  const row = value && typeof value === 'object' ? value as UnknownRecord : undefined
  const ctor = (row?.create ? row : row?.ModelRuntime) as UnknownRecord | undefined
  if (!ctor || typeof ctor.create !== 'function') {
    throw new Error(`${name} does not expose ModelRuntime.create required for live CritiqueCode model resolution.`)
  }
  return ctor as ModelRuntimeCtor
}

function splitProviderModel(modelId: string): { provider: string; id: string } {
  const index = modelId.indexOf('/')
  if (index <= 0 || index === modelId.length - 1) {
    throw new Error(`Pi model_id must be provider/id (received ${JSON.stringify(modelId)}).`)
  }
  return { provider: modelId.slice(0, index), id: modelId.slice(index + 1) }
}

function modelFromCliResolve(value: unknown, modelId: string): unknown {
  if (value && typeof value === 'object') {
    const row = value as UnknownRecord
    if (typeof row.error === 'string' && row.error.trim()) {
      throw new Error(`Pi could not resolve model ${modelId}: ${row.error}`)
    }
    if (row.model) return row.model
    if ('error' in row || 'warning' in row) return undefined
  }
  return value
}

function runtimeCacheKey(env: NodeJS.ProcessEnv): string {
  return [
    env.CRITIQUE_CODE_HOME?.trim() || '',
    env.CRITIQUE_CODE_PI_MODEL_REFRESH === '1' ? '1' : '0',
    env.CRITIQUE_INFERENCE_BASE_URL?.trim() || '',
  ].join('|')
}

async function createConfiguredModelRuntime(ctor: ModelRuntimeCtor, env: NodeJS.ProcessEnv): Promise<unknown> {
  const { loadCritiqueCodeRuntimeConfig, critiqueCodeAuthPath } = await import('./critique-code-runtime-config.ts')
  const { writeCritiqueCodePiModelsJson, syncPiRuntimeApiKeys, critiqueInferenceProviderConfig } = await import('./critique-code-pi-providers.ts')
  const config = await loadCritiqueCodeRuntimeConfig(env)
  const modelsPath = await writeCritiqueCodePiModelsJson({
    home: config.home,
    env,
    ...(config.settings ? { settings: config.settings } : {}),
  })
  const runtime = await ctor.create({
    allowModelNetwork: env.CRITIQUE_CODE_PI_MODEL_REFRESH === '1',
    authPath: critiqueCodeAuthPath(config.home),
    modelsPath,
  })
  const row = runtime && typeof runtime === 'object' ? runtime as UnknownRecord : undefined
  if (row && typeof row.registerProvider === 'function') {
    try {
      (row.registerProvider as (id: string, config: UnknownRecord) => void)(
        'critique',
        critiqueInferenceProviderConfig(env) as unknown as UnknownRecord,
      )
    } catch {
      // Static models.json still registers Critique Inference if live overlay is unavailable.
    }
  }
  await syncPiRuntimeApiKeys({
    runtime: runtime as { setRuntimeApiKey?(providerId: string, apiKey: string): Promise<void> },
    env,
    auth: config.auth,
  })
  return runtime
}

function cachedModelRuntime(ctor: ModelRuntimeCtor, env: NodeJS.ProcessEnv): Promise<unknown> {
  let byKey = modelRuntimeCache.get(ctor)
  if (!byKey) {
    byKey = new Map()
    modelRuntimeCache.set(ctor, byKey)
    modelRuntimeCacheMaps.add(byKey)
  }
  const key = runtimeCacheKey(env)
  const cached = byKey.get(key)
  if (cached) return cached
  const created = createConfiguredModelRuntime(ctor, env).catch((error: unknown) => {
    byKey.delete(key)
    throw error
  })
  byKey.set(key, created)
  return created
}

/** Resolve a specialist model_id with Pi ModelRuntime. Never invents a stub `{ id }` model. */
export async function resolveEarendilPiModel(
  modelId: string,
  options: ResolveEarendilPiModelOptions = {},
): Promise<PiResolvedModel> {
  const env = options.env ?? process.env
  const sdk = options.load_sdk || !options.load_model_runtime
    ? moduleRecord(await (options.load_sdk ?? (() => dynamicImport('@earendil-works/pi-coding-agent')))(), 'Pi SDK')
    : undefined
  const ctor = options.load_model_runtime
    ? modelRuntimeCtor(await options.load_model_runtime(), 'Pi ModelRuntime')
    : modelRuntimeCtor(sdk, 'Pi SDK')
  const modelRuntime = await cachedModelRuntime(ctor, env)
  const runtime = moduleRecord(modelRuntime, 'Pi ModelRuntime')
  let model: unknown
  if (typeof sdk?.resolveCliModel === 'function') {
    model = modelFromCliResolve(
      (sdk.resolveCliModel as (input: { cliModel: string; modelRuntime: unknown }) => unknown)({
        cliModel: modelId,
        modelRuntime,
      }),
      modelId,
    )
  } else if (typeof runtime.getModel === 'function') {
    const { provider, id } = splitProviderModel(modelId)
    model = (runtime.getModel as (provider: string, id: string) => unknown)(provider, id)
  } else {
    throw new Error('Installed Pi SDK does not expose resolveCliModel or ModelRuntime.getModel.')
  }
  if (!model) {
    throw new Error(`Pi could not resolve model ${modelId}. Live CritiqueCode will not invent a stub model object.`)
  }
  const resolvedId = typeof (model as { id?: unknown }).id === 'string' ? (model as { id: string }).id : ''
  if (modelId.endsWith(':free') && resolvedId && !resolvedId.endsWith(':free')) {
    throw new Error(`Requested free model ${modelId} resolved to non-free model ${resolvedId}; refusing accidental paid fallback.`)
  }
  return { model, model_runtime: modelRuntime }
}

function numberFrom(...values: unknown[]): number {
  for (const value of values) {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return 0
}

function optionalNumberFrom(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (value === undefined || value === null || value === '') continue
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return undefined
}

function usageFrom(value: unknown): PiKernelUsage | null {
  if (!value || typeof value !== 'object') return null
  const row = value as UnknownRecord
  const cost = row.cost && typeof row.cost === 'object' ? row.cost as UnknownRecord : undefined
  const cacheRead = numberFrom(row.cacheRead, row.cacheReadInputTokens, row.cachedInputTokens, row.cache_read_input_tokens)
  const cacheWrite = numberFrom(row.cacheWrite, row.cacheCreationInputTokens, row.cache_creation_input_tokens)
  const explicitCost = optionalNumberFrom(cost?.total, row.costUsd, row.cost_usd)
  const usage: PiKernelUsage = {
    input_tokens: numberFrom(row.inputTokens, row.input, row.promptTokens, row.prompt_tokens),
    output_tokens: numberFrom(row.outputTokens, row.output, row.completionTokens, row.completion_tokens),
    reasoning_tokens: numberFrom(row.reasoningTokens, row.reasoning, row.reasoning_tokens),
    ...(cacheRead > 0 ? { cache_read_tokens: cacheRead } : {}),
    ...(cacheWrite > 0 ? { cache_write_tokens: cacheWrite } : {}),
    ...(explicitCost !== undefined ? { cost_usd: explicitCost } : { cost_status: 'unknown' as const }),
  }
  if (
    usage.input_tokens + usage.output_tokens + usage.reasoning_tokens === 0
    && cacheRead === 0
    && cacheWrite === 0
    && (explicitCost ?? 0) === 0
  ) return null
  return usage
}

function sameUsage(left: PiKernelUsage, right: PiKernelUsage): boolean {
  return left.input_tokens === right.input_tokens
    && left.output_tokens === right.output_tokens
    && left.reasoning_tokens === right.reasoning_tokens
    && (left.cache_read_tokens ?? 0) === (right.cache_read_tokens ?? 0)
    && (left.cache_write_tokens ?? 0) === (right.cache_write_tokens ?? 0)
    && left.cost_usd === right.cost_usd
}

function toolName(event: UnknownRecord): string {
  const tool = event.tool && typeof event.tool === 'object' ? event.tool as UnknownRecord : undefined
  return String(event.toolName ?? tool?.name ?? 'tool')
}

function toolDetail(event: UnknownRecord): string | undefined {
  const args = event.args && typeof event.args === 'object' ? event.args as UnknownRecord : undefined
  if (typeof args?.path === 'string' && args.path.trim()) return args.path.trim()
  if (typeof args?.capability === 'string' && args.capability.trim()) return args.capability.trim()
  if (typeof args?.description === 'string' && args.description.trim()) {
    const agent = typeof args.agent === 'string' && args.agent.trim() ? `${args.agent.trim()} ` : ''
    return `${agent}${args.description.trim()}`
  }
  for (const key of ['query', 'pattern', 'key']) {
    if (typeof args?.[key] === 'string' && args[key].trim()) return args[key].trim().slice(0, 240)
  }
  return undefined
}

function assistantUpdate(event: UnknownRecord): UnknownRecord | undefined {
  return event.assistantMessageEvent && typeof event.assistantMessageEvent === 'object'
    ? event.assistantMessageEvent as UnknownRecord
    : undefined
}

function messageUsage(event: UnknownRecord): unknown {
  const message = event.message && typeof event.message === 'object' ? event.message as UnknownRecord : undefined
  return message?.usage
}

function providerGenerationId(event: UnknownRecord): string | undefined {
  // A request ID identifies an outbound attempt, not a billable provider
  // generation.  Generic SDK generation counters are likewise not enough to
  // reconcile OpenRouter billing.  Accept only provider/response identities
  // that are carried by the upstream response metadata.
  const keys = ['providerGenerationId', 'provider_generation_id', 'responseId', 'response_id']
  const queue: unknown[] = [event]
  const seen = new Set<object>()
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current || typeof current !== 'object') continue
    if (seen.has(current)) continue
    seen.add(current)
    const row = current as UnknownRecord
    for (const key of keys) {
      const value = row[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    // Pi/provider adapters have used several envelopes over time. Inspect
    // metadata containers, never message text, so IDs remain authoritative
    // without scraping assistant output.
    for (const key of ['message', 'assistantMessage', 'assistant_message', 'response', 'metadata', 'usage', 'providerMetadata', 'provider_metadata']) {
      const nested = row[key]
      if (nested && typeof nested === 'object') queue.push(nested)
    }
  }
  return undefined
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => {
    if (!part || typeof part !== 'object') return ''
    const row = part as UnknownRecord
    return row.type === 'text' && typeof row.text === 'string' ? row.text : ''
  }).join('')
}

function lastAssistantMessage(session: PiSdkSession): UnknownRecord | undefined {
  return [...(session.messages ?? [])].reverse().find((message) => Boolean(
    message && typeof message === 'object' && (message as UnknownRecord).role === 'assistant',
  )) as UnknownRecord | undefined
}

function textFromUnknown(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (value && typeof value === 'object' && 'message' in value) {
    const message = (value as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message.trim()
  }
  return undefined
}

function sessionErrorText(session: PiSdkSession): string | undefined {
  const message = lastAssistantMessage(session)
  if (!message) return undefined
  const direct = textFromUnknown(message.error)
    ?? textFromUnknown(message.errorMessage)
    ?? textFromUnknown(message.error_message)
  if (direct) return direct
  const content = message.content
  if (!Array.isArray(content)) return typeof content === 'string' ? textFromUnknown(content) : undefined
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    const row = part as UnknownRecord
    const text = textFromUnknown(row.text) ?? textFromUnknown(row.error)
    if (text && (row.type === 'error' || /api key|unauthorized|401|forbidden|login/i.test(text))) return text
  }
  return undefined
}

function stopReason(session: PiSdkSession, aborted: boolean): PiKernelTurnResult['stop_reason'] {
  if (aborted) return 'aborted'
  const raw = String(lastAssistantMessage(session)?.stopReason ?? lastAssistantMessage(session)?.stop_reason ?? '')
  if (raw === 'length' || raw === 'max_tokens') return 'max_tokens'
  if (raw === 'error') return 'error'
  return 'complete'
}

class EarendilPiKernelSession implements PiKernelSession {
  readonly id: string
  readonly #session: PiSdkSession
  readonly #egress: EgressController
  #model: string
  readonly #role: PiKernelSessionRequest['role']
  readonly #resolveModel?: EarendilPiDriverOptions['resolve_model']
  readonly #listeners = new Set<(event: PiKernelEvent) => void | Promise<void>>()
  readonly #unsubscribeSdk: () => void
  #assistantText = ''
  #usage: PiKernelUsage = { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0 }
  #promptSequence = 0
  #turnStartedUsage: PiKernelUsage = { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0 }
  #turnGenerationIds = new Set<string>()
  #turnGenerationUsages: Array<{ provider_generation_id?: string; usage: PiKernelUsage; phase?: string; call_id?: `picall_${string}` }> = []
  #seenSessionEntryIds = new Set<string>()
  #turnAnonymousUsageIndex: number | undefined
  #turnUsageCaptured = false
  #turnProviderGenerationId: string | undefined
  #turnAccounting: PiProviderGeneration['accounting'] = 'unreconciled'
  #turnStartedAt = new Date().toISOString()
  #turnIndex = 0
  #aborted = false
  #closed = false
  #sessionStarted = false

  constructor(
    session: PiSdkSession,
    id: string,
    egress: EgressController,
    model: string,
    role: PiKernelSessionRequest['role'],
    resolveModel?: EarendilPiDriverOptions['resolve_model'],
  ) {
    this.#session = session
    // A resumed Pi session already contains historical compactions and warms.
    // The current run pays only for entries appended after it attached.
    for (const entry of session.sessionManager?.getEntries?.() ?? []) {
      if (entry && typeof entry === 'object' && 'id' in entry && typeof entry.id === 'string') {
        this.#seenSessionEntryIds.add(entry.id)
      }
    }
    this.id = id
    this.#egress = egress
    this.#model = model
    this.#role = role
    this.#resolveModel = resolveModel
    this.#unsubscribeSdk = session.subscribe((event) => { this.#capture(event) })
  }

  subscribe(listener: (event: PiKernelEvent) => void | Promise<void>): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #emit(event: PiKernelEvent): void {
    // A failing listener (a closed stream, a full disk) must not surface as an
    // unhandled rejection: Node would take the whole review process down.
    const shallow = event.type === 'text_delta' || event.type === 'reasoning_delta'
    for (const listener of this.#listeners) {
      try {
        const pending = listener(shallow ? { ...event } : structuredClone(event)) as unknown
        if (pending && typeof (pending as Promise<unknown>).catch === 'function') (pending as Promise<unknown>).catch(() => undefined)
      } catch { /* listener errors never break the session */ }
    }
  }

  #capture(event: UnknownRecord): void {
    const now = new Date().toISOString()
    if (event.type === 'turn_start') {
      this.#turnUsageCaptured = false
      this.#turnAnonymousUsageIndex = undefined
      return
    }
    if (event.type === 'message_start') {
      const message = event.message && typeof event.message === 'object' ? event.message as UnknownRecord : undefined
      if (message?.role === 'assistant') {
        this.#turnUsageCaptured = false
        this.#turnAnonymousUsageIndex = undefined
      }
      return
    }
    if (event.type === 'turn_end') {
      const rawTurnIndex = event.turnIndex
      const turnIndex = typeof rawTurnIndex === 'number' && Number.isInteger(rawTurnIndex) && rawTurnIndex >= 0
        ? rawTurnIndex
        : this.#turnIndex
      this.#turnIndex = turnIndex + 1
      this.#emit({ type: 'turn_end', at: now, turn_index: turnIndex })
      return
    }
    if (event.type === 'message_update') {
      const update = assistantUpdate(event)
      const kind = String(update?.type ?? '')
      if ((kind === 'thinking_delta' || kind === 'reasoning_delta') && typeof update?.delta === 'string' && update.delta) {
        this.#emit({ type: 'reasoning_delta', at: now, text: update.delta })
      }
      if (kind === 'text_delta' && typeof update?.delta === 'string') {
        this.#assistantText += update.delta
        this.#emit({ type: 'text_delta', at: now, text: update.delta })
      }
    }
    if (event.type === 'tool_execution_start') {
      const detail = toolDetail(event)
      const args = event.args && typeof event.args === 'object' ? event.args as UnknownRecord : undefined
      this.#emit({ type: 'tool_started', at: now, tool_name: toolName(event), ...(typeof args?.action === 'string' ? { tool_action: args.action } : {}), ...(typeof event.toolCallId === 'string' ? { tool_call_id: event.toolCallId } : {}), ...(detail ? { detail } : {}) })
    }
    if (event.type === 'tool_execution_end') {
      const detail = toolDetail(event)
      const durationMs = typeof event.durationMs === 'number' && Number.isFinite(event.durationMs)
        ? Math.max(0, Math.round(event.durationMs))
        : undefined
      this.#emit({
        type: 'tool_completed',
        at: now,
        tool_name: toolName(event),
        ...(typeof event.toolCallId === 'string' ? { tool_call_id: event.toolCallId } : {}),
        ...(event.isError === true ? { error: detail || 'Tool failed' } : {}),
        ...(detail ? { detail } : {}),
        ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
      })
    }
    if (event.type === 'message_end' || event.type === 'agent_end') {
      const usage = usageFrom(messageUsage(event))
      if (!usage) return
      const generationId = providerGenerationId(event)
      if (generationId) {
        if (this.#turnGenerationIds.has(generationId)) return
        // Some Pi transports emit `message_end` without response metadata and
        // only attach the provider generation ID to the later `agent_end`.
        // Upgrade that one matching anonymous observation in place instead of
        // charging it twice or leaving an otherwise reconcilable call
        // permanently unreconciled. If the usage differs, preserve both
        // observations: they may be distinct provider generations.
        const anonymous = this.#turnAnonymousUsageIndex === undefined
          ? undefined
          : this.#turnGenerationUsages[this.#turnAnonymousUsageIndex]
        if (anonymous && !anonymous.provider_generation_id && sameUsage(anonymous.usage, usage)) {
          anonymous.provider_generation_id = generationId
          this.#turnGenerationIds.add(generationId)
          this.#turnProviderGenerationId ??= generationId
          this.#turnAccounting = 'reconciled'
          this.#turnUsageCaptured = true
          return
        }
        this.#turnGenerationIds.add(generationId)
        this.#turnProviderGenerationId ??= generationId
        this.#turnAccounting = 'reconciled'
        this.#turnUsageCaptured = true
        this.#turnGenerationUsages.push({ provider_generation_id: generationId, usage: structuredClone(usage) })
      } else {
        // Pi 0.84 can emit both message_end and agent_end without a provider
        // response ID. Count the first observation once, but make the cost
        // explicitly unreconciled rather than guessing from equal tokens.
        if (this.#turnUsageCaptured) return
        this.#turnUsageCaptured = true
        this.#turnAnonymousUsageIndex = this.#turnGenerationUsages.length
        this.#turnAccounting = 'unreconciled'
        this.#turnGenerationUsages.push({ usage: structuredClone(usage) })
      }
      this.#usage = {
        input_tokens: this.#usage.input_tokens + usage.input_tokens,
        output_tokens: this.#usage.output_tokens + usage.output_tokens,
        reasoning_tokens: this.#usage.reasoning_tokens + usage.reasoning_tokens,
        ...(((this.#usage.cache_read_tokens ?? 0) + (usage.cache_read_tokens ?? 0)) > 0
          ? { cache_read_tokens: (this.#usage.cache_read_tokens ?? 0) + (usage.cache_read_tokens ?? 0) }
          : {}),
        ...(((this.#usage.cache_write_tokens ?? 0) + (usage.cache_write_tokens ?? 0)) > 0
          ? { cache_write_tokens: (this.#usage.cache_write_tokens ?? 0) + (usage.cache_write_tokens ?? 0) }
          : {}),
        ...(this.#usage.cost_usd !== undefined || usage.cost_usd !== undefined
          ? { cost_usd: (this.#usage.cost_usd ?? 0) + (usage.cost_usd ?? 0) }
          : { cost_status: 'unknown' as const }),
      }
      this.#emit({ type: 'usage', at: now, usage: structuredClone(usage), ...(generationId ? { generation_id: generationId } : {}) })
    }
  }

  #drainAppendedUsageEntries(): void {
    const entries = this.#session.sessionManager?.getEntries?.()
    if (!Array.isArray(entries)) return
    for (const raw of entries) {
      if (!raw || typeof raw !== 'object') continue
      const entry = raw as UnknownRecord
      const entryId = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : undefined
      if (!entryId || this.#seenSessionEntryIds.has(entryId)) continue
      if (entry.type !== 'compaction' && !(entry.type === 'usage' && entry.kind === 'cache_warm')) continue
      if (entry.type === 'compaction' && !entry.usage) continue
      const usage = usageFrom(entry.usage)
      if (!usage) {
        this.#seenSessionEntryIds.add(entryId)
        continue
      }
      this.#seenSessionEntryIds.add(entryId)
      const phase = entry.type === 'compaction'
        ? 'compaction'
        : (typeof entry.kind === 'string' && entry.kind.trim() ? entry.kind.trim() : 'usage')
      const callId: `picall_${string}` = `picall_${createHash('sha256').update(`${this.id}:entry:${entryId}`).digest('hex').slice(0, 24)}`
      this.#usage = {
        input_tokens: this.#usage.input_tokens + usage.input_tokens,
        output_tokens: this.#usage.output_tokens + usage.output_tokens,
        reasoning_tokens: this.#usage.reasoning_tokens + usage.reasoning_tokens,
        ...(((this.#usage.cache_read_tokens ?? 0) + (usage.cache_read_tokens ?? 0)) > 0
          ? { cache_read_tokens: (this.#usage.cache_read_tokens ?? 0) + (usage.cache_read_tokens ?? 0) }
          : {}),
        ...(((this.#usage.cache_write_tokens ?? 0) + (usage.cache_write_tokens ?? 0)) > 0
          ? { cache_write_tokens: (this.#usage.cache_write_tokens ?? 0) + (usage.cache_write_tokens ?? 0) }
          : {}),
        ...(this.#usage.cost_usd !== undefined || usage.cost_usd !== undefined
          ? { cost_usd: (this.#usage.cost_usd ?? 0) + (usage.cost_usd ?? 0) }
          : { cost_status: 'unknown' as const }),
      }
      this.#turnGenerationUsages.push({
        call_id: callId,
        phase,
        usage: structuredClone(usage),
      })
      this.#emit({ type: 'usage', at: typeof entry.timestamp === 'string' ? entry.timestamp : new Date().toISOString(), usage: structuredClone(usage) })
    }
  }

  async prompt(input: { prompt: string; signal: AbortSignal; images?: ReadonlyArray<{ type: 'image'; data: string; mimeType: string }> }): Promise<PiKernelTurnResult> {
    if (this.#closed) throw new Error('Pi SDK session is closed.')
    const onAbort = () => { void this.abort() }
    input.signal.addEventListener('abort', onAbort, { once: true })
    this.#assistantText = ''
    this.#aborted = false
    this.#promptSequence += 1
    this.#turnStartedAt = new Date().toISOString()
    this.#turnStartedUsage = structuredClone(this.#usage)
    this.#turnGenerationIds.clear()
    this.#turnGenerationUsages = []
    this.#turnAnonymousUsageIndex = undefined
    this.#turnUsageCaptured = false
    this.#turnProviderGenerationId = undefined
    this.#turnAccounting = 'unreconciled'
    this.#turnIndex = 0
    if (!this.#sessionStarted) {
      this.#sessionStarted = true
      this.#emit({ type: 'session_started', at: new Date().toISOString() })
    }
    try {
      const promptRelease = await this.#egress.release({ kind: 'model_prompt', content: input.prompt })
      if (promptRelease.content === undefined) throw new Error(`Pi model prompt egress was denied: ${promptRelease.decision.outcome}.`)
      // 'abort' never fires for a signal that was already aborted, so a turn
      // whose deadline passed before it started would otherwise run (and bill)
      // a full model call. It reports as aborted with zero usage instead.
      if (input.signal.aborted) throw new Error('Pi prompt was aborted before it started.')
      await this.#session.prompt(
        promptRelease.content,
        input.images && input.images.length > 0
          ? { images: input.images.map((image) => ({ type: 'image' as const, data: image.data, mimeType: image.mimeType })) }
          : undefined,
      )
      const message = lastAssistantMessage(this.#session)
      const rawOutput = this.#assistantText || contentText(message?.content)
      const outputRelease = await this.#egress.release({ kind: 'model_response', content: rawOutput })
      if (outputRelease.content === undefined) throw new Error(`Pi model response egress was denied: ${outputRelease.decision.outcome}.`)
      const output = outputRelease.content
      const reason = stopReason(this.#session, this.#aborted)
      if (reason === 'error') {
        this.#emit({
          type: 'session_failed',
          at: new Date().toISOString(),
          error: sessionErrorText(this.#session) ?? 'The model stopped with an error.',
        })
      } else {
        this.#emit({ type: 'session_completed', at: new Date().toISOString() })
      }
      this.#drainAppendedUsageEntries()
      const cacheReadDelta = Math.max(0, (this.#usage.cache_read_tokens ?? 0) - (this.#turnStartedUsage.cache_read_tokens ?? 0))
      const cacheWriteDelta = Math.max(0, (this.#usage.cache_write_tokens ?? 0) - (this.#turnStartedUsage.cache_write_tokens ?? 0))
      const hasKnownCost = this.#turnGenerationUsages.some((item) => item.usage.cost_usd !== undefined)
      const usage: PiKernelUsage = {
        input_tokens: Math.max(0, this.#usage.input_tokens - this.#turnStartedUsage.input_tokens),
        output_tokens: Math.max(0, this.#usage.output_tokens - this.#turnStartedUsage.output_tokens),
        reasoning_tokens: Math.max(0, this.#usage.reasoning_tokens - this.#turnStartedUsage.reasoning_tokens),
        ...(cacheReadDelta > 0 ? { cache_read_tokens: cacheReadDelta } : {}),
        ...(cacheWriteDelta > 0 ? { cache_write_tokens: cacheWriteDelta } : {}),
        ...(hasKnownCost
          ? { cost_usd: Math.max(0, (this.#usage.cost_usd ?? 0) - (this.#turnStartedUsage.cost_usd ?? 0)) }
          : { cost_status: 'unknown' as const }),
      }
      const completedAt = new Date().toISOString()
      const generations = this.#turnGenerationUsages.map((item, index): PiProviderGeneration => ({
        call_id: item.call_id ?? `picall_${createHash('sha256').update(`${this.id}:${this.#promptSequence}:${item.provider_generation_id ?? index}`).digest('hex').slice(0, 24)}`,
        session_id: this.id,
        role: this.#role,
        phase: item.phase ?? this.#role,
        provider: this.#model.split('/')[0] ?? 'unknown',
        model: this.#model,
        ...(item.provider_generation_id ? { provider_generation_id: item.provider_generation_id } : {}),
        request_started_at: this.#turnStartedAt,
        response_completed_at: completedAt,
        usage: item.usage,
        source: item.provider_generation_id ? 'provider_response' : 'sdk_message',
        accounting: item.provider_generation_id ? 'reconciled' : 'unreconciled',
      }))
      const generation = generations[0]
      return {
        output,
        usage,
        stop_reason: reason,
        ...(generation ? { generation } : {}),
        ...(generations.length > 0 ? { generations } : {}),
      }
    } catch (error) {
      if (this.#aborted || input.signal.aborted) {
        this.#drainAppendedUsageEntries()
        const cacheReadDelta = Math.max(0, (this.#usage.cache_read_tokens ?? 0) - (this.#turnStartedUsage.cache_read_tokens ?? 0))
        const cacheWriteDelta = Math.max(0, (this.#usage.cache_write_tokens ?? 0) - (this.#turnStartedUsage.cache_write_tokens ?? 0))
        const hasKnownCost = this.#turnGenerationUsages.some((item) => item.usage.cost_usd !== undefined)
        const usage: PiKernelUsage = {
          input_tokens: Math.max(0, this.#usage.input_tokens - this.#turnStartedUsage.input_tokens),
          output_tokens: Math.max(0, this.#usage.output_tokens - this.#turnStartedUsage.output_tokens),
          reasoning_tokens: Math.max(0, this.#usage.reasoning_tokens - this.#turnStartedUsage.reasoning_tokens),
          ...(cacheReadDelta > 0 ? { cache_read_tokens: cacheReadDelta } : {}),
          ...(cacheWriteDelta > 0 ? { cache_write_tokens: cacheWriteDelta } : {}),
          ...(hasKnownCost
            ? { cost_usd: Math.max(0, (this.#usage.cost_usd ?? 0) - (this.#turnStartedUsage.cost_usd ?? 0)) }
            : { cost_status: 'unknown' as const }),
        }
        const completedAt = new Date().toISOString()
        const generations: PiProviderGeneration[] = this.#turnGenerationUsages.length > 0
          ? this.#turnGenerationUsages.map((item, index): PiProviderGeneration => ({
            call_id: item.call_id ?? `picall_${createHash('sha256').update(`${this.id}:${this.#promptSequence}:aborted:${item.provider_generation_id ?? index}`).digest('hex').slice(0, 24)}`,
            session_id: this.id,
            role: this.#role,
            phase: item.phase ?? this.#role,
            provider: this.#model.split('/')[0] ?? 'unknown',
            model: this.#model,
            ...(item.provider_generation_id ? { provider_generation_id: item.provider_generation_id } : {}),
            request_started_at: this.#turnStartedAt,
            response_completed_at: completedAt,
            usage: item.usage,
            source: item.provider_generation_id ? 'provider_response' : 'sdk_message',
            accounting: item.provider_generation_id ? 'reconciled' : 'unreconciled',
          }))
          : [{
            call_id: `picall_${createHash('sha256').update(`${this.id}:${this.#promptSequence}:aborted`).digest('hex').slice(0, 24)}` as `picall_${string}`,
            session_id: this.id,
            role: this.#role,
            phase: this.#role,
            provider: this.#model.split('/')[0] ?? 'unknown',
            model: this.#model,
            ...(this.#turnProviderGenerationId ? { provider_generation_id: this.#turnProviderGenerationId } : {}),
            request_started_at: this.#turnStartedAt,
            response_completed_at: completedAt,
            usage,
            source: this.#turnProviderGenerationId ? 'provider_response' : 'sdk_message',
            accounting: this.#turnProviderGenerationId ? 'reconciled' : 'unreconciled',
          }]
        return { output: this.#assistantText, usage, stop_reason: 'aborted', generation: generations[0], generations }
      }
      this.#emit({ type: 'session_failed', at: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      input.signal.removeEventListener('abort', onAbort)
    }
  }

  async steer(prompt: string): Promise<boolean> {
    if (this.#closed) return false
    const release = await this.#egress.release({ kind: 'model_prompt', content: prompt })
    if (release.content === undefined) return false
    if (typeof this.#session.steer === 'function') {
      await this.#session.steer(release.content)
      return true
    }
    try {
      await this.#session.prompt(release.content, { streamingBehavior: 'steer' })
      return true
    } catch {
      return false
    }
  }

  async followUp(prompt: string): Promise<boolean> {
    if (this.#closed) return false
    const release = await this.#egress.release({ kind: 'model_prompt', content: prompt })
    if (release.content === undefined) return false
    if (typeof this.#session.followUp === 'function') {
      await this.#session.followUp(release.content)
      return true
    }
    try {
      await this.#session.prompt(release.content, { streamingBehavior: 'followUp' })
      return true
    } catch {
      return false
    }
  }

  setThinkingLevel(level: string): boolean {
    if (this.#closed || typeof this.#session.setThinkingLevel !== 'function') return false
    this.#session.setThinkingLevel(level)
    return true
  }

  async setModel(modelId: string): Promise<boolean> {
    if (this.#closed || typeof this.#session.setModel !== 'function' || !this.#resolveModel) return false
    const resolved = await this.#resolveModel(modelId)
    await this.#session.setModel(resolved.model)
    this.#model = modelId
    return true
  }

  async compact(instructions?: string): Promise<{ compacted: boolean; summary?: string }> {
    if (this.#closed || typeof this.#session.compact !== 'function') return { compacted: false }
    const result = await this.#session.compact(instructions) as { summary?: unknown } | undefined
    return {
      compacted: true,
      ...(typeof result?.summary === 'string' ? { summary: result.summary } : {}),
    }
  }

  setActiveTools(toolNames: string[]): boolean {
    if (this.#closed || typeof this.#session.setActiveToolsByName !== 'function') return false
    this.#session.setActiveToolsByName([...toolNames])
    return true
  }

  async abort(): Promise<void> {
    if (this.#closed || this.#aborted) return
    this.#aborted = true
    await this.#session.abort()
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#unsubscribeSdk()
    this.#session.dispose()
  }
}

/** Direct Adapter for @earendil-works/pi-coding-agent; no Pi CLI or cloud vendor required. */
export class EarendilPiDriver implements PiKernelDriver {
  readonly #options: EarendilPiDriverOptions

  constructor(options: EarendilPiDriverOptions) {
    this.#options = options
  }

  async #modules(): Promise<{ sdk: PiSdkModule; typebox?: TypeBoxModule }> {
    const [sdk, typebox] = await Promise.all([
      (this.#options.load_sdk ?? (() => dynamicImport('@earendil-works/pi-coding-agent')))(),
      this.#options.load_typebox ? this.#options.load_typebox() : Promise.resolve(undefined),
    ])
    return {
      sdk: sdkModule(sdk),
      ...(typebox ? { typebox: typeBoxModule(typebox) } : {}),
    }
  }

  async createSession(request: PiKernelSessionRequest): Promise<PiKernelSession> {
    const [{ sdk, typebox }, resolved] = await Promise.all([this.#modules(), this.#options.resolve_model(request.model)])
    const systemPromptRelease = await this.#options.egress.release({ kind: 'model_prompt', content: request.system_prompt })
    if (systemPromptRelease.content === undefined) {
      throw new Error(`Pi system prompt egress was denied: ${systemPromptRelease.decision.outcome}.`)
    }
    const settingsManager = sdk.SettingsManager.inMemory({
      compaction: { enabled: request.resources.compaction === true },
      cacheWarming: request.prompt_cache === 'enabled'
        ? (request.role === 'author' ? 'idle' : 'streaming')
        : 'off',
    })
    const codemode = resolvePiCodemodeExtension({
      sdk: sdk as unknown as UnknownRecord,
      role: request.role,
      prompt_cache: request.prompt_cache,
    })
    const extensionFactories: unknown[] = [critiqueCodeOpenRouterAttributionExtension()]
    if (codemode.enabled && codemode.extensionFactory) {
      extensionFactories.push(codemode.extensionFactory)
    }
    if (request.before_tool_call) {
      extensionFactories.push(beforeToolCallExtension(request.before_tool_call))
    }
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd: request.workspace_root,
      agentDir: request.agent_root,
      settingsManager,
      noExtensions: true,
      noSkills: request.role !== 'author' || request.resources.project_skills !== true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      noPackages: true,
      noCommands: true,
      extensionFactories,
      systemPromptOverride: () => systemPromptRelease.content!,
    })
    await resourceLoader.reload()
    const customTools = request.tools.map((tool) => sdk.defineTool({
      name: tool.name,
      label: tool.label,
      description: tool.description,
      executionMode: tool.execution_mode ?? (tool.effect === 'read' ? 'parallel' : 'sequential'),
      strict: 'prefer',
      parameters: typebox
        ? typebox.Type.Unsafe(structuredClone(tool.input_schema) as UnknownRecord)
        : structuredClone(tool.input_schema) as UnknownRecord,
      execute: async (_toolCallId: string, input: unknown) => {
        try {
          const result = await tool.execute(input)
          const release = await this.#options.egress.release({ kind: 'tool_output', content: JSON.stringify(result) })
          if (release.content === undefined) throw new Error(`Pi tool-output egress was denied: ${release.decision.outcome}.`)
          return {
            content: [{ type: 'text', text: release.content }],
            details: { egress_decision_id: release.decision.decision_id },
          }
        } catch (error) {
          const text = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().slice(0, 400)
          return {
            content: [{ type: 'text', text: text || 'Tool failed.' }],
            details: { error: true },
          }
        }
      },
    }))
    const projectedToolNames = [...request.tools.map((tool) => tool.name), ...codemode.toolNames]
    const sessionBinding = await createPiSessionManagerForRole({
      sdkSessionManager: sdk.SessionManager,
      role: request.role,
      workspace_root: request.workspace_root,
      session_id: request.session_id,
      ...(request.persistence ? { persistence: request.persistence } : {}),
    })
    const created = await sdk.createAgentSession({
      cwd: request.workspace_root,
      agentDir: request.agent_root,
      model: resolved.model,
      ...(resolved.model_runtime ? { modelRuntime: resolved.model_runtime } : {}),
      thinkingLevel: request.thinking_level
        ?? this.#options.thinking_level?.(request.role)
        ?? (request.role === 'adjudicator' || request.role === 'verifier' ? 'high' : 'medium'),
      resourceLoader,
      settingsManager,
      sessionManager: sessionBinding.sessionManager,
      noTools: 'builtin',
      tools: projectedToolNames,
      excludeTools: PI_BUILTIN_TOOL_NAMES,
      customTools,
    })
    if (request.initial_active_tools && typeof created.session.setActiveToolsByName === 'function') {
      created.session.setActiveToolsByName([...request.initial_active_tools])
    }
    return new EarendilPiKernelSession(
      created.session,
      created.session.sessionId ?? request.session_id,
      this.#options.egress,
      request.model,
      request.role,
      this.#options.resolve_model,
    )
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.#modules()
      return { ok: true, detail: 'Open-source Pi coding agent library session surface is available.' }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }
}
