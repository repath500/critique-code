import {
  decisionAnswerSchema,
  type DecisionAnswer,
  type DecisionConfidence,
  type DecisionProvider,
  type DecisionQuestion,
} from '@critique/protocol'

import { normalizedEntropyConfidence, winningProbabilityConfidence } from './calibration.ts'
import {
  CANDIDATE_FEATURE_KEYS,
  DecisionAdapterError,
  canonicalDecisionJson,
  seededUniform,
  sha256Digest,
  type DecisionCandidateFeatures,
  type DecisionModelAdapter,
  type DecisionRequest,
  type DecisionResponse,
} from './types.ts'

type FetchImpl = (input: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean
  status: number
  json(): Promise<unknown>
}>

const clamp01 = (value: number): number => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0))
const now = (): number => performance.now()

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DecisionAdapterError('timeout', 'Decision call was aborted.')
}

function uniformDistribution(question: DecisionQuestion): Record<string, number> {
  const keys = question.kind === 'noul'
    ? ['yes', 'no']
    : question.kind === 'choice'
      ? Object.keys(question.options)
      : Array.from({ length: question.max - question.min + 1 }, (_, index) => String(question.min + index))
  return Object.fromEntries(keys.map((key) => [key, 1 / keys.length]))
}

function binaryAnswer(question: DecisionQuestion, provider: DecisionProvider, yes: number, confidence?: DecisionConfidence): DecisionAnswer {
  const probability = clamp01(yes)
  return decisionAnswerSchema.parse({
    question_id: question.question_id,
    kind: question.kind,
    provider,
    raw_probabilities: { yes: probability, no: 1 - probability },
    ...(confidence ? { raw_confidence: confidence } : {}),
  })
}

function abstainedAnswer(question: DecisionQuestion, provider: DecisionProvider, reason: string): DecisionAnswer {
  return decisionAnswerSchema.parse({
    question_id: question.question_id,
    kind: question.kind,
    provider,
    raw_probabilities: uniformDistribution(question),
    abstention_reason: reason,
  })
}

function featureVector(features: DecisionCandidateFeatures): number[] {
  return [
    1 / (1 + Math.max(0, Number.isFinite(features.graph_distance) ? features.graph_distance : 0)),
    clamp01(features.trait_weight),
    clamp01(features.obligation_priority),
    clamp01(features.test_coverage),
    clamp01(features.specialist_disagreement),
  ]
}

// ---------------------------------------------------------------------------
// Deterministic baseline
// ---------------------------------------------------------------------------

export type BaselineWeights = Record<(typeof CANDIDATE_FEATURE_KEYS)[number], number>

export const DEFAULT_BASELINE_WEIGHTS: BaselineWeights = {
  graph_distance: 0.3,
  trait_weight: 0.2,
  obligation_priority: 0.3,
  test_coverage: 0.1,
  specialist_disagreement: 0.1,
}

/** Pure weighted scorer over explicit candidate features. No state, no I/O, no randomness. */
export class DeterministicBaselineAdapter implements DecisionModelAdapter {
  readonly provider = 'deterministic_baseline' as const
  readonly model_revision = 'deterministic-baseline.v1'
  readonly private_code_eligible = true
  readonly egress_boundary = 'in_process' as const
  private readonly weights: BaselineWeights

  constructor(weights: Partial<BaselineWeights> = {}) {
    this.weights = { ...DEFAULT_BASELINE_WEIGHTS, ...weights }
  }

  score(features: DecisionCandidateFeatures): number {
    const vector = featureVector(features)
    const weights = CANDIDATE_FEATURE_KEYS.map((key) => Math.max(0, this.weights[key]))
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    if (total === 0) return 0.5
    return clamp01(vector.reduce((sum, value, index) => sum + value * weights[index]!, 0) / total)
  }

