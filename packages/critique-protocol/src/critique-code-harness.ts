import { z } from 'zod'

import { critiqueDepthSchema, critiqueDigestSchema } from './agent-protocol.js'
import {
  adjudicationDecisionSchema,
  adjudicatorRecommendationSchema,
  hypothesisLedgerRecordSchema,
  proofCampaignRecordSchema,
  specialistPanelRunSchema,
} from './review-controller.js'
import { reviewLabCalibrationSchema } from './review-lab.js'
import { critiqueCodePreflightSchema, critiqueCodeReviewRouteSchema } from './review-routing.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)

export const critiqueCodeReviewCaseSchema = z.object({
  hypothesis: hypothesisLedgerRecordSchema,
  campaign: proofCampaignRecordSchema,
  status: z.enum(['adjudicated', 'failed']),
  recommendation: adjudicatorRecommendationSchema.optional(),
  decision: adjudicationDecisionSchema.optional(),
  error_message: boundedText(2_000).optional(),
}).strict().superRefine((value, context) => {
  if (value.campaign.hypothesis_id !== value.hypothesis.hypothesis_id
    || value.campaign.repository_state_digest !== value.hypothesis.repository_state_digest) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['campaign'], message: 'Review Case Campaign must target the exact Hypothesis and repository state.' })
  }
  if (value.status === 'adjudicated' && (!value.recommendation || !value.decision)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['decision'], message: 'Adjudicated Review Cases require recommendation and controller decision.' })
  }
  if (value.status === 'failed' && (!value.error_message || value.recommendation || value.decision)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['error_message'], message: 'Failed Review Cases require only a bounded error.' })
  }
  if (value.recommendation && value.recommendation.hypothesis_id !== value.hypothesis.hypothesis_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['recommendation'], message: 'Adjudicator recommendation targets another Hypothesis.' })
  }
  if (value.decision && value.decision.hypothesis_id !== value.hypothesis.hypothesis_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['decision'], message: 'Adjudication decision targets another Hypothesis.' })
  }
})

export const critiqueCodeFindingSchema = z.object({
  hypothesis_id: z.string().regex(/^hyp_[a-f0-9]{24}$/),
  decision_id: z.string().regex(/^adj_[a-f0-9]{24}$/),
  proof_state: z.enum(['SUPPORTED', 'PROVEN']),
  severity: z.enum(['critical', 'high', 'medium', 'low']),
  defect_class: z.enum([
    'correctness', 'security', 'contract', 'state', 'concurrency', 'migration',
    'architecture', 'test_gap', 'performance', 'dependency', 'documentation',
  ]),
  claim: boundedText(2_000),
  mechanism: boundedText(4_000),
  expected_bad_behavior: boundedText(2_000),
  affected_code: z.array(z.object({
    path: boundedText(1_024), symbol: boundedText(512).optional(),
    start_line: z.number().int().positive().optional(), end_line: z.number().int().positive().optional(),
  }).strict()).min(1).max(100),
  evidence_ids: z.array(z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/)).min(1).max(100),
  threat_model_refs: z.array(boundedText(255)).max(500),
}).strict()

