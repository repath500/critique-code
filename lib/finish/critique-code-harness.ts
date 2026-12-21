import {
  DECISION_OUTCOME_SCHEMA_VERSION,
  critiqueCodeFindingSchema,
  critiqueCodeReviewCaseSchema,
  critiqueCodeReviewReportSchema,
  decisionOutcomeSchema,
  reviewLabCalibrationSchema,
  type CritiqueCodeFinding,
  type CritiqueCodePreflight,
  type CritiqueCodeReviewCase,
  type CritiqueCodeReviewReport,
  type CritiqueDepth,
  type FinishCommand,
  type HypothesisLedgerRecord,
  type ProofCampaignRecord,
  type ReviewLabCalibration,
  type RepositoryIntelligenceSnapshot,
  type SpecialistModelIdentity,
  type SpecialistPanelPlan,
  type ThreatModel,
} from '@critique/protocol'

import { redactCapsuleText, type ChangeCapsule } from '../change-capsule/index.ts'
import {
  sha256Digest,
  type DecisionEventStore,
  type DecisionResult,
  type DecisionScheduler,
} from './decision-model/index.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import type { PiAdjudicationResult, PiAdjudicatorController } from './pi-adjudicator.ts'
import { verifyCritiqueCodePreflight } from './critique-code-preflight.ts'
import type { PiSpecialistPanelController, PiSpecialistPanelResult } from './pi-specialist-panel.ts'
import { proofCampaignBudgetDemand, type ProofCampaignController } from './proof-campaign-controller.ts'
import { proofBudgetCost } from './proof-planning.ts'
import { ProofBudgetPool } from './proof-budget-pool.ts'
import type { ReviewReplayRecorder } from './review-replay.ts'
import type { WorkspaceLease } from './runtime-providers.ts'
import { runCheckDag } from './check-dag-runner.ts'

type PanelController = Pick<PiSpecialistPanelController, 'plan' | 'run'>
type CampaignController = Pick<ProofCampaignController, 'run'>
/** `allocateLease` is optional: when present, adjudicator workspaces are pre-allocated during proof. */
type AdjudicatorController = Pick<PiAdjudicatorController, 'adjudicate'> & Partial<Pick<PiAdjudicatorController, 'allocateLease'>>

export type CritiqueCodeHarnessOptions = {
  panel: PanelController
  campaigns: CampaignController
  adjudicator: AdjudicatorController
  replay?: Pick<ReviewReplayRecorder, 'append'>
  now?: () => Date
  /**
   * Maximum hypotheses whose proof Campaign + adjudication run concurrently.
   * Default 4. With 1, hypotheses run strictly sequentially and each Campaign
   * is offered the whole remaining budget (the original greedy policy).
   */
  hypothesis_concurrency?: number
  /**
   * Optional bounded decision scheduler for ordering optional (non-critical)
   * hypothesis proof/disconfirmation passes. Never suppresses or demotes
   * critical hypotheses and never has verdict authority.
   */
  decision_scheduler?: Pick<DecisionScheduler, 'decide'>
  /** Optional outcome sink for closing the counterfactual learning loop. */
  decision_outcomes?: Pick<DecisionEventStore, 'appendOutcome'>
}

export type RunCritiqueCodeReviewInput = {
  review_run_id: string
  repository_state_digest: `sha256:${string}`
  source_repository: string
  command: FinishCommand
  depth?: CritiqueDepth
  capsule: ChangeCapsule
  specialist_models: readonly SpecialistModelIdentity[]
  adjudicator_models: readonly SpecialistModelIdentity[]
  threat_models?: readonly ThreatModel[]
  proof_budget_units: number
  timeout_ms: number
  calibration?: ReviewLabCalibration
  intelligence?: RepositoryIntelligenceSnapshot
  preflight: CritiqueCodePreflight
  /** Whether this repository is private (defaults true for safe data-boundary routing). */
  is_private_repo?: boolean
  /**
   * Streaming observer for promoted Findings. Called once per Finding, in the
   * same deterministic risk order as the report, as soon as every higher-risk
   * case has settled. Each Finding is schema-validated before delivery and
   * the observer receives a copy; observer errors never change the report.
   */
  on_finding?: (finding: CritiqueCodeFinding) => void | Promise<void>
}

const severityOrder = { critical: 0, high: 1, medium: 2, low: 3 } as const

function safeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return redactCapsuleText(raw).text.trim().slice(0, 2_000) || 'Review case failed without a usable error message.'
}

function orderedHypotheses(result: PiSpecialistPanelResult): HypothesisLedgerRecord[] {
  const priority = new Map(result.ledger.proofQueue(1_000).map((entry) => [entry.hypothesis_id, entry.priority]))
  return result.ledger.records().sort((left, right) =>
    (priority.get(right.hypothesis_id) ?? 0) - (priority.get(left.hypothesis_id) ?? 0)
    || severityOrder[left.severity] - severityOrder[right.severity]
    || Number(right.disagreement) - Number(left.disagreement)
    || left.hypothesis_id.localeCompare(right.hypothesis_id))
}

function findingFor(hypothesis: HypothesisLedgerRecord, adjudication: PiAdjudicationResult): CritiqueCodeFinding | undefined {
  const decision = adjudication.decision
  if (!decision.promoted || (decision.proof_state !== 'SUPPORTED' && decision.proof_state !== 'PROVEN')) return undefined
  return {
    hypothesis_id: hypothesis.hypothesis_id,
    decision_id: decision.decision_id,
    proof_state: decision.proof_state,
    severity: hypothesis.severity,
    defect_class: hypothesis.subject.defect_class,
    claim: decision.claim,
    mechanism: hypothesis.mechanism,
    expected_bad_behavior: hypothesis.expected_bad_behavior,
    affected_code: hypothesis.subject.affected_code,
    evidence_ids: decision.accepted_evidence_ids,
    threat_model_refs: hypothesis.threat_model_refs,
  }
}

/**
 * Native CritiqueCode composition Module. It coordinates Pi discovery,
 * controller proof, and fresh adjudication while preserving each deep Module's
 * Interface. It neither shells out to another agent harness nor projects into
 * the CLI/legacy completion path.
 */
export class CritiqueCodeHarness {
  readonly #panel: PanelController
  readonly #campaigns: CampaignController
  readonly #adjudicator: AdjudicatorController
  readonly #replay?: Pick<ReviewReplayRecorder, 'append'>
  readonly #now: () => Date
  readonly #hypothesisConcurrency: number
  readonly #decisionScheduler?: Pick<DecisionScheduler, 'decide'>
  readonly #decisionOutcomes?: Pick<DecisionEventStore, 'appendOutcome'>

  constructor(options: CritiqueCodeHarnessOptions) {
    this.#hypothesisConcurrency = Math.max(1, Math.floor(options.hypothesis_concurrency ?? 4))
    this.#panel = options.panel
    this.#campaigns = options.campaigns
    this.#adjudicator = options.adjudicator
    this.#replay = options.replay
    this.#now = options.now ?? (() => new Date())
    this.#decisionScheduler = options.decision_scheduler
    this.#decisionOutcomes = options.decision_outcomes
  }

