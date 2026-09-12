import { z } from 'zod'

import { critiqueDigestSchema, stateRefSchema } from './agent-protocol.js'
import { evidenceStrengthSchema, findingProofStateSchema } from './check-runtime.js'
import { defectClassSchema, reviewLensSchema, specialistModelIdentitySchema } from './review-controller.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const replayId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-f0-9]{24}$`))

export const reviewReplayPayloadSchema = z.object({
  original_digest: critiqueDigestSchema,
  storage: z.enum(['exact', 'redacted', 'digest_only']),
  json: z.string().max(8 * 1_024 * 1_024).optional(),
  stored_digest: critiqueDigestSchema.optional(),
  egress_decision_id: z.string().regex(/^egr_[a-f0-9]{24}$/),
}).strict().superRefine((value, context) => {
  if (value.storage === 'digest_only' && (value.json || value.stored_digest)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['json'], message: 'Digest-only replay payloads cannot retain content.' })
  }
  if (value.storage !== 'digest_only' && (!value.json || !value.stored_digest)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['json'], message: 'Replayable payloads require stored JSON and its digest.' })
  }
  if (value.storage === 'exact' && value.original_digest !== value.stored_digest) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['stored_digest'], message: 'Exact replay payload bytes must match the original digest.' })
  }
})

export const reviewReplayEntrySchema = z.object({
  entry_id: replayId('rpe'),
  sequence: z.number().int().nonnegative().max(100_000),
  kind: z.enum(['check_exchange', 'pi_session_create', 'pi_turn', 'controller_transition', 'artifact']),
  actor: boundedText(255),
  input: reviewReplayPayloadSchema,
  output: reviewReplayPayloadSchema,
  previous_entry_digest: critiqueDigestSchema.nullable(),
  entry_digest: critiqueDigestSchema,
  recorded_at: z.string().datetime(),
}).strict()

export const reviewReplayRecordSchema = z.object({
  schema_version: z.literal('critique.review-replay.v1'),
  replay_id: replayId('rpl'),
  run_id: boundedText(255),
  harness_version: boundedText(255),
  configuration_digest: critiqueDigestSchema,
  repository_state: stateRefSchema,
  entries: z.array(reviewReplayEntrySchema).max(100_000),
  replayability: z.enum(['exact', 'sanitized', 'partial']),
  limitations: z.array(boundedText(2_000)).max(100),
  created_at: z.string().datetime(),
  sealed_at: z.string().datetime(),
  replay_digest: critiqueDigestSchema,
}).strict().superRefine((value, context) => {
  for (const [index, entry] of value.entries.entries()) {
    if (entry.sequence !== index) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['entries', index, 'sequence'], message: 'Replay sequences must be contiguous and zero-based.' })
    }
    const expectedPrevious = index === 0 ? null : value.entries[index - 1]!.entry_digest
    if (entry.previous_entry_digest !== expectedPrevious) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['entries', index, 'previous_entry_digest'], message: 'Replay hash-chain predecessor is invalid.' })
    }
  }
  const hasDigestOnly = value.entries.some((entry) => entry.input.storage === 'digest_only' || entry.output.storage === 'digest_only')
  const hasRedacted = value.entries.some((entry) => entry.input.storage === 'redacted' || entry.output.storage === 'redacted')
  const expected = hasDigestOnly ? 'partial' : hasRedacted ? 'sanitized' : 'exact'
  if (value.replayability !== expected) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['replayability'], message: `Replayability must be ${expected} for its stored payloads.` })
  }
})

export const reviewLabJudgmentSchema = z.object({
  case_id: z.string().regex(/^case_[A-Za-z0-9_-]{1,128}$/),
  reviewer_id: z.string().regex(/^reviewer_[A-Za-z0-9_-]{1,128}$/),
  model: specialistModelIdentitySchema,
  lens: reviewLensSchema,
  defect_class: defectClassSchema,
  outcome: z.enum(['correct', 'false_positive', 'false_negative', 'wrong_mechanism', 'wrong_severity']),
  evaluated_at: z.string().datetime(),
}).strict()