  async evaluate(request: DecisionRequest, signal?: AbortSignal): Promise<DecisionResponse> {
    throwIfAborted(signal)
    const started = now()
    const features = new Map((request.candidates ?? []).map((candidate) => [candidate.question_id, candidate.features]))
    const answers = request.questions.map((question) => {
      const candidate = features.get(question.question_id)
      if (question.kind !== 'noul') return abstainedAnswer(question, this.provider, 'unsupported_question_kind')
      if (!candidate) return abstainedAnswer(question, this.provider, 'missing_features')
      return binaryAnswer(question, this.provider, this.score(candidate))
    })
    return { answers, model_revision: this.model_revision, option_mapping: {}, usage: { calls: 0, duration_ms: now() - started } }
  }
}

// ---------------------------------------------------------------------------
// Statistical baseline: regularized logistic feature ranker
// ---------------------------------------------------------------------------

export type FeatureRankerWeights = { weights: number[]; bias: number }
export type FeatureRankerExample = { features: DecisionCandidateFeatures; label: 0 | 1 | boolean }
export type FeatureRankerFitOptions = { l2?: number; learning_rate?: number; epochs?: number }

const sigmoid = (value: number): number => (value >= 0 ? 1 / (1 + Math.exp(-value)) : Math.exp(value) / (1 + Math.exp(value)))

/**
 * L2-regularized logistic model over the same explicit features as the deterministic baseline,
 * so Critique can compare rules, a statistical ranker and a typed decision model on equal inputs.
 * The untrained prior roughly mirrors the deterministic ordering.
 */
export class FeatureRankerAdapter implements DecisionModelAdapter {
  readonly provider = 'feature_ranker' as const
  readonly private_code_eligible = true
  readonly egress_boundary = 'in_process' as const
  private parameters: FeatureRankerWeights

  constructor(initial?: FeatureRankerWeights) {
    this.parameters = initial
      ? { weights: [...initial.weights], bias: initial.bias }
      : { weights: [1.5, 1, 1.5, 0.5, 0.5], bias: -2.5 }
    if (this.parameters.weights.length !== CANDIDATE_FEATURE_KEYS.length) {
      throw new RangeError(`Feature ranker needs ${CANDIDATE_FEATURE_KEYS.length} weights.`)
    }
  }

  /** Changes whenever the fitted weights change, so calibration is keyed to exactly this model. */
  get model_revision(): string {
    return `feature-ranker.v1:${sha256Digest(canonicalDecisionJson(this.parameters)).slice(7, 19)}`
  }

  get fitted(): FeatureRankerWeights {
    return { weights: [...this.parameters.weights], bias: this.parameters.bias }
  }

  score(features: DecisionCandidateFeatures): number {
    const vector = featureVector(features)
    return sigmoid(vector.reduce((sum, value, index) => sum + value * this.parameters.weights[index]!, this.parameters.bias))
  }

  /** Batch gradient descent on mean log loss plus (l2/2)*|w|^2. The bias is not regularized. Starts from zero. */
  fit(examples: readonly FeatureRankerExample[], options: FeatureRankerFitOptions = {}): { loss: number; epochs: number } {
    const l2 = options.l2 ?? 0.01
    const rate = options.learning_rate ?? 0.5
    const epochs = options.epochs ?? 1_000
    if (examples.length === 0) return { loss: 0, epochs: 0 }
    const vectors = examples.map((example) => featureVector(example.features))
    const labels = examples.map((example) => Number(example.label))
    const weights = CANDIDATE_FEATURE_KEYS.map(() => 0)
    let bias = 0
    for (let epoch = 0; epoch < epochs; epoch += 1) {
      const gradient = weights.map((weight) => l2 * weight)
      let gradientBias = 0
      for (let row = 0; row < vectors.length; row += 1) {
        const vector = vectors[row]!
        const residual = sigmoid(vector.reduce((sum, value, index) => sum + value * weights[index]!, bias)) - labels[row]!
        for (let index = 0; index < weights.length; index += 1) gradient[index] = gradient[index]! + (residual * vector[index]!) / vectors.length
        gradientBias += residual / vectors.length
      }
      for (let index = 0; index < weights.length; index += 1) weights[index] = weights[index]! - rate * gradient[index]!
      bias -= rate * gradientBias
    }
    let loss = 0
    for (let row = 0; row < vectors.length; row += 1) {
      const p = Math.min(1 - 1e-12, Math.max(1e-12, sigmoid(vectors[row]!.reduce((sum, value, index) => sum + value * weights[index]!, bias))))
      loss -= labels[row]! ? Math.log(p) : Math.log(1 - p)
    }
    loss = loss / vectors.length + (l2 / 2) * weights.reduce((sum, weight) => sum + weight * weight, 0)
    this.parameters = { weights, bias }
    return { loss, epochs }
  }