  async review(input: RunCritiqueCodeReviewInput): Promise<CritiqueCodeReviewReport> {
    if (!Number.isInteger(input.proof_budget_units) || input.proof_budget_units < 0 || input.proof_budget_units > 100_000) {
      throw new Error('CritiqueCode proof budget must be an integer between 0 and 100000.')
    }
    if (input.capsule.digest !== input.repository_state_digest) throw new Error('CritiqueCode repository state does not match the Change Capsule.')
    const preflight = verifyCritiqueCodePreflight(input.preflight)
    if (!preflight.model_spend_allowed || preflight.route.review_run_id !== input.review_run_id
      || preflight.route.repository_state_digest !== input.repository_state_digest) {
      throw new Error('CritiqueCode Harness requires an allowed, state-bound Preflight record for this review run.')
    }
    const depth = input.depth ?? 'standard'
    if (preflight.route.selected_depth !== depth) throw new Error('CritiqueCode review depth does not match the enforced Preflight Route.')
    const plan = this.#panel.plan({
      review_run_id: input.review_run_id,
      repository_state_digest: input.repository_state_digest,
      command: input.command,
      capsule: input.capsule,
      models: input.specialist_models,
      depth,
    })
    await this.#transition('panel.planned', plan)
    const panelResult = await this.#panel.run({
      plan,
      source_repository: input.source_repository,
      command: input.command,
      capsule: input.capsule,
      threat_models: input.threat_models,
      timeout_ms: input.timeout_ms,
      intelligence: input.intelligence,
      preflight,
    })
    await this.#transition('panel.completed', panelResult.record)

    let hypotheses = orderedHypotheses(panelResult)
    let investigationDecision: DecisionResult | undefined
    const decisionStartedAt = this.#now().getTime()
    if (this.#decisionScheduler && hypotheses.length > 0) {
      const requiredIds = hypotheses
        .filter((hypothesis) => hypothesis.severity === 'critical')
        .map((hypothesis) => hypothesis.hypothesis_id)
      const optionalHypotheses = hypotheses.filter((hypothesis) => hypothesis.severity !== 'critical')
      if (optionalHypotheses.length > 0) {
        const baselineOrder = hypotheses.map((hypothesis) => hypothesis.hypothesis_id)
        const statePayload = canonicalCritiqueJson({
          review_run_id: input.review_run_id,
          depth,
          changed_paths: input.capsule.changed_paths,
          hypotheses: hypotheses.map((hypothesis) => ({
            id: hypothesis.hypothesis_id,
            severity: hypothesis.severity,
            defect_class: hypothesis.subject.defect_class,
            disagreement: hypothesis.disagreement,
            affected_paths: hypothesis.subject.affected_code.map((loc) => loc.path),
          })),
        })
        try {
          investigationDecision = await this.#decisionScheduler.decide({
            parent_run_id: input.review_run_id,
            step_id: 'proof_queue_order',
            stage: 'review_investigation',
            task_revision: input.repository_state_digest,
            task_family: 'hypothesis_disconfirmation_order',
            tree_digest: input.repository_state_digest,
            state: statePayload,
            packet_digest: sha256Digest(statePayload),
            question_version: 'hypothesis-order.v1',
            eligible_ids: baselineOrder,
            required_ids: requiredIds,
            baseline_order: baselineOrder,
            candidates: optionalHypotheses.map((hypothesis) => ({
              candidate_id: hypothesis.hypothesis_id,
              question_prompt: `Does verifying or disconfirming ${hypothesis.subject.defect_class} (${hypothesis.severity}) on ${hypothesis.subject.affected_code[0]?.path ?? 'changed code'} merit earlier proof budget?`,
              features: {
                graph_distance: 0,
                trait_weight: hypothesis.severity === 'high' ? 0.9 : hypothesis.severity === 'medium' ? 0.6 : 0.3,
                obligation_priority: hypothesis.severity === 'high' ? 0.85 : hypothesis.severity === 'medium' ? 0.55 : 0.25,
                test_coverage: hypothesis.proof_plan.length > 0 ? 0.8 : 0.2,
                specialist_disagreement: hypothesis.disagreement ? 1 : 0,
              },
            })),
            is_private_repo: input.is_private_repo ?? true,
          })
          const byId = new Map(hypotheses.map((hypothesis) => [hypothesis.hypothesis_id, hypothesis]))
          hypotheses = investigationDecision.executed_order
            .map((id) => byId.get(id))
            .filter((hypothesis): hypothesis is HypothesisLedgerRecord => hypothesis !== undefined)
          if (investigationDecision.event) {
            await this.#transition('decision.recorded', {
              decision_id: investigationDecision.event.decision_id,
              applied: investigationDecision.applied,
              fallback_reason: investigationDecision.fallback_reason ?? null,
            })
          }
        } catch {
          // Decision scheduling is advisory only; fall back to deterministic risk order.
        }
      }
    }
    const concurrency = this.#hypothesisConcurrency
    // Budget reservation: each Campaign runs against a reservation carved out
    // of the global pool before it starts, so concurrent Campaigns can never
    // collectively overspend. Reservations are sized from each Hypothesis's
    // own plan (never more than it can spend, at least its first reproduction
    // when the pool allows) and returned budget goes to the highest-risk
    // Hypothesis still waiting. Sequential mode (concurrency 1) keeps the
    // original greedy behavior of offering every remaining unit.
    const pool = new ProofBudgetPool(
      input.proof_budget_units,
      // A plan that cannot compile is reported by the Campaign itself below.
      hypotheses.map((hypothesis) => {
        try { return proofCampaignBudgetDemand(hypothesis) } catch { return { demand_units: input.proof_budget_units, floor_units: 0 } }
      }),
      { greedy: concurrency === 1 },
    )
    type CaseOutcome = { reviewCase: CritiqueCodeReviewCase; finding?: CritiqueCodeFinding; transitions: Array<[string, unknown]> }
    // Replay transitions stay in deterministic risk order: each hypothesis
    // buffers its own, and they are flushed as soon as every higher-risk
    // hypothesis has flushed.
    const ready: Array<CaseOutcome | undefined> = new Array(hypotheses.length)
    let flushed = 0
    let flushChain: Promise<void> = Promise.resolve()
    const flush = () => {
      flushChain = flushChain.then(async () => {
        while (flushed < ready.length && ready[flushed]) {
          const settledCase = ready[flushed]!
          for (const [stage, output] of settledCase.transitions) await this.#transition(stage, output)
          flushed += 1
          if (settledCase.finding && input.on_finding) await this.#emitFinding(input.on_finding, settledCase.finding)
        }
      })
      return flushChain
    }
    const settled = await runCheckDag<HypothesisLedgerRecord, CaseOutcome>({
      items: hypotheses,
      getId: (hypothesis, index) => `${index}:${hypothesis.hypothesis_id}`,
      concurrency,
      execute: async (hypothesis, { index }) => {
        const reservation = await pool.reserve(index)
        // Pre-allocate the adjudicator workspace while the Campaign runs; the
        // lease is released after the first adjudication or on any exit path.
        const lease = this.#preallocateLease(input)
        let leaseReleased = false
        const releaseLease = async () => {
          if (leaseReleased) return
          leaseReleased = true
          const acquired = await lease
          await acquired?.release().catch(() => undefined)
        }
        try {
          const transitions: Array<[string, unknown]> = []
          let campaign: ProofCampaignRecord
          try {
            campaign = await this.#campaigns.run(hypothesis, { budget_limit_units: reservation })
          } catch (error) {
            pool.release(reservation)
            // Campaign compilation errors are exceptional because a failed Case
            // must still retain a protocol-valid Campaign. They therefore fail the
            // whole run instead of inventing an empty proof record.
            throw new Error(`Proof Campaign could not be compiled for ${hypothesis.hypothesis_id}: ${safeError(error)}`)
          }
          const campaignSpent = campaign.budget.spent_units
          if (!Number.isInteger(campaignSpent) || campaignSpent < 0 || campaignSpent > reservation) {
            pool.release(reservation)
            throw new Error(`Proof Campaign for ${hypothesis.hypothesis_id} spent ${campaignSpent} units against a ${reservation}-unit reservation.`)
          }
          pool.settle(reservation, campaignSpent)
          transitions.push(['campaign.completed', campaign])
          let outcome: CaseOutcome
          try {
            const preallocated = await lease
            let adjudication: PiAdjudicationResult
            try {
              adjudication = await this.#adjudicator.adjudicate({
                adjudication_run_id: `adjudicate_${input.review_run_id.replace(/^review_/, '')}_${hypothesis.hypothesis_id.slice(-12)}`,
                hypothesis,
                campaign,
                models: input.adjudicator_models,
                source_repository: input.source_repository,
                capsule: input.capsule,
                timeout_ms: input.timeout_ms,
                ...(preallocated ? { preallocated_lease: preallocated } : {}),
              })
            } finally {
              await releaseLease()
            }
            transitions.push(['adjudication.completed', adjudication.decision])

            // Execute at most one bounded follow-up on the same repository state
            // when the adjudicator selected an eligible proof-plan request and
            // incremental budget is available in the pool.
            if (adjudication.decision.outcome === 'followup_requested' && adjudication.decision.followup_request) {
              const requestedJson = canonicalCritiqueJson(adjudication.decision.followup_request)
              const matchingStep = campaign.steps.find((step) =>
                canonicalCritiqueJson(step.queue_entry.request) === requestedJson)
              const stepNeedsWork = matchingStep
                ? matchingStep.status === 'pending' || matchingStep.status === 'failed' || matchingStep.status === 'deferred'
                : false
              const neededUnits = matchingStep
                ? matchingStep.cost_units
                : proofBudgetCost(adjudication.decision.followup_request.budget_class)
              const extraReserved = stepNeedsWork ? pool.reserveAdditional(neededUnits) : 0
              if (extraReserved > 0) {
                const previousSpent = campaign.budget.spent_units
                const cumulativeLimit = Math.max(campaign.budget.limit_units, previousSpent + extraReserved)
                let resumed: ProofCampaignRecord
                try {
                  resumed = await this.#campaigns.run(hypothesis, {
                    budget_limit_units: cumulativeLimit,
                    previous: campaign,
                    retry_failed: matchingStep?.status === 'failed',
                  })
                } catch (error) {
                  pool.releaseAdditional(extraReserved)
                  throw error
                }
                const incrementalSpent = resumed.budget.spent_units - previousSpent
                if (!Number.isInteger(incrementalSpent) || incrementalSpent < 0 || incrementalSpent > extraReserved) {
                  pool.releaseAdditional(extraReserved)
                  throw new Error(`Follow-up Proof Campaign for ${hypothesis.hypothesis_id} spent ${incrementalSpent} incremental units against a ${extraReserved}-unit reservation.`)
                }
                pool.settleAdditional(extraReserved, incrementalSpent)
                const progressed = resumed.revision > campaign.revision
                  || resumed.evidence_ids.length > campaign.evidence_ids.length
                campaign = resumed
                transitions.push(['campaign.followup_completed', campaign])
                if (progressed) {
                  adjudication = await this.#adjudicator.adjudicate({
                    adjudication_run_id: `adjudicate_${input.review_run_id.replace(/^review_/, '')}_${hypothesis.hypothesis_id.slice(-12)}_fu`,
                    hypothesis,
                    campaign,
                    models: input.adjudicator_models,
                    source_repository: input.source_repository,
                    capsule: input.capsule,
                    timeout_ms: input.timeout_ms,
                  })
                  transitions.push(['adjudication.followup_completed', adjudication.decision])
                }
              }
            }

            const reviewCase = critiqueCodeReviewCaseSchema.parse({
              hypothesis, campaign, status: 'adjudicated',
              recommendation: adjudication.recommendation, decision: adjudication.decision,
            })
            const finding = findingFor(hypothesis, adjudication)
            outcome = { reviewCase, ...(finding ? { finding } : {}), transitions }
          } catch (error) {
            const reviewCase = critiqueCodeReviewCaseSchema.parse({
              hypothesis, campaign, status: 'failed', error_message: safeError(error),
            })
            transitions.push(['adjudication.failed', { hypothesis_id: hypothesis.hypothesis_id, error: reviewCase.error_message }])
            outcome = { reviewCase, transitions }
          }
          ready[index] = outcome
          await flush()
          return outcome
        } finally {
          await releaseLease()
        }
      },
    })
    await flushChain
    const rejected = settled.find((entry) => entry.status === 'rejected')
    if (rejected?.status === 'rejected') throw rejected.error
    const cases: CritiqueCodeReviewCase[] = []
    const findings: CritiqueCodeFinding[] = []
    for (const entry of settled) {
      if (entry.status !== 'fulfilled') continue
      cases.push(entry.value.reviewCase)
      if (entry.value.finding) findings.push(entry.value.finding)
    }

    // Panel accepted IDs are sorted identities; Cases are risk-ordered. The
    // report schema checks set equality while retaining useful risk order.
    const calibration = input.calibration ? reviewLabCalibrationSchema.parse(input.calibration) : undefined
    const diversity = panelResult.ledger.panelDiversity(calibration)
    const incompleteCases = cases.some((item) =>
      item.status === 'failed'
      || item.decision?.outcome === 'followup_requested'
      || item.decision?.outcome === 'stale'
      || (item.campaign.status !== 'complete'
        && !item.decision?.promoted
        && item.decision?.outcome !== 'refuted'))
    const status = panelResult.record.status === 'failed' ? 'failed'
      : panelResult.record.status === 'partial' || incompleteCases ? 'partial' : 'complete'
    const conclusion = status === 'failed' ? 'failed' : status === 'partial' ? 'incomplete'
      : findings.length > 0 ? 'findings_promoted' : 'none_promoted'
    const pendingFollowups = cases.filter((item) => item.decision?.outcome === 'followup_requested')
    const limitations = [
      ...panelResult.record.lanes.flatMap((lane) => lane.error_message ? [lane.error_message] : lane.submission?.limitations ?? []),
      ...cases.flatMap((item) => item.error_message ? [item.error_message] : item.recommendation?.missing_evidence ?? []),
      ...(pendingFollowups.length > 0
        ? [`${pendingFollowups.length} adjudicated ${pendingFollowups.length === 1 ? 'case still has' : 'cases still have'} an unexecuted follow-up proof request; coverage remains incomplete until resumed.`]
        : []),
      ...(cases.some((item) => item.campaign.status === 'budget_exhausted')
        ? [pool.remaining_units === 0
          ? 'The global proof budget was exhausted; unresolved Campaign steps remain explicit and resumable.'
          : 'The proof budget could not cover every planned Campaign step; unresolved steps remain explicit and resumable.']
        : []),
      ...(conclusion === 'none_promoted'
        ? ['No Finding survived controller adjudication. This means no defect was promoted under the executed scope; it is not proof that the change is correct.'] : []),
    ]
    const report = critiqueCodeReviewReportSchema.parse({
      schema_version: 'critique.code-review.v1', review_run_id: input.review_run_id,
      repository_state_digest: input.repository_state_digest, depth, status, conclusion,
      panel: panelResult.record, cases, findings,
      proof_budget: { limit_units: input.proof_budget_units, spent_units: pool.spent_units, remaining_units: pool.remaining_units },
      diversity: {
        nominal_lanes: diversity.nominal_lanes, providers: diversity.providers, families: diversity.families,
        ...(diversity.calibrated_effective_reviewers === undefined ? {} : {
          calibrated_effective_reviewers: diversity.calibrated_effective_reviewers,
          calibration_id: diversity.calibration!.calibration_id,
          confidence_interval: diversity.calibration!.confidence_interval,
        }),
        limitation: diversity.limitation,
      },
      ...(calibration ? { calibration } : {}),
      limitations: [...new Set(limitations)].slice(0, 200), completed_at: this.#now().toISOString(),
    })
    if (investigationDecision?.event && this.#decisionOutcomes) {
      const targetId = investigationDecision.event.actual_action_id
      const targetCase = cases.find((item) => item.hypothesis.hypothesis_id === targetId)
      const settledClaim = Boolean(targetCase?.decision?.promoted)
        || targetCase?.decision?.outcome === 'refuted'
      const changedOutcome = settledClaim
      const observationIds = [
        ...(targetCase?.campaign.evidence_ids ?? []),
        ...(targetCase?.decision?.accepted_evidence_ids ?? []),
      ].filter((id) => /^[A-Za-z0-9_.:-]{1,128}$/.test(id))
      try {
        const outcome = decisionOutcomeSchema.parse({
          schema_version: DECISION_OUTCOME_SCHEMA_VERSION,
          decision_id: investigationDecision.event.decision_id,
          settled_claim: settledClaim,
          changed_outcome: changedOutcome,
          actual_duration_ms: Math.max(0, this.#now().getTime() - decisionStartedAt),
          observation_ids: [...new Set(observationIds)].slice(0, 1_000),
          recorded_at: this.#now().toISOString(),
        })
        await this.#decisionOutcomes.appendOutcome(outcome)
      } catch {
        // Outcome logging must never fail a completed review.
      }
    }

    await this.#transition('review.completed', report)
    return report
  }

  /** Resolves to no lease when the adjudicator cannot pre-allocate or allocation fails. */
  #preallocateLease(input: RunCritiqueCodeReviewInput): Promise<WorkspaceLease | undefined> {
    if (!this.#adjudicator.allocateLease) return Promise.resolve(undefined)
    try {
      return this.#adjudicator.allocateLease({ source_repository: input.source_repository, capsule: input.capsule })
        .catch(() => undefined)
    } catch {
      return Promise.resolve(undefined)
    }
  }

  async #emitFinding(observer: NonNullable<RunCritiqueCodeReviewInput['on_finding']>, finding: CritiqueCodeFinding): Promise<void> {
    const validated = critiqueCodeFindingSchema.parse(finding)
    try {
      await observer(structuredClone(validated))
    } catch {
      // Streaming is advisory; the final report remains the source of truth.
    }
  }

  async #transition(stage: string, output: unknown): Promise<void> {
    await this.#replay?.append({ kind: 'controller_transition', actor: 'critique-code-harness', input: { stage }, output })
  }
}

export type CritiqueCodePanelPlan = SpecialistPanelPlan
