import { z } from 'zod'

import { critiqueDepthSchema, critiqueDigestSchema } from './agent-protocol.js'
import { checkBudgetClassSchema, checkCapabilityIdSchema, checkOperationSchema, checkProofSemanticsSchema, checkRequestTargetSchema, evidenceStrengthSchema, findingProofStateSchema } from './check-runtime.js'
import { threatReferenceSchema } from './threat-model.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const relativePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.includes('\0') && !value.includes('\r') && !value.includes('\n')
    && !value.startsWith('/') && !value.startsWith('\\')
    && !/^[A-Za-z]:[\\/]/.test(value) && !value.split(/[\\/]/).includes('..'),
  'Expected a repository-relative path without parent traversal.',
)

export const reviewLensSchema = z.enum([
  'correctness', 'security', 'contracts', 'state_concurrency', 'architecture',
  'test_sufficiency', 'performance', 'documentation',
])
export const defectClassSchema = z.enum([
  'correctness', 'security', 'contract', 'state', 'concurrency', 'migration',
  'architecture', 'test_gap', 'performance', 'dependency', 'documentation',
])
export const hypothesisSeveritySchema = z.enum(['critical', 'high', 'medium', 'low'])

export const hypothesisSubjectSchema = z.object({
  criterion_id: boundedText(255),
  defect_class: defectClassSchema,
  behavior_key: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,127}$/),
  affected_code: z.array(z.object({
    path: relativePathSchema,
    symbol: boundedText(512).optional(),
    start_line: z.number().int().positive().optional(),
    end_line: z.number().int().positive().optional(),
  }).strict()).min(1).max(100),
}).strict()

export const proofRequestProposalSchema = z.object({
  capability: checkCapabilityIdSchema,
  operation: checkOperationSchema,
  target: checkRequestTargetSchema,
  purpose: boundedText(2_000),
  expected_observation: boundedText(2_000),
  budget_class: checkBudgetClassSchema,
}).strict()

export const hypothesisProposalSchema = z.object({
  subject: hypothesisSubjectSchema,
  claim: boundedText(2_000),
  mechanism: boundedText(4_000),
  expected_bad_behavior: boundedText(2_000),
  disconfirming_conditions: z.array(boundedText(2_000)).min(1).max(20),
  severity: hypothesisSeveritySchema,
  confidence: z.number().min(0).max(1),
  proof_plan: z.array(proofRequestProposalSchema).min(1).max(10),
  threat_model_refs: z.array(threatReferenceSchema).max(100).default([]),
}).strict().superRefine((value, context) => {
  if (value.subject.defect_class === 'security' && value.threat_model_refs.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['threat_model_refs'], message: 'Security Hypotheses must reference the state-bound threat model.' })
  }
})

export const hypothesisClearanceSchema = z.object({
  subject: hypothesisSubjectSchema,
  conclusion: boundedText(2_000),
  basis: z.enum(['inspection', 'structural_trace', 'controlled_check']),
  evidence_ids: z.array(z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/)).max(50).default([]),
}).strict()

export const specialistModelIdentitySchema = z.object({
  provider: boundedText(255),
  family: boundedText(255),
  model_id: boundedText(255),
}).strict()

export const specialistLaneSubmissionSchema = z.object({
  schema_version: z.literal('critique.specialist-lane.v1'),
  lane_id: z.string().regex(/^lane_[A-Za-z0-9_-]{1,128}$/),
  session_id: z.string().regex(/^pi_[A-Za-z0-9_-]{1,128}$/),
  repository_state_digest: critiqueDigestSchema,
  lens: reviewLensSchema,
  model: specialistModelIdentitySchema,
  fresh_context: z.literal(true),
  hypotheses: z.array(hypothesisProposalSchema).max(20),
  clearances: z.array(hypothesisClearanceSchema).max(50),
  limitations: z.array(boundedText(2_000)).max(20).default([]),
  submitted_at: z.string().datetime(),
}).strict()

export const specialistPanelAssignmentSchema = z.object({
  assignment_id: z.string().regex(/^spasg_[a-f0-9]{24}$/),
  lane_id: z.string().regex(/^lane_[A-Za-z0-9_-]{1,128}$/),
  lens: reviewLensSchema,
  obligation_ids: z.array(boundedText(255)).min(1).max(50),
  model: specialistModelIdentitySchema,
  family_sample: z.number().int().positive().max(20),
}).strict()

