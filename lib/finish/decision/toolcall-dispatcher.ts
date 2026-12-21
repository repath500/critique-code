import type { CritiqueCodeReviewRoute } from '@critique/protocol'

/**
 * ScaleDown Toolcall dispatcher.
 *
 * ScaleDown (`scaledown/toolcall`, `scaledown/toolcall-fast` capped at 100k
 * input tokens) is a constrained-decoding model on OpenRouter chat
 * completions: it emits exactly ONE schema-valid tool call with `content`
 * null, never streams, never runs tools, and can NEVER decline
 * (https://docs.scaledown.ai/api-reference/toolcall-overview). Every call
 * therefore includes a synthetic `no_action` tool and is preceded by a
 * deterministic pre-gate that skips the provider entirely when nothing is
 * eligible. On error, timeout or an invalid choice the dispatcher falls
 * back to the deterministic plan derived from the route.
 *
 * Modes: `shadow` (default) records the model's proposal and returns the
 * deterministic plan; `active` returns (and optionally executes) the
 * model's bounded pick sequence.
 */
export type ToolcallToolDef = {
  name: string
  description: string
  /** JSON Schema for the tool arguments. */
  parameters: Record<string, unknown>
  /** Check-runner capability this tool maps to, when it is a check. */
  capability?: string
  /** Review lens this tool belongs to, when it is a lens/agent. */
  lens?: string
  /** How many times the loop may pick this tool. Default 1 (Infinity if reusable). */
  maxUses?: number
  reusable?: boolean
}

export type ToolcallPick = {
  name: string
  arguments: Record<string, unknown>
  latencyMs?: number
  costUsd?: number
  inputTokens?: number
  outputTokens?: number
}

export type ToolcallProvider = {
  readonly providerId: string
  readonly model: string
  call(input: {
    context: string
    tools: readonly ToolcallToolDef[]
    attempted: readonly ToolcallDispatchStep[]
  }): Promise<ToolcallPick | null>
}

export type ToolcallDispatchStep = {
  tool: string
  arguments: Record<string, unknown>
  source: 'toolcall' | 'deterministic' | 'fallback'
}

export const NO_ACTION_TOOL_NAME = 'no_action'
const STOP_TOOL_NAMES = new Set([NO_ACTION_TOOL_NAME, 'stop'])

export const NO_ACTION_TOOL: ToolcallToolDef = {
  name: NO_ACTION_TOOL_NAME,
  description: 'Stop dispatching. Choose this when no further check or agent run is needed.',
  parameters: {
    type: 'object',
    properties: { reason: { type: 'string' } },
    additionalProperties: false,
  },
}

export type ToolcallDispatchResult = {
  mode: 'shadow' | 'active'
  applied: boolean
  steps: ToolcallDispatchStep[]
  /** Model proposal in shadow mode, or the offending partial plan on fallback. */
  proposal?: ToolcallDispatchStep[]
  stoppedByModel: boolean
  fallbackReason?: string
  stopReason?: string
  usage: { calls: number; costUsd?: number; inputTokens?: number; outputTokens?: number; latencyMs: number }
  executed?: Array<{ tool: string; arguments: Record<string, unknown>; resultSummary: string }>
}

export const TOOLCALL_MAX_STEPS_HARD_CAP = 16
export const TOOLCALL_DEFAULT_MAX_STEPS = 8

function toolMaxUses(tool: ToolcallToolDef, maxSteps: number): number {
  if (tool.maxUses !== undefined) return Math.max(0, Math.trunc(tool.maxUses))
  return tool.reusable ? maxSteps : 1
}