export const reviewLabCorrelationCellSchema = z.object({
  left_reviewer_id: boundedText(255),
  right_reviewer_id: boundedText(255),
  common_cases: z.number().int().nonnegative(),
  error_correlation: z.number().finite().min(-1).max(1),
}).strict()

export const reviewLabCalibrationSchema = z.object({
  schema_version: z.literal('critique.review-lab-calibration.v1'),
  calibration_id: replayId('cal'),
  distribution_key: boundedText(255),
  reviewer_ids: z.array(boundedText(255)).min(2).max(100),
  reviewer_topology: z.array(z.object({
    reviewer_id: boundedText(255),
    model: specialistModelIdentitySchema,
    lens: reviewLensSchema,
  }).strict()).min(2).max(100),
  common_case_ids: z.array(z.string().regex(/^case_[A-Za-z0-9_-]{1,128}$/)).min(2).max(1_000_000),
  error_rates: z.record(boundedText(255), z.number().finite().min(0).max(1)),
  correlation_cells: z.array(reviewLabCorrelationCellSchema).min(4).max(10_000),
  mean_off_diagonal_error_correlation: z.number().finite().min(-1).max(1),
  effective_error_dimensions: z.number().finite().min(1).max(100),
  variance_equivalent_reviewers: z.number().finite().min(1).max(100),
  bootstrap: z.object({
    samples: z.number().int().min(100).max(10_000),
    confidence: z.literal(0.95),
    effective_error_dimensions_interval: z.tuple([z.number().finite().min(1), z.number().finite().min(1)]),
    variance_equivalent_reviewers_interval: z.tuple([z.number().finite().min(1), z.number().finite().min(1)]),
  }).strict(),
  limitations: z.array(boundedText(2_000)).min(1).max(100),
  calibrated_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const reviewers = new Set(value.reviewer_ids)
  const topologyIds = value.reviewer_topology.map((item) => item.reviewer_id)
  if (reviewers.size !== value.reviewer_ids.length || new Set(topologyIds).size !== topologyIds.length
    || topologyIds.some((id) => !reviewers.has(id)) || Object.keys(value.error_rates).some((id) => !reviewers.has(id))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['reviewer_ids'], message: 'Calibration reviewer identities and error rates must describe one unique panel.' })
  }
  if (Object.keys(value.error_rates).length !== reviewers.size || value.correlation_cells.length !== reviewers.size ** 2) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['correlation_cells'], message: 'Calibration must contain one full square correlation matrix.' })
  }
  for (const [name, interval] of [
    ['effective_error_dimensions_interval', value.bootstrap.effective_error_dimensions_interval],
    ['variance_equivalent_reviewers_interval', value.bootstrap.variance_equivalent_reviewers_interval],
  ] as const) {
    if (interval[0] > interval[1]) context.addIssue({ code: z.ZodIssueCode.custom, path: ['bootstrap', name], message: 'Calibration interval lower bound cannot exceed its upper bound.' })
  }
})

export const reviewLabGroundTruthSchema = z.object({
  truth_id: replayId('truth'),
  defect_class: defectClassSchema,
  severity: z.enum(['critical', 'high', 'medium', 'low']),
  subject_key: boundedText(1_024),
  mechanism_key: boundedText(1_024),
  basis: z.enum(['executable_reproduction', 'deterministic_specification', 'production_incident', 'expert_adjudication']),
  evidence_digest: critiqueDigestSchema,
}).strict()

export const reviewLabCaseProposalQuestionSchema = z.object({
  question_id: replayId('labq'),
  question: boundedText(2_000),
  suspected_defect_class: defectClassSchema.optional(),
  suspected_severity: z.enum(['critical', 'high', 'medium', 'low']).optional(),
  suspected_subject_key: boundedText(1_024).optional(),
  suspected_mechanism_key: boundedText(1_024).optional(),
  evidence_candidate_digests: z.array(critiqueDigestSchema).min(1).max(100),
}).strict().superRefine((value, context) => {
  const semantic = [value.suspected_defect_class, value.suspected_severity, value.suspected_subject_key, value.suspected_mechanism_key]
  if (semantic.some((item) => item !== undefined) && semantic.some((item) => item === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['suspected_defect_class'], message: 'Suspected defect semantics must be complete or absent.' })
  }
  if (new Set(value.evidence_candidate_digests).size !== value.evidence_candidate_digests.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence_candidate_digests'], message: 'Proposal evidence candidates must be unique.' })
  }
})

