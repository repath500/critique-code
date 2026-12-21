/**
 * Provider-agnostic decision interface: ask N typed questions over one
 * context, get probabilities back. No text is ever generated or parsed.
 *
 * Contract (confirmed Dec 2026 against the OpenRouter Decisions docs,
 * https://openrouter.ai/docs/guides/features/decisions-schema):
 * `POST /api/v1/decisions` with `{ model, state, questions }`, where each
 * question is `{ type: 'noul' | 'choice' | 'score', instructions, criteria }`
 * and the response carries one typed answer per question key plus a `usage`
 * object with `input_tokens`, `output_tokens` and exact `cost`.
 *
 * Errors, timeouts, refusals and malformed answers all return `null` so
 * callers fall back to deterministic behaviour. Nothing here throws.
 */

export type DecisionQuestionInput =
  | {
      id: string
      kind: 'yes_no'
      prompt: string
      criteria?: { yes?: string; no?: string }
    }
  | {
      id: string
      kind: 'choice'
      prompt: string
      /** Option key -> description. */
      options: Record<string, string>
    }
  | {
      id: string
      kind: 'score'
      prompt: string
      min: number
      max: number
      /** Rating (as string) -> anchor description. */
      anchors?: Record<string, string>
    }

export type DecisionAnswerValue = {
  questionId: string
  kind: 'yes_no' | 'choice' | 'score'
  /** yes_no: {yes,no}; choice: option keys; score: integer ratings as strings. */
  probabilities: Record<string, number>
  choice?: string
  score?: number
  /** Provider-reported confidence. Semantics vary by provider and are NOT calibrated. */
  confidence?: number
}

export type DecisionMode = 'fast' | 'accurate'

export type DecisionCallUsage = {
  model: string
  provider: string
  mode: DecisionMode
  latencyMs: number
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
}

export type DecisionResult = {
  answers: Record<string, DecisionAnswerValue>
  usage: DecisionCallUsage
  /** Aggregated usage across accurate-mode sub-requests. */
  totalUsage: DecisionCallUsage
}

export type DecisionProvider = {
  readonly providerId: string
  readonly model: string
  ask(input: {
    context: string
    questions: readonly DecisionQuestionInput[]
    signal?: AbortSignal
  }): Promise<DecisionResult | null>
}

export type DecisionProviderConfig = {
  model: string
  /**
   * `fast` reads the context once and answers every question in one request.
   * `accurate` repeats the context once per question (one request each).
   */
  mode?: DecisionMode
  /**
   * Sampling temperature. The OpenRouter Decisions schema (checked Dec 2026)
   * documents no temperature field, so adapters record it but only forward
   * it when `includeTemperature` is set. One independent Liquid benchmark
   * needed 0.33 against Liquid's own API; do not assume it applies here.
   */
  temperature?: number
  includeTemperature?: boolean
  /** Hard per-request timeout. Default 4000ms. */
  timeoutMs?: number
  /** Reject (return null) without calling when the estimated input exceeds this. Default 120_000 est. tokens. */
  maxInputTokens?: number
  /** Caller-defined decision thresholds, carried for policy layers above. */
  thresholds?: Record<string, number>
  /** Invoked once per HTTP request with exact cost/latency when reported. */
  onUsage?: (usage: DecisionCallUsage) => void | Promise<void>
  fetchFn?: typeof fetch
}

export const DEFAULT_DECISION_TIMEOUT_MS = 4_000
export const DEFAULT_DECISION_MAX_INPUT_TOKENS = 120_000
export const NEMOTRON_DECISION_MODEL = 'nvidia/nemotron-3.5-decision-8b'
export const LIQUID_DECISION_MODELS = ['liquid/d1.3', 'liquid/d1.3-ultra'] as const

const QUESTION_ID = /^[A-Za-z0-9_-]{1,64}$/

export function estimateDecisionInputTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export function isValidDecisionQuestions(questions: readonly DecisionQuestionInput[]): boolean {
  if (questions.length === 0 || questions.length > 255) return false
  const ids = new Set<string>()
  for (const question of questions) {
    if (!QUESTION_ID.test(question.id) || ids.has(question.id)) return false
    ids.add(question.id)
    if (!question.prompt.trim() || question.prompt.length > 4_000) return false
    if (question.kind === 'choice') {
      const keys = Object.keys(question.options)
      if (keys.length < 2 || keys.length > 256) return false
    }
    if (question.kind === 'score' && !(question.max > question.min)) return false
  }
  return true
}