export const specialistPanelPlanSchema = z.object({
  schema_version: z.literal('critique.specialist-panel-plan.v1'),
  panel_id: z.string().regex(/^spp_[a-f0-9]{24}$/),
  review_run_id: z.string().regex(/^review_[A-Za-z0-9_-]{1,128}$/),
  repository_state_digest: critiqueDigestSchema,
  depth: critiqueDepthSchema,
  assignments: z.array(specialistPanelAssignmentSchema).min(1).max(40),
  diversity: z.object({
    nominal_lanes: z.number().int().positive().max(40),
    providers: z.number().int().positive().max(40),
    families: z.number().int().positive().max(40),
    repeated_family_lanes: z.number().int().nonnegative().max(40),
    limitation: boundedText(2_000),
  }).strict(),
  created_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const assignmentIds = value.assignments.map((item) => item.assignment_id)
  const laneIds = value.assignments.map((item) => item.lane_id)
  if (new Set(assignmentIds).size !== assignmentIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['assignments'], message: 'Panel assignment identities must be unique.' })
  }
  if (new Set(laneIds).size !== laneIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['assignments'], message: 'Panel lane identities must be unique.' })
  }
  const families = new Set(value.assignments.map((item) => `${item.model.provider}:${item.model.family}`)).size
  const providers = new Set(value.assignments.map((item) => item.model.provider)).size
  const repeated = value.assignments.length - families
  if (value.diversity.nominal_lanes !== value.assignments.length
    || value.diversity.providers !== providers
    || value.diversity.families !== families
    || value.diversity.repeated_family_lanes !== repeated) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['diversity'], message: 'Panel diversity must be derived from its assignments.' })
  }
  const samples = new Map<string, number[]>()
  for (const assignment of value.assignments) {
    const current = samples.get(assignment.lens) ?? []
    current.push(assignment.family_sample)
    samples.set(assignment.lens, current)
  }
  for (const [lens, indexes] of samples) {
    const sorted = [...indexes].sort((left, right) => left - right)
    if (sorted.some((item, index) => item !== index + 1)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['assignments'], message: `Panel family samples for ${lens} must be contiguous.` })
    }
  }
})

export const specialistPanelLaneRecordSchema = z.object({
  assignment: specialistPanelAssignmentSchema,
  status: z.enum(['completed', 'blocked', 'failed']),
  workspace_id: boundedText(255).optional(),
  conversation_id: z.string().regex(/^pi_[A-Za-z0-9_-]{1,128}$/).optional(),
  submission: specialistLaneSubmissionSchema.optional(),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    reasoning_tokens: z.number().int().nonnegative(),
    cost_usd: z.number().finite().nonnegative().optional(),
  }).strict().optional(),
  error_message: boundedText(2_000).optional(),
  started_at: z.string().datetime(),
  completed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.status === 'completed' && !value.submission) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['submission'], message: 'Completed panel lanes require a specialist submission.' })
  }
  if (value.status !== 'completed' && !value.error_message) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['error_message'], message: 'Blocked and failed panel lanes require an explanation.' })
  }
  if (value.status !== 'completed' && value.submission) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['submission'], message: 'Only completed panel lanes may carry a submission.' })
  }
  if (value.submission && (value.submission.lane_id !== value.assignment.lane_id
    || value.submission.lens !== value.assignment.lens
    || JSON.stringify(value.submission.model) !== JSON.stringify(value.assignment.model))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['submission'], message: 'Panel submission provenance must match its controller assignment.' })
  }
  if (value.submission && value.conversation_id !== value.submission.session_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['conversation_id'], message: 'Panel submission session must be the recorded Pi conversation.' })
  }
})