export const reviewLabCaseProposalSchema = z.object({
  schema_version: z.literal('critique.review-lab-case-proposal.v1'),
  proposal_id: replayId('labproposal'),
  replay_id: replayId('rpl'),
  replay_digest: critiqueDigestSchema,
  replayability: z.enum(['exact', 'sanitized']),
  trigger: z.enum(['production_incident', 'false_positive_feedback', 'false_negative_feedback', 'partial_review', 'rejected_repair', 'adjudication_disagreement']),
  source: z.enum(['production_redacted', 'false_positive', 'false_negative', 'partial_review', 'rejected_repair']),
  source_key: boundedText(1_024),
  distribution_key: boundedText(255),
  fixture_digest: critiqueDigestSchema,
  configuration_digest: critiqueDigestSchema,
  languages: z.array(boundedText(64)).min(1).max(32),
  priority: z.enum(['urgent', 'high', 'normal']),
  priority_reasons: z.array(boundedText(1_024)).min(1).max(20),
  questions: z.array(reviewLabCaseProposalQuestionSchema).min(1).max(100),
  limitations: z.array(boundedText(2_000)).max(100),
  proposed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.source === 'production_redacted' && value.replayability !== 'sanitized') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['replayability'], message: 'Production proposals require a sanitized replay.' })
  }
  if (new Set(value.languages).size !== value.languages.length
    || JSON.stringify([...value.languages].sort()) !== JSON.stringify(value.languages)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['languages'], message: 'Proposal languages must be unique and canonically sorted.' })
  }
  const questionIds = value.questions.map((item) => item.question_id)
  if (new Set(questionIds).size !== questionIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['questions'], message: 'Proposal question identities must be unique.' })
  }
})

export const reviewLabExpertLabelDecisionSchema = z.object({
  schema_version: z.literal('critique.review-lab-expert-label.v1'),
  label_decision_id: replayId('lablabel'),
  proposal_id: replayId('labproposal'),
  expert_id: z.string().regex(/^expert_[A-Za-z0-9_-]{1,128}$/),
  expertise_tags: z.array(boundedText(128)).min(1).max(50),
  review_mode: z.enum(['blind_to_model_output', 'model_output_visible']),
  decision: z.enum(['admit_clean', 'admit_defect', 'reject', 'needs_more_evidence']),
  reviewed_evidence_digests: z.array(critiqueDigestSchema).min(1).max(500),
  ground_truth: z.array(reviewLabGroundTruthSchema).max(500),
  rationale_digest: critiqueDigestSchema,
  decided_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const requiresTruth = value.decision === 'admit_defect'
  if (requiresTruth !== (value.ground_truth.length > 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['ground_truth'], message: 'Only admit-defect decisions carry one or more ground-truth labels.' })
  }
  if (new Set(value.expertise_tags).size !== value.expertise_tags.length
    || JSON.stringify([...value.expertise_tags].sort()) !== JSON.stringify(value.expertise_tags)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['expertise_tags'], message: 'Expertise tags must be unique and canonically sorted.' })
  }
  if (new Set(value.reviewed_evidence_digests).size !== value.reviewed_evidence_digests.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['reviewed_evidence_digests'], message: 'Reviewed evidence digests must be unique.' })
  }
  const truths = value.ground_truth.map((item) => item.truth_id)
  if (new Set(truths).size !== truths.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['ground_truth'], message: 'Expert ground-truth identities must be unique.' })
  }
})

