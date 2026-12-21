import { randomUUID } from 'node:crypto'

import {
  DECISION_EVENT_SCHEMA_VERSION,
  decisionAnswerSchema,
  decisionEventSchema,
  decisionPolicyConfigSchema,
  type DecisionAnswer,
  type DecisionConfidence,
  type DecisionDistribution,
  type DecisionEvent,
  type DecisionFallbackReason,
  type DecisionPolicyConfig,
  type DecisionQuestion,
  type DecisionStage,
} from '@critique/protocol'

import { CalibrationTable } from './calibration.ts'
import { DecisionCache, optionMappingDigest, type DecisionCacheKeyParts } from './event-store.ts'
import {
  DecisionAdapterError,
  canonicalDecisionJson,
  estimateTokens,
  seededUniform,
  sha256Digest,
  type DecisionCandidateFeatures,
  type DecisionEventStore,
  type DecisionModelAdapter,
  type DecisionRequest,
  type DecisionResponse,
} from './types.ts'

// ---------------------------------------------------------------------------
// Bundle optimizer
// ---------------------------------------------------------------------------

export const MAX_BUNDLE_CANDIDATES = 16

export type BundleCandidate = {
  id: string
  cost_units: number
  /** Expected reduction in decision loss if this check runs alone. */
  expected_loss_reduction: number
  time_ms?: number
  /** Candidates in one group observe overlapping evidence: later picks are discounted. */
  overlap_group?: string
  /** Every id here must already be complete or be in the same bundle. */
  requires_ids?: string[]
}

export type BundleOptions = {
  /** Ids of checks that have already run, satisfying prerequisites. */
  completed_ids?: string[]
  /** Multiplier applied for each earlier pick inside the same overlap group (default 0.5). */
  overlap_discount?: number
}

export type BundleSelection = {
  /** Run order: prerequisites first, then by discounted value. */
  selected_ids: string[]
  total_value: number
  total_cost_units: number
  total_time_ms: number
  /** Value each selected id contributes after overlap discounting. */
  discounted_values: Record<string, number>
}

const TOLERANCE = 1e-12

function discountedValues(chosen: BundleCandidate[], discount: number): Map<string, number> {
  const seen = new Map<string, number>()
  const values = new Map<string, number>()
  for (const candidate of [...chosen].sort((left, right) => right.expected_loss_reduction - left.expected_loss_reduction)) {
    const group = candidate.overlap_group
    const earlier = group === undefined ? 0 : (seen.get(group) ?? 0)
    values.set(candidate.id, candidate.expected_loss_reduction * discount ** earlier)
    if (group !== undefined) seen.set(group, earlier + 1)
  }
  return values
}

/**
 * Exact enumeration of feasible bundles (at most 16 candidates) under remaining units and optional time.
 * Picks the highest total discounted benefit, not the best benefit per unit: with eight units, one
 * eight-unit check worth 0.30 beats a lone three-unit check worth 0.18, yet two independent
 * three-unit checks worth 0.34 together beat the eight-unit check.
 */
