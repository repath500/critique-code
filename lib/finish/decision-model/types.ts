import { createHash } from 'node:crypto'

import type {
  DecisionAnswer,
  DecisionEvent,
  DecisionFallbackReason,
  DecisionOutcome,
  DecisionProvider,
  DecisionQuestion,
  DecisionStage,
} from '@critique/protocol'

export const CANDIDATE_FEATURE_KEYS = [
  'graph_distance',
  'trait_weight',
  'obligation_priority',
  'test_coverage',
  'specialist_disagreement',
] as const

/**
 * Explicit features for one candidate action.
 * - graph_distance: hops from the changed symbol (>= 0, lower is closer).
 * - trait_weight, obligation_priority, test_coverage, specialist_disagreement: 0..1, higher is more useful to check.
 */
export type DecisionCandidateFeatures = Record<(typeof CANDIDATE_FEATURE_KEYS)[number], number>

export type DecisionRequestCandidate = {
  candidate_id: string
  /** The yes/no question that asks about this candidate. Equal to a question_id in the request. */
  question_id: string
  features: DecisionCandidateFeatures
}

export type DecisionRequest = {
  stage: DecisionStage
  /** Canonical serialized shared state. Never logged in aggregate events. */
  state: string
  packet_digest: `sha256:${string}`
  question_version: string
  questions: DecisionQuestion[]
  candidates?: DecisionRequestCandidate[]
}

export type DecisionUsage = {
  input_tokens?: number
  cost_usd?: number
  /** Number of provider round trips, including option-permutation repeats. */
  calls: number
  duration_ms: number
}

export type DecisionResponse = {
  answers: DecisionAnswer[]
  model_revision: string
  /** question_id -> presented option key -> canonical option key. */
  option_mapping: Record<string, Record<string, string>>
  usage: DecisionUsage
}

export interface DecisionModelAdapter {
  readonly provider: DecisionProvider
  readonly model_revision: string
  /** May this adapter see private repository code? */
  readonly private_code_eligible: boolean
  /** `in_process` adapters never move code off the host. Anything else counts as egress. Defaults to `network`. */
  readonly egress_boundary?: 'in_process' | 'network'
  evaluate(request: DecisionRequest, signal?: AbortSignal): Promise<DecisionResponse>
}

export interface DecisionEventStore {
  appendEvent(event: DecisionEvent): Promise<void>
  appendOutcome(outcome: DecisionOutcome): Promise<void>
}

export class DecisionAdapterError extends Error {
  readonly reason: DecisionFallbackReason

  constructor(reason: DecisionFallbackReason, message: string) {
    super(message)
    this.name = 'DecisionAdapterError'
    this.reason = reason
  }
}

export function sha256Digest(value: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

export function canonicalDecisionJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalDecisionJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, nested]) => nested !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalDecisionJson(nested)}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

/** Deterministic uniform draw in [0, 1) from a seed and a salt. */
export function seededUniform(seed: string, salt: string): number {
  const bytes = createHash('sha256').update(`${seed}\u0000${salt}`).digest()
  return bytes.readUIntBE(0, 6) / 2 ** 48
}

/** Rough token estimate (4 characters per token). Reconcile with provider usage when it is reported. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}
