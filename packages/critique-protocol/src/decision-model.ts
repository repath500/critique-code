import { z } from 'zod'

import { critiqueDigestSchema, critiqueRunIdSchema } from './agent-protocol.js'

export const DECISION_EVENT_SCHEMA_VERSION = 'critique.decision-event.v1' as const
export const DECISION_OUTCOME_SCHEMA_VERSION = 'critique.decision-outcome.v1' as const

const boundedText = (max: number) => z.string().trim().min(1).max(max)

/**
 * Identifier-shaped keys only. Question ids, option keys and candidate ids are
 * used as record keys in aggregate events, so free text (source, prompts) can
 * never ride along inside a key.
 */
export const decisionKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/)
export const decisionIdSchema = z.string().regex(/^dec_[A-Za-z0-9_-]{1,120}$/)

export const decisionProviderSchema = z.enum([
  'deterministic_baseline',
  'feature_ranker',
  'gemini_decision_2',
  'd3_ultra',
])

export const decisionStageSchema = z.enum([
  'author_localization',
  'review_investigation',
  'recovery',
  'additional_review_pass',
  'duplicate_triage',
  'repair_ranking',
])

export const decisionModeSchema = z.enum(['disabled', 'shadow', 'active_optional'])

export const decisionFallbackReasonSchema = z.enum([
  'timeout',
  'run_timeout_cap',
  'malformed_output',
  'stale_tree_digest',
  'provider_error',
  'data_boundary',
  'unknown_revision',
  'overlength',
])

export const decisionQuestionKindSchema = z.enum(['noul', 'choice', 'score'])

const questionBase = {
  question_id: decisionKeySchema,
  prompt: boundedText(4_000),
}

export const decisionNoulQuestionSchema = z.object({
  ...questionBase,
  kind: z.literal('noul'),
}).strict()

export const decisionChoiceQuestionSchema = z.object({
  ...questionBase,
  kind: z.literal('choice'),
  /** Option key -> description. Keys are canonical; adapters may present permuted keys. */
  options: z.record(decisionKeySchema, boundedText(1_000)),
  /** Explicit "unknown / insufficient information" option. Must be one of `options`. */
  unknown_key: decisionKeySchema.optional(),
}).strict().superRefine((value, context) => {
  const keys = Object.keys(value.options)
  if (keys.length < 2 || keys.length > 64) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Choice questions need 2..64 options.' })
  }
  if (value.unknown_key !== undefined && !keys.includes(value.unknown_key)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['unknown_key'], message: 'The unknown option must be one of the listed options.' })
  }
})

/** Linear rubric: integer ratings min..max, each with an optional anchor description. */
export const decisionScoreQuestionSchema = z.object({
  ...questionBase,
  kind: z.literal('score'),
  min: z.number().int().min(0).max(100),
  max: z.number().int().min(1).max(100),
  anchors: z.record(z.string().regex(/^\d{1,3}$/), boundedText(500)).optional(),
}).strict().superRefine((value, context) => {
  if (value.max <= value.min) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['max'], message: 'Score rubric max must exceed min.' })
  }
  if (value.max - value.min > 20) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['max'], message: 'Score rubrics span at most 21 ratings.' })
  }
  for (const key of Object.keys(value.anchors ?? {})) {
    const rating = Number(key)
    if (rating < value.min || rating > value.max) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['anchors', key], message: 'Score anchor outside the rubric range.' })
    }
  }
})

export const decisionQuestionSchema = z.union([
  decisionNoulQuestionSchema,
  decisionChoiceQuestionSchema,
  decisionScoreQuestionSchema,
])

const PROBABILITY_SUM_TOLERANCE = 1e-3

export const decisionDistributionSchema = z.record(decisionKeySchema, z.number().finite().min(0).max(1))
  .superRefine((value, context) => {
    const values = Object.values(value)
    if (values.length === 0 || values.length > 64) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'A distribution needs 1..64 outcomes.' })
      return
    }
    const total = values.reduce((sum, item) => sum + item, 0)
    if (Math.abs(total - 1) > PROBABILITY_SUM_TOLERANCE) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: `Distribution must sum to 1 (got ${total}).` })
    }
  })