export function selectOptimalBundle(
  candidates: readonly BundleCandidate[],
  remainingBudgetUnits: number,
  maxTimeMs?: number,
  options: BundleOptions = {},
): BundleSelection {
  if (candidates.length > MAX_BUNDLE_CANDIDATES) {
    throw new RangeError(`Exact bundle selection supports at most ${MAX_BUNDLE_CANDIDATES} candidates (got ${candidates.length}).`)
  }
  const ids = new Set<string>()
  for (const candidate of candidates) {
    if (ids.has(candidate.id)) throw new RangeError(`Duplicate bundle candidate id ${candidate.id}.`)
    ids.add(candidate.id)
    if (!(candidate.cost_units >= 0) || !Number.isFinite(candidate.cost_units)) throw new RangeError(`Candidate ${candidate.id} needs a finite non-negative cost.`)
  }
  const completed = new Set(options.completed_ids ?? [])
  const discount = options.overlap_discount ?? 0.5
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]))

  // A candidate is only schedulable if every prerequisite is done, or itself schedulable (and the chain is acyclic).
  const schedulable = new Map<string, boolean>()
  const visiting = new Set<string>()
  const canSchedule = (id: string): boolean => {
    const known = schedulable.get(id)
    if (known !== undefined) return known
    if (visiting.has(id)) return false
    visiting.add(id)
    const result = (byId.get(id)?.requires_ids ?? []).every((required) => completed.has(required) || (byId.has(required) && canSchedule(required)))
    visiting.delete(id)
    schedulable.set(id, result)
    return result
  }
  const pool = candidates.filter((candidate) => canSchedule(candidate.id))

  let best: { mask: number; value: number; cost: number; time: number; size: number } | null = null
  for (let mask = 0; mask < 1 << pool.length; mask += 1) {
    const chosen = pool.filter((_, index) => mask & (1 << index))
    let cost = 0
    let time = 0
    for (const candidate of chosen) {
      cost += candidate.cost_units
      time += candidate.time_ms ?? 0
    }
    if (cost > remainingBudgetUnits + TOLERANCE) continue
    if (maxTimeMs !== undefined && time > maxTimeMs + TOLERANCE) continue
    const chosenIds = new Set(chosen.map((candidate) => candidate.id))
    if (!chosen.every((candidate) => (candidate.requires_ids ?? []).every((required) => completed.has(required) || chosenIds.has(required)))) continue
    let value = 0
    for (const item of discountedValues(chosen, discount).values()) value += item
    const better = best === null
      || value > best.value + TOLERANCE
      || (Math.abs(value - best.value) <= TOLERANCE && (cost < best.cost - TOLERANCE
        || (Math.abs(cost - best.cost) <= TOLERANCE && chosen.length < best.size)))
    if (better) best = { mask, value, cost, time, size: chosen.length }
  }
  if (!best || best.size === 0 || best.value <= TOLERANCE) {
    return { selected_ids: [], total_value: 0, total_cost_units: 0, total_time_ms: 0, discounted_values: {} }
  }
  const chosen = pool.filter((_, index) => best!.mask & (1 << index))
  const values = discountedValues(chosen, discount)
  const ordered: string[] = []
  const placed = new Set<string>(completed)
  const remaining = [...chosen].sort((left, right) => (values.get(right.id)! - values.get(left.id)!) || (pool.indexOf(left) - pool.indexOf(right)))
  while (remaining.length > 0) {
    const index = remaining.findIndex((candidate) => (candidate.requires_ids ?? []).every((required) => placed.has(required)))
    const [next] = remaining.splice(index === -1 ? 0 : index, 1)
    ordered.push(next!.id)
    placed.add(next!.id)
  }
  return {
    selected_ids: ordered,
    total_value: best.value,
    total_cost_units: best.cost,
    total_time_ms: best.time,
    discounted_values: Object.fromEntries(ordered.map((id) => [id, values.get(id)!])),
  }
}

// ---------------------------------------------------------------------------
// Decision scheduler
// ---------------------------------------------------------------------------

export type DecisionScheduleCandidate = {
  candidate_id: string
  /** The yes/no question asked about this candidate, for example "Does this test invoke the changed public method?". */
  question_prompt: string
  features?: DecisionCandidateFeatures
}

export type DecisionInput = {
  parent_run_id: string
  step_id: string
  stage: DecisionStage
  task_revision: string
  task_family: string
  tree_digest: `sha256:${string}`
  /** Canonical serialized shared state sent to the provider. Never written to events. */
  state: string
  packet_digest: `sha256:${string}`
  question_version: string
  /** Everything the planner may run, required or optional. */
  eligible_ids: string[]
  /** Mandatory work. Never reordered, dropped or suppressed. */
  required_ids: string[]
  /** The deterministic order of all eligible ids. Execution falls back to it. */
  baseline_order: string[]
  candidates: DecisionScheduleCandidate[]
  is_private_repo: boolean
  /** Trust boundary for caching, such as `repo:<id>`. Defaults to `private_repo` or `public`. */
  data_boundary?: string
  observation_ids?: string[]
  /** Seed for near-tie exploration. Defaults to a hash of run, step and packet. */
  selection_seed?: string
  /** Returns the live tree digest after the call; a mismatch makes the answer stale. */
  currentTreeDigest?: () => string
}

