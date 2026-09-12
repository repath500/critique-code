import { createHash } from 'node:crypto'

import {
  hypothesisLedgerRecordSchema,
  proofQueueEntrySchema,
  type CheckBudgetClass,
  type HypothesisLedgerRecord,
  type ProofQueueEntry,
  type ProofRequestProposal,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'

const severityScore = { critical: 100, high: 70, medium: 40, low: 20 } as const
const budgetCost: Record<CheckBudgetClass, number> = { metadata: 1, light: 3, focused: 8, deep: 15 }

export function proofBudgetCost(budgetClass: CheckBudgetClass): number {
  return budgetCost[budgetClass]
}

function proofQueueId(hypothesisId: string, request: ProofRequestProposal): string {
  return `proofq_${createHash('sha256').update(canonicalCritiqueJson({ hypothesisId, request })).digest('hex').slice(0, 24)}`
}

function independentConfidence(record: HypothesisLedgerRecord): number {
  const byFamily = new Map<string, number>()
  for (const origin of record.origins) {
    const key = `${origin.provider}:${origin.family}`
    byFamily.set(key, Math.max(byFamily.get(key) ?? 0, origin.confidence))
  }
  return [...byFamily.values()].reduce((sum, value) => sum + value, 0) / byFamily.size
}

/**
 * Controller-owned proof-planning Module. Queue identity, cost, priority, and
 * disagreement treatment stay local here so global triage and Proof Campaigns
 * cannot drift into different interpretations of the same plan.
 */
export function proofQueueEntryFor(
  rawRecord: HypothesisLedgerRecord,
  request: ProofRequestProposal,
): ProofQueueEntry {
  const record = hypothesisLedgerRecordSchema.parse(rawRecord)
  const confidence = independentConfidence(record)
  const factors = {
    severity: severityScore[record.severity],
    disagreement: record.disagreement ? 30 : 0,
    uncertainty: Math.round((1 - Math.abs(confidence - 0.5) * 2) * 20),
    proof_cost: -proofBudgetCost(request.budget_class),
  }
  return proofQueueEntrySchema.parse({
    schema_version: 'critique.proof-queue-entry.v1',
    queue_id: proofQueueId(record.hypothesis_id, request),
    hypothesis_id: record.hypothesis_id,
    priority: Math.max(0, factors.severity + factors.disagreement + factors.uncertainty + factors.proof_cost),
    factors,
    request,
    rationale: record.disagreement
      ? 'A specialist proposed this defect while another independently cleared the same subject; spend proof budget instead of averaging the disagreement.'
      : 'The claim remains unproven and is ordered by severity, uncertainty, and controlled proof cost.',
  })
}

export function proofQueueEntriesFor(rawRecord: HypothesisLedgerRecord): ProofQueueEntry[] {
  const record = hypothesisLedgerRecordSchema.parse(rawRecord)
  return record.proof_plan.map((request) => proofQueueEntryFor(record, request))
    .sort((left, right) =>
      proofBudgetCost(left.request.budget_class) - proofBudgetCost(right.request.budget_class)
      || right.priority - left.priority
      || left.queue_id.localeCompare(right.queue_id))
}