export const reviewLabCaseSchema = z.object({
  schema_version: z.literal('critique.review-lab-case.v1'),
  case_id: replayId('case'),
  source: z.enum(['synthetic_fixture', 'production_redacted', 'false_positive', 'false_negative', 'partial_review', 'rejected_repair']),
  distribution_key: boundedText(255),
  fixture_digest: critiqueDigestSchema,
  configuration_digest: critiqueDigestSchema,
  replay_id: replayId('rpl').optional(),
  replayability: z.enum(['exact', 'sanitized']).optional(),
  proposal_id: replayId('labproposal').optional(),
  label_decision_id: replayId('lablabel').optional(),
  languages: z.array(boundedText(64)).min(1).max(32),
  split: z.enum(['development', 'calibration', 'holdout']),
  split_policy_digest: critiqueDigestSchema,
  is_clean: z.boolean(),
  ground_truth: z.array(reviewLabGroundTruthSchema).max(500),
  limitations: z.array(boundedText(2_000)).max(100),
  admitted_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.is_clean === (value.ground_truth.length > 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['ground_truth'], message: 'Clean cases have no defect labels; defect cases require at least one label.' })
  }
  if (value.source === 'production_redacted' && (!value.replay_id || value.replayability !== 'sanitized')) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['replayability'], message: 'Production-derived cases require a sanitized replay artifact.' })
  }
  if ((value.proposal_id === undefined) !== (value.label_decision_id === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['proposal_id'], message: 'Expert-labeled cases bind both proposal and label-decision identities.' })
  }
  const truths = value.ground_truth.map((item) => item.truth_id)
  const subjects = value.ground_truth.map((item) => `${item.defect_class}:${item.subject_key}:${item.mechanism_key}`)
  if (new Set(truths).size !== truths.length || new Set(subjects).size !== subjects.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['ground_truth'], message: 'Ground-truth identities and semantic subjects must be unique within a case.' })
  }
})

export const reviewLabPredictionSchema = z.object({
  prediction_id: replayId('pred'),
  defect_class: defectClassSchema,
  severity: z.enum(['critical', 'high', 'medium', 'low']),
  subject_key: boundedText(1_024),
  mechanism_key: boundedText(1_024),
  proof_state: findingProofStateSchema,
  evidence_strength: evidenceStrengthSchema,
}).strict()

export const reviewLabCaseEvaluationSchema = z.object({
  schema_version: z.literal('critique.review-lab-case-evaluation.v1'),
  case_id: replayId('case'),
  split: z.enum(['development', 'calibration', 'holdout']),
  predictions: z.array(reviewLabPredictionSchema).max(1_000),
  matches: z.array(z.object({
    prediction_id: replayId('pred'), truth_id: replayId('truth'),
    outcome: z.enum(['correct', 'wrong_mechanism', 'wrong_severity']),
  }).strict()).max(500),
  false_positive_prediction_ids: z.array(replayId('pred')).max(1_000),
  false_negative_truth_ids: z.array(replayId('truth')).max(500),
  counts: z.object({
    true_positive: z.number().int().nonnegative(), false_positive: z.number().int().nonnegative(),
    false_negative: z.number().int().nonnegative(), wrong_mechanism: z.number().int().nonnegative(),
    wrong_severity: z.number().int().nonnegative(), high_severity_total: z.number().int().nonnegative(),
    high_severity_detected: z.number().int().nonnegative(),
  }).strict(),
  evaluated_at: z.string().datetime(),
}).strict()

const reviewLabMetricSchema = z.object({
  value: z.number().finite().nonnegative(),
  interval_95: z.tuple([z.number().finite().nonnegative(), z.number().finite().nonnegative()]),
}).strict().refine((value) => value.interval_95[0] <= value.interval_95[1], 'Metric interval is reversed.')

export const reviewLabSuiteMetricsSchema = z.object({
  schema_version: z.literal('critique.review-lab-suite-metrics.v1'),
  suite_id: replayId('suite'),
  harness_version: boundedText(255),
  configuration_digest: critiqueDigestSchema,
  distribution_key: boundedText(255),
  split: z.enum(['development', 'calibration', 'holdout']),
  case_ids: z.array(replayId('case')).min(1).max(1_000_000),
  case_count: z.number().int().positive(),
  precision: reviewLabMetricSchema,
  recall: reviewLabMetricSchema,
  f1: z.number().finite().min(0).max(1),
  high_severity_recall: reviewLabMetricSchema,
  false_findings_per_review: reviewLabMetricSchema,
  counts: reviewLabCaseEvaluationSchema.shape.counts,
  evidence_strength_counts: z.record(evidenceStrengthSchema, z.number().int().nonnegative()),
  proof_state_counts: z.record(findingProofStateSchema, z.number().int().nonnegative()),
  evaluated_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.case_count !== value.case_ids.length || new Set(value.case_ids).size !== value.case_ids.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['case_ids'], message: 'Suite case count and unique case identities must agree.' })
  }
})