export const specialistPanelRunSchema = z.object({
  schema_version: z.literal('critique.specialist-panel-run.v1'),
  panel: specialistPanelPlanSchema,
  status: z.enum(['complete', 'partial', 'failed']),
  lanes: z.array(specialistPanelLaneRecordSchema).min(1).max(40),
  accepted_hypothesis_ids: z.array(z.string().regex(/^hyp_[a-f0-9]{24}$/)).max(800),
  completed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.lanes.length !== value.panel.assignments.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['lanes'], message: 'Panel run must record every planned lane.' })
  }
  for (const [index, assignment] of value.panel.assignments.entries()) {
    if (JSON.stringify(value.lanes[index]?.assignment) !== JSON.stringify(assignment)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['lanes', index, 'assignment'], message: 'Panel run lane order must match the plan.' })
    }
    const submission = value.lanes[index]?.submission
    if (submission && submission.repository_state_digest !== value.panel.repository_state_digest) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['lanes', index, 'submission'], message: 'Panel lane submission must match panel repository state.' })
    }
  }
  const completed = value.lanes.filter((lane) => lane.status === 'completed').length
  const expected = completed === value.lanes.length ? 'complete' : completed === 0 ? 'failed' : 'partial'
  if (value.status !== expected) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: `Panel run status must be ${expected}.` })
  }
  if (new Set(value.accepted_hypothesis_ids).size !== value.accepted_hypothesis_ids.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['accepted_hypothesis_ids'], message: 'Accepted Hypothesis identities must be unique.' })
  }
})

const hypothesisOriginSchema = z.object({
  lane_id: boundedText(255),
  session_id: boundedText(255),
  lens: reviewLensSchema,
  provider: boundedText(255),
  family: boundedText(255),
  model_id: boundedText(255),
  confidence: z.number().min(0).max(1),
}).strict()

export const hypothesisLedgerRecordSchema = z.object({
  schema_version: z.literal('critique.hypothesis-ledger.v1'),
  hypothesis_id: z.string().regex(/^hyp_[a-f0-9]{24}$/),
  fingerprint: critiqueDigestSchema,
  repository_state_digest: critiqueDigestSchema,
  subject: hypothesisSubjectSchema,
  claim: boundedText(2_000),
  mechanism: boundedText(4_000),
  expected_bad_behavior: boundedText(2_000),
  disconfirming_conditions: z.array(boundedText(2_000)).min(1).max(20),
  severity: hypothesisSeveritySchema,
  origins: z.array(hypothesisOriginSchema).min(1).max(100),
  clearance_lanes: z.array(boundedText(255)).max(100),
  disagreement: z.boolean(),
  proof_plan: z.array(proofRequestProposalSchema).min(1).max(50),
  threat_model_refs: z.array(threatReferenceSchema).max(500),
  proof_state: findingProofStateSchema,
  evidence_ids: z.array(z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/)).max(100),
  maximum_evidence_strength: evidenceStrengthSchema,
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
}).strict()

export const hypothesisEvidenceBindingSchema = z.object({
  evidence_id: z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/),
  check_id: z.string().regex(/^chk_[A-Za-z0-9_-]{1,128}$/),
  repository_state_digest: critiqueDigestSchema,
  strength: evidenceStrengthSchema,
  disposition: z.enum(['supports', 'refutes']),
  controller_validated: z.boolean(),
  limitation: boundedText(2_000).optional(),
}).strict()

export const adjudicatorRecommendationSchema = z.object({
  schema_version: z.literal('critique.adjudicator-recommendation.v1'),
  hypothesis_id: z.string().regex(/^hyp_[a-f0-9]{24}$/),
  session_id: z.string().regex(/^pi_[A-Za-z0-9_-]{1,128}$/),
  model: specialistModelIdentitySchema,
  fresh_context: z.literal(true),
  context_policy: z.literal('isolated_evidence_only'),
  recommendation: z.enum(['refute', 'promote_supported', 'promote_proven', 'request_followup']),
  narrowed_claim: boundedText(2_000),
  rationale: boundedText(4_000),
  considered_evidence_ids: z.array(z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/)).max(100),
  missing_evidence: z.array(boundedText(2_000)).max(20),
  followup_request: proofRequestProposalSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.recommendation === 'request_followup' && !value.followup_request) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['followup_request'], message: 'Follow-up recommendation requires one request.' })
  }
  if (value.recommendation !== 'request_followup' && value.followup_request) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['followup_request'], message: 'Only a follow-up recommendation may include a request.' })
  }
})