/** Deterministic eligibility: route availability, lens membership, use counts. */
export function eligibleToolcallTools(input: {
  route: CritiqueCodeReviewRoute
  tools: readonly ToolcallToolDef[]
  usedCounts: ReadonlyMap<string, number>
  maxSteps: number
}): ToolcallToolDef[] {
  const unavailable: Set<string> = new Set(
    input.route.prechecks
      .filter((precheck) => precheck.availability === 'unavailable')
      .map((precheck) => precheck.capability),
  )
  return input.tools.filter((tool) => {
    if (STOP_TOOL_NAMES.has(tool.name)) return false
    if (tool.capability && unavailable.has(tool.capability)) return false
    if (tool.lens && input.route.lenses.length > 0 && !(input.route.lenses as readonly string[]).includes(tool.lens)) return false
    return (input.usedCounts.get(tool.name) ?? 0) < toolMaxUses(tool, input.maxSteps)
  })
}

/** The existing deterministic plan: available prechecks first, then routed lenses. */
export function buildDeterministicToolcallPlan(input: {
  route: CritiqueCodeReviewRoute
  tools: readonly ToolcallToolDef[]
}): ToolcallDispatchStep[] {
  const eligible = eligibleToolcallTools({
    route: input.route, tools: input.tools, usedCounts: new Map(), maxSteps: TOOLCALL_MAX_STEPS_HARD_CAP,
  })
  const ordered: ToolcallToolDef[] = []
  const seen = new Set<string>()
  const push = (tool: ToolcallToolDef | undefined) => {
    if (tool && !seen.has(tool.name)) { seen.add(tool.name); ordered.push(tool) }
  }
  for (const precheck of input.route.prechecks) {
    if (precheck.availability === 'available') push(eligible.find((tool) => tool.capability === precheck.capability))
  }
  for (const lens of input.route.lenses) {
    push(eligible.find((tool) => tool.lens === lens))
  }
  for (const tool of eligible) push(tool)
  return ordered.map((tool) => ({ tool: tool.name, arguments: {}, source: 'deterministic' as const }))
}

function valueMatchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'integer': return Number.isInteger(value)
    case 'boolean': return typeof value === 'boolean'
    case 'array': return Array.isArray(value)
    case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value)
    default: return true
  }
}

/** Minimal JSON-Schema argument check: required fields, declared types, no extras when closed. */
export function validateToolcallArguments(
  tool: ToolcallToolDef,
  args: Record<string, unknown>,
): boolean {
  const schema = tool.parameters as {
    required?: string[]
    properties?: Record<string, { type?: string }>
    additionalProperties?: boolean
  }
  for (const required of schema.required ?? []) {
    if (!(required in args)) return false
  }
  for (const [key, value] of Object.entries(args)) {
    const declared = schema.properties?.[key]
    if (!declared) {
      if (schema.additionalProperties === false) return false
      continue
    }
    if (declared.type && !valueMatchesType(value, declared.type)) return false
  }
  return true
}

export type ToolcallDispatchConfig = {
  maxSteps?: number
  onUsage?: (usage: ToolcallDispatchResult['usage'] & { model: string }) => void | Promise<void>
}