/** Build the Decisions API `questions` object for our typed questions. */
export function buildDecisionsQuestions(
  questions: readonly DecisionQuestionInput[],
): Record<string, Record<string, unknown>> {
  const wire: Record<string, Record<string, unknown>> = {}
  for (const question of questions) {
    if (question.kind === 'yes_no') {
      wire[question.id] = {
        type: 'noul',
        instructions: question.prompt,
        ...(question.criteria?.yes || question.criteria?.no
          ? {
              criteria: {
                true: question.criteria.yes ?? 'Yes',
                false: question.criteria.no ?? 'No',
              },
            }
          : {}),
      }
    } else if (question.kind === 'choice') {
      wire[question.id] = {
        type: 'choice',
        instructions: question.prompt,
        criteria: { ...question.options },
      }
    } else {
      const criteria: string[] = []
      for (let rating = question.min; rating <= question.max; rating += 1) {
        criteria.push(question.anchors?.[String(rating)] ?? `Rating ${rating}`)
      }
      wire[question.id] = { type: 'score', instructions: question.prompt, criteria }
    }
  }
  return wire
}

function normalizeProbabilities(
  raw: Record<string, unknown>,
): Record<string, number> | null {
  const entries = Object.entries(raw)
  if (entries.length === 0 || entries.length > 256) return null
  const probabilities: Record<string, number> = {}
  let total = 0
  for (const [key, value] of entries) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return null
    probabilities[key] = value
    total += value
  }
  if (total <= 0) return null
  if (Math.abs(total - 1) > 0.05) {
    for (const key of Object.keys(probabilities)) probabilities[key] = probabilities[key]! / total
  }
  return probabilities
}

function parseScoreProbabilities(
  raw: Record<string, unknown>,
  question: Extract<DecisionQuestionInput, { kind: 'score' }>,
): Record<string, number> | null {
  const normalized = normalizeProbabilities(raw)
  if (!normalized) return null
  const keys = Object.keys(normalized)
  const ratingKeys = new Set(Array.from({ length: question.max - question.min + 1 }, (_, i) => String(question.min + i)))
  if (keys.every((key) => ratingKeys.has(key))) return normalized
  // Some providers key score probabilities by criteria index (0..n-1).
  const remapped: Record<string, number> = {}
  for (const [key, value] of Object.entries(normalized)) {
    const index = Number(key)
    if (!Number.isInteger(index) || index < 0 || index >= question.max - question.min + 1) return null
    remapped[String(question.min + index)] = value
  }
  return remapped
}

/**
 * Parse a Decisions-shaped response (`answers` + `usage`) into typed answers.
 * Tolerant of probability maps standing in for typed fields (self-hosted
 * endpoints). Returns null when any requested answer is missing/refused.
 */
