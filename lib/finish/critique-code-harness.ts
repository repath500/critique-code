import {
  critiqueCodeReviewCaseSchema,
  critiqueCodeReviewReportSchema,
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
import type { PiAdjudicationResult, PiAdjudicatorController } from './pi-adjudicator.ts'
import { verifyCritiqueCodePreflight } from './critique-code-preflight.ts'
import type { PiSpecialistPanelController, PiSpecialistPanelResult } from './pi-specialist-panel.ts'
import type { ProofCampaignController } from './proof-campaign-controller.ts'
import type { ReviewReplayRecorder } from './review-replay.ts'

type PanelController = Pick<PiSpecialistPanelController, 'plan' | 'run'>
type CampaignController = Pick<ProofCampaignController, 'run'>
type AdjudicatorController = Pick<PiAdjudicatorController, 'adjudicate'>

export type CritiqueCodeHarnessOptions = {
  panel: PanelController
  campaigns: CampaignController
  adjudicator: AdjudicatorController
  replay?: Pick<ReviewReplayRecorder, 'append'>
  now?: () => Date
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

  constructor(options: CritiqueCodeHarnessOptions) {
    this.#panel = options.panel
    this.#campaigns = options.campaigns
    this.#adjudicator = options.adjudicator
    this.#replay = options.replay
    this.#now = options.now ?? (() => new Date())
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

    let spent = 0
    const cases: CritiqueCodeReviewCase[] = []
    const findings: CritiqueCodeFinding[] = []
    for (const hypothesis of orderedHypotheses(panelResult)) {
      const remaining = input.proof_budget_units - spent
      let campaign: ProofCampaignRecord
      try {
        campaign = await this.#campaigns.run(hypothesis, { budget_limit_units: remaining })
      } catch (error) {
        // Campaign compilation errors are exceptional because a failed Case
        // must still retain a protocol-valid Campaign. They therefore fail the
        // whole run instead of inventing an empty proof record.
        throw new Error(`Proof Campaign could not be compiled for ${hypothesis.hypothesis_id}: ${safeError(error)}`)
      }
      spent += campaign.budget.spent_units
      await this.#transition('campaign.completed', campaign)
      try {
        const adjudication = await this.#adjudicator.adjudicate({
          adjudication_run_id: `adjudicate_${input.review_run_id.replace(/^review_/, '')}_${hypothesis.hypothesis_id.slice(-12)}`,
          hypothesis,
          campaign,
          models: input.adjudicator_models,
          source_repository: input.source_repository,
          capsule: input.capsule,
          timeout_ms: input.timeout_ms,
        })
        const reviewCase = critiqueCodeReviewCaseSchema.parse({
          hypothesis, campaign, status: 'adjudicated',
          recommendation: adjudication.recommendation, decision: adjudication.decision,
        })
        cases.push(reviewCase)
        const finding = findingFor(hypothesis, adjudication)
        if (finding) findings.push(finding)
        await this.#transition('adjudication.completed', adjudication.decision)
      } catch (error) {
        const reviewCase = critiqueCodeReviewCaseSchema.parse({
          hypothesis, campaign, status: 'failed', error_message: safeError(error),
        })
        cases.push(reviewCase)
        await this.#transition('adjudication.failed', { hypothesis_id: hypothesis.hypothesis_id, error: reviewCase.error_message })
      }
    }

    // Panel accepted IDs are sorted identities; Cases are risk-ordered. The
    // report schema checks set equality while retaining useful risk order.
    const calibration = input.calibration ? reviewLabCalibrationSchema.parse(input.calibration) : undefined
    const diversity = panelResult.ledger.panelDiversity(calibration)
    const status = panelResult.record.status === 'failed' ? 'failed'
      : panelResult.record.status === 'partial' || cases.some((item) => item.status === 'failed') ? 'partial' : 'complete'
    const conclusion = status === 'failed' ? 'failed' : status === 'partial' ? 'incomplete'
      : findings.length > 0 ? 'findings_promoted' : 'none_promoted'
    const limitations = [
      ...panelResult.record.lanes.flatMap((lane) => lane.error_message ? [lane.error_message] : lane.submission?.limitations ?? []),
      ...cases.flatMap((item) => item.error_message ? [item.error_message] : item.recommendation?.missing_evidence ?? []),
      ...(input.proof_budget_units - spent === 0 && cases.some((item) => item.campaign.status === 'budget_exhausted')
        ? ['The global proof budget was exhausted; unresolved Campaign steps remain explicit and resumable.'] : []),
      ...(conclusion === 'none_promoted'
        ? ['No Finding survived controller adjudication. This means no defect was promoted under the executed scope; it is not proof that the change is correct.'] : []),
    ]
    const report = critiqueCodeReviewReportSchema.parse({
      schema_version: 'critique.code-review.v1', review_run_id: input.review_run_id,
      repository_state_digest: input.repository_state_digest, depth, status, conclusion,
      panel: panelResult.record, cases, findings,
      proof_budget: { limit_units: input.proof_budget_units, spent_units: spent, remaining_units: input.proof_budget_units - spent },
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
    await this.#transition('review.completed', report)
    return report
  }

  async #transition(stage: string, output: unknown): Promise<void> {
    await this.#replay?.append({ kind: 'controller_transition', actor: 'critique-code-harness', input: { stage }, output })
  }
}

export type CritiqueCodePanelPlan = SpecialistPanelPlan