  async evaluate(request: DecisionRequest, signal?: AbortSignal): Promise<DecisionResponse> {
    throwIfAborted(signal)
    const started = now()
    const features = new Map((request.candidates ?? []).map((candidate) => [candidate.question_id, candidate.features]))
    const answers = request.questions.map((question) => {
      const candidate = features.get(question.question_id)
      if (question.kind !== 'noul') return abstainedAnswer(question, this.provider, 'unsupported_question_kind')
      if (!candidate) return abstainedAnswer(question, this.provider, 'missing_features')
      return binaryAnswer(question, this.provider, this.score(candidate))
    })
    return { answers, model_revision: this.model_revision, option_mapping: {}, usage: { calls: 0, duration_ms: now() - started } }
  }
}

// ---------------------------------------------------------------------------
// Shared HTTP and typed-answer plumbing for the two decision-model providers
// ---------------------------------------------------------------------------

type ProviderQuestion = Record<string, unknown>

type PermutedQuestion = {
  provider_question: ProviderQuestion
  /** presented option key -> canonical option key. Empty for non-choice questions. */
  mapping: Record<string, string>
}

function presentedKey(index: number): string {
  return `k${String(index + 1).padStart(2, '0')}`
}

function shuffled<T>(items: readonly T[], seed: string): T[] {
  const result = [...items]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(seededUniform(seed, String(index)) * (index + 1))
    ;[result[index], result[swap]] = [result[swap]!, result[index]!]
  }
  return result
}

/**
 * Re-keys a choice question under opaque, zero-padded keys whose sorted order is the presented order,
 * with descriptions assigned in a seeded permutation. A provider that sorts keys therefore sees the
 * options in the permuted order, and key names can never carry signal.
 */
function presentQuestion(question: DecisionQuestion, seed: string | null): PermutedQuestion {
  if (question.kind === 'noul') return { provider_question: { type: 'noul', question: question.prompt }, mapping: {} }
  if (question.kind === 'score') {
    return {
      provider_question: { type: 'score', question: question.prompt, min: question.min, max: question.max, ...(question.anchors ? { anchors: question.anchors } : {}) },
      mapping: {},
    }
  }
  const canonical = Object.keys(question.options)
  if (seed === null) {
    return { provider_question: { type: 'choice', question: question.prompt, options: { ...question.options } }, mapping: Object.fromEntries(canonical.map((key) => [key, key])) }
  }
  const order = shuffled(canonical, `${seed}:${question.question_id}`)
  const options: Record<string, string> = {}
  const mapping: Record<string, string> = {}
  order.forEach((canonicalKey, index) => {
    const key = presentedKey(index)
    options[key] = question.options[canonicalKey]!
    mapping[key] = canonicalKey
  })
  return { provider_question: { type: 'choice', question: question.prompt, options }, mapping }
}

type RawProviderAnswer = { probabilities?: Record<string, number>; probability?: number; confidence?: number }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readProviderAnswer(raw: unknown): RawProviderAnswer {
  const record = asRecord(raw)
  if (!record) throw new DecisionAdapterError('malformed_output', 'Decision answer is not an object.')
  const answer: RawProviderAnswer = {}
  const probabilities = asRecord(record.probabilities)
  if (probabilities) {
    answer.probabilities = {}
    for (const [key, value] of Object.entries(probabilities)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        throw new DecisionAdapterError('malformed_output', 'Decision probabilities must be finite numbers in [0, 1].')
      }
      answer.probabilities[key] = value
    }
  }
  if (typeof record.probability === 'number' && Number.isFinite(record.probability) && record.probability >= 0 && record.probability <= 1) answer.probability = record.probability
  if (typeof record.confidence === 'number' && Number.isFinite(record.confidence) && record.confidence >= 0 && record.confidence <= 1) answer.confidence = record.confidence
  return answer
}