export type DecisionResult = {
  /** What the controller should run. Equals `baseline_order` in shadow mode and on every fallback. */
  executed_order: string[]
  /** What the model proposed, before any exploration. */
  proposed_order: string[]
  applied: boolean
  event: DecisionEvent | null
  fallback_reason?: DecisionFallbackReason
  skipped?: 'mode_disabled' | 'no_optional_candidates'
  /** Set if the event could not be persisted. Scheduling is never blocked by logging. */
  record_error?: string
}

export type DecisionSchedulerOptions = {
  adapter: DecisionModelAdapter
  store: DecisionEventStore
  config?: Partial<DecisionPolicyConfig>
  policy_version: string
  normalization_version?: string
  calibration?: CalibrationTable
  cache?: DecisionCache
  /** Monotonic millisecond clock (default `performance.now`). */
  clock?: () => number
  idFactory?: () => string
}

type Attempt =
  | { ok: true; response: DecisionResponse; answers: Map<string, DecisionAnswer>; from_cache: boolean }
  | { ok: false; reason: DecisionFallbackReason }

const YES = 'yes'

export class DecisionScheduler {
  private readonly adapter: DecisionModelAdapter
  private readonly store: DecisionEventStore
  private readonly config: DecisionPolicyConfig
  private readonly policyVersion: string
  private readonly normalizationVersion: string
  private readonly calibration: CalibrationTable
  private readonly cache: DecisionCache | undefined
  private readonly clock: () => number
  private readonly idFactory: () => string
  private readonly waitedByRun = new Map<string, number>()

  constructor(options: DecisionSchedulerOptions) {
    this.adapter = options.adapter
    this.store = options.store
    this.config = decisionPolicyConfigSchema.parse(options.config ?? {})
    this.policyVersion = options.policy_version
    this.normalizationVersion = options.normalization_version ?? 'norm.v1'
    this.calibration = options.calibration ?? new CalibrationTable()
    this.cache = options.cache
    this.clock = options.clock ?? (() => performance.now())
    this.idFactory = options.idFactory ?? (() => `dec_${randomUUID().replace(/-/g, '')}`)
  }

  /** Milliseconds this run has already spent waiting on decision calls. */
  waitedMs(parentRunId: string): number {
    return this.waitedByRun.get(parentRunId) ?? 0
  }

  releaseRun(parentRunId: string): void {
    this.waitedByRun.delete(parentRunId)
  }