const reviewLabPairedDeltaSchema = z.object({
  value: z.number().finite(),
  interval_95: z.tuple([z.number().finite(), z.number().finite()]),
}).strict().refine((value) => value.interval_95[0] <= value.interval_95[1], 'Paired delta interval is reversed.')

export const reviewLabPairedComparisonSchema = z.object({
  schema_version: z.literal('critique.review-lab-paired-comparison.v1'),
  comparison_id: replayId('labpair'),
  baseline_suite_id: replayId('suite'),
  candidate_suite_id: replayId('suite'),
  case_ids: z.array(replayId('case')).min(2).max(1_000_000),
  bootstrap: z.object({ samples: z.number().int().min(100).max(10_000), confidence: z.literal(0.95) }).strict(),
  precision_delta: reviewLabPairedDeltaSchema,
  recall_delta: reviewLabPairedDeltaSchema,
  high_severity_recall_delta: reviewLabPairedDeltaSchema,
  false_findings_per_review_delta: reviewLabPairedDeltaSchema,
  limitations: z.array(boundedText(2_000)).min(1).max(100),
  compared_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (new Set(value.case_ids).size !== value.case_ids.length
    || JSON.stringify([...value.case_ids].sort()) !== JSON.stringify(value.case_ids)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['case_ids'], message: 'Paired comparison case identities must be unique and canonically sorted.' })
  }
  if (value.baseline_suite_id === value.candidate_suite_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['candidate_suite_id'], message: 'Paired comparison requires distinct baseline and candidate suites.' })
  }
})

export const reviewLabDriftPolicySchema = z.object({
  schema_version: z.literal('critique.review-lab-drift-policy.v1'),
  policy_id: replayId('driftpolicy'),
  distribution_key: boundedText(255),
  minimum_comparisons: z.number().int().min(2).max(100),
  block_after_consecutive_regressions: z.number().int().min(1).max(20),
  maximum_precision_drop: z.number().min(0).max(1),
  maximum_recall_drop: z.number().min(0).max(1),
  maximum_high_severity_recall_drop: z.number().min(0).max(1),
  maximum_false_findings_increase: z.number().min(0).max(1_000),
}).strict()

export const reviewLabDriftReportSchema = z.object({
  schema_version: z.literal('critique.review-lab-drift-report.v1'),
  report_id: replayId('drift'),
  policy_id: replayId('driftpolicy'),
  baseline_suite_id: replayId('suite'),
  case_ids: z.array(replayId('case')).min(2).max(1_000_000),
  comparison_ids: z.array(replayId('labpair')).min(1).max(10_000),
  status: z.enum(['stable', 'watch', 'block']),
  consecutive_regressions: z.number().int().nonnegative(),
  checks: z.array(z.object({
    metric: z.enum(['precision', 'recall', 'high_severity_recall', 'false_findings_per_review']),
    observed_worst_case: z.number().finite().nonnegative(),
    maximum_allowed: z.number().finite().nonnegative(),
    passed: z.boolean(),
  }).strict()).length(4),
  limitations: z.array(boundedText(2_000)).min(1).max(100),
  monitored_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (new Set(value.case_ids).size !== value.case_ids.length
    || JSON.stringify([...value.case_ids].sort()) !== JSON.stringify(value.case_ids)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['case_ids'], message: 'Drift case identities must be unique and canonically sorted.' })
  }
  if (new Set(value.comparison_ids).size !== value.comparison_ids.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['comparison_ids'], message: 'Drift comparison identities must be unique.' })
  }
  if (new Set(value.checks.map((item) => item.metric)).size !== value.checks.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['checks'], message: 'Drift reports require one check per metric.' })
  }
  for (const [index, check] of value.checks.entries()) {
    if (check.passed !== (check.observed_worst_case <= check.maximum_allowed)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['checks', index, 'passed'], message: 'Drift check disposition must match its observed and allowed values.' })
    }
  }
  const failed = value.checks.some((item) => !item.passed)
  if (value.status === 'stable' && failed) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: 'A failed drift check cannot be stable.' })
  }
  if (value.status === 'block' && !failed) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: 'A block drift report requires a failed check.' })
  }
  if (value.status === 'block' && value.consecutive_regressions === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['consecutive_regressions'], message: 'A block drift report requires a positive regression streak.' })
  }
})