/** Canonical distribution for one question; throws malformed_output on anything not exactly covering the outcomes. */
function canonicalDistribution(question: DecisionQuestion, raw: RawProviderAnswer, mapping: Record<string, string>): Record<string, number> {
  let entries: Array<[string, number]>
  if (question.kind === 'noul') {
    const yes = raw.probability ?? raw.probabilities?.yes
    if (yes === undefined) throw new DecisionAdapterError('malformed_output', `No yes probability for ${question.question_id}.`)
    const no = raw.probabilities?.no
    if (no !== undefined && Math.abs(yes + no - 1) > 1e-3) throw new DecisionAdapterError('malformed_output', `Yes/no for ${question.question_id} does not sum to 1.`)
    entries = [['yes', yes], ['no', 1 - yes]]
  } else {
    const probabilities = raw.probabilities
    if (!probabilities) throw new DecisionAdapterError('malformed_output', `No distribution for ${question.question_id}.`)
    const expected = question.kind === 'choice'
      ? Object.keys(mapping)
      : Array.from({ length: question.max - question.min + 1 }, (_, index) => String(question.min + index))
    const received = Object.keys(probabilities)
    if (received.length !== expected.length || !expected.every((key) => key in probabilities)) {
      throw new DecisionAdapterError('malformed_output', `Distribution keys for ${question.question_id} do not match the question.`)
    }
    entries = expected.map((key): [string, number] => [question.kind === 'choice' ? mapping[key]! : key, probabilities[key]!])
  }
  const total = entries.reduce((sum, [, value]) => sum + value, 0)
  if (Math.abs(total - 1) > 1e-3) throw new DecisionAdapterError('malformed_output', `Distribution for ${question.question_id} sums to ${total}.`)
  return Object.fromEntries(entries.map(([key, value]) => [key, value / total]))
}

async function postJson(fetchImpl: FetchImpl, url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal | undefined): Promise<Record<string, unknown>> {
  throwIfAborted(signal)
  let response: Awaited<ReturnType<FetchImpl>>
  try {
    response = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal })
  } catch (error) {
    if (signal?.aborted || (error as Error)?.name === 'AbortError') throw new DecisionAdapterError('timeout', 'Decision call was aborted.')
    throw new DecisionAdapterError('provider_error', 'Decision provider request failed.')
  }
  if (!response.ok) {
    throw new DecisionAdapterError(response.status === 413 ? 'overlength' : 'provider_error', `Decision provider responded with HTTP ${response.status}.`)
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new DecisionAdapterError('malformed_output', 'Decision provider returned invalid JSON.')
  }
  const record = asRecord(payload)
  if (!record) throw new DecisionAdapterError('malformed_output', 'Decision provider returned a non-object payload.')
  return record
}

function usageInputTokens(payload: Record<string, unknown>): number | undefined {
  const usage = asRecord(payload.usage)
  const tokens = usage?.input_tokens
  return typeof tokens === 'number' && Number.isInteger(tokens) && tokens >= 0 ? tokens : undefined
}

function readAnswerMap(payload: Record<string, unknown>): Record<string, unknown> {
  const answers = asRecord(payload.answers)
  if (!answers) throw new DecisionAdapterError('malformed_output', 'Decision response has no answers map.')
  return answers
}

function assertRevision(pinned: string, reported: unknown): void {
  if (reported !== undefined && reported !== pinned) {
    throw new DecisionAdapterError('unknown_revision', `Provider reported revision ${String(reported)}, expected ${pinned}.`)
  }
}

// ---------------------------------------------------------------------------
// Gemini Decision 2
// ---------------------------------------------------------------------------