  async decide(input: DecisionInput): Promise<DecisionResult> {
    assertInput(input)
    const baseline = [...input.baseline_order]
    const required = new Set(input.required_ids)
    const optional = baseline.filter((id) => !required.has(id))
    const fallbackResult = (extra: Partial<DecisionResult> = {}): DecisionResult => ({ executed_order: baseline, proposed_order: baseline, applied: false, event: null, ...extra })

    if (this.config.mode === 'disabled') return fallbackResult({ skipped: 'mode_disabled' })
    if (optional.length === 0) return fallbackResult({ skipped: 'no_optional_candidates' })

    const started = this.clock()
    const decisionId = this.idFactory()
    const asked = optional.slice(0, this.config.max_questions)
    const questions = this.buildQuestions(input, asked)
    const request: DecisionRequest = {
      stage: input.stage,
      state: input.state,
      packet_digest: input.packet_digest,
      question_version: input.question_version,
      questions,
      candidates: input.candidates
        .filter((candidate) => asked.includes(candidate.candidate_id) && candidate.features)
        .map((candidate) => ({ candidate_id: candidate.candidate_id, question_id: candidate.candidate_id, features: candidate.features! })),
    }

    const attempt = await this.attempt(input, request, questions)
    const calibrationKey = { provider: this.adapter.provider, model_revision: this.adapter.model_revision, task_family: input.task_family }

    let proposed = baseline
    const rawProbabilities: Record<string, DecisionDistribution> = {}
    const rawConfidence: Record<string, DecisionConfidence> = {}
    const calibrated: Record<string, DecisionDistribution> = {}
    let abstention: string | undefined
    let fallbackReason: DecisionFallbackReason | undefined
    let optionMapping: Record<string, Record<string, string>> = {}
    let usage: DecisionResponse['usage'] | undefined
    let modelRevision = this.adapter.model_revision

    if (!attempt.ok) {
      fallbackReason = attempt.reason
    } else {
      usage = attempt.from_cache ? undefined : attempt.response.usage
      optionMapping = attempt.response.option_mapping
      modelRevision = attempt.response.model_revision
      const scores = new Map<string, number>()
      for (const answer of attempt.answers.values()) {
        rawProbabilities[answer.question_id] = answer.raw_probabilities
        if (answer.raw_confidence) rawConfidence[answer.question_id] = answer.raw_confidence
        if (answer.abstention_reason) abstention ??= `${answer.question_id}: ${answer.abstention_reason}`
        const raw = answer.raw_probabilities[YES]!
        const result = this.calibration.calibrateNoul(calibrationKey, raw)
        if (result.calibrated) calibrated[answer.question_id] = { yes: result.probability, no: 1 - result.probability }
        scores.set(answer.question_id, result.probability)
      }
      // Any abstention means the model declined to rank: keep the baseline and say why.
      if (!abstention) proposed = reorderOptionalSlots(baseline, required, asked, scores)
    }

    const rankedAsked = attempt.ok && !abstention ? proposed.filter((id) => asked.includes(id)) : []
    let executed = baseline
    let selectionProbability: number | undefined
    if (this.config.mode === 'active_optional' && attempt.ok && !abstention) {
      const exploration = this.explore(input, proposed, rankedAsked, attempt.answers, calibrationKey)
      executed = exploration.order
      selectionProbability = exploration.selection_probability
    }

    const firstOptional = executed.find((id) => !required.has(id))!
    const event = decisionEventSchema.safeParse({
      schema_version: DECISION_EVENT_SCHEMA_VERSION,
      decision_id: decisionId,
      parent_run_id: input.parent_run_id,
      step_id: input.step_id,
      stage: input.stage,
      task_revision: input.task_revision,
      tree_digest: input.tree_digest,
      candidate_set_digest: sha256Digest(canonicalDecisionJson([...input.eligible_ids].sort())),
      eligible_ids: input.eligible_ids,
      required_ids: input.required_ids,
      packet_digest: input.packet_digest,
      policy_version: this.policyVersion,
      provider: this.adapter.provider,
      model_revision: modelRevision,
      question_version: input.question_version,
      option_mapping: optionMapping,
      calibration_version: this.calibration.versionFor(calibrationKey),
      raw_probabilities: rawProbabilities,
      ...(Object.keys(rawConfidence).length > 0 ? { raw_confidence: rawConfidence } : {}),
      ...(Object.keys(calibrated).length > 0 ? { calibrated_estimates: calibrated } : {}),
      ...(abstention ? { abstention_reason: abstention } : {}),
      baseline_order: baseline,
      proposed_order: proposed,
      actual_action_id: firstOptional,
      ...(selectionProbability === undefined ? {} : { selection_probability: selectionProbability }),
      duration_ms: Math.max(0, this.clock() - started),
      ...(usage?.input_tokens === undefined ? {} : { input_tokens: usage.input_tokens }),
      ...(usage?.cost_usd === undefined ? {} : { cost_usd: usage.cost_usd }),
      ...(fallbackReason ? { fallback_reason: fallbackReason } : {}),
      observation_ids: input.observation_ids ?? [],
    })
    if (!event.success) {
      return fallbackResult({ fallback_reason: 'malformed_output', record_error: 'Decision event failed protocol validation.' })
    }

    let recordError: string | undefined
    try {
      await this.store.appendEvent(event.data)
    } catch (error) {
      recordError = error instanceof Error ? error.message : 'Decision event could not be recorded.'
    }
    return {
      executed_order: executed,
      proposed_order: proposed,
      applied: this.config.mode === 'active_optional' && !fallbackReason && !abstention,
      event: event.data,
      ...(fallbackReason ? { fallback_reason: fallbackReason } : {}),
      ...(recordError ? { record_error: recordError } : {}),
    }
  }

  private buildQuestions(input: DecisionInput, asked: string[]): DecisionQuestion[] {
    const byId = new Map(input.candidates.map((candidate) => [candidate.candidate_id, candidate]))
    return asked.map((id) => ({
      question_id: id,
      kind: 'noul' as const,
      prompt: byId.get(id)?.question_prompt ?? `Is candidate ${id} the most useful next check?`,
    }))
  }

