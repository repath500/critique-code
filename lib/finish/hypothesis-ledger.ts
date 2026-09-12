import { createHash } from 'node:crypto'

import {
  hypothesisLedgerRecordSchema,
  proofQueueEntrySchema,
  reviewLabCalibrationSchema,
  specialistLaneSubmissionSchema,
  type HypothesisLedgerRecord,
  type HypothesisProposal,
  type HypothesisSeverity,
  type HypothesisSubject,
  type ProofQueueEntry,
  type ProofRequestProposal,
  type ReviewLabCalibration,
  type SpecialistLaneSubmission,
  type ThreatModel,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'
import { proofBudgetCost, proofQueueEntriesFor } from './proof-planning.ts'
import { ThreatModelRegistry } from './threat-model-registry.ts'

type ClearanceOrigin = { lane_id: string; fingerprint: `sha256:${string}` }

const severityScore = { critical: 100, high: 70, medium: 40, low: 20 } as const

function digest(input: unknown): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex')}`
}

function normalizedSubject(subject: HypothesisSubject): HypothesisSubject {
  return {
    ...subject,
    affected_code: [...subject.affected_code].sort((left, right) =>
      `${left.path}:${left.symbol ?? ''}:${left.start_line ?? 0}:${left.end_line ?? 0}`
        .localeCompare(`${right.path}:${right.symbol ?? ''}:${right.start_line ?? 0}:${right.end_line ?? 0}`)),
  }
}

export function hypothesisFingerprint(subject: HypothesisSubject): `sha256:${string}` {
  return digest(normalizedSubject(subject))
}

function hypothesisId(fingerprint: string): string {
  return `hyp_${createHash('sha256').update(fingerprint).digest('hex').slice(0, 24)}`
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort()
}

function mergeProofPlans(plans: readonly ProofRequestProposal[]): ProofRequestProposal[] {
  const byDigest = new Map(plans.map((plan) => [digest(plan), plan]))
  return [...byDigest.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, plan]) => plan)
}

function strongestSeverity(left: HypothesisSeverity, right: HypothesisSeverity): HypothesisSeverity {
  return severityScore[left] >= severityScore[right] ? left : right
}

function representativeText(left: string, right: string): string {
  return left.localeCompare(right) <= 0 ? left : right
}

export type ReviewerPanelDiversity = {
  nominal_lanes: number
  providers: number
  families: number
  calibrated_effective_reviewers?: number
  calibration?: {
    calibration_id: string
    distribution_key: string
    confidence_interval: [number, number]
  }
  limitation: string
}

export type HypothesisLedgerOptions = {
  threat_models?: readonly ThreatModel[]
}

/**
 * Controller-owned Hypothesis Ledger. It preserves independent origins and
 * disagreements while refusing to convert either consensus or confidence into
 * evidence strength.
 */
export class HypothesisLedger {
  readonly #lanes = new Map<string, SpecialistLaneSubmission>()
  readonly #sessionIds = new Set<string>()
  readonly #records = new Map<string, HypothesisLedgerRecord>()
  readonly #clearances = new Map<string, ClearanceOrigin[]>()
  readonly #threatModels: ThreatModelRegistry
  #repositoryStateDigest?: string

  constructor(options: HypothesisLedgerOptions = {}) {
    this.#threatModels = new ThreatModelRegistry(options.threat_models)
  }

  ingest(rawSubmission: unknown): void {
    const submission = specialistLaneSubmissionSchema.parse(rawSubmission)
    if (this.#lanes.has(submission.lane_id)) throw new Error(`Specialist lane ${submission.lane_id} was already submitted.`)
    if (this.#sessionIds.has(submission.session_id)) throw new Error(`Specialist session ${submission.session_id} cannot back multiple lanes.`)
    if (this.#repositoryStateDigest && this.#repositoryStateDigest !== submission.repository_state_digest) {
      throw new Error('Specialist lane repository state does not match the Hypothesis Ledger.')
    }
    const proposalFingerprints = submission.hypotheses.map((proposal) => hypothesisFingerprint(proposal.subject))
    if (new Set(proposalFingerprints).size !== proposalFingerprints.length) {
      throw new Error(`Specialist lane ${submission.lane_id} submitted duplicate semantic Hypotheses.`)
    }
    const clearanceFingerprints = submission.clearances.map((clearance) => hypothesisFingerprint(clearance.subject))
    if (clearanceFingerprints.some((fingerprint) => proposalFingerprints.includes(fingerprint))) {
      throw new Error(`Specialist lane ${submission.lane_id} both proposed and cleared the same Hypothesis subject.`)
    }
    for (const proposal of submission.hypotheses) {
      this.#threatModels.assertReferences(submission.repository_state_digest, proposal.threat_model_refs, {
        required: proposal.subject.defect_class === 'security',
      })
    }
    this.#repositoryStateDigest = submission.repository_state_digest
    this.#lanes.set(submission.lane_id, structuredClone(submission))
    this.#sessionIds.add(submission.session_id)

    for (const [index, clearance] of submission.clearances.entries()) {
      const fingerprint = clearanceFingerprints[index]!
      const current = this.#clearances.get(fingerprint) ?? []
      current.push({ lane_id: submission.lane_id, fingerprint })
      this.#clearances.set(fingerprint, current)
    }
    for (const [index, proposal] of submission.hypotheses.entries()) {
      this.#mergeProposal(submission, proposal, proposalFingerprints[index]!)
    }
    this.#refreshDisagreements()
  }