export type GeminiDecision2Options = {
  apiKey: string
  baseUrl?: string
  /** Observed model version to pin. A response reporting a different version is rejected. */
  model_revision?: string
  /** True only for an approved paid endpoint under data terms that permit private code. */
  approved_paid_endpoint?: boolean
  input_price_per_million_usd?: number
  fetchImpl?: FetchImpl
}

export class GeminiDecision2Adapter implements DecisionModelAdapter {
  readonly provider = 'gemini_decision_2' as const
  readonly model_revision: string
  readonly private_code_eligible: boolean
  readonly egress_boundary = 'network' as const
  private readonly options: GeminiDecision2Options
  private readonly fetchImpl: FetchImpl

  constructor(options: GeminiDecision2Options) {
    this.options = options
    this.model_revision = options.model_revision ?? 'gemini-decision-2'
    this.private_code_eligible = options.approved_paid_endpoint === true
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchImpl)
  }

  async evaluate(request: DecisionRequest, signal?: AbortSignal): Promise<DecisionResponse> {
    if (!this.options.apiKey) throw new DecisionAdapterError('provider_error', 'Gemini Decision 2 API key is not configured.')
    const started = now()
    // Gemini sorts choice keys, so every choice gets a seeded key-to-description permutation.
    const presented = new Map(request.questions.map((question) => [question.question_id, presentQuestion(question, request.packet_digest)]))
    const url = `${(this.options.baseUrl ?? 'https://generativelanguage.googleapis.com').replace(/\/+$/, '')}/v1beta/decisions`
    const payload = await postJson(this.fetchImpl, url, { 'x-goog-api-key': this.options.apiKey }, {
      model: 'gemini-decision-2',
      input: request.state,
      questions: Object.fromEntries(request.questions.map((question) => [question.question_id, presented.get(question.question_id)!.provider_question])),
    }, signal)
    assertRevision(this.model_revision, payload.model_version)
    const raw = readAnswerMap(payload)
    const answers: DecisionAnswer[] = []
    const optionMapping: Record<string, Record<string, string>> = {}
    for (const question of request.questions) {
      const mapping = presented.get(question.question_id)!.mapping
      if (question.kind === 'choice') optionMapping[question.question_id] = mapping
      const providerAnswer = readProviderAnswer(raw[question.question_id])
      const distribution = canonicalDistribution(question, providerAnswer, mapping)
      const values = Object.values(distribution)
      // Gemini semantics: winning probability for choice, the larger side for yes/no, dispersion for score.
      const confidence: DecisionConfidence | undefined = question.kind === 'choice'
        ? { value: providerAnswer.confidence ?? winningProbabilityConfidence(values), semantics: 'winning_probability' }
        : question.kind === 'noul'
          ? { value: providerAnswer.confidence ?? winningProbabilityConfidence(values), semantics: 'larger_probability' }
          : providerAnswer.confidence === undefined ? undefined : { value: providerAnswer.confidence, semantics: 'dispersion' }
      answers.push(parseAnswer({
        question_id: question.question_id,
        kind: question.kind,
        provider: this.provider,
        raw_probabilities: distribution,
        ...(confidence ? { raw_confidence: confidence } : {}),
      }))
    }
    const inputTokens = usageInputTokens(payload)
    const price = this.options.input_price_per_million_usd ?? 0.1
    return {
      answers,
      model_revision: this.model_revision,
      option_mapping: optionMapping,
      usage: {
        calls: 1,
        duration_ms: now() - started,
        ...(inputTokens === undefined ? {} : { input_tokens: inputTokens, cost_usd: (inputTokens * price) / 1_000_000 }),
      },
    }
  }
}

function parseAnswer(value: unknown): DecisionAnswer {
  const result = decisionAnswerSchema.safeParse(value)
  if (!result.success) throw new DecisionAdapterError('malformed_output', 'Decision answer failed protocol validation.')
  return result.data
}

// ---------------------------------------------------------------------------
// D3-Ultra (local or self-hosted)
// ---------------------------------------------------------------------------

