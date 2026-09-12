import { createHash } from 'node:crypto'

import {
  adjudicationDecisionSchema,
  adjudicatorRecommendationSchema,
  proofCampaignRecordSchema,
  type AdjudicationDecision,
  type AdjudicatorRecommendation,
  type DefectClass,
  type EvidenceStrength,
  type HypothesisEvidenceBinding,
  type HypothesisLedgerRecord,
  type ProofCampaignRecord,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'
import { proofCampaignEvidence } from './proof-campaign-controller.ts'

const strengthRank: Record<EvidenceStrength, number> = {
  E0_ASSERTION: 0,
  E1_STATIC_OBSERVATION: 1,
  E2_STRUCTURAL_TRACE: 2,
  E3_BEHAVIORAL_REPRODUCTION: 3,
  E4_CONTROLLED_BEFORE_AFTER: 4,
  E5_FALSIFICATION_RESISTANT: 5,
}
const structurallySupportable = new Set<DefectClass>([
  'contract', 'architecture', 'dependency', 'documentation', 'test_gap',
])

function decisionId(input: unknown): string {
  return `adj_${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex').slice(0, 24)}`
}

function sameRequest(left: unknown, right: unknown): boolean {
  return canonicalCritiqueJson(left) === canonicalCritiqueJson(right)
}

function qualifies(binding: HypothesisEvidenceBinding, minimum: EvidenceStrength): boolean {
  return strengthRank[binding.strength] >= strengthRank[minimum]
}

export type RefuteOrPromoteOptions = { now?: () => Date }

/**
 * Fresh-adjudication controller Module. The model may recommend; only valid,
 * state-bound controller evidence can promote or prove a Finding.
 */
export class RefuteOrPromoteController {
  readonly #now: () => Date
  readonly #followups = new Set<string>()

  constructor(options: RefuteOrPromoteOptions = {}) {
    this.#now = options.now ?? (() => new Date())
  }

  decide(input: {
    hypothesis: HypothesisLedgerRecord
    recommendation: unknown
    campaign: ProofCampaignRecord
  }): AdjudicationDecision {
    const recommendation = adjudicatorRecommendationSchema.parse(input.recommendation)
    if (recommendation.hypothesis_id !== input.hypothesis.hypothesis_id) {
      throw new Error('Adjudicator recommendation targets a different Hypothesis.')
    }
    const campaign = proofCampaignRecordSchema.parse(input.campaign)
    if (campaign.hypothesis_id !== input.hypothesis.hypothesis_id) {
      throw new Error('Proof Campaign targets a different Hypothesis.')
    }
    const campaignEvidenceIds = new Set(campaign.evidence_ids)
    if (recommendation.considered_evidence_ids.some((id) => !campaignEvidenceIds.has(id))) {
      throw new Error('Adjudicator recommendation cites evidence absent from the controller Campaign.')
    }
    if (campaign.repository_state_digest !== input.hypothesis.repository_state_digest) {
      const content = {
        hypothesis_id: input.hypothesis.hypothesis_id,
        outcome: 'stale' as const,
        proof_state: 'STALE' as const,
        promoted: false,
        claim: recommendation.narrowed_claim,
        accepted_evidence_ids: [],
        rejected_evidence_ids: [...campaign.evidence_ids].sort(),
        rationale: 'The Proof Campaign belongs to a different repository state than the Hypothesis.',
      }
      return adjudicationDecisionSchema.parse({
        schema_version: 'critique.adjudication-decision.v1',
        decision_id: decisionId({ content, recommendation, campaign_id: campaign.campaign_id }),
        ...content,
        decided_at: this.#now().toISOString(),
      })
    }
    const evidence = proofCampaignEvidence(input.hypothesis, campaign)
    const byId = new Map(evidence.map((item) => [item.evidence_id, item]))
    if (recommendation.considered_evidence_ids.some((id) => !byId.has(id))) {
      throw new Error('Adjudicator recommendation cites evidence absent from the validated Campaign projection.')
    }
    const valid = evidence.filter((item) => item.controller_validated
      && item.repository_state_digest === input.hypothesis.repository_state_digest)
    const invalid = evidence.filter((item) => !valid.includes(item))
    const minimumSupport: EvidenceStrength = structurallySupportable.has(input.hypothesis.subject.defect_class)
      ? 'E2_STRUCTURAL_TRACE'
      : 'E3_BEHAVIORAL_REPRODUCTION'
    const supporting = valid.filter((item) => item.disposition === 'supports')
    const refuting = valid.filter((item) => item.disposition === 'refutes')
    const qualifyingRefutation = refuting.find((item) => qualifies(item, minimumSupport))
    const qualifyingSupport = supporting.find((item) => qualifies(item, minimumSupport))
    const behavioralSupport = supporting.find((item) => qualifies(item, 'E3_BEHAVIORAL_REPRODUCTION'))

    let outcome: AdjudicationDecision['outcome'] = 'rejected_unproven'
    let proofState: AdjudicationDecision['proof_state'] = 'HYPOTHESIS'
    let promoted = false
    let rationale = 'The recommendation did not satisfy the controller burden of proof; reviewer agreement and confidence remain non-evidence.'
    let followupRequest: AdjudicatorRecommendation['followup_request']

    if (evidence.length > 0 && valid.length === 0) {
      outcome = 'stale'
      proofState = 'STALE'
      rationale = 'Every supplied evidence binding was stale or had not passed controller validation.'
    } else if (qualifyingRefutation) {
      outcome = 'refuted'
      proofState = 'REFUTED'
      rationale = 'Controller-validated evidence meeting the defect-class threshold refuted the Hypothesis.'
    } else if (recommendation.recommendation === 'request_followup') {
      if (this.#followups.has(input.hypothesis.hypothesis_id)) {
        throw new Error('Refute-or-Promote permits at most one follow-up proof request per Hypothesis.')
      }
      if (!input.hypothesis.proof_plan.some((request) => sameRequest(request, recommendation.followup_request))) {
        throw new Error('Adjudicator follow-up must select an existing controller-visible proof-plan request.')
      }
      this.#followups.add(input.hypothesis.hypothesis_id)
      outcome = 'followup_requested'
      followupRequest = recommendation.followup_request
      rationale = 'The claim remains below its proof threshold; one bounded controller-approved follow-up was selected.'
    } else if (recommendation.recommendation === 'promote_proven' && behavioralSupport) {
      outcome = 'promoted_proven'
      proofState = 'PROVEN'
      promoted = true
      rationale = 'The fresh adjudicator recommended promotion and controller-validated behavioral evidence met the proven threshold.'
    } else if ((recommendation.recommendation === 'promote_supported' || recommendation.recommendation === 'promote_proven') && qualifyingSupport) {
      outcome = 'promoted_supported'
      proofState = 'SUPPORTED'
      promoted = true
      rationale = 'The fresh adjudicator recommended promotion and controller-validated evidence met the defect-class support threshold.'
    }

    const content = {
      hypothesis_id: input.hypothesis.hypothesis_id,
      outcome,
      proof_state: proofState,
      promoted,
      claim: recommendation.narrowed_claim,
      accepted_evidence_ids: valid.map((item) => item.evidence_id).sort(),
      rejected_evidence_ids: invalid.map((item) => item.evidence_id).sort(),
      ...(followupRequest ? { followup_request: followupRequest } : {}),
      rationale,
    }
    return adjudicationDecisionSchema.parse({
      schema_version: 'critique.adjudication-decision.v1',
      decision_id: decisionId({ content, recommendation }),
      ...content,
      decided_at: this.#now().toISOString(),
    })
  }
}
