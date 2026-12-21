import { createHash } from 'node:crypto'

import {
  hypothesisLedgerRecordSchema,
  proofCampaignRecordSchema,
  proofExecutionRecordSchema,
  type CheckCapabilityId,
  type HypothesisLedgerRecord,
  type HypothesisEvidenceBinding,
  type ProofCampaignRecord,
  type ProofCampaignStage,
  type ProofCampaignStep,
} from '@critique/protocol'
import { redactCapsuleText } from '../change-capsule/index.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import { proofBudgetCost, proofQueueEntriesFor } from './proof-planning.ts'
import type { ProofExecutionController } from './proof-execution-controller.ts'

const stageOrder: Record<ProofCampaignStage, number> = {
  recon: 0, static: 1, reproduction: 2, contract: 3, coverage: 4, mutation: 5, benchmark: 6,
}

const capabilityStage: Record<CheckCapabilityId, ProofCampaignStage> = {
  'search.literal': 'recon',
  'search.structural': 'recon',
  'scan.secrets': 'static',
  'scan.dependencies': 'static',
  'scan.static': 'static',
  'scan.dataflow': 'static',
  'scan.codeql': 'static',
  'typecheck.native': 'static',
  'lint.native': 'static',
  'lint.shell': 'static',
  'test.focused': 'reproduction',
  'test.project': 'reproduction',
  'reference.trace': 'recon',
  'architecture.dependencies': 'static',
  'contract.openapi': 'contract',
  'contract.protobuf': 'contract',
  'contract.graphql': 'contract',
  'browser.test': 'reproduction',
  'browser.probe': 'reproduction',
  'coverage.changed': 'coverage',
  'mutation.changed': 'mutation',
  'performance.benchmark': 'benchmark',
  'proof.property': 'reproduction',
  'docs.check': 'recon',
}

function identifier(prefix: 'proofs' | 'proofc' | 'proofa', input: unknown): string {
  return `${prefix}_${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex').slice(0, 24)}`
}

type StaticStep = Pick<ProofCampaignStep, 'step_id' | 'stage' | 'queue_entry' | 'cost_units' | 'depends_on'>

function compileSteps(hypothesis: HypothesisLedgerRecord): StaticStep[] {
  const initial = proofQueueEntriesFor(hypothesis).map((queueEntry) => ({
    step_id: identifier('proofs', { hypothesis_id: hypothesis.hypothesis_id, queue_id: queueEntry.queue_id }),
    stage: capabilityStage[queueEntry.request.capability],
    queue_entry: queueEntry,
    cost_units: proofBudgetCost(queueEntry.request.budget_class),
    depends_on: [] as string[],
  })).sort((left, right) =>
    stageOrder[left.stage] - stageOrder[right.stage]
    || left.cost_units - right.cost_units
    || right.queue_entry.priority - left.queue_entry.priority
    || left.step_id.localeCompare(right.step_id))

  const preferred = (stage: ProofCampaignStage) => initial.find((step) => step.stage === stage)
  const reproduction = preferred('reproduction')
  const coverage = preferred('coverage')
  return initial.map((step) => ({
    ...step,
    depends_on: step.stage === 'coverage'
      ? reproduction ? [reproduction.step_id] : []
      : step.stage === 'mutation'
        ? [reproduction?.step_id, coverage?.step_id].filter((value): value is string => Boolean(value))
        : [],
  }))
}

/**
 * What a fresh Campaign for this Hypothesis can use: `demand_units` runs every
 * compiled step once; `floor_units` reaches the first reproduction (or the
 * first step when the plan has no reproduction), the least that buys proof.
 */
export function proofCampaignBudgetDemand(rawHypothesis: HypothesisLedgerRecord): { demand_units: number; floor_units: number } {
  const steps = compileSteps(hypothesisLedgerRecordSchema.parse(rawHypothesis))
  const demand = steps.reduce((sum, step) => sum + step.cost_units, 0)
  const reproduction = steps.findIndex((step) => step.stage === 'reproduction')
  const floor = reproduction < 0
    ? steps[0]?.cost_units ?? 0
    : steps.slice(0, reproduction + 1).reduce((sum, step) => sum + step.cost_units, 0)
  return { demand_units: demand, floor_units: floor }
}