  private async attempt(input: DecisionInput, request: DecisionRequest, questions: DecisionQuestion[]): Promise<Attempt> {
    // Data boundary first: never reach for a provider a private repository may not use, and never swap providers to get around it.
    if (input.is_private_repo) {
      const egresses = (this.adapter.egress_boundary ?? 'network') !== 'in_process'
      if (!this.adapter.private_code_eligible || (egresses && !this.config.allow_private_code_egress)) return { ok: false, reason: 'data_boundary' }
    }
    const tokens = estimateTokens(request.state) + questions.reduce((sum, question) => sum + estimateTokens(question.prompt), 0)
    if (tokens > this.config.max_input_tokens || questions.length > this.config.max_questions) return { ok: false, reason: 'overlength' }

    const boundary = input.data_boundary ?? (input.is_private_repo ? 'private_repo' : 'public')
    // Pointwise yes/no questions have no options to map; permutation seeds derive from the packet digest, which is in the key.
    const cacheParts: DecisionCacheKeyParts = {
      data_boundary: boundary,
      state_digest: input.tree_digest,
      packet_digest: input.packet_digest,
      question_version: input.question_version,
      provider: this.adapter.provider,
      model_revision: this.adapter.model_revision,
      option_mapping_digest: optionMappingDigest({}),
      normalization_version: this.normalizationVersion,
      policy_version: this.policyVersion,
    }
    const cached = this.cache?.get(cacheParts)
    if (cached) {
      const verdict = this.validate(cached, questions, input)
      if (verdict.ok) return { ok: true, response: cached, answers: verdict.answers, from_cache: true }
    }

    const waited = this.waitedMs(input.parent_run_id)
    const remainingRun = this.config.run_timeout_cap_ms - waited
    if (remainingRun <= 0) return { ok: false, reason: 'run_timeout_cap' }
    const budget = Math.min(this.config.boundary_timeout_ms, remainingRun)

    const controller = new AbortController()
    const began = this.clock()
    let timer: ReturnType<typeof setTimeout> | undefined
    const call = Promise.resolve().then(() => this.adapter.evaluate(request, controller.signal)).then(
      (response) => ({ kind: 'response' as const, response }),
      (error: unknown) => ({ kind: 'error' as const, error }),
    )
    const deadline = new Promise<{ kind: 'timeout' }>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        resolve({ kind: 'timeout' })
      }, budget)
    })
    const outcome = await Promise.race([call, deadline])
    if (timer) clearTimeout(timer)
    const elapsed = Math.max(0, this.clock() - began)
    const charged = outcome.kind === 'timeout' ? Math.max(budget, elapsed) : elapsed
    this.waitedByRun.set(input.parent_run_id, waited + charged)

    if (outcome.kind === 'timeout') {
      // A late answer is useful for a later decision in this boundary, but can never revise this one.
      void call.then((late) => {
        if (late.kind === 'response' && this.cache && this.validate(late.response, questions, input).ok) this.cache.set(cacheParts, late.response)
      })
      // A wait clipped by the remaining run budget is a run-cap fallback; otherwise the boundary timeout fired.
      return { ok: false, reason: budget < this.config.boundary_timeout_ms ? 'run_timeout_cap' : 'timeout' }
    }
    if (outcome.kind === 'error') {
      return { ok: false, reason: outcome.error instanceof DecisionAdapterError ? outcome.error.reason : 'provider_error' }
    }
    const verdict = this.validate(outcome.response, questions, input)
    if (!verdict.ok) return { ok: false, reason: verdict.reason }
    this.cache?.set(cacheParts, outcome.response)
    return { ok: true, response: outcome.response, answers: verdict.answers, from_cache: false }
  }

  private validate(
    response: DecisionResponse,
    questions: DecisionQuestion[],
    input: DecisionInput,
  ): { ok: true; answers: Map<string, DecisionAnswer> } | { ok: false; reason: DecisionFallbackReason } {
    if (response.model_revision !== this.adapter.model_revision) return { ok: false, reason: 'unknown_revision' }
    if (input.currentTreeDigest && input.currentTreeDigest() !== input.tree_digest) return { ok: false, reason: 'stale_tree_digest' }
    const answers = new Map<string, DecisionAnswer>()
    for (const raw of response.answers) {
      const parsed = decisionAnswerSchema.safeParse(raw)
      if (!parsed.success || answers.has(parsed.data.question_id) || parsed.data.provider !== this.adapter.provider) return { ok: false, reason: 'malformed_output' }
      answers.set(parsed.data.question_id, parsed.data)
    }
    for (const question of questions) {
      const answer = answers.get(question.question_id)
      if (!answer || answer.kind !== question.kind) return { ok: false, reason: 'malformed_output' }
    }
    if (answers.size !== questions.length) return { ok: false, reason: 'malformed_output' }
    return { ok: true, answers }
  }

  /** Seeded near-tie exploration among optional work. Returns the executed order and the exact probability of its head. */
  private explore(
    input: DecisionInput,
    proposed: string[],
    rankedAsked: string[],
    answers: Map<string, DecisionAnswer>,
    calibrationKey: { provider: string; model_revision: string; task_family: string },
  ): { order: string[]; selection_probability: number } {
    const score = (id: string): number => this.calibration.calibrateNoul(calibrationKey, answers.get(id)!.raw_probabilities[YES]!).probability
    if (rankedAsked.length === 0) return { order: proposed, selection_probability: 1 }
    const top = score(rankedAsked[0]!)
    const tied = rankedAsked.filter((id) => top - score(id) <= this.config.near_tie_epsilon + 1e-12)
    if (tied.length < 2 || this.config.near_tie_explore_prob <= 0) return { order: proposed, selection_probability: 1 }
    const seed = input.selection_seed ?? `${input.parent_run_id}:${input.step_id}:${input.packet_digest}`
    const explore = seededUniform(seed, 'explore') < this.config.near_tie_explore_prob
    const pick = explore ? tied[Math.min(tied.length - 1, Math.floor(seededUniform(seed, 'pick') * tied.length))]! : tied[0]!
    const probability = this.config.near_tie_explore_prob / tied.length
    const selectionProbability = pick === tied[0] ? 1 - this.config.near_tie_explore_prob + probability : probability
    if (pick === tied[0]) return { order: proposed, selection_probability: selectionProbability }
    // Promote the picked action into the first optional slot, shifting the displaced optional actions down one slot.
    const askedSet = new Set(rankedAsked)
    const slots = proposed.map((id, index) => (askedSet.has(id) ? index : -1)).filter((index) => index !== -1)
    const moved = [pick, ...rankedAsked.filter((id) => id !== pick)]
    const order = [...proposed]
    slots.forEach((slot, index) => { order[slot] = moved[index]! })
    return { order, selection_probability: selectionProbability }
  }
}