export const critiqueCodeReviewReportSchema = z.object({
  schema_version: z.literal('critique.code-review.v1'),
  review_run_id: z.string().regex(/^review_[A-Za-z0-9_-]{1,128}$/),
  repository_state_digest: critiqueDigestSchema,
  depth: critiqueDepthSchema,
  status: z.enum(['complete', 'partial', 'failed']),
  conclusion: z.enum(['findings_promoted', 'none_promoted', 'incomplete', 'failed']),
  panel: specialistPanelRunSchema,
  cases: z.array(critiqueCodeReviewCaseSchema).max(800),
  findings: z.array(critiqueCodeFindingSchema).max(800),
  proof_budget: z.object({
    limit_units: z.number().int().nonnegative().max(100_000),
    spent_units: z.number().int().nonnegative().max(100_000),
    remaining_units: z.number().int().nonnegative().max(100_000),
  }).strict(),
  diversity: z.object({
    nominal_lanes: z.number().int().nonnegative().max(40),
    providers: z.number().int().nonnegative().max(40),
    families: z.number().int().nonnegative().max(40),
    calibrated_effective_reviewers: z.number().finite().min(1).max(40).optional(),
    calibration_id: z.string().regex(/^cal_[a-f0-9]{24}$/).optional(),
    confidence_interval: z.tuple([z.number().finite().min(1), z.number().finite().min(1)]).optional(),
    limitation: boundedText(2_000),
  }).strict(),
  calibration: reviewLabCalibrationSchema.optional(),
  limitations: z.array(boundedText(2_000)).max(200),
  completed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.panel.panel.review_run_id !== value.review_run_id
    || value.panel.panel.repository_state_digest !== value.repository_state_digest
    || value.panel.panel.depth !== value.depth) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['panel'], message: 'Top-level review identity, state, and depth must match the Specialist Panel.' })
  }
  const caseIds = value.cases.map((item) => item.hypothesis.hypothesis_id)
  if (new Set(caseIds).size !== caseIds.length
    || JSON.stringify([...caseIds].sort()) !== JSON.stringify([...value.panel.accepted_hypothesis_ids].sort())) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['cases'], message: 'Review Cases must cover every accepted Panel Hypothesis exactly once.' })
  }
  const expectedFindings = value.cases.filter((item) => item.decision?.promoted).map((item) => item.hypothesis.hypothesis_id).sort()
  if (JSON.stringify(value.findings.map((item) => item.hypothesis_id).sort()) !== JSON.stringify(expectedFindings)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['findings'], message: 'Findings must be derived exactly from promoted controller decisions.' })
  }
  const spent = value.cases.reduce((sum, item) => sum + item.campaign.budget.spent_units, 0)
  if (spent !== value.proof_budget.spent_units
    || value.proof_budget.remaining_units !== value.proof_budget.limit_units - spent || spent > value.proof_budget.limit_units) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['proof_budget'], message: 'Top-level proof budget must equal all Campaign spend.' })
  }
  const incompleteCases = value.cases.some((item) =>
    item.status === 'failed'
    || item.decision?.outcome === 'followup_requested'
    || item.decision?.outcome === 'stale'
    || (item.campaign.status !== 'complete'
      && !item.decision?.promoted
      && item.decision?.outcome !== 'refuted'))
  const expectedStatus = value.panel.status === 'failed' ? 'failed'
    : value.panel.status === 'partial' || incompleteCases ? 'partial' : 'complete'
  if (value.status !== expectedStatus) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: `Review status must be ${expectedStatus}.` })
  }
  const expectedConclusion = expectedStatus === 'failed' ? 'failed'
    : expectedStatus === 'partial' ? 'incomplete'
      : value.findings.length > 0 ? 'findings_promoted' : 'none_promoted'
  if (value.conclusion !== expectedConclusion) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['conclusion'], message: `Review conclusion must be ${expectedConclusion}.` })
  }
  if ((value.calibration !== undefined) !== (value.diversity.calibration_id !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['calibration'], message: 'Calibrated diversity requires the complete Review Lab calibration artifact.' })
  }
  if (value.calibration && (value.diversity.calibration_id !== value.calibration.calibration_id
    || value.diversity.calibrated_effective_reviewers === undefined
    || value.diversity.confidence_interval === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['diversity'], message: 'Diversity calibration identity, effective count, and interval must be projected together.' })
  }
  if (value.diversity.confidence_interval && value.diversity.confidence_interval[0] > value.diversity.confidence_interval[1]) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['diversity', 'confidence_interval'], message: 'Diversity confidence interval lower bound cannot exceed its upper bound.' })
  }
})

export const critiqueCodePreflightPhaseSchema = z.enum(['gate_only', 'complete'])

/**
 * Preflight record carried by CritiqueCode review Outcomes. `phase` is optional
 * for read compatibility (absent means complete): `gate_only` marks a record
 * whose blocking gate checks finished while advisory checks were still running,
 * and `complete` marks a record with every routed check settled. Every base
 * Preflight invariant still applies.
 */
export const critiqueCodePhasedPreflightSchema = critiqueCodePreflightSchema.innerType()
  .extend({ phase: critiqueCodePreflightPhaseSchema.optional() })
  .strict()
  .superRefine((value, context) => {
    const { phase: _phase, ...base } = value
    const parsed = critiqueCodePreflightSchema.safeParse(base)
    if (parsed.success) return
    for (const issue of parsed.error.issues) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: issue.path, message: issue.message })
    }
  })

export const critiqueCodeReviewOutcomeSchema = z.object({
  schema_version: z.literal('critique.code-review-outcome.v1'),
  route: critiqueCodeReviewRouteSchema,
  preflight: critiqueCodePhasedPreflightSchema,
  status: z.enum(['deterministic_complete', 'blocked', 'reviewed', 'failed']),
  report: critiqueCodeReviewReportSchema.optional(),
  completed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.preflight.route.route_id !== value.route.route_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['preflight', 'route'], message: 'Review Outcome route must match its Preflight route.' })
  }
  const expected = value.preflight.status === 'deterministic_complete' ? 'deterministic_complete'
    : value.preflight.status === 'blocked' ? 'blocked' : value.report?.status === 'failed' ? 'failed' : 'reviewed'
  // Previously persisted failed attempts used reviewed; retain read compatibility.
  if (value.status !== expected && !(expected === 'failed' && value.status === 'reviewed')) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: `Review Outcome status must be ${expected}.` })
  }
  if ((value.status === 'reviewed' || value.status === 'failed') !== Boolean(value.report)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['report'], message: 'Reviewed and failed Outcomes must carry a CritiqueCode report.' })
  }
  if (value.report && (value.report.review_run_id !== value.route.review_run_id
    || value.report.repository_state_digest !== value.route.repository_state_digest
    || value.report.depth !== value.route.selected_depth)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['report'], message: 'Review report identity, state, and depth must match the enforced Route.' })
  }
})

export type CritiqueCodeReviewCase = z.infer<typeof critiqueCodeReviewCaseSchema>
export type CritiqueCodeFinding = z.infer<typeof critiqueCodeFindingSchema>
export type CritiqueCodeReviewReport = z.infer<typeof critiqueCodeReviewReportSchema>
export type CritiqueCodeReviewOutcome = z.infer<typeof critiqueCodeReviewOutcomeSchema>
export type CritiqueCodePreflightPhase = z.infer<typeof critiqueCodePreflightPhaseSchema>
export type CritiqueCodePhasedPreflight = z.infer<typeof critiqueCodePhasedPreflightSchema>
