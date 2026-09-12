import { z } from 'zod'

import {
  COMPLETION_PROOF_SCHEMA_VERSION,
  CRITIQUE_EVENT_SCHEMA_VERSION,
  CRITIQUE_HANDOFF_SCHEMA_VERSION,
  CRITIQUE_REQUEST_SCHEMA_VERSION,
} from './constants.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const optionalText = (max: number) => z.string().trim().max(max).optional()
export const critiqueDigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9_-]+$`))
/** `fin_*` is the permanent finish.v1 run identifier; `run_*` supports native ops. */
export const critiqueRunIdSchema = z.union([id('fin'), id('run')])
const relativePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.startsWith('/') && !value.split('/').includes('..'),
  'Expected a repository-relative path.',
)

export const critiqueDepthSchema = z.enum(['quick', 'standard', 'paranoid'])
export const critiqueOperationSchema = z.enum([
  'observe',
  'challenge',
  'investigate',
  'prove',
  'repair',
  'verify',
  'complete',
])

export const critiqueBudgetSchema = z.object({
  max_seconds: z.number().int().min(1).max(3_600).default(480),
  max_cost_cents: z.number().int().min(0).max(100_000).default(500),
  max_credits: z.number().int().min(0).max(10_000_000).optional(),
  max_input_tokens: z.number().int().min(1).max(100_000_000).optional(),
  max_output_tokens: z.number().int().min(1).max(10_000_000).optional(),
})

export const critiqueProviderSchema = z.object({
  service: z.enum(['opencode', 'codex', 'cloud', 'critique-inference']),
  billing: z.enum(['managed', 'byok', 'chatgpt_subscription', 'customer_runtime']),
  model: boundedText(255),
  transport: optionalText(100),
})

export const critiqueUsageSchema = z.object({
  billing: z.enum(['managed', 'byok', 'chatgpt_subscription', 'customer_runtime']),
  model: boundedText(255),
  seconds: z.number().int().nonnegative().default(0),
  input_tokens: z.number().int().nonnegative().default(0),
  cached_input_tokens: z.number().int().nonnegative().default(0),
  output_tokens: z.number().int().nonnegative().default(0),
  credits_consumed: z.number().int().nonnegative().default(0),
  cost_cents: z.number().int().nonnegative().default(0),
})

export const stateRefSchema = z.object({
  tree_digest: critiqueDigestSchema,
  base_sha: boundedText(128),
  candidate_sha: boundedText(128).optional(),
  relevant_file_digests: z.record(relativePathSchema, critiqueDigestSchema).default({}),
  env_digest: critiqueDigestSchema.nullable().default(null),
  observed_at: z.string().datetime(),
})

export const evidenceTypeSchema = z.enum([
  'reproduction',
  'minimal_reproduction',
  'deterministic_command',
  'test_execution',
  'type_checker',
  'linter',
  'dependency_analysis',
  'api_reference_tracing',
  'static_inspection',
  'git_history',
  'cross_agent_corroboration',
  'human_assertion',
  'author_assertion',
])
export const evidenceTrustDomainSchema = z.enum([
  'author_supplied',
  'ci_executed',
  'human_asserted',
  'critique_executed',
])
export const evidenceCreatorSchema = z.enum(['author', 'ci', 'human', 'critique'])

const executedEvidenceTypes = new Set([
  'reproduction',
  'minimal_reproduction',
  'deterministic_command',
  'test_execution',
  'type_checker',
  'linter',
])
const reproductionEvidenceTypes = new Set(['reproduction', 'minimal_reproduction'])

export const evidenceSchema = z.object({
  id: id('ev'),
  type: evidenceTypeSchema,
  trust_domain: evidenceTrustDomainSchema,
  claim: boundedText(4_000),
  command: optionalText(4_000),
  exit_code: z.number().int().optional(),
  cwd: optionalText(1_024),
  duration_ms: z.number().int().nonnegative().optional(),
  output_digest: critiqueDigestSchema.optional(),
  output_summary: z.string().trim().max(8_000).optional(),
  state: stateRefSchema,
  relevant_paths: z.array(relativePathSchema).max(1_000).default([]),
  dependency_paths: z.array(relativePathSchema).max(5_000).default([]),
  tool_version: optionalText(255),
  reproduced_by: z.array(id('repro')).max(100).default([]),
  created_by: evidenceCreatorSchema,
  model_id: optionalText(255),
  created_at: z.string().datetime(),
}).superRefine((value, context) => {
  const invalidPair =
    (value.trust_domain === 'author_supplied' && value.created_by !== 'author')
    || (value.trust_domain === 'ci_executed' && value.created_by !== 'ci')
    || (value.trust_domain === 'human_asserted' && value.created_by !== 'human')
    || (value.trust_domain === 'critique_executed' && value.created_by !== 'critique')
  if (invalidPair) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['created_by'], message: 'Evidence creator must match its trust domain.' })
  }
  if (value.type === 'author_assertion' && value.trust_domain !== 'author_supplied') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['trust_domain'], message: 'Author assertions are always author_supplied.' })
  }
  if (value.type === 'human_assertion' && value.trust_domain !== 'human_asserted') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['trust_domain'], message: 'Human assertions are always human_asserted.' })
  }
  if (reproductionEvidenceTypes.has(value.type) && value.trust_domain !== 'critique_executed') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['trust_domain'], message: 'Only Critique-executed reproductions may be used as proof.' })
  }
  if (executedEvidenceTypes.has(value.type)) {
    if (!value.command) context.addIssue({ code: z.ZodIssueCode.custom, path: ['command'], message: 'Executed evidence requires a command.' })
    if (value.exit_code === undefined) context.addIssue({ code: z.ZodIssueCode.custom, path: ['exit_code'], message: 'Executed evidence requires an exit code.' })
    if (!value.output_digest) context.addIssue({ code: z.ZodIssueCode.custom, path: ['output_digest'], message: 'Executed evidence requires an output digest.' })
  }
})

export const claimImportanceSchema = z.enum(['high', 'medium', 'low'])
export const claimStatusSchema = z.enum(['unverified', 'confirmed', 'refuted', 'unfalsifiable'])
export const claimSourceSchema = z.enum(['author', 'critique', 'inferred'])

export const claimSchema = z.object({
  id: id('cl'),
  text: boundedText(4_000),
  importance: claimImportanceSchema.default('medium'),
  source: claimSourceSchema,
  author_context: z.object({
    task_id: id('task'),
    task_revision: z.number().int().positive(),
    requirement_ids: z.array(z.string().regex(/^req_[a-f0-9]{24}$/)).min(1).max(100),
    implementation_paths: z.array(relativePathSchema).max(1_000).default([]),
    implementation_symbols: z.array(boundedText(512)).max(500).default([]),
  }).strict().optional(),
  target: z.object({
    files: z.array(relativePathSchema).max(1_000).default([]),
    criteria: z.array(boundedText(200)).max(100).default([]),
  }).optional(),
  status: claimStatusSchema.default('unverified'),
  evidence_ids: z.array(id('ev')).max(1_000).default([]),
  blocked_by_decision_ids: z.array(id('dec')).max(100).default([]),
}).superRefine((value, context) => {
  if ((value.status === 'confirmed' || value.status === 'refuted') && value.evidence_ids.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence_ids'], message: `${value.status} claims require evidence.` })
  }
})

export const assumptionSchema = claimSchema.refine(
  (value) => value.source === 'author' || value.source === 'inferred' || value.source === 'critique',
  { path: ['source'], message: 'Assumptions must come from the author, Critique, or inference.' },
)

export const decisionSchema = z.object({
  id: id('dec'),
  question: boundedText(2_000),
  why_it_blocks_verification: boundedText(4_000),
  options: z.array(z.object({
    label: boundedText(200),
    consequence: boundedText(2_000),
    risk: boundedText(2_000),
  })).min(2).max(10),
  recommendation: boundedText(500),
  affected_criteria: z.array(boundedText(200)).min(1).max(100),
  risk_if_unanswered: boundedText(2_000),
  status: z.enum(['open', 'answered', 'dismissed']).default('open'),
  answer: optionalText(2_000),
  answered_by: z.enum(['agent', 'human']).optional(),
}).superRefine((value, context) => {
  if (value.status === 'answered' && (!value.answer || !value.answered_by)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['answer'], message: 'Answered decisions require an answer and answerer.' })
  }
})

export const findingRankSchema = z.enum(['proven', 'verified', 'suspected', 'speculative'])
export const findingLifecycleSchema = z.enum([
  'DISCOVERED',
  'INVESTIGATING',
  'PROVEN',
  'VERIFIED',
  'UNVERIFIED',
  'REFUTED',
  'DISMISSED',
  'REPAIR_PROPOSED',
  'REPAIR_ACCEPTED',
  'REPAIRED',
  'VERIFIED_FIXED',
])

const reproductionSchema = z.object({
  reproduction_id: id('repro'),
  evidence_id: id('ev'),
  command: boundedText(4_000),
  exit_code: z.number().int(),
  output_digest: critiqueDigestSchema,
})

const findingRepairSchema = z.object({
  patch: boundedText(2_000_000),
  patch_digest: critiqueDigestSchema,
  changed_paths: z.array(relativePathSchema).min(1).max(1_000),
  regression_test: z.object({
    evidence_id: id('ev'),
    command: boundedText(4_000),
    exit_code: z.number().int(),
  }).optional(),
})

export const findingSchema = z.object({
  id: id('f'),
  fingerprint: critiqueDigestSchema,
  claim: boundedText(4_000),
  impact: boundedText(4_000),
  affected_code: z.array(z.object({
    file: relativePathSchema,
    start_line: z.number().int().positive().optional(),
    end_line: z.number().int().positive().optional(),
    symbol: optionalText(500),
  })).min(1).max(1_000),
  rank: findingRankSchema,
  independent_sources: z.number().int().nonnegative().default(0),
  lifecycle: findingLifecycleSchema,
  evidence_ids: z.array(id('ev')).max(1_000).default([]),
  reproduction: reproductionSchema.optional(),
  repair: findingRepairSchema.optional(),
  confidence: z.number().min(0).max(1),
  dependencies: z.array(id('f')).max(100).default([]),
}).superRefine((value, context) => {
  if (value.rank === 'proven' && !value.reproduction) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['reproduction'], message: 'Proven findings require an independent reproduction.' })
  }
  if (['PROVEN', 'VERIFIED', 'REPAIR_PROPOSED', 'REPAIR_ACCEPTED', 'REPAIRED', 'VERIFIED_FIXED'].includes(value.lifecycle) && value.evidence_ids.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence_ids'], message: 'Evidence-backed lifecycle states require evidence.' })
  }
  if (['REPAIR_PROPOSED', 'REPAIR_ACCEPTED', 'REPAIRED', 'VERIFIED_FIXED'].includes(value.lifecycle) && !value.repair) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['repair'], message: 'Repair lifecycle states require repair metadata.' })
  }
})

export const evidenceValiditySchema = z.enum(['VALID', 'STALE', 'NOT_RUN'])
export const evidenceValidityReportSchema = z.object({
  state: stateRefSchema,
  per_area: z.array(z.object({
    area: boundedText(1_000),
    evidence_ids: z.array(id('ev')).max(1_000).default([]),
    status: evidenceValiditySchema,
    reason: boundedText(2_000),
  })).max(1_000).default([]),
  findings_now: z.array(z.object({
    finding_id: id('f'),
    status: z.enum(['fixed', 'still_present', 'unknown']),
    evidence_ids: z.array(id('ev')).max(1_000).default([]),
  })).max(1_000).default([]),
  criteria_now: z.array(z.object({
    id: boundedText(200),
    status: z.enum(['VERIFIED', 'PARTIAL', 'UNVERIFIED', 'NOT_APPLICABLE']),
    evidence_ids: z.array(id('ev')).max(1_000).default([]),
  })).max(100).default([]),
})

const handoffAgentSchema = z.object({
  harness: z.enum(['claude-code', 'codex', 'opencode', 'cursor', 'copilot', 'other']),
  model: optionalText(255),
  tool_version: optionalText(255),
})
const handoffClaimSchema = z.object({
  id: id('cl'),
  kind: z.enum(['test', 'lint', 'typecheck', 'manual', 'compatibility', 'other']),
  what: boundedText(4_000),
  command: optionalText(4_000),
  result: optionalText(8_000),
  evidence_state_ref: stateRefSchema.optional(),
  // Handoff claims are search hints. They are never evidence and cannot self-promote.
  trust_domain: z.literal('author_supplied').default('author_supplied'),
})

export const critiqueHandoffSchema = z.object({
  schema_version: z.literal(CRITIQUE_HANDOFF_SCHEMA_VERSION).default(CRITIQUE_HANDOFF_SCHEMA_VERSION),
  agent: handoffAgentSchema,
  task: z.object({
    user_request: boundedText(20_000),
    acceptance_criteria: z.array(boundedText(1_000)).max(20).default([]),
    constraints: z.array(boundedText(1_000)).max(20).default([]),
  }),
  plan: z.object({
    summary: boundedText(8_000),
    steps: z.array(boundedText(2_000)).max(40).default([]),
  }).optional(),
  changed_files: z.array(z.object({
    path: relativePathSchema,
    role: z.enum(['source', 'test', 'config', 'docs', 'migration', 'generated', 'other']),
    summary: optionalText(2_000),
    author_claim: optionalText(2_000),
  })).max(2_000).default([]),
  worklog: z.array(z.object({
    step: boundedText(1_000),
    detail: optionalText(4_000),
    result: optionalText(4_000),
  })).max(40).default([]),
  claims: z.array(handoffClaimSchema).max(100).default([]),
  failed_approaches: z.array(z.object({
    what: boundedText(2_000),
    why_failed: boundedText(4_000),
  })).max(40).default([]),
  assumptions: z.array(z.object({
    text: boundedText(4_000),
    importance: claimImportanceSchema.default('medium'),
  })).max(100).default([]),
  unresolved_concerns: z.array(boundedText(4_000)).max(100).default([]),
  transcript: z.object({ ref: optionalText(2_000), summary: optionalText(8_000) }).optional(),
  diff: z.string().max(2_000_000).optional(),
  untracked_files: z.array(z.object({ path: relativePathSchema, content_digest: critiqueDigestSchema })).max(1_000).default([]),
  base_ref: boundedText(512),
  tree_digest: critiqueDigestSchema,
  env_digest: critiqueDigestSchema.nullable(),
  integrity: z.object({ payload_digest: critiqueDigestSchema }),
})

export const observedStateSchema = z.object({
  state: stateRefSchema,
  capsule: z.object({
    digest: critiqueDigestSchema,
    patch_digest: critiqueDigestSchema,
    changed_paths: z.array(relativePathSchema).max(2_000),
    exclusions: z.array(relativePathSchema).max(2_000).default([]),
  }),
  handoff_status: z.enum(['present', 'absent', 'invalid']),
  evidence_registry: evidenceValidityReportSchema,
})

export const claimResultSchema = z.object({
  claim_id: id('cl'),
  status: claimStatusSchema,
  evidence_ids: z.array(id('ev')).max(1_000).default([]),
  blocking_finding_ids: z.array(id('f')).max(1_000).default([]),
  decision_ids: z.array(id('dec')).max(100).default([]),
  next_best_action: z.string().trim().max(2_000).nullable().default(null),
}).superRefine((value, context) => {
  if ((value.status === 'confirmed' || value.status === 'refuted') && value.evidence_ids.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence_ids'], message: 'Settled claim results require evidence.' })
  }
})

export const investigationResultSchema = z.object({
  run_id: critiqueRunIdSchema,
  state: stateRefSchema,
  findings: z.array(findingSchema).max(1_000).default([]),
  verified_finding_ids: z.array(id('f')).max(1_000).default([]),
  open_decision_ids: z.array(id('dec')).max(100).default([]),
  areas_not_investigated: z.array(z.object({ area: boundedText(1_000), reason: boundedText(2_000) })).max(1_000).default([]),
  claims_touched: z.array(claimResultSchema).max(1_000).default([]),
})

export const verifierAttestationSchema = z.object({
  status: z.enum(['verified', 'rejected', 'unverifiable']),
  conversation: z.literal('fresh'),
  workspace: z.literal('reset'),
  prompt_cache: z.literal('disabled'),
  repair_model: boundedText(255),
  verifier_model: boundedText(255),
  model_relation: z.enum(['same_family', 'different_family']),
  patch_digest: critiqueDigestSchema,
  state: stateRefSchema,
  evidence_ids: z.array(id('ev')).max(1_000).default([]),
}).superRefine((value, context) => {
  if (value.status === 'verified' && value.model_relation !== 'different_family') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['model_relation'], message: 'Verified repairs require a verifier from a different model family.' })
  }
  if (value.status === 'verified' && value.repair_model === value.verifier_model) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['verifier_model'], message: 'Verified repairs require a verifier distinct from the repairer.' })
  }
})

export const repairResultSchema = z.object({
  finding_id: id('f'),
  mode: z.enum(['propose', 'apply']),
  repair: findingRepairSchema,
  verifier: verifierAttestationSchema.optional(),
  state: stateRefSchema,
  applied: z.boolean(),
}).superRefine((value, context) => {
  if (value.mode === 'apply' && !value.verifier) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['verifier'], message: 'Apply-mode repairs require a verifier attestation.' })
  }
  if (value.applied && (value.mode !== 'apply' || value.verifier?.status !== 'verified')) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['applied'], message: 'Only independently verified apply-mode repairs may be applied.' })
  }
  if (value.verifier && value.verifier.patch_digest !== value.repair.patch_digest) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['verifier', 'patch_digest'], message: 'Verifier attestation must bind the proposed repair patch.' })
  }
})

export const independenceSchema = z.object({
  author_harness: boundedText(100),
  author_model: boundedText(255).nullable(),
  review_model: boundedText(255),
  verifier_model: boundedText(255),
  conversation: z.literal('fresh'),
  workspace: z.literal('reset'),
  evidence_execution: z.literal('independent'),
  model_relation: z.object({
    reviewer: z.enum(['same_family', 'different_family', 'unknown']),
    verifier: z.enum(['same_family', 'different_family', 'unknown']),
  }),
})

export const completionCriterionSchema = z.object({
  id: boundedText(200),
  status: z.enum(['VERIFIED', 'PARTIAL', 'UNVERIFIED', 'NOT_APPLICABLE']),
  verified_by: z.array(z.enum(['critique', 'author', 'ci', 'human'])).max(4).default([]),
  evidence_ids: z.array(id('ev')).max(1_000).default([]),
  blocked_by: z.array(id('dec')).max(100).default([]),
  notes: z.string().trim().max(2_000).optional(),
}).superRefine((value, context) => {
  if (value.status === 'VERIFIED' && (!value.verified_by.includes('critique') || value.evidence_ids.length === 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['verified_by'], message: 'VERIFIED criteria require independent Critique evidence.' })
  }
})

export const completionProofSchema = z.object({
  schema_version: z.literal(COMPLETION_PROOF_SCHEMA_VERSION),
  run_id: critiqueRunIdSchema,
  state: stateRefSchema,
  criteria: z.array(completionCriterionSchema).max(100),
  regressions: z.object({
    status: z.enum(['PASS', 'FAIL', 'NOT_RUN']),
    evidence_ids: z.array(id('ev')).max(1_000).default([]),
  }).superRefine((value, context) => {
    if (value.status === 'PASS' && value.evidence_ids.length === 0) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['evidence_ids'], message: 'Passing regressions require evidence.' })
    }
  }),
  findings: z.object({
    outstanding_verified: z.number().int().nonnegative(),
    dismissed: z.number().int().nonnegative(),
    suspected: z.number().int().nonnegative(),
  }),
  uncertainties: z.array(z.object({
    what: boundedText(2_000),
    why: boundedText(4_000),
    evidence_state: evidenceValiditySchema,
  })).max(1_000).default([]),
  decisions_needed: z.array(id('dec')).max(100).default([]),
  verdict: z.enum(['COMPLETE', 'CONDITIONALLY_COMPLETE', 'INCOMPLETE', 'UNVERIFIABLE']),
  honest_summary: boundedText(8_000),
  independence: independenceSchema,
  usage: critiqueUsageSchema.optional(),
}).superRefine((value, context) => {
  const allApplicableVerified = value.criteria.every((criterion) => criterion.status === 'VERIFIED' || criterion.status === 'NOT_APPLICABLE')
  if (value.verdict === 'COMPLETE') {
    if (!allApplicableVerified) context.addIssue({ code: z.ZodIssueCode.custom, path: ['criteria'], message: 'COMPLETE requires every applicable criterion to be VERIFIED.' })
    if (value.regressions.status !== 'PASS') context.addIssue({ code: z.ZodIssueCode.custom, path: ['regressions'], message: 'COMPLETE requires passing regression evidence.' })
    if (value.findings.outstanding_verified !== 0) context.addIssue({ code: z.ZodIssueCode.custom, path: ['findings'], message: 'COMPLETE cannot contain outstanding verified findings.' })
    if (value.decisions_needed.length !== 0) context.addIssue({ code: z.ZodIssueCode.custom, path: ['decisions_needed'], message: 'COMPLETE cannot contain open decisions.' })
    if (value.uncertainties.some((uncertainty) => uncertainty.evidence_state !== 'VALID')) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['uncertainties'], message: 'COMPLETE cannot rely on stale or unrun evidence.' })
    }
  }
  if (value.verdict === 'CONDITIONALLY_COMPLETE') {
    const decisionBlockedCriteria = value.criteria.filter((criterion) => criterion.status !== 'VERIFIED' && criterion.status !== 'NOT_APPLICABLE' && criterion.blocked_by.length > 0)
    const allDecisionsBlockCriteria = value.decisions_needed.every((decisionId) => decisionBlockedCriteria.some((criterion) => criterion.blocked_by.includes(decisionId)))
    const invalidCriterion = value.criteria.some((criterion) => criterion.status !== 'VERIFIED' && criterion.status !== 'NOT_APPLICABLE' && criterion.blocked_by.length === 0)
    if (invalidCriterion || decisionBlockedCriteria.length === 0 || !allDecisionsBlockCriteria || value.decisions_needed.length === 0 || value.findings.outstanding_verified !== 0) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['verdict'], message: 'CONDITIONALLY_COMPLETE requires decision-blocked criteria and no outstanding verified finding.' })
    }
  }
  if (value.verdict === 'INCOMPLETE') {
    const hasUnresolvedWork = value.criteria.some((criterion) => criterion.status === 'PARTIAL' || criterion.status === 'UNVERIFIED')
      || value.regressions.status !== 'PASS'
      || value.findings.outstanding_verified > 0
      || value.uncertainties.length > 0
      || value.decisions_needed.length > 0
    if (!hasUnresolvedWork) context.addIssue({ code: z.ZodIssueCode.custom, path: ['verdict'], message: 'INCOMPLETE requires an explicit unresolved condition.' })
  }
  if (value.verdict === 'UNVERIFIABLE') {
    const hasUnavailableEvidence = value.criteria.some((criterion) => criterion.status === 'PARTIAL' || criterion.status === 'UNVERIFIED')
      || value.regressions.status === 'NOT_RUN'
      || value.uncertainties.some((uncertainty) => uncertainty.evidence_state !== 'VALID')
      || value.decisions_needed.length > 0
    if (!hasUnavailableEvidence) context.addIssue({ code: z.ZodIssueCode.custom, path: ['verdict'], message: 'UNVERIFIABLE requires a documented verification blocker.' })
  }
})

const requestBase = {
  schema_version: z.literal(CRITIQUE_REQUEST_SCHEMA_VERSION).default(CRITIQUE_REQUEST_SCHEMA_VERSION),
  request_id: id('req'),
  session_id: id('ses').optional(),
  state: critiqueDigestSchema.optional(),
  depth: critiqueDepthSchema.default('standard'),
  budget: critiqueBudgetSchema.default({ max_seconds: 480, max_cost_cents: 500 }),
  provider: critiqueProviderSchema.optional(),
}

export const critiqueRequestSchema = z.discriminatedUnion('op', [
  z.object({ ...requestBase, op: z.literal('observe'), payload: z.object({ base_ref: boundedText(512).optional(), paths: z.array(relativePathSchema).max(2_000).default([]), handoff: critiqueHandoffSchema.optional() }) }),
  z.object({ ...requestBase, op: z.literal('challenge'), payload: z.object({ claim: boundedText(4_000).optional(), assumption_id: id('cl').optional(), plan: z.object({ summary: boundedText(8_000), steps: z.array(boundedText(2_000)).max(40).default([]) }).optional(), target: z.object({ files: z.array(relativePathSchema).max(1_000).default([]), criteria: z.array(boundedText(200)).max(100).default([]) }).optional() }).refine((value) => Boolean(value.claim || value.assumption_id || value.plan), 'challenge requires a claim, assumption_id, or plan.') }),
  z.object({ ...requestBase, op: z.literal('investigate'), payload: z.object({ focus: z.union([boundedText(4_000), z.array(relativePathSchema).min(1).max(1_000)]), question: optionalText(4_000), confidence: z.record(z.string().trim().min(1).max(500), z.enum(['high', 'medium', 'low'])).default({}) }) }),
  z.object({ ...requestBase, op: z.literal('prove'), payload: z.union([z.object({ finding_id: id('f'), approach: z.enum(['reproduction', 'deterministic']).optional() }), z.object({ claim_id: id('cl'), approach: z.enum(['reproduction', 'deterministic']).optional() })]) }),
  z.object({ ...requestBase, op: z.literal('repair'), payload: z.object({ finding_id: id('f'), mode: z.enum(['propose', 'apply']).default('propose'), preservation_constraints: z.array(boundedText(2_000)).max(100).default([]) }) }),
  z.object({ ...requestBase, op: z.literal('verify'), payload: z.object({ finding_ids: z.array(id('f')).max(1_000).default([]), criteria: z.array(boundedText(200)).max(100).default([]) }) }),
  z.object({ ...requestBase, op: z.literal('complete'), payload: z.object({ handoff: critiqueHandoffSchema.optional(), repair_mode: z.enum(['none', 'propose', 'apply']).default('none') }) }),
])

export const critiqueEventTypeSchema = z.enum([
  'review.start', 'context.loaded', 'evidence.new', 'evidence.invalidated', 'claim.result', 'review.file',
  'test.start', 'test.result', 'finding.provisional', 'finding.verified', 'finding.refuted', 'finding.dismissed',
  'decision.open', 'decision.answer', 'repair.patch', 'verifier.start', 'verifier.result', 'op.paused',
  'op.failed', 'review.complete',
])

export const critiqueEventSchema = z.object({
  schema_version: z.literal(CRITIQUE_EVENT_SCHEMA_VERSION),
  event_id: id('evt'),
  run_id: critiqueRunIdSchema,
  request_id: id('req'),
  sequence: z.number().int().nonnegative(),
  type: critiqueEventTypeSchema,
  timestamp: z.string().datetime(),
  state: stateRefSchema.optional(),
  parent_event_ids: z.array(id('evt')).max(100).default([]),
  claim_id: id('cl').optional(),
  evidence_id: id('ev').optional(),
  finding_id: id('f').optional(),
  decision_id: id('dec').optional(),
  payload: z.record(z.unknown()).default({}),
}).superRefine((value, context) => {
  const requiredReferences: Partial<Record<z.infer<typeof critiqueEventTypeSchema>, keyof typeof value>> = {
    'evidence.new': 'evidence_id',
    'evidence.invalidated': 'evidence_id',
    'claim.result': 'claim_id',
    'finding.provisional': 'finding_id',
    'finding.verified': 'finding_id',
    'finding.refuted': 'finding_id',
    'finding.dismissed': 'finding_id',
    'decision.open': 'decision_id',
    'decision.answer': 'decision_id',
    'repair.patch': 'finding_id',
    'verifier.start': 'finding_id',
    'verifier.result': 'finding_id',
  }
  const reference = requiredReferences[value.type]
  if (reference && !value[reference]) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: [reference], message: `${value.type} requires ${reference}.` })
  }
  if (value.type === 'review.complete' && !value.state) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['state'], message: 'review.complete requires the terminal state reference.' })
  }
})

export type EvidenceValidityAssessment = {
  status: z.infer<typeof evidenceValiditySchema>
  reason: string
}

const proofBearingEvidenceTypes = new Set([
  'reproduction',
  'minimal_reproduction',
  'deterministic_command',
  'test_execution',
  'type_checker',
  'linter',
  'dependency_analysis',
  'api_reference_tracing',
])

function hasIndependentProofEvidence(
  evidenceIds: readonly string[],
  evidenceById: ReadonlyMap<string, z.infer<typeof evidenceSchema>>,
  currentState?: z.infer<typeof stateRefSchema>,
): boolean {
  return evidenceIds.some((evidenceId) => {
    const item = evidenceById.get(evidenceId)
    return item?.trust_domain === 'critique_executed' && proofBearingEvidenceTypes.has(item.type)
      && (!currentState || assessEvidenceValidity(item, currentState).status === 'VALID')
  })
}

/** Resolves a settled Claim against its evidence registry before promotion. */
export function claimTrustIssues(
  claim: z.infer<typeof claimSchema> | z.infer<typeof claimResultSchema>,
  evidence: readonly z.infer<typeof evidenceSchema>[],
): string[] {
  if (claim.status !== 'confirmed' && claim.status !== 'refuted') return []
  const evidenceById = new Map(evidence.map((item) => [item.id, item]))
  return hasIndependentProofEvidence(claim.evidence_ids, evidenceById)
    ? []
    : [`Settled claim ${'id' in claim ? claim.id : 'result'} lacks independent Critique-executed evidence.`]
}

/** Resolves a Finding against its evidence registry before proof/verification promotion. */
export function findingTrustIssues(
  finding: z.infer<typeof findingSchema>,
  evidence: readonly z.infer<typeof evidenceSchema>[],
): string[] {
  if (finding.rank !== 'proven' && finding.rank !== 'verified') return []
  const evidenceById = new Map(evidence.map((item) => [item.id, item]))
  if (finding.rank === 'proven') {
    const reproduction = finding.reproduction && evidenceById.get(finding.reproduction.evidence_id)
    if (reproduction?.trust_domain !== 'critique_executed' || !reproductionEvidenceTypes.has(reproduction.type)) {
      return [`Proven finding ${finding.id} lacks an independent Critique-executed reproduction.`]
    }
  }
  return hasIndependentProofEvidence(finding.evidence_ids, evidenceById)
    ? []
    : [`${finding.rank === 'proven' ? 'Proven' : 'Verified'} finding ${finding.id} lacks independent Critique-executed evidence.`]
}

/**
 * Conservative evidence reuse policy. A changed full tree is reusable only when
 * every explicitly bound relevant file (and the environment/tool version) still
 * matches. Missing file digests fail closed.
 */
export function assessEvidenceValidity(
  evidence: z.infer<typeof evidenceSchema>,
  currentState: z.infer<typeof stateRefSchema>,
  currentToolVersion?: string,
): EvidenceValidityAssessment {
  if (evidence.state.env_digest !== currentState.env_digest) {
    return { status: 'STALE', reason: 'The execution environment changed.' }
  }
  if (currentToolVersion !== undefined && evidence.tool_version !== currentToolVersion) {
    return { status: 'STALE', reason: 'The evidence tool version changed.' }
  }
  if (evidence.state.tree_digest === currentState.tree_digest
    && evidence.state.base_sha === currentState.base_sha
    && evidence.state.candidate_sha === currentState.candidate_sha) {
    return { status: 'VALID', reason: 'The bound state is unchanged.' }
  }

  const boundPaths = Object.keys(evidence.state.relevant_file_digests)
  if (boundPaths.length === 0 || evidence.relevant_paths.some((path) => !(path in evidence.state.relevant_file_digests))) {
    return { status: 'STALE', reason: 'The tree changed without a complete explicit file binding.' }
  }
  for (const path of boundPaths) {
    if (currentState.relevant_file_digests[path] !== evidence.state.relevant_file_digests[path]) {
      return { status: 'STALE', reason: `The relevant file changed: ${path}.` }
    }
  }
  return { status: 'VALID', reason: 'All explicitly bound relevant files are unchanged.' }
}

/** Resolves CompletionProof evidence IDs before a caller is allowed to say done. */
export function completionProofTrustIssues(
  proof: z.infer<typeof completionProofSchema>,
  evidence: readonly z.infer<typeof evidenceSchema>[],
): string[] {
  const evidenceById = new Map(evidence.map((item) => [item.id, item]))
  const issues: string[] = []
  for (const criterion of proof.criteria) {
    if (criterion.status === 'VERIFIED' && !hasIndependentProofEvidence(criterion.evidence_ids, evidenceById, proof.state)) {
      issues.push(`Criterion ${criterion.id} lacks independent Critique-executed evidence.`)
    }
  }
  if (proof.regressions.status === 'PASS' && !hasIndependentProofEvidence(proof.regressions.evidence_ids, evidenceById, proof.state)) {
    issues.push('Passing regressions lack independent Critique-executed evidence.')
  }
  return issues
}

export const critiqueOperationErrorSchema = z.object({
  code: z.enum(['schema_invalid', 'unknown_state', 'state_changed_midrun', 'budget_exhausted', 'infra_failure']),
  message: boundedText(4_000),
  partial: z.unknown().optional(),
})

export type CritiqueDepth = z.infer<typeof critiqueDepthSchema>
export type CritiqueOperation = z.infer<typeof critiqueOperationSchema>
export type CritiqueBudget = z.infer<typeof critiqueBudgetSchema>
export type CritiqueProvider = z.infer<typeof critiqueProviderSchema>
export type CritiqueUsage = z.infer<typeof critiqueUsageSchema>
export type StateRef = z.infer<typeof stateRefSchema>
export type Evidence = z.infer<typeof evidenceSchema>
export type EvidenceTrustDomain = z.infer<typeof evidenceTrustDomainSchema>
export type Claim = z.infer<typeof claimSchema>
export type Assumption = z.infer<typeof assumptionSchema>
export type Decision = z.infer<typeof decisionSchema>
export type Finding = z.infer<typeof findingSchema>
export type EvidenceValidityReport = z.infer<typeof evidenceValidityReportSchema>
export type CritiqueHandoff = z.infer<typeof critiqueHandoffSchema>
export type ObservedState = z.infer<typeof observedStateSchema>
export type ClaimResult = z.infer<typeof claimResultSchema>
export type InvestigationResult = z.infer<typeof investigationResultSchema>
export type VerifierAttestation = z.infer<typeof verifierAttestationSchema>
export type RepairResult = z.infer<typeof repairResultSchema>
export type Independence = z.infer<typeof independenceSchema>
export type CompletionProof = z.infer<typeof completionProofSchema>
export type CritiqueRequest = z.infer<typeof critiqueRequestSchema>
export type CritiqueEvent = z.infer<typeof critiqueEventSchema>
export type CritiqueOperationError = z.infer<typeof critiqueOperationErrorSchema>