/**
 * Required ids keep their exact baseline positions. Asked optional ids are re-ranked by score (ties keep baseline
 * order) within the slots they already occupy; optional ids that were not asked stay where they were.
 */
export function reorderOptionalSlots(baseline: string[], required: ReadonlySet<string>, asked: string[], scores: ReadonlyMap<string, number>): string[] {
  const askedSet = new Set(asked)
  const slots = baseline.map((id, index) => (askedSet.has(id) && !required.has(id) ? index : -1)).filter((index) => index !== -1)
  const rank = new Map(baseline.map((id, index) => [id, index]))
  const ranked = baseline
    .filter((id) => askedSet.has(id) && !required.has(id))
    .sort((left, right) => ((scores.get(right) ?? 0) - (scores.get(left) ?? 0)) || (rank.get(left)! - rank.get(right)!))
  const order = [...baseline]
  slots.forEach((slot, index) => { order[slot] = ranked[index]! })
  return order
}

function assertInput(input: DecisionInput): void {
  const eligible = new Set(input.eligible_ids)
  if (eligible.size !== input.eligible_ids.length) throw new TypeError('Eligible ids must be unique.')
  if (!input.required_ids.every((id) => eligible.has(id))) throw new TypeError('Required ids must be eligible.')
  if (input.baseline_order.length !== eligible.size || !input.baseline_order.every((id) => eligible.has(id)) || new Set(input.baseline_order).size !== eligible.size) {
    throw new TypeError('Baseline order must be a permutation of the eligible ids.')
  }
}