function campaignIdentity(hypothesis: HypothesisLedgerRecord, steps: readonly StaticStep[]): string {
  return identifier('proofc', {
    hypothesis_id: hypothesis.hypothesis_id,
    repository_state_digest: hypothesis.repository_state_digest,
    steps,
  })
}

function staticProjection(step: ProofCampaignStep | StaticStep): StaticStep {
  return {
    step_id: step.step_id,
    stage: step.stage,
    queue_entry: step.queue_entry,
    cost_units: step.cost_units,
    depends_on: [...step.depends_on],
  }
}

function assertPreviousCampaign(
  hypothesis: HypothesisLedgerRecord,
  compiled: readonly StaticStep[],
  campaignId: string,
  rawPrevious: ProofCampaignRecord,
): ProofCampaignRecord {
  const previous = proofCampaignRecordSchema.parse(rawPrevious)
  if (previous.campaign_id !== campaignId || previous.hypothesis_id !== hypothesis.hypothesis_id) {
    throw new Error('Previous Proof Campaign belongs to a different compiled plan or Hypothesis.')
  }
  if (previous.repository_state_digest !== hypothesis.repository_state_digest) {
    throw new Error('Previous Proof Campaign is stale for the current repository state.')
  }
  if (canonicalCritiqueJson(previous.steps.map(staticProjection)) !== canonicalCritiqueJson(compiled)) {
    throw new Error('Previous Proof Campaign step plan does not match the controller-compiled plan.')
  }
  for (const step of previous.steps) {
    for (const attempt of step.attempts) {
      const expected = identifier('proofa', {
        campaign_id: campaignId, step_id: step.step_id, sequence: attempt.sequence,
      })
      if (attempt.attempt_id !== expected) throw new Error('Previous Proof Campaign contains a non-controller attempt identity.')
    }
  }
  return previous
}

/**
 * Validates a persisted Campaign against the controller-compiled plan and
 * projects its complete Evidence set. Callers cannot supply or omit bindings.
 */
export function proofCampaignEvidence(
  rawHypothesis: HypothesisLedgerRecord,
  rawCampaign: ProofCampaignRecord,
): HypothesisEvidenceBinding[] {
  const hypothesis = hypothesisLedgerRecordSchema.parse(rawHypothesis)
  const compiled = compileSteps(hypothesis)
  const campaignId = campaignIdentity(hypothesis, compiled)
  const campaign = assertPreviousCampaign(hypothesis, compiled, campaignId, rawCampaign)
  return campaign.steps.flatMap((step) => step.attempts)
    .flatMap((attempt) => attempt.execution?.evidence ? [structuredClone(attempt.execution.evidence)] : [])
    .sort((left, right) => left.evidence_id.localeCompare(right.evidence_id))
}

function executionFor(step: ProofCampaignStep) {
  return step.attempts.at(-1)?.execution
}

function terminalPolicyReason(hypothesis: HypothesisLedgerRecord, step: ProofCampaignStep): string | undefined {
  if (['coverage', 'mutation'].includes(step.stage) && hypothesis.subject.defect_class !== 'test_gap') {
    return 'Coverage and mutation are test-sufficiency proof and cannot settle this production-defect class.'
  }
  if (step.stage === 'contract' && !['contract', 'migration'].includes(hypothesis.subject.defect_class)) {
    return 'Contract comparison can settle only contract or migration Hypotheses.'
  }
  if (step.stage === 'benchmark' && hypothesis.subject.defect_class !== 'performance') {
    return 'Benchmark comparison can settle only performance Hypotheses.'
  }
  return undefined
}

