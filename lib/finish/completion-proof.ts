import { createHash } from 'node:crypto'

import {
  assessEvidenceValidity,
  claimTrustIssues,
  completionProofSchema,
  completionProofTrustIssues,
  type CompletionProof,
  type CritiqueUsage,
  type Independence,
} from '@critique/protocol'
import type { EvidenceRegistrySnapshot } from './evidence-registry.ts'

export type CompletionCriterionInput = {
  text: string
  notApplicable?: boolean
  notes?: string
}

function criterionId(text: string): string {
  return `ac_${createHash('sha256').update(text).digest('hex').slice(0, 16)}`
}

function isOutstandingFinding(lifecycle: EvidenceRegistrySnapshot['findings'][number]['lifecycle']): boolean {
  return ['PROVEN', 'VERIFIED', 'REPAIR_PROPOSED', 'REPAIR_ACCEPTED', 'REPAIRED'].includes(lifecycle)
}

function validEvidenceIds(snapshot: EvidenceRegistrySnapshot, evidenceIds: readonly string[]): string[] {
  const evidenceById = new Map(snapshot.evidence.map((item) => [item.id, item]))
  return evidenceIds.filter((id) => {
    const evidence = evidenceById.get(id)
    return evidence?.trust_domain === 'critique_executed'
      && assessEvidenceValidity(evidence, snapshot.state).status === 'VALID'
  })
}

function regressionState(snapshot: EvidenceRegistrySnapshot, requestedIds: readonly string[]) {
  const requested = requestedIds
    .map((id) => snapshot.evidence.find((item) => item.id === id))
    .filter((item): item is EvidenceRegistrySnapshot['evidence'][number] => Boolean(item))
    .filter((item) => item.trust_domain === 'critique_executed')
    .filter((item) => assessEvidenceValidity(item, snapshot.state).status === 'VALID')
  const regressionEvidence = requested.filter((item) => ['test_execution', 'reproduction', 'minimal_reproduction'].includes(item.type))
  if (regressionEvidence.some((item) => item.exit_code !== 0)) {
    return { status: 'FAIL' as const, evidence_ids: regressionEvidence.map((item) => item.id) }
  }
  if (regressionEvidence.length > 0 && regressionEvidence.every((item) => item.exit_code === 0)) {
    return { status: 'PASS' as const, evidence_ids: regressionEvidence.map((item) => item.id) }
  }
  return { status: 'NOT_RUN' as const, evidence_ids: [] }
}

/**
 * Builds the sole done-claim Interface. It is deliberately fail-closed: only
 * current, independent Critique evidence can produce VERIFIED criteria or a
 * passing regression state.
 */
