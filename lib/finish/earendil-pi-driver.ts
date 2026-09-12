import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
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

type UnknownRecord = Record<string, unknown>

type PiSdkModule = {
  createAgentSession(options: UnknownRecord): Promise<{ session: PiSdkSession }>
  DefaultResourceLoader: new (options: UnknownRecord) => { reload(): Promise<void> }
  SettingsManager: { inMemory(options: UnknownRecord): unknown }
  SessionManager: { inMemory(cwd: string, options?: UnknownRecord): unknown }
  defineTool(definition: UnknownRecord): unknown
}

type PiSdkSession = {
  sessionId?: string
  messages?: unknown[]
  prompt(prompt: string, options?: { images?: Array<{ type: 'image'; data: string; mimeType: string }> }): Promise<void>
  subscribe(listener: (event: UnknownRecord) => void): () => void
  abort(): Promise<void>
  dispose(): void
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

/** Copy freshly stored API keys onto any cached Pi ModelRuntime. Call after /login. */
export async function refreshCritiqueCodePiRuntimeAuth(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { loadCritiqueCodeRuntimeConfig } = await import('./critique-code-runtime-config.ts')
  const { syncPiRuntimeApiKeys } = await import('./critique-code-pi-providers.ts')
  const config = await loadCritiqueCodeRuntimeConfig(env)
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

/** Pi 0.84.1 default built-ins. `tools` is an exclusive allowlist; this denylist is belt-and-suspenders. */
const PI_BUILTIN_TOOL_NAMES = ['bash', 'edit', 'write', 'read', 'grep', 'find', 'ls']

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
const VENDOR_ENTRY: Record<string, string> = {
  '@earendil-works/pi-coding-agent': 'node_modules/@earendil-works/pi-coding-agent/dist/index.js',
  '@earendil-works/pi-tui': 'node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/index.js',
  'typebox': 'node_modules/typebox/build/index.mjs',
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
    const relative = VENDOR_ENTRY[specifier]
    if (!relative) throw error
    for (const root of vendorRoots()) {
      const candidate = join(root, relative)
      if (!existsSync(candidate)) continue
      return import(pathToFileURL(candidate).href)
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
  return { model, model_runtime: modelRuntime }
}

function numberFrom(...values: unknown[]): number {
  for (const value of values) {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return 0
}

function usageFrom(value: unknown): PiKernelUsage | null {
  if (!value || typeof value !== 'object') return null
  const row = value as UnknownRecord
  const cost = row.cost && typeof row.cost === 'object' ? row.cost as UnknownRecord : undefined
  const usage = {
    input_tokens: numberFrom(row.inputTokens, row.input, row.promptTokens, row.prompt_tokens),
    output_tokens: numberFrom(row.outputTokens, row.output, row.completionTokens, row.completion_tokens),
    reasoning_tokens: numberFrom(row.reasoningTokens, row.reasoning, row.reasoning_tokens),
    cost_usd: numberFrom(cost?.total, row.costUsd, row.cost_usd),
  }
  if (usage.input_tokens + usage.output_tokens + usage.reasoning_tokens === 0 && usage.cost_usd === 0) return null
  return usage
}

function sameUsage(left: PiKernelUsage, right: PiKernelUsage): boolean {
  return left.input_tokens === right.input_tokens
    && left.output_tokens === right.output_tokens
    && left.reasoning_tokens === right.reasoning_tokens
    && (left.cost_usd ?? 0) === (right.cost_usd ?? 0)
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
  readonly #model: string
  readonly #role: PiKernelSessionRequest['role']
  readonly #listeners = new Set<(event: PiKernelEvent) => void | Promise<void>>()
  readonly #unsubscribeSdk: () => void
  #assistantText = ''
  #usage: PiKernelUsage = { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0 }
  #promptSequence = 0
  #turnStartedUsage: PiKernelUsage = { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cost_usd: 0 }
  #turnGenerationIds = new Set<string>()
  #turnGenerationUsages: Array<{ provider_generation_id?: string; usage: PiKernelUsage }> = []
  #turnAnonymousUsageIndex: number | undefined
  #turnUsageCaptured = false
  #turnProviderGenerationId: string | undefined
  #turnAccounting: PiProviderGeneration['accounting'] = 'unreconciled'
  #turnStartedAt = new Date().toISOString()
  #aborted = false
  #closed = false
  #sessionStarted = false

  constructor(session: PiSdkSession, id: string, egress: EgressController, model: string, role: PiKernelSessionRequest['role']) {
    this.#session = session
    this.id = id
    this.#egress = egress
    this.#model = model
    this.#role = role
    this.#unsubscribeSdk = session.subscribe((event) => { this.#capture(event) })
  }

  subscribe(listener: (event: PiKernelEvent) => void | Promise<void>): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #emit(event: PiKernelEvent): void {
    for (const listener of this.#listeners) void listener(structuredClone(event))
  }

  #capture(event: UnknownRecord): void {
    const now = new Date().toISOString()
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
      this.#emit({ type: 'tool_completed', at: now, tool_name: toolName(event), ...(typeof event.toolCallId === 'string' ? { tool_call_id: event.toolCallId } : {}), ...(event.isError === true ? { error: detail || 'Tool failed' } : {}), ...(detail ? { detail } : {}) })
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
        cost_usd: (this.#usage.cost_usd ?? 0) + (usage.cost_usd ?? 0),
      }
      this.#emit({ type: 'usage', at: now, usage: structuredClone(usage), ...(generationId ? { generation_id: generationId } : {}) })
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
    if (!this.#sessionStarted) {
      this.#sessionStarted = true
      this.#emit({ type: 'session_started', at: new Date().toISOString() })
    }
    try {
      const promptRelease = await this.#egress.release({ kind: 'model_prompt', content: input.prompt })
      if (promptRelease.content === undefined) throw new Error(`Pi model prompt egress was denied: ${promptRelease.decision.outcome}.`)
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
      const usage = {
        input_tokens: Math.max(0, this.#usage.input_tokens - this.#turnStartedUsage.input_tokens),
        output_tokens: Math.max(0, this.#usage.output_tokens - this.#turnStartedUsage.output_tokens),
        reasoning_tokens: Math.max(0, this.#usage.reasoning_tokens - this.#turnStartedUsage.reasoning_tokens),
        cost_usd: Math.max(0, (this.#usage.cost_usd ?? 0) - (this.#turnStartedUsage.cost_usd ?? 0)),
      }
      const completedAt = new Date().toISOString()
      const generations = this.#turnGenerationUsages.map((item, index): PiProviderGeneration => ({
        call_id: `picall_${createHash('sha256').update(`${this.id}:${this.#promptSequence}:${item.provider_generation_id ?? index}`).digest('hex').slice(0, 24)}`,
        session_id: this.id,
        phase: this.#role,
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
        const usage = {
          input_tokens: Math.max(0, this.#usage.input_tokens - this.#turnStartedUsage.input_tokens),
          output_tokens: Math.max(0, this.#usage.output_tokens - this.#turnStartedUsage.output_tokens),
          reasoning_tokens: Math.max(0, this.#usage.reasoning_tokens - this.#turnStartedUsage.reasoning_tokens),
          cost_usd: Math.max(0, (this.#usage.cost_usd ?? 0) - (this.#turnStartedUsage.cost_usd ?? 0)),
        }
        const generation: PiProviderGeneration = {
          call_id: `picall_${createHash('sha256').update(`${this.id}:${this.#promptSequence}:aborted`).digest('hex').slice(0, 24)}`,
          session_id: this.id,
          phase: this.#role,
          provider: this.#model.split('/')[0] ?? 'unknown',
          model: this.#model,
          ...(this.#turnProviderGenerationId ? { provider_generation_id: this.#turnProviderGenerationId } : {}),
          request_started_at: this.#turnStartedAt,
          response_completed_at: new Date().toISOString(),
          usage,
          source: this.#turnProviderGenerationId ? 'provider_response' : 'sdk_message',
          accounting: this.#turnProviderGenerationId ? 'reconciled' : 'unreconciled',
        }
        return { output: this.#assistantText, usage, stop_reason: 'aborted', generation, generations: [generation] }
      }
      this.#emit({ type: 'session_failed', at: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      input.signal.removeEventListener('abort', onAbort)
    }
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

  async #modules(): Promise<{ sdk: PiSdkModule; typebox: TypeBoxModule }> {
    const [sdk, typebox] = await Promise.all([
      (this.#options.load_sdk ?? (() => dynamicImport('@earendil-works/pi-coding-agent')))(),
      (this.#options.load_typebox ?? (() => dynamicImport('typebox')))(),
    ])
    return { sdk: sdkModule(sdk), typebox: typeBoxModule(typebox) }
  }

  async createSession(request: PiKernelSessionRequest): Promise<PiKernelSession> {
    const [{ sdk, typebox }, resolved] = await Promise.all([this.#modules(), this.#options.resolve_model(request.model)])
    const systemPromptRelease = await this.#options.egress.release({ kind: 'model_prompt', content: request.system_prompt })
    if (systemPromptRelease.content === undefined) {
      throw new Error(`Pi system prompt egress was denied: ${systemPromptRelease.decision.outcome}.`)
    }
    const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false } })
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
      extensionFactories: [critiqueCodeOpenRouterAttributionExtension()],
      systemPromptOverride: () => systemPromptRelease.content!,
    })
    await resourceLoader.reload()
    const customTools = request.tools.map((tool) => sdk.defineTool({
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: typebox.Type.Unsafe(structuredClone(tool.input_schema) as UnknownRecord),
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
    const projectedToolNames = request.tools.map((tool) => tool.name)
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
      sessionManager: sdk.SessionManager.inMemory(request.workspace_root, { id: request.session_id }),
      noTools: 'builtin',
      tools: projectedToolNames,
      excludeTools: PI_BUILTIN_TOOL_NAMES,
      customTools,
    })
    return new EarendilPiKernelSession(created.session, created.session.sessionId ?? request.session_id, this.#options.egress, request.model, request.role)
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