  records(): HypothesisLedgerRecord[] {
    return [...this.#records.values()].map((record) => structuredClone(record))
      .sort((left, right) => left.hypothesis_id.localeCompare(right.hypothesis_id))
  }

  panelDiversity(rawCalibration?: ReviewLabCalibration): ReviewerPanelDiversity {
    const lanes = [...this.#lanes.values()]
    const calibration = rawCalibration ? reviewLabCalibrationSchema.parse(rawCalibration) : undefined
    if (calibration) {
      const actual = lanes.map((lane) => canonicalCritiqueJson({ model: lane.model, lens: lane.lens })).sort()
      const calibrated = calibration.reviewer_topology.map((item) => canonicalCritiqueJson({ model: item.model, lens: item.lens })).sort()
      if (canonicalCritiqueJson(actual) !== canonicalCritiqueJson(calibrated)) {
        throw new Error('Review Lab calibration topology does not match the current Specialist Panel.')
      }
    }
    const effective = calibration
      ? Math.min(calibration.effective_error_dimensions, calibration.variance_equivalent_reviewers)
      : undefined
    const lower = calibration
      ? Math.min(calibration.bootstrap.effective_error_dimensions_interval[0], calibration.bootstrap.variance_equivalent_reviewers_interval[0])
      : undefined
    const upper = calibration
      ? Math.min(calibration.bootstrap.effective_error_dimensions_interval[1], calibration.bootstrap.variance_equivalent_reviewers_interval[1])
      : undefined
    return {
      nominal_lanes: lanes.length,
      providers: new Set(lanes.map((lane) => lane.model.provider)).size,
      families: new Set(lanes.map((lane) => `${lane.model.provider}:${lane.model.family}`)).size,
      ...(effective === undefined ? {} : {
        calibrated_effective_reviewers: effective,
        calibration: {
          calibration_id: calibration!.calibration_id,
          distribution_key: calibration!.distribution_key,
          confidence_interval: [lower!, upper!],
        },
      }),
      limitation: effective === undefined
        ? 'Provider and family counts are topology metadata, not an independence estimate. Effective reviewers require Review Lab error-covariance calibration.'
        : 'The effective-reviewer estimate is valid only for the Review Lab distribution and calibration interval supplied by the controller.',
    }
  }

  proofQueue(maxEntries = 100): ProofQueueEntry[] {
    return this.records().filter((record) => record.proof_state === 'HYPOTHESIS').map((record) => {
      return proofQueueEntriesFor(record)[0]!
    }).sort((left, right) => right.priority - left.priority || left.queue_id.localeCompare(right.queue_id))
      .slice(0, Math.max(0, Math.min(maxEntries, 1_000)))
  }

  selectWithinBudget(units: number, maxEntries = 100): ProofQueueEntry[] {
    let remaining = Math.max(0, Math.floor(units))
    const selected: ProofQueueEntry[] = []
    for (const entry of this.proofQueue(maxEntries)) {
      const cost = proofBudgetCost(entry.request.budget_class)
      if (cost > remaining) continue
      selected.push(entry)
      remaining -= cost
    }
    return selected
  }

  #mergeProposal(submission: SpecialistLaneSubmission, proposal: HypothesisProposal, fingerprint: `sha256:${string}`): void {
    const prior = this.#records.get(fingerprint)
    const origin = {
      lane_id: submission.lane_id,
      session_id: submission.session_id,
      lens: submission.lens,
      provider: submission.model.provider,
      family: submission.model.family,
      model_id: submission.model.model_id,
      confidence: proposal.confidence,
    }
    const createdAt = prior && prior.created_at < submission.submitted_at ? prior.created_at : submission.submitted_at
    const updatedAt = prior && prior.updated_at > submission.submitted_at ? prior.updated_at : submission.submitted_at
    const record = hypothesisLedgerRecordSchema.parse({
      schema_version: 'critique.hypothesis-ledger.v1',
      hypothesis_id: hypothesisId(fingerprint),
      fingerprint,
      repository_state_digest: submission.repository_state_digest,
      subject: normalizedSubject(proposal.subject),
      claim: prior ? representativeText(prior.claim, proposal.claim) : proposal.claim,
      mechanism: prior ? representativeText(prior.mechanism, proposal.mechanism) : proposal.mechanism,
      expected_bad_behavior: prior
        ? representativeText(prior.expected_bad_behavior, proposal.expected_bad_behavior)
        : proposal.expected_bad_behavior,
      disconfirming_conditions: uniqueSorted([...(prior?.disconfirming_conditions ?? []), ...proposal.disconfirming_conditions]),
      severity: prior ? strongestSeverity(prior.severity, proposal.severity) : proposal.severity,
      origins: [...(prior?.origins ?? []), origin].sort((left, right) => left.lane_id.localeCompare(right.lane_id)),
      clearance_lanes: prior?.clearance_lanes ?? [],
      disagreement: false,
      proof_plan: mergeProofPlans([...(prior?.proof_plan ?? []), ...proposal.proof_plan]),
      threat_model_refs: uniqueSorted([...(prior?.threat_model_refs ?? []), ...proposal.threat_model_refs]),
      proof_state: prior?.proof_state ?? 'HYPOTHESIS',
      evidence_ids: prior?.evidence_ids ?? [],
      maximum_evidence_strength: prior?.maximum_evidence_strength ?? 'E0_ASSERTION',
      created_at: createdAt,
      updated_at: updatedAt,
    })
    this.#records.set(fingerprint, record)
  }

  #refreshDisagreements(): void {
    for (const [fingerprint, record] of this.#records) {
      const clearanceLanes = uniqueSorted((this.#clearances.get(fingerprint) ?? []).map((clearance) => clearance.lane_id))
      this.#records.set(fingerprint, hypothesisLedgerRecordSchema.parse({
        ...record,
        clearance_lanes: clearanceLanes,
        disagreement: clearanceLanes.length > 0 && record.origins.length > 0,
      }))
    }
  }
}