export async function dispatchToolcallRouting(input: {
  route: CritiqueCodeReviewRoute
  tools: readonly ToolcallToolDef[]
  provider: ToolcallProvider | null
  mode?: 'shadow' | 'active'
  context?: string
  config?: ToolcallDispatchConfig
  /** Active-mode execution; results feed back into the next pick's context. Never called in shadow mode. */
  execute?: (step: { tool: string; arguments: Record<string, unknown> }) => Promise<unknown>
}): Promise<ToolcallDispatchResult> {
  const mode = input.mode ?? 'shadow'
  const maxSteps = Math.max(
    0,
    Math.min(TOOLCALL_MAX_STEPS_HARD_CAP, Math.trunc(input.config?.maxSteps ?? TOOLCALL_DEFAULT_MAX_STEPS)),
  )
  const deterministic = buildDeterministicToolcallPlan({ route: input.route, tools: input.tools })
  const usage: ToolcallDispatchResult['usage'] = { calls: 0, latencyMs: 0 }
  const finish = (result: ToolcallDispatchResult): ToolcallDispatchResult => result
  if (!input.provider) {
    return finish({
      mode, applied: false, steps: deterministic.map((s) => ({ ...s, source: 'deterministic' })),
      stoppedByModel: false, fallbackReason: 'toolcall_provider_unavailable', usage,
    })
  }
  if (maxSteps === 0) {
    return finish({
      mode, applied: false, steps: deterministic.map((s) => ({ ...s, source: 'deterministic' })),
      stoppedByModel: false, stopReason: 'max_steps_zero', usage,
    })
  }

  let context = input.context ?? ''
  const usedCounts = new Map<string, number>()
  const proposal: ToolcallDispatchStep[] = []
  const executed: NonNullable<ToolcallDispatchResult['executed']> = []
  let stoppedByModel = false
  let stopReason: string | undefined
  let fallbackReason: string | undefined

  for (let stepIndex = 0; stepIndex < maxSteps; stepIndex += 1) {
    // Deterministic pre-gate: no eligible tool -> no provider call at all.
    const eligible = eligibleToolcallTools({
      route: input.route, tools: input.tools, usedCounts, maxSteps,
    })
    if (eligible.length === 0) {
      stopReason = 'no_eligible_tools'
      break
    }
    usage.calls += 1
    let pick: ToolcallPick | null
    try {
      pick = await input.provider.call({
        context: context
          ? `${context}\nAlready dispatched: ${proposal.map((s) => s.tool).join(', ') || '(none)'}`
          : `Already dispatched: ${proposal.map((s) => s.tool).join(', ') || '(none)'}`,
        tools: [...eligible, NO_ACTION_TOOL],
        attempted: proposal,
      })
    } catch {
      pick = null
    }
    if (pick) {
      usage.latencyMs += pick.latencyMs ?? 0
      if (pick.costUsd !== undefined) usage.costUsd = (usage.costUsd ?? 0) + pick.costUsd
      if (pick.inputTokens !== undefined) usage.inputTokens = (usage.inputTokens ?? 0) + pick.inputTokens
      if (pick.outputTokens !== undefined) usage.outputTokens = (usage.outputTokens ?? 0) + pick.outputTokens
      try { await input.config?.onUsage?.({ ...usage, model: input.provider.model }) } catch { /* sinks never fail dispatch */ }
    }
    if (!pick) {
      fallbackReason = 'provider_error_or_timeout'
      break
    }
    if (STOP_TOOL_NAMES.has(pick.name)) {
      stoppedByModel = true
      break
    }
    const tool = eligible.find((candidate) => candidate.name === pick.name)
    if (!tool || !validateToolcallArguments(tool, pick.arguments ?? {})) {
      fallbackReason = 'invalid_tool_choice'
      break
    }
    const step: ToolcallDispatchStep = { tool: tool.name, arguments: pick.arguments ?? {}, source: 'toolcall' }
    proposal.push(step)
    usedCounts.set(tool.name, (usedCounts.get(tool.name) ?? 0) + 1)
    if (mode === 'active' && input.execute) {
      try {
        const output = await input.execute({ tool: step.tool, arguments: step.arguments })
        const summary = (typeof output === 'string' ? output : JSON.stringify(output ?? null)).slice(0, 2_000)
        executed.push({ tool: step.tool, arguments: step.arguments, resultSummary: summary })
        context = `${context}\n[tool ${step.tool} result] ${summary}`
      } catch {
        fallbackReason = 'tool_execution_failed'
        break
      }
    }
    if (stepIndex === maxSteps - 1) stopReason = 'max_steps_reached'
  }

  const deterministicAsFallback = (): ToolcallDispatchStep[] => {
    if (executed.length === 0) {
      return deterministic.map((s) => ({ ...s, source: 'fallback' as const }))
    }
    const used = new Set(proposal.map((s) => s.tool))
    return [
      ...proposal,
      ...deterministic
        .filter((s) => !used.has(s.tool))
        .map((s) => ({ ...s, source: 'fallback' as const })),
    ]
  }

  if (fallbackReason) {
    return finish({
      mode,
      applied: mode === 'active' && executed.length > 0,
      steps: deterministicAsFallback(),
      ...(proposal.length ? { proposal } : {}),
      stoppedByModel,
      fallbackReason,
      usage,
      ...(executed.length ? { executed } : {}),
    })
  }
  if (mode === 'shadow') {
    return finish({
      mode,
      applied: false,
      steps: deterministic.map((s) => ({ ...s, source: 'deterministic' })),
      proposal,
      stoppedByModel,
      stopReason,
      usage,
    })
  }
  return finish({
    mode,
    applied: true,
    steps: proposal,
    stoppedByModel,
    stopReason,
    usage,
    ...(executed.length ? { executed } : {}),
  })
}

