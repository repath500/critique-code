import { createHash } from 'node:crypto'

import {
  checkExecutionResultSchema,
  checkProofSemanticsSchema,
  checkRequestSchema,
  differentialCheckRecordSchema,
  stateRefSchema,
  toolObservationSchema,
  type CheckRequest,
  type DifferentialCheckRecord,
  type StateRef,
} from '@critique/protocol'

import { canonicalCritiqueJson } from './handoff.ts'
import { compareToolObservations } from './observation-delta.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'

export type DifferentialCheckControllerOptions = {
  baseline: CheckRequestController
  candidate: CheckRequestController
  now?: () => Date
}

export type RunDifferentialCheckInput = {
  request: CheckRequest
  baseline_state: StateRef
  candidate_state: StateRef
}

function identity(input: unknown): string {
  return `diffchk_${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex').slice(0, 24)}`
}

function side(state: StateRef, raw: CheckRequestOutcome) {
  const result = checkExecutionResultSchema.parse(raw.result)
  const observations = raw.observations.map((item) => toolObservationSchema.parse(item))
  if (observations.some((item) => item.check_id !== result.check_id)) {
    throw new Error('Differential Check received an Observation for a different resolved Check.')
  }
  return {
    state: stateRefSchema.parse(state),
    result,
    proof_semantics: checkProofSemanticsSchema.parse(raw.proof_semantics),
    assessment: {
      binding: raw.assessment.binding,
      evidence_eligible: Boolean(raw.assessment.evidence_eligible),
      maximum_strength: raw.assessment.maximum_strength,
      limitations: raw.assessment.limitations.map((item) => String(item).slice(0, 2_000)),
    },
    observations,
  }
}

function executionIdentity(value: ReturnType<typeof side>): unknown {
  return {
    tool_binary_digest: value.result.attestation.tool_binary_digest,
    dependency_digests: value.result.attestation.dependency_digests,
    isolation: value.result.attestation.isolation,
    network: value.result.attestation.network,
    writes: value.result.attestation.writes,
    resources: value.result.attestation.resources,
    proof_semantics: value.proof_semantics,
  }
}

function comparisonLimitations(baseline: ReturnType<typeof side>, candidate: ReturnType<typeof side>): string[] {
  const limitations = [...baseline.assessment.limitations, ...candidate.assessment.limitations]
  if (baseline.result.status !== 'completed') limitations.push(`Baseline Check ended with ${baseline.result.status}.`)
  if (candidate.result.status !== 'completed') limitations.push(`Candidate Check ended with ${candidate.result.status}.`)
  if (baseline.assessment.binding !== 'valid' || candidate.assessment.binding !== 'valid') {
    limitations.push('At least one Differential Check side has invalid state/tool binding.')
  }
  if (!baseline.assessment.evidence_eligible || !candidate.assessment.evidence_eligible) {
    limitations.push('At least one Differential Check side is not evidence eligible.')
  }
  if (baseline.state.env_digest !== candidate.state.env_digest) {
    limitations.push('Baseline and candidate environment digests differ, so change attribution is uncontrolled.')
  }
  if (canonicalCritiqueJson(executionIdentity(baseline)) !== canonicalCritiqueJson(executionIdentity(candidate))) {
    limitations.push('Baseline and candidate did not use identical tool, dependency, policy, and proof-semantics identity.')
  }
  return [...new Set(limitations)].slice(0, 100)
}

function staticIdentity(record: Omit<DifferentialCheckRecord, 'differential_id' | 'completed_at'>): unknown {
  return {
    request: record.request,
    status: record.status,
    baseline: record.baseline,
    candidate: record.candidate,
    deltas: record.deltas,
    limitations: record.limitations,
  }
}

/**
 * Validates a Differential Check deeply enough for replay or persistence. The
 * deltas, comparison status, limitations, and identity are controller-derived.
 */
export function verifyDifferentialCheckRecord(raw: DifferentialCheckRecord): DifferentialCheckRecord {
  const record = differentialCheckRecordSchema.parse(raw)
  const limitations = comparisonLimitations(record.baseline, record.candidate)
  const status = limitations.length === 0 ? 'compared' as const : 'inconclusive' as const
  const deltas = status === 'compared'
    ? compareToolObservations({ baseline: record.baseline.observations, candidate: record.candidate.observations })
    : []
  const expectedWithoutIdentity = {
    schema_version: 'critique.differential-check.v1' as const,
    request: record.request,
    status,
    baseline: record.baseline,
    candidate: record.candidate,
    deltas,
    limitations,
  }
  const expectedId = identity(staticIdentity(expectedWithoutIdentity))
  if (record.differential_id !== expectedId
    || canonicalCritiqueJson(record.deltas) !== canonicalCritiqueJson(deltas)
    || canonicalCritiqueJson(record.limitations) !== canonicalCritiqueJson(limitations)
    || record.status !== status) {
    throw new Error('Differential Check record does not match controller-derived comparison state.')
  }
  return record
}

/**
 * Controlled before/after Check Module. Both sides receive the exact same
 * intent request. Deltas exist only when state, environment, tool, dependency,
 * parser semantics, and enforcement policy are comparable.
 */
export class DifferentialCheckController {
  readonly #baseline: CheckRequestController
  readonly #candidate: CheckRequestController
  readonly #now: () => Date

  constructor(options: DifferentialCheckControllerOptions) {
    this.#baseline = options.baseline
    this.#candidate = options.candidate
    this.#now = options.now ?? (() => new Date())
  }

  async compare(input: RunDifferentialCheckInput): Promise<DifferentialCheckRecord> {
    const request = checkRequestSchema.parse(input.request)
    const baselineState = stateRefSchema.parse(input.baseline_state)
    const candidateState = stateRefSchema.parse(input.candidate_state)
    if (baselineState.tree_digest === candidateState.tree_digest) throw new Error('Differential Check requires distinct repository states.')
    const [baselineRaw, candidateRaw] = await Promise.all([
      this.#baseline.execute(structuredClone(request)),
      this.#candidate.execute(structuredClone(request)),
    ])
    const baseline = side(baselineState, baselineRaw)
    const candidate = side(candidateState, candidateRaw)
    const limitations = comparisonLimitations(baseline, candidate)
    const status = limitations.length === 0 ? 'compared' as const : 'inconclusive' as const
    const deltas = status === 'compared'
      ? compareToolObservations({ baseline: baseline.observations, candidate: candidate.observations })
      : []
    const withoutIdentity = {
      schema_version: 'critique.differential-check.v1' as const,
      request,
      status,
      baseline,
      candidate,
      deltas,
      limitations,
    }
    return differentialCheckRecordSchema.parse({
      ...withoutIdentity,
      differential_id: identity(staticIdentity(withoutIdentity)),
      completed_at: this.#now().toISOString(),
    })
  }
}