export const adjudicationDecisionSchema = z.object({
  schema_version: z.literal('critique.adjudication-decision.v1'),
  decision_id: z.string().regex(/^adj_[a-f0-9]{24}$/),
  hypothesis_id: z.string().regex(/^hyp_[a-f0-9]{24}$/),
  outcome: z.enum(['refuted', 'promoted_supported', 'promoted_proven', 'rejected_unproven', 'followup_requested', 'stale']),
  proof_state: findingProofStateSchema,
  promoted: z.boolean(),
  claim: boundedText(2_000),
  accepted_evidence_ids: z.array(z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/)).max(100),
  rejected_evidence_ids: z.array(z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/)).max(100),
  followup_request: proofRequestProposalSchema.optional(),
  rationale: boundedText(4_000),
  decided_at: z.string().datetime(),
}).strict()

export const proofExecutionRecordSchema = z.object({
  schema_version: z.literal('critique.proof-execution.v1'),
  proof_execution_id: z.string().regex(/^proofx_[a-f0-9]{24}$/),
  hypothesis_id: z.string().regex(/^hyp_[a-f0-9]{24}$/),
  queue_id: z.string().regex(/^proofq_[a-f0-9]{24}$/),
  check_id: z.string().regex(/^chk_[A-Za-z0-9_-]{1,128}$/),
  proof_semantics: checkProofSemanticsSchema,
  outcome: z.enum(['supports', 'refutes', 'inconclusive']),
  evidence: hypothesisEvidenceBindingSchema.optional(),
  limitations: z.array(boundedText(2_000)).max(50),
  interpreted_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.outcome === 'inconclusive' && value.evidence) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence'], message: 'Inconclusive proof execution cannot emit an evidence binding.' })
  }
  if (value.outcome !== 'inconclusive' && !value.evidence) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence'], message: 'Conclusive proof execution requires an evidence binding.' })
  }
  if (value.evidence && value.evidence.disposition !== value.outcome) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence', 'disposition'], message: 'Evidence disposition must match proof outcome.' })
  }
  if (value.evidence && !value.evidence.controller_validated) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence', 'controller_validated'], message: 'Conclusive Proof Execution can emit only controller-validated Evidence.' })
  }
})

export const proofQueueEntrySchema = z.object({
  schema_version: z.literal('critique.proof-queue-entry.v1'),
  queue_id: z.string().regex(/^proofq_[a-f0-9]{24}$/),
  hypothesis_id: z.string().regex(/^hyp_[a-f0-9]{24}$/),
  priority: z.number().int().min(0).max(10_000),
  factors: z.object({
    severity: z.number().int().nonnegative(),
    disagreement: z.number().int().nonnegative(),
    uncertainty: z.number().int().nonnegative(),
    proof_cost: z.number().int(),
  }).strict(),
  request: proofRequestProposalSchema,
  rationale: boundedText(2_000),
}).strict()

export const proofCampaignStageSchema = z.enum([
  'recon', 'static', 'reproduction', 'contract', 'coverage', 'mutation', 'benchmark',
])

export const proofCampaignAttemptSchema = z.object({
  attempt_id: z.string().regex(/^proofa_[a-f0-9]{24}$/),
  sequence: z.number().int().positive().max(10),
  status: z.enum(['completed', 'controller_error']),
  cost_units: z.number().int().positive().max(100),
  execution: proofExecutionRecordSchema.optional(),
  error_message: boundedText(2_000).optional(),
  started_at: z.string().datetime(),
  completed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.status === 'completed' && !value.execution) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['execution'], message: 'Completed campaign attempts require a Proof Execution record.' })
  }
  if (value.status === 'controller_error' && !value.error_message) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['error_message'], message: 'Failed campaign attempts require a bounded error message.' })
  }
  if (value.status === 'completed' && value.error_message) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['error_message'], message: 'Completed campaign attempts cannot carry an error message.' })
  }
  if (value.status === 'controller_error' && value.execution) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['execution'], message: 'Failed campaign attempts cannot claim a Proof Execution record.' })
  }
})

