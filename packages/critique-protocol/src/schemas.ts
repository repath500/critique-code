import { z } from 'zod'

import {
  FINISH_COMMAND_SCHEMA_VERSION,
  FINISH_MAX_INLINE_PATCH_CHARS,
  FINISH_MAX_ISSUES,
  FINISH_MAX_SUSPECTED_ISSUES,
  FINISH_PROOF_SCHEMA_VERSION,
  FINISH_RESULT_SCHEMA_VERSION,
  FINISH_RESULT_V2_SCHEMA_VERSION,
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

/** One severity vocabulary shared by text, markdown, SARIF and JSON output. */
export const finishSeveritySchema = z.enum(['critical', 'high', 'medium', 'low'])
export type FinishSeverity = z.infer<typeof finishSeveritySchema>

export const issueLocationSchema = z.object({
  file: z.string().trim().min(1).max(1_000),
  start_line: z.number().int().positive().optional(),
  end_line: z.number().int().positive().optional(),
  symbol: z.string().trim().min(1).max(500).optional(),
})

export const verificationStatusSchema = z.enum(['proven', 'corroborated', 'suspected', 'refuted'])
export type VerificationStatus = z.infer<typeof verificationStatusSchema>

const verificationCommandSchema = z.object({
  command: boundedText(2_000),
  exit_code: z.number().int(),
  duration_ms: z.number().int().nonnegative(),
  output_digest: digestSchema,
})

export const issueVerificationSchema = z.object({
  status: verificationStatusSchema,
  method: boundedText(1_000),
  commands: z.array(verificationCommandSchema).max(50).default([]),
  summary: z.string().trim().max(2_000),
})

export const suggestedPatchSchema = z.object({
  unified_diff: z.string().trim().min(1).max(FINISH_MAX_INLINE_PATCH_CHARS),
  artifact_id: artifactIdSchema.optional(),
})

/**
 * finish.v2 issue: v1 fields plus severity (computed once in the
 * orchestrator), inline locations, verification outcome, a bounded inline
 * patch, a rewording-stable fingerprint, and the recommended next action.
 * `confidence` stays model-reported and uncalibrated; consumers must say so.
 */
export const finishIssueV2Schema = finishIssueSchema.extend({
  severity: finishSeveritySchema,
  locations: z.array(issueLocationSchema).max(20).default([]),
  verification: issueVerificationSchema,
  suggested_patch: suggestedPatchSchema.optional(),
  fingerprint: z.string().regex(/^fp_[a-f0-9]{24}$/),
  next_action: boundedText(1_000),
  confidence_basis: z.literal('model_reported_uncalibrated'),
})

export type IssueLocation = z.infer<typeof issueLocationSchema>
export type IssueVerification = z.infer<typeof issueVerificationSchema>
export type SuggestedPatch = z.infer<typeof suggestedPatchSchema>
export type FinishIssueV2 = z.infer<typeof finishIssueV2Schema>

/**
 * The single severity derivation for every renderer. A severity already
 * computed by the orchestrator (v2) always wins; v1 issues derive from
 * evidence level + confidence.
 */
export function severityFor(issue: {
  evidence_level: z.infer<typeof evidenceLevelSchema>
  confidence: number
  severity?: FinishSeverity
}): FinishSeverity {
  if (issue.severity) return issue.severity
  const strong = issue.evidence_level === 'counterfactual' || issue.evidence_level === 'executable_reproduction'
  if (strong && issue.confidence >= 0.9) return 'critical'
  if (issue.evidence_level === 'inspection_only') return issue.confidence >= 0.8 ? 'medium' : 'low'
  return issue.confidence >= 0.7 ? 'high' : 'medium'
}

export function normalizeCriterion(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 240)
}

// Three seeded FNV-1a rounds rendered as 24 hex chars; deterministic across
// runtimes (no Node crypto dependency in the protocol package).
function fingerprintDigest(input: string): string {
  let out = ''
  for (const seed of [0x811c9dc5, 0x01000193, 0x9e3779b1]) {
    let hash = seed >>> 0
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    out += hash.toString(16).padStart(8, '0')
  }
  return out
}