export function parseDecisionsResponse(
  body: unknown,
  questions: readonly DecisionQuestionInput[],
): { answers: Record<string, DecisionAnswerValue>; inputTokens?: number; outputTokens?: number; costUsd?: number; model?: string } | null {
  if (!body || typeof body !== 'object') return null
  const root = body as Record<string, unknown>
  const answers = root.answers
  if (!answers || typeof answers !== 'object') return null
  const byId = answers as Record<string, unknown>
  const parsed: Record<string, DecisionAnswerValue> = {}
  for (const question of questions) {
    const raw = byId[question.id]
    if (!raw || typeof raw !== 'object') return null
    const answer = raw as Record<string, unknown>
    if (answer.type === 'refusal') return null
    const confidence = typeof answer.confidence === 'number' && Number.isFinite(answer.confidence)
      ? answer.confidence
      : undefined
    if (question.kind === 'yes_no') {
      let pYes: number | undefined
      if (typeof answer.noul === 'number') pYes = answer.noul
      else if (answer.probabilities && typeof answer.probabilities === 'object') {
        const probs = normalizeProbabilities(answer.probabilities as Record<string, unknown>)
        if (probs) pYes = probs.yes ?? (probs.true !== undefined ? probs.true : undefined)
      } else if (typeof answer.yes === 'number') pYes = answer.yes
      if (pYes === undefined || !Number.isFinite(pYes) || pYes < 0 || pYes > 1) return null
      parsed[question.id] = {
        questionId: question.id,
        kind: 'yes_no',
        probabilities: { yes: pYes, no: 1 - pYes },
        ...(confidence !== undefined ? { confidence } : {}),
      }
    } else if (question.kind === 'choice') {
      let probabilities: Record<string, number> | null = null
      if (answer.probabilities && typeof answer.probabilities === 'object') {
        probabilities = normalizeProbabilities(answer.probabilities as Record<string, unknown>)
      }
      const choice = typeof answer.choice === 'string' ? answer.choice : undefined
      if (!probabilities && choice) probabilities = { [choice]: 1 }
      if (!probabilities) return null
      const winner = choice ?? Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0]?.[0]
      parsed[question.id] = {
        questionId: question.id,
        kind: 'choice',
        probabilities,
        ...(winner ? { choice: winner } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
      }
    } else {
      let probabilities: Record<string, number> | null = null
      if (answer.probabilities && typeof answer.probabilities === 'object') {
        probabilities = parseScoreProbabilities(answer.probabilities as Record<string, unknown>, question)
      }
      const score = typeof answer.score === 'number' && Number.isFinite(answer.score) ? answer.score : undefined
      if (!probabilities && score !== undefined) {
        probabilities = { [String(Math.round(score))]: 1 }
      }
      if (!probabilities) return null
      const expected = score ?? Object.entries(probabilities)
        .reduce((sum, [key, value]) => sum + Number(key) * value, 0)
      parsed[question.id] = {
        questionId: question.id,
        kind: 'score',
        probabilities,
        score: expected,
        ...(confidence !== undefined ? { confidence } : {}),
      }
    }
  }
  const usage = root.usage && typeof root.usage === 'object' ? root.usage as Record<string, unknown> : {}
  return {
    answers: parsed,
    ...(typeof usage.input_tokens === 'number' ? { inputTokens: usage.input_tokens } : {}),
    ...(typeof usage.output_tokens === 'number' ? { outputTokens: usage.output_tokens } : {}),
    ...(typeof usage.cost === 'number' ? { costUsd: usage.cost } : {}),
    ...(typeof root.model === 'string' ? { model: root.model } : {}),
  }
}