export const reviewLabReleasePolicySchema = z.object({
  schema_version: z.literal('critique.review-lab-release-policy.v1'),
  policy_id: replayId('labpolicy'),
  distribution_key: boundedText(255),
  minimum_holdout_cases: z.number().int().min(20).max(1_000_000),
  minimum_precision_lower_bound: z.number().min(0).max(1),
  minimum_recall_lower_bound: z.number().min(0).max(1),
  minimum_high_severity_recall_lower_bound: z.number().min(0).max(1),
  maximum_false_findings_per_review_upper_bound: z.number().nonnegative().max(1_000),
  maximum_precision_drop: z.number().min(0).max(1),
  maximum_recall_drop: z.number().min(0).max(1),
}).strict()

export const reviewLabReleaseDecisionSchema = z.object({
  schema_version: z.literal('critique.review-lab-release-decision.v1'),
  decision_id: replayId('labgate'),
  policy_id: replayId('labpolicy'),
  baseline_suite_id: replayId('suite'),
  candidate_suite_id: replayId('suite'),
  status: z.enum(['pass', 'fail']),
  checks: z.array(z.object({ gate: boundedText(128), passed: z.boolean(), actual: z.number().finite(), required: boundedText(255) }).strict()).min(1).max(100),
  limitations: z.array(boundedText(2_000)).max(100),
  decided_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const expected = value.checks.every((item) => item.passed) ? 'pass' : 'fail'
  if (value.status !== expected) context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: `Release decision must be ${expected}.` })
})

export type ReviewReplayPayload = z.infer<typeof reviewReplayPayloadSchema>
export type ReviewReplayEntry = z.infer<typeof reviewReplayEntrySchema>
export type ReviewReplayRecord = z.infer<typeof reviewReplayRecordSchema>
export type ReviewLabJudgment = z.infer<typeof reviewLabJudgmentSchema>
export type ReviewLabCorrelationCell = z.infer<typeof reviewLabCorrelationCellSchema>
export type ReviewLabCalibration = z.infer<typeof reviewLabCalibrationSchema>
export type ReviewLabGroundTruth = z.infer<typeof reviewLabGroundTruthSchema>
export type ReviewLabCaseProposalQuestion = z.infer<typeof reviewLabCaseProposalQuestionSchema>
export type ReviewLabCaseProposal = z.infer<typeof reviewLabCaseProposalSchema>
export type ReviewLabExpertLabelDecision = z.infer<typeof reviewLabExpertLabelDecisionSchema>
export type ReviewLabCase = z.infer<typeof reviewLabCaseSchema>
export type ReviewLabPrediction = z.infer<typeof reviewLabPredictionSchema>
export type ReviewLabCaseEvaluation = z.infer<typeof reviewLabCaseEvaluationSchema>
export type ReviewLabSuiteMetrics = z.infer<typeof reviewLabSuiteMetricsSchema>
export type ReviewLabPairedComparison = z.infer<typeof reviewLabPairedComparisonSchema>
export type ReviewLabDriftPolicy = z.infer<typeof reviewLabDriftPolicySchema>
export type ReviewLabDriftReport = z.infer<typeof reviewLabDriftReportSchema>
export type ReviewLabReleasePolicy = z.infer<typeof reviewLabReleasePolicySchema>
export type ReviewLabReleaseDecision = z.infer<typeof reviewLabReleaseDecisionSchema>