export const proofCampaignStepSchema = z.object({
  step_id: z.string().regex(/^proofs_[a-f0-9]{24}$/),
  stage: proofCampaignStageSchema,
  queue_entry: proofQueueEntrySchema,
  cost_units: z.number().int().positive().max(100),
  depends_on: z.array(z.string().regex(/^proofs_[a-f0-9]{24}$/)).max(20),
  status: z.enum(['pending', 'completed', 'deferred', 'skipped', 'failed']),
  reason: boundedText(2_000).optional(),
  attempts: z.array(proofCampaignAttemptSchema).max(10),
}).strict().superRefine((value, context) => {
  const last = value.attempts.at(-1)
  if (value.status === 'completed' && last?.status !== 'completed') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: 'Completed campaign steps require a completed final attempt.' })
  }
  if (value.status === 'failed' && last?.status !== 'controller_error') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: 'Failed campaign steps require a failed final attempt.' })
  }
  if (['deferred', 'skipped', 'failed'].includes(value.status) && !value.reason) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['reason'], message: 'Deferred, skipped, and failed campaign steps require a reason.' })
  }
  if (value.status === 'pending' && value.attempts.length > 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['attempts'], message: 'Pending campaign steps cannot have attempts.' })
  }
})

export const proofCampaignRecordSchema = z.object({
  schema_version: z.literal('critique.proof-campaign.v1'),
  campaign_id: z.string().regex(/^proofc_[a-f0-9]{24}$/),
  revision: z.number().int().positive(),
  hypothesis_id: z.string().regex(/^hyp_[a-f0-9]{24}$/),
  repository_state_digest: critiqueDigestSchema,
  status: z.enum(['complete', 'budget_exhausted', 'awaiting_prerequisite', 'failed']),
  budget: z.object({
    limit_units: z.number().int().nonnegative().max(10_000),
    spent_units: z.number().int().nonnegative().max(10_000),
    remaining_units: z.number().int().nonnegative().max(10_000),
  }).strict(),
  steps: z.array(proofCampaignStepSchema).min(1).max(50),
  evidence_ids: z.array(z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/)).max(500),
  started_at: z.string().datetime(),
  updated_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const stepIds = value.steps.map((step) => step.step_id)
  const stepIdSet = new Set(stepIds)
  if (stepIdSet.size !== stepIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps'], message: 'Proof Campaign step identities must be unique.' })
  }
  const queueIds = value.steps.map((step) => step.queue_entry.queue_id)
  if (new Set(queueIds).size !== queueIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps'], message: 'Proof Campaign queue identities must be unique.' })
  }
  const attemptIds = value.steps.flatMap((step) => step.attempts.map((attempt) => attempt.attempt_id))
  if (new Set(attemptIds).size !== attemptIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps'], message: 'Proof Campaign attempt identities must be unique.' })
  }
  for (const [index, step] of value.steps.entries()) {
    if (step.queue_entry.hypothesis_id !== value.hypothesis_id) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps', index, 'queue_entry', 'hypothesis_id'], message: 'Campaign step targets a different Hypothesis.' })
    }
    if (step.depends_on.some((dependency) => dependency === step.step_id || !stepIdSet.has(dependency))) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps', index, 'depends_on'], message: 'Campaign dependency is self-referential or unknown.' })
    }
    for (const [attemptIndex, attempt] of step.attempts.entries()) {
      if (attempt.sequence !== attemptIndex + 1) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps', index, 'attempts', attemptIndex, 'sequence'], message: 'Campaign attempt sequences must be contiguous and one-based.' })
      }
      if (attempt.cost_units !== step.cost_units) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps', index, 'attempts', attemptIndex, 'cost_units'], message: 'Attempt cost must match its campaign step.' })
      }
      if (attempt.execution && (attempt.execution.hypothesis_id !== value.hypothesis_id
        || attempt.execution.queue_id !== step.queue_entry.queue_id)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps', index, 'attempts', attemptIndex, 'execution'], message: 'Attempt execution is bound to another campaign step.' })
      }
      if (attempt.execution?.evidence
        && attempt.execution.evidence.repository_state_digest !== value.repository_state_digest) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps', index, 'attempts', attemptIndex, 'execution', 'evidence'], message: 'Campaign Evidence belongs to another repository state.' })
      }
    }
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const dependencies = new Map(value.steps.map((step) => [step.step_id, step.depends_on]))
  const cyclic = (stepId: string): boolean => {
    if (visiting.has(stepId)) return true
    if (visited.has(stepId)) return false
    visiting.add(stepId)
    if ((dependencies.get(stepId) ?? []).some(cyclic)) return true
    visiting.delete(stepId)
    visited.add(stepId)
    return false
  }
  if (stepIds.some(cyclic)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps'], message: 'Proof Campaign dependencies must be acyclic.' })
  const spent = value.steps.flatMap((step) => step.attempts).reduce((sum, attempt) => sum + attempt.cost_units, 0)
  if (value.budget.spent_units !== spent || value.budget.remaining_units !== value.budget.limit_units - spent) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['budget'], message: 'Proof Campaign budget must equal the cost of recorded attempts.' })
  }
  if (spent > value.budget.limit_units) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['budget', 'spent_units'], message: 'Proof Campaign cannot spend beyond its limit.' })
  }
  const actualEvidence = value.steps.flatMap((step) => step.attempts)
    .flatMap((attempt) => attempt.execution?.evidence?.evidence_id ? [attempt.execution.evidence.evidence_id] : [])
    .sort()
  if (new Set(actualEvidence).size !== actualEvidence.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['steps'], message: 'A Proof Campaign cannot record the same Evidence identity more than once.' })
  }
  if (JSON.stringify([...value.evidence_ids].sort()) !== JSON.stringify([...new Set(actualEvidence)])) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence_ids'], message: 'Campaign evidence identities must be derived from recorded executions.' })
  }
  const hasFailed = value.steps.some((step) => step.status === 'failed')
  const hasPending = value.steps.some((step) => step.status === 'pending')
  const hasDeferred = value.steps.some((step) => step.status === 'deferred')
  const expectedStatus = hasFailed
    ? 'failed'
    : hasPending
      ? 'budget_exhausted'
      : hasDeferred
        ? 'awaiting_prerequisite'
        : 'complete'
  if (value.status !== expectedStatus) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: `Campaign status must be ${expectedStatus} for its recorded steps.` })
  }
})