async function postDecisions(input: {
  endpoint: string
  apiKey?: string
  headers?: Record<string, string>
  model: string
  context: string
  questions: readonly DecisionQuestionInput[]
  config: DecisionProviderConfig
  signal?: AbortSignal
}): Promise<{ parsed: ReturnType<typeof parseDecisionsResponse>; latencyMs: number } | null> {
  const fetchFn = input.config.fetchFn ?? fetch
  const timeoutMs = input.config.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const startedAt = Date.now()
  try {
    const onAbort = () => controller.abort()
    input.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const response = await fetchFn(input.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {}),
          ...input.headers,
        },
        body: JSON.stringify({
          model: input.model,
          state: input.context,
          questions: buildDecisionsQuestions(input.questions),
          ...(input.config.includeTemperature && input.config.temperature !== undefined
            ? { temperature: input.config.temperature }
            : {}),
        }),
        signal: controller.signal,
        redirect: 'error',
      })
      const latencyMs = Date.now() - startedAt
      if (!response.ok) return null
      const body = await response.json().catch(() => null)
      const parsed = parseDecisionsResponse(body, input.questions)
      if (!parsed) return null
      return { parsed, latencyMs }
    } finally {
      input.signal?.removeEventListener('abort', onAbort)
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Shared Decisions-API-over-HTTP provider. OpenRouter and self-hosted
 * endpoints use the same wire shape; only endpoint/auth differ.
 */
export function createDecisionsHttpProvider(input: {
  providerId: string
  endpoint: string
  apiKey?: string
  headers?: Record<string, string>
  config: DecisionProviderConfig
}): DecisionProvider {
  const config = input.config
  const mode = config.mode ?? 'fast'
  const maxInputTokens = config.maxInputTokens ?? DEFAULT_DECISION_MAX_INPUT_TOKENS
  return {
    providerId: input.providerId,
    model: config.model,
    async ask({ context, questions, signal }) {
      if (!isValidDecisionQuestions(questions)) return null
      if (estimateDecisionInputTokens(context) > maxInputTokens) return null
      const groups: Array<readonly DecisionQuestionInput[]> = mode === 'accurate'
        ? questions.map((question) => [question])
        : [questions]
      const answers: Record<string, DecisionAnswerValue> = {}
      let latencyMs = 0
      let inputTokens = 0
      let outputTokens = 0
      let costUsd = 0
      let sawTokens = false
      let sawCost = false
      for (const group of groups) {
        if (signal?.aborted) return null
        const result = await postDecisions({
          endpoint: input.endpoint,
          apiKey: input.apiKey,
          headers: input.headers,
          model: config.model,
          context,
          questions: group,
          config,
          signal,
        })
        if (!result) return null
        latencyMs += result.latencyMs
        const usage: DecisionCallUsage = {
          model: result.parsed?.model ?? config.model,
          provider: input.providerId,
          mode,
          latencyMs: result.latencyMs,
          ...(result.parsed?.inputTokens !== undefined ? { inputTokens: result.parsed.inputTokens } : {}),
          ...(result.parsed?.outputTokens !== undefined ? { outputTokens: result.parsed.outputTokens } : {}),
          ...(result.parsed?.costUsd !== undefined ? { costUsd: result.parsed.costUsd } : {}),
        }
        try { await config.onUsage?.(usage) } catch { /* usage sinks never fail the call */ }
        Object.assign(answers, result.parsed!.answers)
        if (result.parsed?.inputTokens !== undefined) { inputTokens += result.parsed.inputTokens; sawTokens = true }
        if (result.parsed?.outputTokens !== undefined) { outputTokens += result.parsed.outputTokens; sawTokens = true }
        if (result.parsed?.costUsd !== undefined) { costUsd += result.parsed.costUsd; sawCost = true }
      }
      const totalUsage: DecisionCallUsage = {
        model: config.model,
        provider: input.providerId,
        mode,
        latencyMs,
        ...(sawTokens ? { inputTokens, outputTokens } : {}),
        ...(sawCost ? { costUsd } : {}),
      }
      return { answers, usage: totalUsage, totalUsage }
    },
  }
}

export type StubDecisionProviderSpec = {
  model?: string
  /** Return answers per question id, or null to simulate failure. */
  handler?: (input: {
    context: string
    questions: readonly DecisionQuestionInput[]
  }) => Record<string, DecisionAnswerValue> | null | Promise<Record<string, DecisionAnswerValue> | null>
  /** Shorthand: question id -> probabilities (yes_no: {yes,no}). */
  answers?: Record<string, Record<string, number>>
  latencyMs?: number
  costUsd?: number
  inputTokens?: number
  outputTokens?: number
}

/** In-memory fake decision provider for tests and shadow wiring. */
export function createStubDecisionProvider(spec: StubDecisionProviderSpec = {}) {
  const calls: Array<{ context: string; questions: readonly DecisionQuestionInput[] }> = []
  const provider: DecisionProvider & { calls: typeof calls } = {
    providerId: 'stub',
    model: spec.model ?? 'stub-decision-model',
    calls,
    async ask({ context, questions }) {
      calls.push({ context, questions })
      let answers: Record<string, DecisionAnswerValue> | null = null
      if (spec.handler) {
        answers = await spec.handler({ context, questions })
      } else if (spec.answers) {
        answers = {}
        for (const question of questions) {
          const probabilities = spec.answers[question.id]
          if (!probabilities) { answers = null; break }
          answers[question.id] = {
            questionId: question.id,
            kind: question.kind,
            probabilities,
            ...(question.kind === 'choice'
              ? { choice: Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0]?.[0] }
              : {}),
            ...(question.kind === 'score'
              ? { score: Object.entries(probabilities).reduce((sum, [k, v]) => sum + Number(k) * v, 0) }
              : {}),
          }
        }
      }
      if (!answers) return null
      const usage: DecisionCallUsage = {
        model: spec.model ?? 'stub-decision-model',
        provider: 'stub',
        mode: 'fast',
        latencyMs: spec.latencyMs ?? 1,
        ...(spec.inputTokens !== undefined ? { inputTokens: spec.inputTokens } : {}),
        ...(spec.outputTokens !== undefined ? { outputTokens: spec.outputTokens } : {}),
        ...(spec.costUsd !== undefined ? { costUsd: spec.costUsd } : {}),
      }
      return { answers, usage, totalUsage: usage }
    },
  }
  return provider
}