/**
 * Stable finding identity: normalised violated criterion + primary location
 * (file, start line) + symbol. Unlike `id`, it survives reworded titles, so
 * dismissals keyed by fingerprint do not resurrect after a rewording.
 */
export function fingerprintFor(input: {
  violated_criterion: string
  locations?: readonly IssueLocation[]
  allowed_paths?: readonly string[]
}): string {
  const primary = input.locations?.[0]
  const identity = JSON.stringify({
    criterion: normalizeCriterion(input.violated_criterion),
    file: primary?.file ?? [...(input.allowed_paths ?? [])].sort()[0] ?? '',
    line: primary?.start_line ?? null,
    symbol: primary?.symbol?.trim().toLowerCase() ?? '',
  })
  return `fp_${fingerprintDigest(identity)}`
}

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
  model_billing: z.enum(['customer_runtime', 'critique_cloud', 'critique_managed', 'unknown', 'unknown_subscription']).default('unknown'),
  /** How cost_cents should be read; subscription-backed runs report unknown cost, never a fake 0. */
  cost_basis: z.enum(['reported', 'unknown_subscription']).optional(),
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
    issues: z.array(finishIssueSchema).max(FINISH_MAX_ISSUES).default([]),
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

/**
 * finish.v2 result. Same terminal-state invariants as v1 (enforced by
 * parse-time reuse of the v1 shape through `finishResultSchema` checks in
 * producers), plus v2 issues and a separately capped suspected list:
 * findings the reviewer reported but Critique could not corroborate.
 * Those were silently dropped under v1; v2 keeps them visible.
 */
export const finishResultV2Schema = z.object({
  schema_version: z.literal(FINISH_RESULT_V2_SCHEMA_VERSION),
  run_id: z.string().regex(/^fin_[A-Za-z0-9_-]+$/),
  state: finishStateSchema,
  outcome: finishOutcomeSchema.nullable(),
  summary: z.string().trim().max(2_000),
  issues: z.array(finishIssueV2Schema).max(FINISH_MAX_ISSUES).default([]),
  suspected_issues: z.array(finishIssueV2Schema).max(FINISH_MAX_SUSPECTED_ISSUES).default([]),
  patch_artifact: artifactIdSchema.nullable().default(null),
  proof_artifact: artifactIdSchema.nullable().default(null),
  repair_package_artifact: artifactIdSchema.nullable().default(null),
  changed_paths: z.array(z.string().min(1)).max(1_000).default([]),
  applied: z.boolean().default(false),
  resume_token: z.string().min(24).nullable().default(null),
  limitations: z.array(finishLimitationSchema).max(20).default([]),
  usage: finishUsageSchema,
})

export type FinishResultV2 = z.infer<typeof finishResultV2Schema>

/**
 * Best-effort v1 → v2 issue conversion for paths that only have a v1 issue
 * (failure results, deterministic recheck of stored runs). Verification
 * defaults to `suspected` because no fresh corroboration happened here.
 */
export function toFinishIssueV2(
  issue: FinishIssue,
  extra?: {
    locations?: IssueLocation[]
    verification?: IssueVerification
    suggested_patch?: SuggestedPatch
    next_action?: string
    allowed_paths?: string[]
  },
): FinishIssueV2 {
  const locations = extra?.locations ?? []
  return {
    ...issue,
    severity: severityFor(issue),
    locations,
    verification: extra?.verification ?? {
      status: 'suspected',
      method: 'converted_from_finish_v1',
      commands: [],
      summary: issue.impact,
    },
    ...(extra?.suggested_patch ? { suggested_patch: extra.suggested_patch } : {}),
    fingerprint: fingerprintFor({
      violated_criterion: issue.violated_criterion,
      locations,
      allowed_paths: extra?.allowed_paths,
    }),
    next_action: extra?.next_action ?? 'Review this finding against the current tree.',
    confidence_basis: 'model_reported_uncalibrated',
  }
}

export function toFinishResultV2(
  result: FinishResult,
  issues: FinishIssueV2[],
  suspectedIssues: FinishIssueV2[] = [],
): FinishResultV2 {
  return finishResultV2Schema.parse({
    ...result,
    schema_version: FINISH_RESULT_V2_SCHEMA_VERSION,
    issues,
    suspected_issues: suspectedIssues,
  })
}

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