export type ScaleDownToolcallConfig = {
  apiKey: string
  /** `scaledown/toolcall` (default) or `scaledown/toolcall-fast` (100k input cap). */
  model?: string
  baseUrl?: string
  timeoutMs?: number
  maxInputTokens?: number
  fetchFn?: typeof fetch
}

/**
 * ScaleDown adapter over OpenRouter chat completions. Confirmed shape
 * (https://docs.scaledown.ai/api-reference/toolcall-overview): exactly one
 * `tool_calls` entry, `content` null, schema-valid arguments, no streaming.
 * Sampling params are accepted but ignored server-side, so none are sent.
 * Any deviation (timeout, non-2xx, missing/invalid tool call, oversized
 * input for the fast model) returns null and the caller falls back.
 */
export function createScaleDownToolcallProvider(config: ScaleDownToolcallConfig): ToolcallProvider {
  const model = config.model ?? 'scaledown/toolcall'
  const baseUrl = (config.baseUrl ?? 'https://openrouter.ai/api/v1').replace(/\/$/, '')
  const timeoutMs = config.timeoutMs ?? 5_000
  const maxInputTokens = config.maxInputTokens
  return {
    providerId: 'scaledown-toolcall',
    model,
    async call({ context, tools }) {
      if (maxInputTokens !== undefined && Math.ceil(context.length / 4) > maxInputTokens) return null
      const fetchFn = config.fetchFn ?? fetch
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const startedAt = Date.now()
      try {
        const response = await fetchFn(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.apiKey}`,
            'content-type': 'application/json',
            'http-referer': 'https://critique.sh',
            'x-title': 'critique.sh',
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: 'Pick the single next tool to run, or no_action to stop.' },
              { role: 'user', content: context },
            ],
            tools: tools.map((tool) => ({
              type: 'function',
              function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            })),
            tool_choice: 'auto',
          }),
          signal: controller.signal,
          redirect: 'error',
        })
        const latencyMs = Date.now() - startedAt
        if (!response.ok) return null
        const body = await response.json().catch(() => null) as {
          choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: unknown; arguments?: unknown } }> } }>
          usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; cost?: unknown }
        } | null
        const toolCall = body?.choices?.[0]?.message?.tool_calls?.[0]?.function
        if (!toolCall || typeof toolCall.name !== 'string') return null
        let args: Record<string, unknown> = {}
        if (typeof toolCall.arguments === 'string' && toolCall.arguments.trim()) {
          const parsed = JSON.parse(toolCall.arguments) as unknown
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
          args = parsed as Record<string, unknown>
        }
        return {
          name: toolCall.name,
          arguments: args,
          latencyMs,
          ...(typeof body?.usage?.cost === 'number' ? { costUsd: body.usage.cost } : {}),
          ...(typeof body?.usage?.prompt_tokens === 'number' ? { inputTokens: body.usage.prompt_tokens } : {}),
          ...(typeof body?.usage?.completion_tokens === 'number' ? { outputTokens: body.usage.completion_tokens } : {}),
        }
      } catch {
        return null
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