function prerequisiteDecision(step: ProofCampaignStep, steps: readonly ProofCampaignStep[]): {
  status?: 'deferred' | 'skipped'
  reason?: string
} {
  if (step.stage === 'coverage' && !steps.some((candidate) => candidate.stage === 'reproduction')) {
    return { status: 'deferred', reason: 'Changed-region coverage requires a planned reproduction step first.' }
  }
  if (step.stage === 'mutation') {
    if (!steps.some((candidate) => candidate.stage === 'reproduction')) {
      return { status: 'deferred', reason: 'Mutation requires a planned reproduction step first.' }
    }
    if (!steps.some((candidate) => candidate.stage === 'coverage')) {
      return { status: 'deferred', reason: 'Mutation requires a planned changed-region coverage step first.' }
    }
  }
  const dependencies = step.depends_on.map((id) => steps.find((candidate) => candidate.step_id === id)!)
  const unresolved = dependencies.find((dependency) => dependency.status !== 'completed'
    || executionFor(dependency)?.outcome === 'inconclusive'
    || executionFor(dependency)?.evidence?.controller_validated !== true)
  if (unresolved) {
    return {
      status: 'deferred',
      reason: `Prerequisite ${unresolved.step_id} has not produced a conclusive Proof Execution.`,
    }
  }
  if (step.stage === 'mutation') {
    const coverage = dependencies.find((dependency) => dependency.stage === 'coverage')
    if (coverage && executionFor(coverage)?.outcome === 'supports') {
      return {
        status: 'skipped',
        reason: 'Changed-region coverage already demonstrated the test gap; mutation would spend budget without establishing a production defect.',
      }
    }
  }
  return {}
}

function campaignStatus(steps: readonly ProofCampaignStep[]): ProofCampaignRecord['status'] {
  if (steps.some((step) => step.status === 'failed')) return 'failed'
  if (steps.some((step) => step.status === 'pending')) return 'budget_exhausted'
  if (steps.some((step) => step.status === 'deferred')) return 'awaiting_prerequisite'
  return 'complete'
}

export type ProofCampaignControllerOptions = {
  proofs: Pick<ProofExecutionController, 'execute'>
  now?: () => Date
  max_attempts_per_step?: number
  /**
   * Maximum proof steps executing at once. Default 2. Steps are still decided
   * in compiled order, and a step with `depends_on` waits for its prerequisites
   * to settle, so budget accounting and records match sequential execution.
   */
  step_concurrency?: number
}

export type RunProofCampaignOptions = {
  budget_limit_units: number
  previous?: ProofCampaignRecord
  retry_failed?: boolean
}

/**
 * Deep Proof Campaign Module. Its Interface accepts one state-bound Hypothesis,
 * a cumulative budget, and an optional prior record. Compilation, ordering,
 * prerequisites, retries, attempt history, and resume integrity remain local to
 * the Implementation.
 */
export class ProofCampaignController {
  readonly #proofs: Pick<ProofExecutionController, 'execute'>
  readonly #now: () => Date
  readonly #maxAttempts: number
  readonly #stepConcurrency: number

  constructor(options: ProofCampaignControllerOptions) {
    this.#proofs = options.proofs
    this.#now = options.now ?? (() => new Date())
    this.#maxAttempts = Math.max(1, Math.min(options.max_attempts_per_step ?? 2, 10))
    this.#stepConcurrency = Math.max(1, Math.min(Math.floor(options.step_concurrency ?? 2), 8))
  }