export function buildCompletionProof(options: {
  runId: string
  registry: EvidenceRegistrySnapshot
  criteria: readonly CompletionCriterionInput[]
  taskIntent?: string
  regressionEvidenceIds?: readonly string[]
  independence: Independence
  usage?: CritiqueUsage
  infrastructureBlocker?: string
}): CompletionProof {
  const criteriaInput = options.criteria.length > 0
    ? options.criteria
    : [{ text: options.taskIntent?.trim() || 'The requested task is complete.' }]
  const openDecisions = options.registry.decisions.filter((decision) => decision.status === 'open')
  const criteria = criteriaInput.map((criterion) => {
    const id = criterionId(criterion.text)
    if (criterion.notApplicable) {
      return { id, status: 'NOT_APPLICABLE' as const, verified_by: [], evidence_ids: [], blocked_by: [], notes: criterion.notes ?? criterion.text }
    }
    const matchingClaims = options.registry.claims.filter((claim) => claim.target?.criteria.includes(criterion.text))
    const confirmed = matchingClaims.find((claim) => (
      claim.status === 'confirmed'
      && claimTrustIssues(claim, options.registry.evidence).length === 0
      && validEvidenceIds(options.registry, claim.evidence_ids).length > 0
    ))
    if (confirmed) {
      return {
        id,
        status: 'VERIFIED' as const,
        verified_by: ['critique' as const],
        evidence_ids: validEvidenceIds(options.registry, confirmed.evidence_ids),
        blocked_by: [],
        notes: criterion.notes ?? criterion.text,
      }
    }
    const blockers = openDecisions
      .filter((decision) => decision.affected_criteria.includes(criterion.text) || decision.affected_criteria.includes(id))
      .map((decision) => decision.id)
    return {
      id,
      status: blockers.length ? 'PARTIAL' as const : 'UNVERIFIED' as const,
      verified_by: [],
      evidence_ids: [],
      blocked_by: blockers,
      notes: criterion.notes ?? criterion.text,
    }
  })
  const regressions = regressionState(options.registry, options.regressionEvidenceIds ?? [])
  const outstanding = options.registry.findings.filter((finding) => isOutstandingFinding(finding.lifecycle)).length
  const decisionsNeeded = [...new Set(criteria.flatMap((criterion) => criterion.blocked_by))]
  const unresolvedWithoutDecision = criteria.some((criterion) => (
    criterion.status !== 'VERIFIED' && criterion.status !== 'NOT_APPLICABLE' && criterion.blocked_by.length === 0
  ))
  const decisionBlocked = criteria.some((criterion) => criterion.blocked_by.length > 0)
  const allApplicableVerified = criteria.every((criterion) => criterion.status === 'VERIFIED' || criterion.status === 'NOT_APPLICABLE')
  const verdict: CompletionProof['verdict'] = options.infrastructureBlocker
    ? 'UNVERIFIABLE'
    : allApplicableVerified && regressions.status === 'PASS' && outstanding === 0 && decisionsNeeded.length === 0
      ? 'COMPLETE'
      : !unresolvedWithoutDecision && decisionBlocked && regressions.status === 'PASS' && outstanding === 0
        ? 'CONDITIONALLY_COMPLETE'
        : 'INCOMPLETE'
  const uncertainties: CompletionProof['uncertainties'] = [
    ...criteria.filter((criterion) => criterion.status === 'UNVERIFIED').map((criterion) => ({
      what: `Acceptance criterion ${criterion.id} is not independently verified.`,
      why: criterion.notes ?? 'No current Critique evidence was registered.',
      evidence_state: 'NOT_RUN' as const,
    })),
    ...(regressions.status === 'NOT_RUN' ? [{ what: 'Regression verification did not run.', why: 'No current Critique-executed regression evidence was supplied.', evidence_state: 'NOT_RUN' as const }] : []),
    ...(options.infrastructureBlocker ? [{ what: 'Verification infrastructure was unavailable.', why: options.infrastructureBlocker, evidence_state: 'NOT_RUN' as const }] : []),
  ]
  const honestSummary = verdict === 'COMPLETE'
    ? 'Every applicable acceptance criterion and regression check has current independent Critique evidence, with no outstanding verified finding or open decision.'
    : verdict === 'CONDITIONALLY_COMPLETE'
      ? `Verification is complete except for ${decisionsNeeded.length} explicit human ${decisionsNeeded.length === 1 ? 'decision' : 'decisions'}; no verified defect remains outstanding.`
      : verdict === 'UNVERIFIABLE'
        ? `Critique could not produce the evidence required to verify completion: ${options.infrastructureBlocker}`
        : `Completion is not proven: ${criteria.filter((criterion) => criterion.status !== 'VERIFIED' && criterion.status !== 'NOT_APPLICABLE').length} acceptance ${criteria.length === 1 ? 'criterion remains' : 'criteria remain'} unsettled, regression status is ${regressions.status}, and ${outstanding} verified ${outstanding === 1 ? 'finding remains' : 'findings remain'}.`
  const proof = completionProofSchema.parse({
    schema_version: 'completion.v1',
    run_id: options.runId,
    state: options.registry.state,
    criteria,
    regressions,
    findings: {
      outstanding_verified: outstanding,
      dismissed: options.registry.findings.filter((finding) => finding.lifecycle === 'DISMISSED').length,
      suspected: options.registry.findings.filter((finding) => finding.rank === 'suspected' || finding.rank === 'speculative').length,
    },
    uncertainties,
    decisions_needed: decisionsNeeded,
    verdict,
    honest_summary: honestSummary,
    independence: options.independence,
    usage: options.usage,
  })
  const trustIssues = completionProofTrustIssues(proof, options.registry.evidence)
  if (trustIssues.length) throw new Error(trustIssues.join(' '))
  return proof
}
