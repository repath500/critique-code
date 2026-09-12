import { z } from 'zod'

import { critiqueDigestSchema } from './agent-protocol.js'
import { checkCapabilityIdSchema, checkProofSemanticsSchema, evidenceStrengthSchema } from './check-runtime.js'
import { critiqueCodeFindingSchema } from './critique-code-harness.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const relativePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.includes('\0') && !value.includes('\r') && !value.includes('\n')
    && !value.startsWith('/') && !value.startsWith('\\')
    && !/^[A-Za-z]:[\\/]/.test(value) && !value.split(/[\\/]/).includes('..'),
  'Expected a repository-relative path without parent traversal.',
)
const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-f0-9]{24}$`))

export const piReviewRoleSchema = z.enum(['critic', 'specialist', 'adjudicator', 'repairer', 'verifier'])
export const piKernelRoleSchema = z.enum(['author', 'critic', 'specialist', 'adjudicator', 'repairer', 'verifier'])

export const authorWritePathPolicySchema = z.enum(['session_tree', 'finding_allowlist'])
export const authorReviewGateReasonSchema = z.enum(['write_budget', 'user_review', 'user_done'])
export const authorExpectedEffectSchema = z.enum(['mutation_required', 'mutation_optional', 'read_only'])
const authorMutationEffectResolutionSchema = z.object({
  disposition: z.literal('mutation_observed'),
  initial_digest: critiqueDigestSchema.optional(),
  current_digest: critiqueDigestSchema,
  paths: z.array(relativePathSchema).max(1_000).default([]),
  observed_at: z.string().datetime(),
}).strict()
const authorAlreadySatisfiedEffectResolutionSchema = z.object({
  disposition: z.literal('already_satisfied'),
  initial_digest: critiqueDigestSchema,
  current_digest: critiqueDigestSchema,
  requirement_validation_ids: z.array(z.string().min(1).max(256)).min(1).max(100),
  decided_at: z.string().datetime(),
}).strict()
const authorReadOnlyEffectResolutionSchema = z.object({
  disposition: z.literal('read_only_completed'),
  current_digest: critiqueDigestSchema,
  decided_at: z.string().datetime(),
}).strict()
const authorNotProvenEffectResolutionSchema = z.object({
  disposition: z.literal('not_proven'),
  current_digest: critiqueDigestSchema.optional(),
  reason: boundedText(2_000),
  decided_at: z.string().datetime(),
}).strict()
/**
 * Effect resolution is structured audit data. The string members are accepted
 * only for reading older v1 session snapshots; all new controller writes use
 * one of the state-bound records above.
 */
export const authorEffectResolutionSchema = z.union([
  z.enum(['mutation', 'already_satisfied', 'not_proven']),
  authorMutationEffectResolutionSchema,
  authorAlreadySatisfiedEffectResolutionSchema,
  authorReadOnlyEffectResolutionSchema,
  authorNotProvenEffectResolutionSchema,
])
export const authorPhaseSchema = z.enum([
  'INTAKE',
  'EXPLORE',
  'PLAN',
  'IMPLEMENT',
  'VALIDATE',
  'REPLAN',
  'REVIEW',
  'REPAIR',
  'FINAL_VERIFY',
])
export const authorMutationSourceSchema = z.enum([
  'author_write',
  'author_exec',
  'repair_apply',
  'undo',
  'rollback',
  'external',
  'candidate_apply',
  'sidecar_apply',
])
export const authorSessionStatusSchema = z.enum([
  'authoring',
  'review_pending',
  'repairing',
  'complete',
  'blocked',
])

export const authorWriteScopeSchema = z.object({
  schema_version: z.literal('critique.author-write-scope.v1'),
  path_policy: authorWritePathPolicySchema,
  mkdir: z.boolean(),
  operations: z.array(z.enum(['replace', 'delete', 'create'])).min(1).max(3),
  allowed_paths: z.array(relativePathSchema).max(1_000).default([]),
  max_writes: z.number().int().positive().max(10_000),
  max_bytes_per_write: z.number().int().positive().max(8 * 1_024 * 1_024),
}).strict().superRefine((value, context) => {
  if (value.path_policy === 'finding_allowlist' && value.allowed_paths.length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowed_paths'],
      message: 'Finding-allowlist write scopes require at least one allowed path.',
    })
  }
  if (value.path_policy === 'session_tree' && value.allowed_paths.length > 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowed_paths'],
      message: 'Session-tree write scopes cannot carry a finding allowlist.',
    })
  }
  if (value.mkdir && !value.operations.includes('create')) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['mkdir'],
      message: 'Directory creation is only valid with the create operation.',
    })
  }
  if (!value.mkdir && value.operations.includes('create') && value.path_policy === 'session_tree') {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['operations'],
      message: 'Author session-tree create requires mkdir.',
    })
  }
  if (new Set(value.operations).size !== value.operations.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['operations'],
      message: 'Write operations must be unique.',
    })
  }
})

export const authorTaskContractSchema = z.object({
  schema_version: z.literal('critique.author-task.v1'),
  task_id: id('task'),
  revision: z.number().int().positive().default(1),
  intent: boundedText(8_000),
  acceptance_criteria: z.array(boundedText(2_000)).max(100).default([]),
  constraints: z.array(boundedText(2_000)).max(100).default([]),
  expected_effect: authorExpectedEffectSchema.default('mutation_required'),
  review_gate: authorReviewGateReasonSchema,
  write_budget: z.object({
    max_writes: z.number().int().positive().max(10_000),
    max_creates: z.number().int().nonnegative().max(10_000),
  }).strict(),
  created_at: z.string().datetime(),
}).strict()

export const authorUserOverrideSchema = z.object({
  schema_version: z.literal('critique.author-override.v1'),
  reason: boundedText(2_000),
  blocking_finding_ids: z.array(z.string().regex(/^hyp_[a-f0-9]{24}$/)).max(800),
  recorded_at: z.string().datetime(),
}).strict()

export const authorRequirementStatusSchema = z.enum(['unknown', 'implemented', 'verified', 'stale', 'failed'])

export const authorRequirementProofPolicySchema = z.object({
  accepted_capabilities: z.array(checkCapabilityIdSchema).max(20).default([]),
  /** Capabilities that can only support a compatibility/regression invariant;
   * they must not be used to certify a newly-added behavior by themselves. */
  regression_only_capabilities: z.array(checkCapabilityIdSchema).max(20).default([]),
  accepted_semantics: z.array(checkProofSemanticsSchema).min(1).max(9)
    .default(['repository_test', 'reproduction_probe', 'contract_break']),
  minimum_strength: evidenceStrengthSchema.default('E3_BEHAVIORAL_REPRODUCTION'),
  require_target: z.boolean().default(true),
}).strict().default({
  accepted_capabilities: [],
  regression_only_capabilities: [],
  accepted_semantics: ['repository_test', 'reproduction_probe', 'contract_break'],
  minimum_strength: 'E3_BEHAVIORAL_REPRODUCTION',
  require_target: true,
})

export const authorRequirementBindingBasisSchema = z.enum([
  'explicit_contract_target',
  'single_requirement_default',
  'controller_semantic_match',
])

const evidenceStrengthRank: Record<z.infer<typeof evidenceStrengthSchema>, number> = {
  E0_ASSERTION: 0,
  E1_STATIC_OBSERVATION: 1,
  E2_STRUCTURAL_TRACE: 2,
  E3_BEHAVIORAL_REPRODUCTION: 3,
  E4_CONTROLLED_BEFORE_AFTER: 4,
  E5_FALSIFICATION_RESISTANT: 5,
}

function strengthAtLeast(
  actual: z.infer<typeof evidenceStrengthSchema>,
  minimum: z.infer<typeof evidenceStrengthSchema>,
): boolean {
  return evidenceStrengthRank[actual] >= evidenceStrengthRank[minimum]
}

export const authorRequirementValidationSchema = z.object({
  validation_id: z.string().regex(/^reqval_[A-Za-z0-9_-]{1,128}$/).optional(),
  evidence_id: z.string().regex(/^ev_[A-Za-z0-9_-]{1,128}$/).optional(),
  task_revision: z.number().int().positive().optional(),
  requirement_id: z.string().regex(/^req_[a-f0-9]{24}$/).optional(),
  request_id: z.string().regex(/^chkreq_[A-Za-z0-9_-]{1,128}$/).optional(),
  check_id: z.string().regex(/^chk_[A-Za-z0-9_-]{1,128}$/),
  workspace_digest: critiqueDigestSchema,
  capability: checkCapabilityIdSchema,
  proof_semantics: checkProofSemanticsSchema,
  binding: z.enum(['valid', 'invalid']),
  evidence_eligible: z.boolean().default(false),
  maximum_strength: evidenceStrengthSchema.default('E0_ASSERTION'),
  binding_basis: authorRequirementBindingBasisSchema.default('explicit_contract_target'),
  binding_reasons: z.array(boundedText(2_000)).max(20).default([]),
  /** Human-readable alias retained alongside binding_reasons for consumers
   * that render the complete assessment without interpreting its fields. */
  reasons: z.array(boundedText(2_000)).max(20).default([]),
  targeted_paths: z.array(relativePathSchema).max(500).default([]),
  targeted_symbols: z.array(boundedText(512)).max(200).default([]),
  targeted_tests: z.array(boundedText(1_024)).max(100).default([]),
  targeted_query: boundedText(4_000).optional(),
  targeted_regions: z.array(z.object({
    path: relativePathSchema,
    start_line: z.number().int().positive(),
    end_line: z.number().int().positive(),
  }).strict()).max(500).default([]),
  qualification: z.enum(['qualifying', 'supporting', 'rejected']).default('supporting'),
  result: z.enum(['passed', 'failed']),
  verified_at: z.string().datetime(),
}).strict()

export const authorRequirementSchema = z.object({
  id: z.string().regex(/^req_[a-f0-9]{24}$/),
  description: boundedText(2_000),
  source: z.enum(['acceptance_criterion', 'intent']),
  provenance: z.object({
    source_index: z.number().int().nonnegative().max(10_000),
    quoted_text: boundedText(2_000),
  }).strict().optional(),
  kind: z.enum(['behavior', 'public_api', 'error_path', 'async_safety', 'compatibility', 'documentation', 'structural']).default('behavior'),
  surfaces: z.array(boundedText(512)).max(100).default([]),
  symbols: z.array(boundedText(512)).max(200).default([]),
  status: authorRequirementStatusSchema,
  accepted_proof_semantics: z.array(checkProofSemanticsSchema).min(1).max(9)
    .default(['repository_test', 'reproduction_probe', 'contract_break']),
  proof_policy: authorRequirementProofPolicySchema,
  validation_check_ids: z.array(z.string().regex(/^chk_[A-Za-z0-9_-]{1,128}$/)).max(100).default([]),
  validations: z.array(authorRequirementValidationSchema).max(100).default([]),
  failure: boundedText(2_000).optional(),
}).strict().superRefine((value, context) => {
  if (value.status === 'verified' && value.validations.filter((validation) => validation.result === 'passed'
    && validation.binding === 'valid'
    && validation.evidence_eligible
    && validation.qualification === 'qualifying'
    && (value.proof_policy.accepted_capabilities.length === 0
      || value.proof_policy.accepted_capabilities.includes(validation.capability))
    && !(value.kind !== 'compatibility'
      && value.proof_policy.regression_only_capabilities.includes(validation.capability))
    && (value.proof_policy.accepted_semantics.length === 0
      || value.proof_policy.accepted_semantics.includes(validation.proof_semantics))
    && strengthAtLeast(validation.maximum_strength, value.proof_policy.minimum_strength)).length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['validations'],
      message: 'Verified requirements require at least one passed, controller-bound validation record.',
    })
  }
})

/** Controller-owned plan and risk records are protocol data rather than
 * prompt-only hints. Keeping them schema-bound makes scope decisions
 * replayable in headless runs and durable session exports. */
export const authorPlanRequirementStepSchema = z.object({
  requirement_ids: z.array(z.string().regex(/^req_[a-f0-9]{24}$/)).min(1).max(100),
  expected_paths: z.array(relativePathSchema).max(500).default([]),
  expected_symbols: z.array(boundedText(512)).max(200).default([]),
  expected_tests: z.array(boundedText(1_024)).max(100).default([]),
  validation_capabilities: z.array(checkCapabilityIdSchema).max(20).default([]),
}).strict()
export const authorPlanRecordSchema = z.object({
  plan_id: z.string().regex(/^auplan_[a-f0-9]{24}$/),
  workspace_digest: critiqueDigestSchema,
  requirement_steps: z.array(authorPlanRequirementStepSchema).min(1).max(100),
  allowed_surfaces: z.array(relativePathSchema).max(500).default([]),
  sensitive_surfaces: z.array(z.enum(['public_api', 'dependency', 'config', 'workflow', 'migration', 'test_deletion', 'security_boundary'])).max(20).default([]),
  justification: boundedText(4_000),
  status: z.enum(['proposed', 'accepted', 'stale', 'replan_required']),
  created_at: z.string().datetime(),
}).strict()
export const authorPlanRiskSignalSchema = z.object({
  code: z.enum(['unplanned_path', 'sensitive_surface', 'test_deletion', 'large_change', 'public_api_change', 'config_change', 'plan_stale']),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  paths: z.array(relativePathSchema).max(1_000),
  reason: boundedText(2_000),
  response: z.enum(['observe', 'replan', 'reject']),
}).strict()
export const authorMutationRecordSchema = z.object({
  mutation_id: z.string().regex(/^mut_[a-f0-9]{24}$/),
  source: authorMutationSourceSchema,
  before_digest: critiqueDigestSchema,
  after_digest: critiqueDigestSchema,
  requested_paths: z.array(relativePathSchema).max(1_000).default([]),
  actual_paths: z.array(relativePathSchema).max(1_000).default([]),
  state_sequence: z.number().int().nonnegative().max(100_000),
  changed: z.boolean(),
  /** A mutation observation is retained even when a controller-owned batch is
   * later undone. `accepted` means it remains part of the net author state;
   * `reverted` is audit history only and must not satisfy mutation-required
   * completion. */
  disposition: z.enum(['accepted', 'reverted', 'external']).default('accepted'),
  reversible_batch_id: z.string().max(256).optional(),
  recorded_at: z.string().datetime(),
}).strict()
export const authorProviderGenerationSchema = z.object({
  call_id: z.string().regex(/^picall_[A-Za-z0-9_-]{1,128}$/),
  session_id: boundedText(256),
  phase: boundedText(128),
  provider: boundedText(128),
  model: boundedText(512),
  provider_generation_id: boundedText(512).optional(),
  request_started_at: z.string().datetime(),
  response_completed_at: z.string().datetime(),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    reasoning_tokens: z.number().int().nonnegative(),
    cost_usd: z.number().nonnegative().optional(),
  }).strict(),
  source: z.enum(['provider_response', 'sdk_message', 'local_fallback']),
  accounting: z.enum(['reconciled', 'unreconciled']),
}).strict()

export const authorSessionRecordSchema = z.object({
  schema_version: z.literal('critique.author-session.v1'),
  author_session_id: id('aus'),
  conversation_id: z.string().regex(/^pi_[A-Za-z0-9_-]{1,128}$/),
  task: authorTaskContractSchema,
  write_scope: authorWriteScopeSchema,
  writes_used: z.number().int().nonnegative().max(10_000),
  creates_used: z.number().int().nonnegative().max(10_000),
  changed_paths: z.array(relativePathSchema).max(1_000).default([]),
  requirements: z.array(authorRequirementSchema).max(100).default([]),
  phase: authorPhaseSchema.default('INTAKE'),
  phase_history: z.array(z.object({
    from: authorPhaseSchema,
    to: authorPhaseSchema,
    event: z.string().trim().min(1).max(128),
    reason: boundedText(2_000),
    workspace_digest: critiqueDigestSchema.optional(),
    guard_results: z.record(z.string(), z.boolean()).default({}),
    transitioned_at: z.string().datetime(),
  }).strict()).max(200).default([]),
  initial_workspace_digest: critiqueDigestSchema.optional(),
  current_workspace_digest: critiqueDigestSchema.optional(),
  workspace_epoch: z.number().int().nonnegative().max(100_000).default(0),
  preexisting_changed_paths: z.array(relativePathSchema).max(1_000).default([]),
  /** Paths touched by an author attempt, including attempts that were
   * rejected and rolled back. This is audit-only; completion uses the net
   * mutation paths below. */
  author_attempt_paths: z.array(relativePathSchema).max(1_000).default([]),
  author_mutation_paths: z.array(relativePathSchema).max(1_000).default([]),
  /** Every observed state transition is retained as audit data.  This is
   * intentionally separate from `changed_paths`: the latter is a convenient
   * summary, while mutation records preserve source, exact before/after
   * digests, and the controller sequence needed to replay invalidation. */
  mutation_records: z.array(authorMutationRecordSchema).max(1_000).default([]),
  effect_resolution: authorEffectResolutionSchema.optional(),
  review_required: z.boolean(),
  last_review_run_id: z.string().regex(/^review_[A-Za-z0-9_-]{1,128}$/).optional(),
  last_repair_run_id: z.string().regex(/^repair_[A-Za-z0-9_-]{1,128}$/).optional(),
  user_override: authorUserOverrideSchema.optional(),
  status: authorSessionStatusSchema,
  limitations: z.array(boundedText(2_000)).max(100).default([]),
  started_at: z.string().datetime(),
  updated_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.writes_used > value.write_scope.max_writes) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['writes_used'],
      message: 'Author writes cannot exceed the write-scope budget.',
    })
  }
  if (value.creates_used > value.task.write_budget.max_creates) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['creates_used'],
      message: 'Author creates cannot exceed the task create budget.',
    })
  }
  if (value.status === 'complete' && value.review_required && !value.user_override && !value.last_review_run_id) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['status'],
      message: 'Author complete requires a reviewed Outcome or a recorded user override.',
    })
  }
})

export const authorReviewHandoffSchema = z.object({
  schema_version: z.literal('critique.author-review-handoff.v1'),
  author_session_id: id('aus'),
  task_id: id('task'),
  intent: boundedText(8_000),
  acceptance_criteria: z.array(boundedText(2_000)).max(100).default([]),
  constraints: z.array(boundedText(2_000)).max(100).default([]),
  capsule_digest: critiqueDigestSchema,
  changed_paths: z.array(relativePathSchema).max(1_000),
  write_count: z.number().int().nonnegative().max(10_000),
  gate: authorReviewGateReasonSchema,
  author_transcript_withheld: z.literal(true),
  handed_off_at: z.string().datetime(),
}).strict()

export const applyRepairToAuthorWorkspaceSchema = z.object({
  schema_version: z.literal('critique.author-apply-repair.v1'),
  apply_id: id('arap'),
  author_session_id: id('aus'),
  repair_run_id: z.string().regex(/^repair_[A-Za-z0-9_-]{1,128}$/),
  selected_candidate_id: z.string().regex(/^rpcand_[a-f0-9]{24}$/),
  applied_paths: z.array(relativePathSchema).min(1).max(1_000),
  patch_digest: critiqueDigestSchema,
  applied_at: z.string().datetime(),
}).strict()

export const authorDoneDecisionSchema = z.object({
  schema_version: z.literal('critique.author-done.v1'),
  author_session_id: id('aus'),
  last_review_run_id: z.string().regex(/^review_[A-Za-z0-9_-]{1,128}$/),
  blocking_findings: z.array(critiqueCodeFindingSchema).max(800),
  none_promoted_is_not_correctness_proof: z.literal(true),
  user_override: authorUserOverrideSchema.optional(),
  /** New decisions identify whether completion was independently verified or
   * accepted by an explicit user override. Older persisted decisions may omit
   * this field and must be presented as unknown rather than verified. */
  completion_basis: z.enum(['verified', 'user_override', 'blocked']).optional(),
  outcome: z.enum(['complete', 'blocked']),
  decided_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const blocking = value.blocking_findings.length > 0
  if (value.outcome === 'complete' && blocking && !value.user_override) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['outcome'],
      message: 'Blocking promoted findings prevent complete unless a user override is recorded.',
    })
  }
  if (value.outcome === 'blocked' && !blocking) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['outcome'],
      message: 'Blocked done requires at least one promoted finding.',
    })
  }
  if (value.user_override && value.user_override.blocking_finding_ids.length !== value.blocking_findings.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['user_override'],
      message: 'Override must name every blocking Finding identity.',
    })
  }
  if (value.completion_basis === 'verified' && (value.outcome !== 'complete' || value.user_override)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['completion_basis'], message: 'Verified completion cannot contain a user override.' })
  }
  if (value.completion_basis === 'user_override' && (value.outcome !== 'complete' || !value.user_override)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['completion_basis'], message: 'User-override completion requires a completed decision with an override.' })
  }
  if (value.completion_basis === 'blocked' && value.outcome !== 'blocked') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['completion_basis'], message: 'Blocked completion basis requires a blocked decision.' })
  }
})

export type PiReviewRole = z.infer<typeof piReviewRoleSchema>
export type PiKernelRole = z.infer<typeof piKernelRoleSchema>
export type AuthorWriteScope = z.infer<typeof authorWriteScopeSchema>
export type AuthorTaskContract = z.infer<typeof authorTaskContractSchema>
export type AuthorExpectedEffect = z.infer<typeof authorExpectedEffectSchema>
export type AuthorMutationSource = z.infer<typeof authorMutationSourceSchema>
export type AuthorUserOverride = z.infer<typeof authorUserOverrideSchema>
export type AuthorRequirement = z.infer<typeof authorRequirementSchema>
export type AuthorRequirementValidation = z.infer<typeof authorRequirementValidationSchema>
export type AuthorSessionRecord = z.infer<typeof authorSessionRecordSchema>
export type AuthorEffectResolution = z.infer<typeof authorEffectResolutionSchema>
export type AuthorPlanRequirementStep = z.infer<typeof authorPlanRequirementStepSchema>
export type AuthorPlanRecord = z.infer<typeof authorPlanRecordSchema>
export type AuthorPlanRiskSignal = z.infer<typeof authorPlanRiskSignalSchema>
export type AuthorMutationRecord = z.infer<typeof authorMutationRecordSchema>
export type AuthorProviderGeneration = z.infer<typeof authorProviderGenerationSchema>
export type AuthorReviewHandoff = z.infer<typeof authorReviewHandoffSchema>
export type ApplyRepairToAuthorWorkspace = z.infer<typeof applyRepairToAuthorWorkspaceSchema>
export type AuthorDoneDecision = z.infer<typeof authorDoneDecisionSchema>
