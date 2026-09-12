import { z } from 'zod'

import {
  critiqueDepthSchema,
  critiqueDigestSchema,
  findingSchema,
  stateRefSchema,
} from './agent-protocol.js'
import { checkProofSemanticsSchema } from './check-runtime.js'
import { defectClassSchema, hypothesisSeveritySchema, specialistModelIdentitySchema } from './review-controller.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const relativePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.includes('\0') && !value.includes('\r') && !value.includes('\n')
    && !value.startsWith('/') && !value.startsWith('\\')
    && !/^[A-Za-z]:[\\/]/.test(value) && !value.split(/[\\/]/).includes('..'),
  'Expected a repository-relative path without parent traversal.',
)
const repairId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-f0-9]{24}$`))
const evidenceIdSchema = z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/)

export const repairModelOptionSchema = z.object({
  model: specialistModelIdentitySchema,
  cost_tier: z.enum(['economical', 'standard', 'premium']),
}).strict()

export const repairVerificationKindSchema = z.enum([
  'original_reproduction',
  'focused_test',
  'nearby_regression',
  'changed_line_coverage',
  'mutation',
  'contract_compatibility',
  'exploit_reproduction',
  'secret_scan',
  'falsification',
])

export const repairCandidateAssignmentSchema = z.object({
  assignment_id: repairId('rpasg'),
  candidate_id: repairId('rpcand'),
  model: specialistModelIdentitySchema,
  cost_tier: z.enum(['economical', 'standard', 'premium']),
  wave: z.number().int().min(1).max(2),
  objective: z.literal('smallest_safe_patch'),
}).strict()

export const repairPortfolioPlanSchema = z.object({
  schema_version: z.literal('critique.repair-portfolio-plan.v1'),
  portfolio_id: repairId('rpp'),
  repair_run_id: z.string().regex(/^repair_[A-Za-z0-9_-]{1,128}$/),
  finding: findingSchema,
  base_state: stateRefSchema,
  severity: hypothesisSeveritySchema,
  defect_class: defectClassSchema,
  depth: critiqueDepthSchema,
  route: z.enum(['fast_then_escalate', 'diverse_parallel']),
  allowed_paths: z.array(relativePathSchema).min(1).max(1_000),
  preservation_constraints: z.array(boundedText(2_000)).max(100),
  required_verification: z.array(repairVerificationKindSchema).min(1).max(20),
  /** Controller-bound reference to the defective-state reproduction. It is
   * additive so legacy plans remain readable, but only new plans with this
   * record are eligible for before/after replay. */
  original_reproduction: z.object({
    reproduction_id: z.string().regex(/^repro_[A-Za-z0-9_-]{1,128}$/),
    evidence_id: evidenceIdSchema,
    baseline_state_digest: critiqueDigestSchema,
    baseline_exit_code: z.number().int(),
    baseline_output_digest: critiqueDigestSchema,
    recipe_identity_digest: critiqueDigestSchema,
  }).strict().optional(),
  assignments: z.array(repairCandidateAssignmentSchema).min(1).max(3),
  diversity: z.object({
    nominal_candidates: z.number().int().positive().max(3),
    providers: z.number().int().positive().max(3),
    families: z.number().int().positive().max(3),
    limitation: boundedText(2_000),
  }).strict(),
  created_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (!['PROVEN', 'VERIFIED'].includes(value.finding.lifecycle)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['finding', 'lifecycle'], message: 'Only proven or verified Findings can enter a Repair Portfolio.' })
  }
  if (value.finding.reproduction?.evidence_id && !value.finding.evidence_ids.includes(value.finding.reproduction.evidence_id)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['finding', 'reproduction'], message: 'Finding reproduction must be present in its Evidence set.' })
  }
  if (value.original_reproduction && (
    value.original_reproduction.reproduction_id !== value.finding.reproduction?.reproduction_id
    || value.original_reproduction.evidence_id !== value.finding.reproduction?.evidence_id
    || value.original_reproduction.baseline_state_digest !== value.base_state.tree_digest
  )) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['original_reproduction'], message: 'Original reproduction must bind the finding evidence and exact defective base state.' })
  }
  if (new Set(value.allowed_paths).size !== value.allowed_paths.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['allowed_paths'], message: 'Repair path allowlist must be unique.' })
  }
  if (new Set(value.required_verification).size !== value.required_verification.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['required_verification'], message: 'Required verification kinds must be unique.' })
  }
  const assignmentIds = value.assignments.map((item) => item.assignment_id)
  const candidateIds = value.assignments.map((item) => item.candidate_id)
  if (new Set(assignmentIds).size !== assignmentIds.length || new Set(candidateIds).size !== candidateIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['assignments'], message: 'Repair assignment and candidate identities must be unique.' })
  }
  const families = new Set(value.assignments.map((item) => `${item.model.provider}:${item.model.family}`)).size
  const providers = new Set(value.assignments.map((item) => item.model.provider)).size
  if (value.diversity.nominal_candidates !== value.assignments.length
    || value.diversity.providers !== providers || value.diversity.families !== families) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['diversity'], message: 'Repair diversity must be derived from candidate assignments.' })
  }
  if (value.route === 'diverse_parallel' && value.assignments.some((item) => item.wave !== 1)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['assignments'], message: 'Diverse-parallel candidates all run in wave one.' })
  }
  if (value.route === 'fast_then_escalate'
    && (value.assignments[0]?.wave !== 1 || value.assignments.slice(1).some((item) => item.wave !== 2))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['assignments'], message: 'Adaptive repair requires one wave-one candidate and wave-two fallbacks.' })
  }
})

export const repairCandidateRecordSchema = z.object({
  schema_version: z.literal('critique.repair-candidate.v1'),
  assignment: repairCandidateAssignmentSchema,
  status: z.enum(['completed', 'blocked', 'failed', 'not_run']),
  workspace_id: boundedText(255).optional(),
  conversation_id: z.string().regex(/^pi_[A-Za-z0-9_-]{1,128}$/).optional(),
  summary: boundedText(2_000).optional(),
  patch: z.string().min(1).max(2 * 1_024 * 1_024).optional(),
  patch_digest: critiqueDigestSchema.optional(),
  patch_state_digest: critiqueDigestSchema.optional(),
  changed_paths: z.array(relativePathSchema).min(1).max(1_000).optional(),
  changed_file_digests: z.record(relativePathSchema, critiqueDigestSchema).optional(),
  limitations: z.array(boundedText(2_000)).max(20).default([]),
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
  const completedFields = [value.workspace_id, value.conversation_id, value.summary, value.patch,
    value.patch_digest, value.patch_state_digest, value.changed_paths, value.changed_file_digests, value.usage]
  if (value.status === 'completed' && completedFields.some((item) => item === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: 'Completed repair candidates require controller-captured patch, state, provenance, and usage.' })
  }
  if (value.status !== 'completed' && !value.error_message) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['error_message'], message: 'Uncompleted repair candidates require an explanation.' })
  }
  if (value.status !== 'completed' && [value.patch, value.patch_digest, value.patch_state_digest, value.changed_paths, value.changed_file_digests].some((item) => item !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['patch'], message: 'Uncompleted repair candidates cannot carry a patch.' })
  }
  if (value.status === 'completed' && value.changed_paths && value.changed_file_digests) {
    const digestPaths = Object.keys(value.changed_file_digests).sort()
    if (JSON.stringify([...value.changed_paths].sort()) !== JSON.stringify(digestPaths)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['changed_file_digests'], message: 'Candidate file digests must cover exactly the changed paths.' })
    }
  }
})

export const repairVerificationCheckSchema = z.object({
  check_id: repairId('repchk'),
  kind: repairVerificationKindSchema,
  status: z.enum(['passed', 'failed', 'unavailable']),
  repository_state_digest: critiqueDigestSchema,
  controller_owned: z.literal(true),
  request_id: z.string().regex(/^chkreq_[A-Za-z0-9_-]{1,128}$/).optional(),
  runtime_check_id: z.string().regex(/^chk_[A-Za-z0-9_-]{1,128}$/).optional(),
  proof_semantics: checkProofSemanticsSchema.optional(),
  evidence_ids: z.array(evidenceIdSchema).max(100),
  metric: z.number().finite().nonnegative().optional(),
  limitation: boundedText(2_000).optional(),
  baseline: z.object({
    request_id: z.string().regex(/^chkreq_[A-Za-z0-9_-]{1,128}$/),
    runtime_check_id: z.string().regex(/^chk_[A-Za-z0-9_-]{1,128}$/),
    proof_semantics: checkProofSemanticsSchema,
    repository_state_digest: critiqueDigestSchema,
    exit_code: z.number().int(),
    output_digest: critiqueDigestSchema,
    evidence_id: evidenceIdSchema,
  }).strict().optional(),
}).strict().superRefine((value, context) => {
  if (value.status !== 'unavailable' && value.evidence_ids.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence_ids'], message: 'Passed and failed verification checks require controller Evidence.' })
  }
  if (value.status !== 'unavailable' && (!value.request_id || !value.runtime_check_id || !value.proof_semantics)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['runtime_check_id'], message: 'Executed repair verification must identify its Check Runtime request, resolved check, and proof semantics.' })
  }
  if (value.status === 'unavailable' && !value.limitation) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['limitation'], message: 'Unavailable verification requires a resumable limitation.' })
  }
  if (value.status === 'unavailable' && (value.request_id || value.runtime_check_id || value.proof_semantics || value.evidence_ids.length > 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: 'Unavailable verification cannot claim Check Runtime execution or Evidence.' })
  }
  if (value.baseline && value.kind !== 'original_reproduction') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['baseline'], message: 'Only original reproduction checks may carry defective-state baseline evidence.' })
  }
})

export const repairCandidateVerificationSchema = z.object({
  schema_version: z.literal('critique.repair-candidate-verification.v1'),
  verification_id: repairId('repver'),
  candidate_id: repairId('rpcand'),
  patch_digest: critiqueDigestSchema,
  patch_state_digest: critiqueDigestSchema,
  status: z.enum(['verified', 'partial', 'rejected']),
  verifier_session_id: z.string().regex(/^pi_[A-Za-z0-9_-]{1,128}$/),
  verifier_model: specialistModelIdentitySchema,
  repair_model_relation: z.enum(['different_family', 'same_family']),
  fresh_context: z.literal(true),
  context_policy: z.literal('blind_patch_and_finding_only'),
  required_checks: z.array(repairVerificationKindSchema).min(1).max(20),
  checks: z.array(repairVerificationCheckSchema).min(1).max(50),
  falsification_attempts: z.array(boundedText(2_000)).max(20),
  limitations: z.array(boundedText(2_000)).max(20),
  completed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const kinds = value.checks.map((item) => item.kind)
  if (new Set(kinds).size !== kinds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['checks'], message: 'A candidate verification may record each check kind once.' })
  }
  if (new Set(value.required_checks).size !== value.required_checks.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['required_checks'], message: 'Required verification kinds must be unique.' })
  }
  const evidenceIds = value.checks.flatMap((item) => item.evidence_ids)
  if (new Set(evidenceIds).size !== evidenceIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['checks'], message: 'One Evidence identity cannot satisfy multiple repair verification checks.' })
  }
  if (value.checks.some((item) => item.repository_state_digest !== value.patch_state_digest)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['checks'], message: 'Every verification check must bind the exact patched state.' })
  }
  const checks = new Map(value.checks.map((item) => [item.kind, item]))
  const required = value.required_checks.map((kind) => checks.get(kind))
  const expected = required.some((item) => item?.status === 'failed')
    ? 'rejected'
    : required.some((item) => !item || item.status === 'unavailable') || value.repair_model_relation !== 'different_family'
      ? 'partial'
      : 'verified'
  if (value.status !== expected) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: `Candidate verification status must be ${expected}.` })
  }
  if (value.status === 'verified' && value.falsification_attempts.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['falsification_attempts'], message: 'Verified repair candidates require an explicit blind falsification attempt.' })
  }
})

export const repairPortfolioSelectionSchema = z.object({
  schema_version: z.literal('critique.repair-portfolio-selection.v1'),
  portfolio_id: repairId('rpp'),
  outcome: z.enum(['selected_verified', 'partial_resumable', 'rejected']),
  selected_candidate_id: repairId('rpcand').nullable(),
  candidate_order: z.array(repairId('rpcand')).max(3),
  missing_verification: z.array(repairVerificationKindSchema).max(20),
  resumption_requirements: z.array(boundedText(2_000)).max(20),
  rationale_code: z.enum(['verified_smallest_patch', 'verification_incomplete', 'all_candidates_rejected']),
  selected_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if ((value.outcome === 'selected_verified') !== (value.selected_candidate_id !== null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['selected_candidate_id'], message: 'Only a verified portfolio outcome may select a candidate.' })
  }
  if (value.outcome === 'partial_resumable'
    && value.missing_verification.length === 0 && value.resumption_requirements.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['missing_verification'], message: 'Partial repair selection must say exactly which checks or independence requirements remain.' })
  }
})

export const repairPortfolioRunSchema = z.object({
  schema_version: z.literal('critique.repair-portfolio-run.v1'),
  plan: repairPortfolioPlanSchema,
  candidates: z.array(repairCandidateRecordSchema).min(1).max(3),
  verifications: z.array(repairCandidateVerificationSchema).max(3),
  selection: repairPortfolioSelectionSchema,
  completed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.candidates.length !== value.plan.assignments.length
    || value.candidates.some((item, index) => JSON.stringify(item.assignment) !== JSON.stringify(value.plan.assignments[index]))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['candidates'], message: 'Repair Portfolio must record every planned assignment in order.' })
  }
  const completed = new Map(value.candidates.filter((item) => item.status === 'completed').map((item) => [item.assignment.candidate_id, item]))
  if (new Set(value.verifications.map((item) => item.candidate_id)).size !== value.verifications.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['verifications'], message: 'Repair candidates may be verified once.' })
  }
  for (const [index, verification] of value.verifications.entries()) {
    const candidate = completed.get(verification.candidate_id)
    if (!candidate || candidate.patch_digest !== verification.patch_digest || candidate.patch_state_digest !== verification.patch_state_digest) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['verifications', index], message: 'Verification must bind a completed candidate patch and state.' })
    }
  }
  if (value.selection.portfolio_id !== value.plan.portfolio_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['selection', 'portfolio_id'], message: 'Selection belongs to another Repair Portfolio.' })
  }
  if (value.selection.candidate_order.some((id) => !completed.has(id))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['selection', 'candidate_order'], message: 'Selection order may include only completed candidates.' })
  }
  const selected = value.selection.selected_candidate_id
    ? value.verifications.find((item) => item.candidate_id === value.selection.selected_candidate_id)
    : undefined
  if (selected && selected.status !== 'verified') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['selection', 'selected_candidate_id'], message: 'Selected repair candidate must be independently verified.' })
  }
})

export type RepairModelOption = z.infer<typeof repairModelOptionSchema>
export type RepairVerificationKind = z.infer<typeof repairVerificationKindSchema>
export type RepairCandidateAssignment = z.infer<typeof repairCandidateAssignmentSchema>
export type RepairPortfolioPlan = z.infer<typeof repairPortfolioPlanSchema>
export type RepairCandidateRecord = z.infer<typeof repairCandidateRecordSchema>
export type RepairVerificationCheck = z.infer<typeof repairVerificationCheckSchema>
export type RepairCandidateVerification = z.infer<typeof repairCandidateVerificationSchema>
export type RepairPortfolioSelection = z.infer<typeof repairPortfolioSelectionSchema>
export type RepairPortfolioRun = z.infer<typeof repairPortfolioRunSchema>
