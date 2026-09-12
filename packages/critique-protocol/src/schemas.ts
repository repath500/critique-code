import { z } from 'zod'

import {
  FINISH_COMMAND_SCHEMA_VERSION,
  FINISH_PROOF_SCHEMA_VERSION,
  FINISH_RESULT_SCHEMA_VERSION,
  REPAIR_PACKAGE_SCHEMA_VERSION,
} from './constants.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const digestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const artifactIdSchema = z.string().regex(/^art_[A-Za-z0-9_-]+$/)

export const finishOutcomeSchema = z.enum([
  'verified',
  'no_proven_defect',
  'repair_ready',
  'repaired_verified',
  'partially_repaired',
  'repair_rejected',
  'decision_required',
  'unverified',
  'infrastructure_error',
])

export const finishStateSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'needs_input',
  'failed',
  'cancelled',
])

export const repairModeSchema = z.enum(['none', 'pack', 'apply'])
export const reviewFocusSchema = z.enum(['general', 'stress', 'security', 'performance', 'reliability'])
export const finishEngineSchema = z.enum(['auto', 'opencode-local', 'chatgpt-local', 'critique-cloud'])
export const finishBillingSchema = z.enum(['auto', 'managed', 'byok', 'chatgpt_subscription', 'customer_runtime'])
/**
 * `auto` uses OpenCode locally. `chatgpt-local` is available only through an
 * explicit CLI request after the official Codex CLI confirms ChatGPT auth.
 * Source is uploaded only when the caller explicitly selects Critique Cloud.
 */
export const finishModelSchema = z.string().trim().regex(/^[A-Za-z0-9._:/-]+$/, 'Invalid model identifier.').max(120).default('auto')
export const evidenceLevelSchema = z.enum([
  'counterfactual',
  'executable_reproduction',
  'invariant',
  'validation',
  'inspection_only',
])

export const finishSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('working_tree'),
    repository_root: z.string().min(1).optional(),
    base_ref: boundedText(512).default('HEAD'),
    change_ref: z.literal('working-tree').default('working-tree'),
  }),
  z.object({
    kind: z.literal('commit_range'),
    repository_root: z.string().min(1).optional(),
    base_ref: boundedText(512),
    change_ref: boundedText(512),
  }),
  z.object({
    kind: z.literal('pull_request'),
    repository_root: z.string().min(1).optional(),
    repository: boundedText(300),
    pull_request: z.number().int().positive(),
    base_ref: boundedText(512).optional(),
    change_ref: boundedText(512).optional(),
  }),
])

export const finishCommandSchema = z.object({
  schema_version: z.literal(FINISH_COMMAND_SCHEMA_VERSION).default(FINISH_COMMAND_SCHEMA_VERSION),
  intent: boundedText(8_000),
  acceptance_criteria: z.array(boundedText(1_000)).max(20).default([]),
  constraints: z.array(boundedText(1_000)).max(20).default([]),
  source: finishSourceSchema.default({
    kind: 'working_tree',
    base_ref: 'HEAD',
    change_ref: 'working-tree',
  }),
  repair: repairModeSchema.default('none'),
  review_focus: z.array(reviewFocusSchema).min(1).max(5).default(['general']),
  engine: finishEngineSchema.default('auto'),
  /** Provider billing is independent from the execution engine. Omitted keeps the finish.v1 behavior. */
  billing: finishBillingSchema.optional(),
  model: finishModelSchema,
  max_seconds: z.number().int().min(30).max(3_600).default(480),
  max_cost_cents: z.number().int().min(0).max(100_000).default(500),
  /** Named, encrypted test environment explicitly selected for a cloud sandbox run. */
  cloud_environment_profile: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,47}$/).optional(),
  idempotency_key: z.string().trim().min(8).max(200).optional(),
  resume_token: z.string().trim().min(24).max(4_096).optional(),
})

export const finishIssueSchema = z.object({
  id: z.string().min(1),
  title: boundedText(300),
  impact: boundedText(1_000),
  violated_criterion: boundedText(1_000),
  evidence_level: evidenceLevelSchema,
  confidence: z.number().min(0).max(1),
  evidence_artifact: artifactIdSchema.optional(),
  repair_state: z.enum(['not_requested', 'package_ready', 'applied', 'unresolved']),
})

export const finishUsageSchema = z.object({
  seconds: z.number().int().nonnegative(),
  /** Exact model identifier reported by the executing runtime when known. */
  model_id: boundedText(255).optional(),
  /** Model-provider cost when the executing runtime can report it. */
  cost_cents: z.number().int().nonnegative(),
  /** Exact provider-reported model cost in USD when sub-cent precision is available. */
  model_cost_usd: z.number().finite().nonnegative().optional(),
  /** Critique execution stages charged at the published per-check rate. */
  critique_checks: z.number().int().nonnegative().default(0),
  critique_check_cost_cents: z.number().int().nonnegative().default(0),
  /** The model charge is deliberately separate from the Critique check fee. */
  model_billing: z.enum(['customer_runtime', 'critique_cloud', 'critique_managed', 'unknown']).default('unknown'),
  model_input_tokens: z.number().int().nonnegative().optional(),
  model_output_tokens: z.number().int().nonnegative().optional(),
})

export const finishLimitationSchema = z.object({
  code: z.enum([
    'dependency_unavailable',
    'validation_unavailable',
    'budget_exhausted',
    'insufficient_evidence',
    'product_decision',
    'scope_expansion',
    'infrastructure_failure',
  ]),
  message: boundedText(1_000),
})