export type ReviewLens = z.infer<typeof reviewLensSchema>
export type DefectClass = z.infer<typeof defectClassSchema>
export type HypothesisSeverity = z.infer<typeof hypothesisSeveritySchema>
export type HypothesisSubject = z.infer<typeof hypothesisSubjectSchema>
export type ProofRequestProposal = z.infer<typeof proofRequestProposalSchema>
export type HypothesisProposal = z.infer<typeof hypothesisProposalSchema>
export type HypothesisClearance = z.infer<typeof hypothesisClearanceSchema>
export type SpecialistModelIdentity = z.infer<typeof specialistModelIdentitySchema>
export type SpecialistLaneSubmission = z.infer<typeof specialistLaneSubmissionSchema>
export type SpecialistPanelAssignment = z.infer<typeof specialistPanelAssignmentSchema>
export type SpecialistPanelPlan = z.infer<typeof specialistPanelPlanSchema>
export type SpecialistPanelLaneRecord = z.infer<typeof specialistPanelLaneRecordSchema>
export type SpecialistPanelRun = z.infer<typeof specialistPanelRunSchema>
export type HypothesisLedgerRecord = z.infer<typeof hypothesisLedgerRecordSchema>
export type ProofQueueEntry = z.infer<typeof proofQueueEntrySchema>
export type HypothesisEvidenceBinding = z.infer<typeof hypothesisEvidenceBindingSchema>
export type AdjudicatorRecommendation = z.infer<typeof adjudicatorRecommendationSchema>
export type AdjudicationDecision = z.infer<typeof adjudicationDecisionSchema>
export type ProofExecutionRecord = z.infer<typeof proofExecutionRecordSchema>
export type ProofCampaignStage = z.infer<typeof proofCampaignStageSchema>
export type ProofCampaignAttempt = z.infer<typeof proofCampaignAttemptSchema>
export type ProofCampaignStep = z.infer<typeof proofCampaignStepSchema>
export type ProofCampaignRecord = z.infer<typeof proofCampaignRecordSchema>