export type D3UltraOptions = {
  /** URL of the self-hosted JSON endpoint wrapping `model.system_one(state=..., questions=...)`. */
  endpoint: string
  /** Pinned release (for example a commit hash). A response reporting anything else is rejected. */
  model_revision: string
  headers?: Record<string, string>
  /** Average choice questions over this many option permutations (default 1, no averaging). Counted in usage.calls. */
  permutations?: number
  fetchImpl?: FetchImpl
}

export class D3UltraAdapter implements DecisionModelAdapter {
  readonly provider = 'd3_ultra' as const
  readonly model_revision: string
  readonly private_code_eligible = true
  readonly egress_boundary = 'network' as const
  private readonly options: D3UltraOptions
  private readonly fetchImpl: FetchImpl

  constructor(options: D3UltraOptions) {
    if (!options.model_revision) throw new RangeError('D3-Ultra requires a pinned model_revision.')
    this.options = options
    this.model_revision = options.model_revision
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchImpl)
  }

  async evaluate(request: DecisionRequest, signal?: AbortSignal): Promise<DecisionResponse> {
    const started = now()
    const hasChoice = request.questions.some((question) => question.kind === 'choice')
    const passes = hasChoice ? Math.max(1, Math.floor(this.options.permutations ?? 1)) : 1
    const sums = new Map<string, Record<string, number>>()
    const providerConfidence = new Map<string, number>()
    const mappings: Record<string, Record<string, string>> = {}
    let inputTokens: number | undefined
    for (let pass = 0; pass < passes; pass += 1) {
      // Pass 0 keeps canonical keys; later passes permute the descriptions across opaque keys.
      const seed = pass === 0 ? null : `${request.packet_digest}:pass${pass}`
      const presented = new Map(request.questions.map((question) => [question.question_id, presentQuestion(question, seed)]))
      const payload = await postJson(this.fetchImpl, this.options.endpoint, this.options.headers ?? {}, {
        method: 'system_one',
        model_revision: this.model_revision,
        state: request.state,
        questions: Object.fromEntries(request.questions.map((question) => [question.question_id, presented.get(question.question_id)!.provider_question])),
      }, signal)
      assertRevision(this.model_revision, payload.model_revision)
      const raw = readAnswerMap(payload)
      const tokens = usageInputTokens(payload)
      if (tokens !== undefined) inputTokens = (inputTokens ?? 0) + tokens
      for (const question of request.questions) {
        const mapping = presented.get(question.question_id)!.mapping
        if (question.kind === 'choice' && pass === 0) mappings[question.question_id] = mapping
        const providerAnswer = readProviderAnswer(raw[question.question_id])
        const distribution = canonicalDistribution(question, providerAnswer, mapping)
        const sum = sums.get(question.question_id) ?? Object.fromEntries(Object.keys(distribution).map((key) => [key, 0]))
        for (const [key, value] of Object.entries(distribution)) sum[key] = (sum[key] ?? 0) + value / passes
        sums.set(question.question_id, sum)
        if (providerAnswer.confidence !== undefined) providerConfidence.set(question.question_id, providerAnswer.confidence)
      }
    }
    const answers = request.questions.map((question) => {
      const distribution = sums.get(question.question_id)!
      // D3 semantics: 1 - H(p)/log K. Averaged distributions are always recomputed; a lone pass may keep the provider's own value.
      const confidenceValue = passes === 1 && providerConfidence.has(question.question_id)
        ? providerConfidence.get(question.question_id)!
        : normalizedEntropyConfidence(Object.values(distribution))
      return parseAnswer({
        question_id: question.question_id,
        kind: question.kind,
        provider: this.provider,
        raw_probabilities: distribution,
        raw_confidence: { value: confidenceValue, semantics: 'normalized_entropy' },
      })
    })
    return {
      answers,
      model_revision: this.model_revision,
      option_mapping: mappings,
      usage: { calls: passes, duration_ms: now() - started, ...(inputTokens === undefined ? {} : { input_tokens: inputTokens }) },
    }
  }
}