/**
 * Provider-specific confidence. The numbers are NOT interchangeable:
 *   normalized_entropy  = 1 - H(p)/log(K)            (D3-Ultra, choice/score)
 *   winning_probability = max(p)                     (Gemini Decision 2, choice)
 *   larger_probability  = max(p, 1 - p)              (Gemini Decision 2, yes/no)
 *   dispersion          = score-dispersion derived   (Gemini Decision 2, score)
 * For (0.8, 0.2) the first is 0.2781 and the second is 0.8. Never apply one
 * global threshold across semantics.
 */
export const decisionConfidenceSemanticsSchema = z.enum([
  'normalized_entropy',
  'winning_probability',
  'larger_probability',
  'dispersion',
])

export const decisionConfidenceSchema = z.object({
  value: z.number().finite().min(0).max(1),
  semantics: decisionConfidenceSemanticsSchema,
}).strict()

export const decisionAnswerSchema = z.object({
  question_id: decisionKeySchema,
  kind: decisionQuestionKindSchema,
  provider: decisionProviderSchema,
  /** Full distribution over canonical outcomes: yes/no, option keys, or integer ratings. */
  raw_probabilities: decisionDistributionSchema,
  raw_confidence: decisionConfidenceSchema.optional(),
  calibrated_estimates: decisionDistributionSchema.optional(),
  abstention_reason: boundedText(500).optional(),
}).strict().superRefine((value, context) => {
  const keys = Object.keys(value.raw_probabilities).sort()
  if (value.kind === 'noul' && (keys.length !== 2 || keys[0] !== 'no' || keys[1] !== 'yes')) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['raw_probabilities'], message: 'Yes/no answers carry exactly {yes, no}.' })
  }
  if (value.kind === 'score' && !keys.every((key) => /^\d{1,3}$/.test(key))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['raw_probabilities'], message: 'Score answers are keyed by integer rating.' })
  }
  if (value.calibrated_estimates) {
    const calibrated = Object.keys(value.calibrated_estimates).sort()
    if (calibrated.length !== keys.length || calibrated.some((key, index) => key !== keys[index])) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['calibrated_estimates'], message: 'Calibrated estimates must cover the same outcomes as the raw distribution.' })
    }
  }
  const confidence = value.raw_confidence
  if (!confidence) return
  const semanticsAllowed = value.provider === 'd3_ultra'
    ? confidence.semantics === 'normalized_entropy'
    : value.provider === 'gemini_decision_2'
      ? (value.kind === 'choice' && confidence.semantics === 'winning_probability')
        || (value.kind === 'noul' && confidence.semantics === 'larger_probability')
        || (value.kind === 'score' && confidence.semantics === 'dispersion')
      : false
  if (!semanticsAllowed) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['raw_confidence', 'semantics'],
      message: `Confidence semantics ${confidence.semantics} do not belong to provider ${value.provider} on a ${value.kind} question.`,
    })
  }
})

const perQuestion = <T extends z.ZodTypeAny>(schema: T) => z.record(decisionKeySchema, schema)
  .refine((value) => Object.keys(value).length <= 1_000, 'At most 1,000 questions per decision.')

export const decisionParentRunIdSchema = z.union([
  critiqueRunIdSchema,
  z.string().regex(/^review_[A-Za-z0-9_-]{1,120}$/),
])