export const finishResultSchema = z
  .object({
    schema_version: z.literal(FINISH_RESULT_SCHEMA_VERSION),
    run_id: z.string().regex(/^fin_[A-Za-z0-9_-]+$/),
    state: finishStateSchema,
    outcome: finishOutcomeSchema.nullable(),
    summary: z.string().trim().max(2_000),
    issues: z.array(finishIssueSchema).max(10).default([]),
    patch_artifact: artifactIdSchema.nullable().default(null),
    proof_artifact: artifactIdSchema.nullable().default(null),
    repair_package_artifact: artifactIdSchema.nullable().default(null),
    changed_paths: z.array(z.string().min(1)).max(1_000).default([]),
    applied: z.boolean().default(false),
    resume_token: z.string().min(24).nullable().default(null),
    limitations: z.array(finishLimitationSchema).max(20).default([]),
    usage: finishUsageSchema,
  })
  .superRefine((value, context) => {
    const terminal = ['succeeded', 'needs_input', 'failed', 'cancelled'].includes(value.state)
    if (terminal && !value.outcome) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['outcome'],
        message: 'Terminal finish results require an outcome.',
      })
    }
    if (!terminal && value.outcome) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['outcome'],
        message: 'Non-terminal finish results cannot declare an outcome.',
      })
    }
    if (value.outcome === 'repair_ready' && !value.resume_token) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['resume_token'],
        message: 'repair_ready requires a resume token.',
      })
    }
    if ((value.outcome === 'repaired_verified' || value.outcome === 'partially_repaired') && !value.patch_artifact) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['patch_artifact'],
        message: `${value.outcome} requires a patch artifact.`,
      })
    }
    if (value.applied && value.outcome !== 'repaired_verified' && value.outcome !== 'partially_repaired') {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['applied'],
        message: 'Only a repaired_verified or partially_repaired result may report applied changes.',
      })
    }
  })

export const commandEvidenceSchema = z.object({
  command: boundedText(2_000),
  exit_code: z.number().int(),
  duration_ms: z.number().int().nonnegative(),
  output_digest: digestSchema,
  output_summary: z.string().trim().max(4_000),
})

export const finishProofSchema = z.object({
  schema_version: z.literal(FINISH_PROOF_SCHEMA_VERSION),
  run_id: z.string().regex(/^fin_[A-Za-z0-9_-]+$/),
  outcome: finishOutcomeSchema,
  input_digest: digestSchema,
  base_digest: digestSchema,
  candidate_digest: digestSchema,
  patch_digest: digestSchema.nullable(),
  completion_contract: z.object({
    intent: boundedText(8_000),
    acceptance_criteria: z.array(boundedText(1_000)).max(20),
    preservation_constraints: z.array(boundedText(1_000)).max(40),
    validation_commands: z.array(boundedText(2_000)).max(30),
  }),
  hypotheses_tested: z.array(
    z.object({
      hypothesis: boundedText(1_000),
      evidence_level: evidenceLevelSchema,
      conclusion: boundedText(2_000),
    }),
  ).max(8),
  command_evidence: z.array(commandEvidenceSchema).max(50),
  allowed_paths: z.array(z.string().min(1)).max(1_000),
  actual_changed_paths: z.array(z.string().min(1)).max(1_000),
  limitations: z.array(finishLimitationSchema).max(20),
  environment: z.record(z.string().max(500)),
  redaction_count: z.number().int().nonnegative(),
  created_at: z.string().datetime(),
  proof_digest: digestSchema,
})

export const repairPackageSchema = z.object({
  schema_version: z.literal(REPAIR_PACKAGE_SCHEMA_VERSION),
  run_id: z.string().regex(/^fin_[A-Za-z0-9_-]+$/),
  violated_criterion: boundedText(1_000),
  reproduction: boundedText(8_000),
  root_cause: boundedText(4_000),
  allowed_paths: z.array(z.string().min(1)).min(1).max(100),
  preservation_constraints: z.array(boundedText(1_000)).max(40),
  repair_approach: boundedText(4_000),
  validation_commands: z.array(boundedText(2_000)).min(1).max(30),
  stopping_conditions: z.array(boundedText(1_000)).min(1).max(20),
  resume_token: z.string().min(24),
})

export const artifactKindSchema = z.enum([
  'change_capsule',
  'reproduction',
  'repair_package',
  'patch',
  'proof',
  'completion',
  'log',
])

export const finishArtifactEnvelopeSchema = z.object({
  schema_version: z.literal('finish.artifact.v1'),
  artifact_id: artifactIdSchema,
  run_id: z.string().regex(/^fin_[A-Za-z0-9_-]+$/),
  kind: artifactKindSchema,
  media_type: boundedText(200),
  byte_size: z.number().int().nonnegative(),
  digest: digestSchema,
  download_url: z.string().url().optional(),
  inline: z.unknown().optional(),
})

export type FinishCommand = z.infer<typeof finishCommandSchema>
export type FinishResult = z.infer<typeof finishResultSchema>
export type FinishOutcome = z.infer<typeof finishOutcomeSchema>
export type FinishState = z.infer<typeof finishStateSchema>
export type RepairMode = z.infer<typeof repairModeSchema>
export type ReviewFocus = z.infer<typeof reviewFocusSchema>
export type FinishEngine = z.infer<typeof finishEngineSchema>
export type FinishModel = z.infer<typeof finishModelSchema>
export type FinishIssue = z.infer<typeof finishIssueSchema>
export type FinishProof = z.infer<typeof finishProofSchema>
export type RepairPackage = z.infer<typeof repairPackageSchema>
export type FinishArtifactEnvelope = z.infer<typeof finishArtifactEnvelopeSchema>