  async run(rawHypothesis: HypothesisLedgerRecord, options: RunProofCampaignOptions): Promise<ProofCampaignRecord> {
    const hypothesis = hypothesisLedgerRecordSchema.parse(rawHypothesis)
    if (!Number.isInteger(options.budget_limit_units) || options.budget_limit_units < 0 || options.budget_limit_units > 10_000) {
      throw new Error('Proof Campaign budget limit must be an integer between 0 and 10000.')
    }
    const compiled = compileSteps(hypothesis)
    const campaignId = campaignIdentity(hypothesis, compiled)
    const previous = options.previous
      ? assertPreviousCampaign(hypothesis, compiled, campaignId, options.previous)
      : undefined
    if (previous && options.budget_limit_units < previous.budget.limit_units) {
      throw new Error('Proof Campaign cumulative budget cannot shrink on resume.')
    }

    const initialTime = previous?.started_at ?? this.#now().toISOString()
    const steps: ProofCampaignStep[] = compiled.map((step, index) => previous
      ? structuredClone(previous.steps[index]!)
      : { ...structuredClone(step), status: 'pending', attempts: [] })
    let spent = steps.flatMap((step) => step.attempts).reduce((sum, attempt) => sum + attempt.cost_units, 0)

    // Decisions (skip, defer, budget) are made strictly in compiled order and
    // budget is reserved synchronously at decision time, exactly as in a
    // sequential loop. Only execution overlaps: an independent step launches
    // without waiting for earlier steps to finish, while a step with
    // `depends_on` waits for those executions before its prerequisite check.
    const executions = new Map<string, Promise<void>>()
    const active = new Set<Promise<void>>()
    for (const step of steps) {
      if (step.status === 'completed' || step.status === 'skipped') continue
      if (step.status === 'failed' && (!options.retry_failed || step.attempts.length >= this.#maxAttempts)) continue
      delete step.reason

      const terminalReason = terminalPolicyReason(hypothesis, step)
      if (terminalReason) {
        step.status = 'skipped'
        step.reason = terminalReason
        continue
      }
      if (['coverage', 'mutation'].includes(step.stage)
        && !hypothesis.subject.affected_code.some((location) => location.start_line !== undefined)) {
        step.status = 'deferred'
        step.reason = 'Changed-region proof requires at least one state-bound Hypothesis line range.'
        continue
      }
      await Promise.all(step.depends_on.map((id) => executions.get(id)).filter((item): item is Promise<void> => Boolean(item)))
      const prerequisite = prerequisiteDecision(step, steps)
      if (prerequisite.status) {
        step.status = prerequisite.status
        step.reason = prerequisite.reason
        continue
      }
      if (spent + step.cost_units > options.budget_limit_units) {
        step.status = 'pending'
        step.reason = `Step requires ${step.cost_units} units but only ${options.budget_limit_units - spent} remain.`
        continue
      }

      const sequence = step.attempts.length + 1
      const attemptId = identifier('proofa', { campaign_id: campaignId, step_id: step.step_id, sequence })
      spent += step.cost_units
      while (active.size >= this.#stepConcurrency) await Promise.race(active)
      const execution = this.#attempt(hypothesis, step, attemptId, sequence)
      const tracked = execution.finally(() => { active.delete(tracked) })
      active.add(tracked)
      executions.set(step.step_id, tracked)
    }
    await Promise.all(executions.values())

    const evidenceIds = [...new Set(steps.flatMap((step) => step.attempts)
      .flatMap((attempt) => attempt.execution?.evidence?.evidence_id ? [attempt.execution.evidence.evidence_id] : []))].sort()
    const mutableProjection = (items: readonly ProofCampaignStep[]) => items.map((step) => ({
      status: step.status, reason: step.reason ?? null, attempts: step.attempts,
    }))
    if (previous && previous.budget.limit_units === options.budget_limit_units
      && canonicalCritiqueJson(mutableProjection(previous.steps)) === canonicalCritiqueJson(mutableProjection(steps))) {
      return structuredClone(previous)
    }
    return proofCampaignRecordSchema.parse({
      schema_version: 'critique.proof-campaign.v1',
      campaign_id: campaignId,
      revision: (previous?.revision ?? 0) + 1,
      hypothesis_id: hypothesis.hypothesis_id,
      repository_state_digest: hypothesis.repository_state_digest,
      status: campaignStatus(steps),
      budget: {
        limit_units: options.budget_limit_units,
        spent_units: spent,
        remaining_units: options.budget_limit_units - spent,
      },
      steps,
      evidence_ids: evidenceIds,
      started_at: initialTime,
      updated_at: this.#now().toISOString(),
    })
  }

  /** Execute one budgeted attempt; controller errors are recorded, never thrown. */
  async #attempt(
    hypothesis: HypothesisLedgerRecord,
    step: ProofCampaignStep,
    attemptId: string,
    sequence: number,
  ): Promise<void> {
    const startedAt = this.#now().toISOString()
    try {
      const execution = proofExecutionRecordSchema.parse(await this.#proofs.execute(hypothesis, step.queue_entry))
      step.attempts.push({
        attempt_id: attemptId, sequence, status: 'completed', cost_units: step.cost_units,
        execution, started_at: startedAt, completed_at: this.#now().toISOString(),
      })
      step.status = 'completed'
    } catch (error) {
      const message = redactCapsuleText(error instanceof Error ? error.message : String(error)).text.slice(0, 2_000).trim()
        || 'Proof controller failed without a safe error message.'
      step.attempts.push({
        attempt_id: attemptId, sequence, status: 'controller_error', cost_units: step.cost_units,
        error_message: message, started_at: startedAt, completed_at: this.#now().toISOString(),
      })
      step.status = 'failed'
      step.reason = message
    }
  }
}