export const decisionEventSchema = z.object({
  schema_version: z.literal(DECISION_EVENT_SCHEMA_VERSION),
  decision_id: decisionIdSchema,
  parent_run_id: decisionParentRunIdSchema,
  step_id: decisionKeySchema,
  stage: decisionStageSchema,
  task_revision: boundedText(200),
  tree_digest: critiqueDigestSchema,
  candidate_set_digest: critiqueDigestSchema,
  eligible_ids: z.array(decisionKeySchema).max(1_000),
  required_ids: z.array(decisionKeySchema).max(1_000),
  packet_digest: critiqueDigestSchema,
  policy_version: boundedText(200),
  provider: decisionProviderSchema,
  model_revision: boundedText(200),
  question_version: boundedText(200),
  /** question_id -> presented option key -> canonical option key. */
  option_mapping: perQuestion(z.record(decisionKeySchema, decisionKeySchema)),
  calibration_version: boundedText(200),
  /** question_id -> full raw distribution. Empty on a pre-call fallback. */
  raw_probabilities: perQuestion(decisionDistributionSchema),
  raw_confidence: perQuestion(decisionConfidenceSchema).optional(),
  calibrated_estimates: perQuestion(decisionDistributionSchema).optional(),
  abstention_reason: boundedText(500).optional(),
  baseline_order: z.array(decisionKeySchema).max(1_000),
  proposed_order: z.array(decisionKeySchema).max(1_000),
  /** The optional action actually dispatched first, under the logged policy. */
  actual_action_id: decisionKeySchema,
  /** Probability of the logged action under the randomizing policy. Absent when nothing was randomized. */
  selection_probability: z.number().finite().gt(0).max(1).optional(),
  duration_ms: z.number().finite().nonnegative().max(3_600_000),
  input_tokens: z.number().int().nonnegative().optional(),
  cost_usd: z.number().finite().nonnegative().optional(),
  fallback_reason: decisionFallbackReasonSchema.optional(),
  observation_ids: z.array(decisionKeySchema).max(1_000),
}).strict().superRefine((value, context) => {
  const unique = (items: string[]) => new Set(items).size === items.length
  const sameSet = (left: string[], right: string[]) => left.length === right.length && left.every((item) => right.includes(item))
  if (!unique(value.eligible_ids)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['eligible_ids'], message: 'Eligible ids must be unique.' })
  }
  if (!unique(value.required_ids) || !value.required_ids.every((item) => value.eligible_ids.includes(item))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['required_ids'], message: 'Required ids must be unique members of the eligible set.' })
  }
  for (const key of ['baseline_order', 'proposed_order'] as const) {
    if (!unique(value[key]) || !sameSet(value[key], value.eligible_ids)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Orders must be permutations of the eligible set; nothing may be dropped or added.' })
    }
  }
  if (!value.eligible_ids.includes(value.actual_action_id)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['actual_action_id'], message: 'The actual action must be an eligible id.' })
  }
})

export const decisionOutcomeSchema = z.object({
  schema_version: z.literal(DECISION_OUTCOME_SCHEMA_VERSION),
  decision_id: decisionIdSchema,
  settled_claim: z.boolean(),
  changed_outcome: z.boolean(),
  distinguished_twin: z.boolean().optional(),
  actual_cost_usd: z.number().finite().nonnegative().optional(),
  actual_duration_ms: z.number().finite().nonnegative(),
  observation_ids: z.array(decisionKeySchema).max(1_000),
  recorded_at: z.string().datetime(),
}).strict()

export const decisionPolicyConfigSchema = z.object({
  mode: decisionModeSchema.default('disabled'),
  boundary_timeout_ms: z.number().int().min(1).max(60_000).default(750),
  run_timeout_cap_ms: z.number().int().min(1).max(600_000).default(2_000),
  max_input_tokens: z.number().int().min(1).max(1_000_000).default(8_000),
  max_questions: z.number().int().min(1).max(1_000).default(24),
  allow_private_code_egress: z.boolean().default(false),
  near_tie_epsilon: z.number().min(0).max(1).default(0.03),
  near_tie_explore_prob: z.number().min(0).max(1).default(0.1),
}).strict()

export type DecisionProvider = z.infer<typeof decisionProviderSchema>
export type DecisionStage = z.infer<typeof decisionStageSchema>
export type DecisionMode = z.infer<typeof decisionModeSchema>
export type DecisionFallbackReason = z.infer<typeof decisionFallbackReasonSchema>
export type DecisionQuestionKind = z.infer<typeof decisionQuestionKindSchema>
export type DecisionQuestion = z.infer<typeof decisionQuestionSchema>
export type DecisionConfidenceSemantics = z.infer<typeof decisionConfidenceSemanticsSchema>
export type DecisionConfidence = z.infer<typeof decisionConfidenceSchema>
export type DecisionDistribution = z.infer<typeof decisionDistributionSchema>
export type DecisionAnswer = z.infer<typeof decisionAnswerSchema>
export type DecisionEvent = z.infer<typeof decisionEventSchema>
export type DecisionOutcome = z.infer<typeof decisionOutcomeSchema>
export type DecisionPolicyConfig = z.infer<typeof decisionPolicyConfigSchema>
