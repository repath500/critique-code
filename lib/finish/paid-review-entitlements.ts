/**
 * Paid-review entitlements: which quality features a run may use.
 *
 * Owner rule: the paid quality features (decision triage, toolcall routing,
 * SCIP context, semantic retrieval, dynamic proof, CodeQL) are included in
 * every cloud or paid review — `critique_cloud` / `critique_managed` billing
 * or a paid plan. They are off for free local runs unless the user supplies
 * their own OpenRouter key AND an explicit opt-in. Cost for entitled runs is
 * metered through the existing usage/credits path (the caller charges the
 * recorded model cost like any other model call), never as a surprise extra.
 *
 * Depth matters: `quick` never gets paid features (it is capsule-only and
 * latency-bounded); `standard`/`deep`/`paranoid` get everything entitled.
 * Every feature also has an env kill switch `CRITIQUE_DISABLE_<FEATURE>=1`,
 * and `CRITIQUE_DISABLE_PAID_REVIEW=1` disables all of them.
 *
 * This module only computes booleans + reasons. SCIP, semantic retrieval,
 * dynamic proof and CodeQL are wired by their own owners afterwards.
 */

export const PAID_REVIEW_FEATURES = [
  'decisionTriage',
  'toolcallRouting',
  'scipContext',
  'semanticRetrieval',
  'dynamicProof',
  'codeql',
] as const

export type PaidReviewFeature = (typeof PAID_REVIEW_FEATURES)[number]

export type PaidReviewFeatureMap = Record<PaidReviewFeature, boolean>
export type PaidReviewFeatureReasons = Record<PaidReviewFeature, string>

export const PAID_REVIEW_KILL_SWITCH_ENV: Record<PaidReviewFeature, string> = {
  decisionTriage: 'CRITIQUE_DISABLE_DECISION_TRIAGE',
  toolcallRouting: 'CRITIQUE_DISABLE_TOOLCALL_ROUTING',
  scipContext: 'CRITIQUE_DISABLE_SCIP_CONTEXT',
  semanticRetrieval: 'CRITIQUE_DISABLE_SEMANTIC_RETRIEVAL',
  dynamicProof: 'CRITIQUE_DISABLE_DYNAMIC_PROOF',
  codeql: 'CRITIQUE_DISABLE_CODEQL',
}

export type PaidReviewBillingMode =
  | 'customer_runtime'
  | 'critique_cloud'
  | 'critique_managed'
  | 'unknown'
  | 'unknown_subscription'

export type PaidReviewEntitlementInput = {
  /** Protocol billing mode (`customer_runtime` | `critique_cloud` | `critique_managed` | `unknown` | `unknown_subscription`). */
  billingMode?: PaidReviewBillingMode | string | null
  /** Plan identifier or tier name when the codebase models one (e.g. `pro`, `team`, `free`). */
  plan?: string | boolean | null
  /** Convenience boolean: the account is on a paid plan. */
  isPaidPlan?: boolean
  /** Review depth/profile: `quick` | `standard` | `deep` | `paranoid`. Defaults to `standard`. */
  depth?: string | null
  /** Alias for `depth` (CLI `--profile` values). */
  profile?: string | null
  /** The user supplied their own OpenRouter key (BYOK). */
  hasUserOpenRouterKey?: boolean
  /** Caller-level explicit opt-in (e.g. a CLI flag). Env `CRITIQUE_PAID_REVIEW_OPT_IN=1` also counts. */
  explicitOptIn?: boolean
  environment?: Record<string, string | undefined>
}

export type PaidReviewEntitlementDecision = PaidReviewFeatureMap & {
  features: PaidReviewFeatureMap
  reasons: PaidReviewFeatureReasons
  /** True when the run is entitled before per-feature kill switches/depth. */
  entitled: boolean
  entitlement_basis: string
  billing_mode: string
  depth: string
}

const FREE_PLANS = new Set(['', 'free', 'none', 'hobby', 'starter', 'anonymous', 'unknown'])
const PAID_PLAN_HINTS = [
  'pro', 'premium', 'paid', 'team', 'business', 'enterprise', 'scale',
  'growth', 'ultimate', 'all-in', 'all_in', 'allin',
]

export function isPaidPlanValue(plan: string | boolean | null | undefined): boolean {
  if (typeof plan === 'boolean') return plan
  if (plan === null || plan === undefined) return false
  const normalized = plan.trim().toLowerCase()
  if (FREE_PLANS.has(normalized)) return false
  return PAID_PLAN_HINTS.some((hint) => normalized.includes(hint))
}

function envEnabled(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

function normalizeDepth(input: PaidReviewEntitlementInput): string {
  const raw = (input.profile ?? input.depth ?? 'standard').toString().trim().toLowerCase()
  if (raw === 'quick' || raw === 'check') return 'quick'
  if (raw === 'deep' || raw === 'paranoid') return 'deep'
  return 'standard'
}

/**
 * Resolve paid-review feature entitlements for one run.
 *
 * Precedence per feature: global/per-feature kill switch > quick depth >
 * entitlement (cloud billing, managed billing, paid plan, or BYOK + opt-in).
 */
export function resolvePaidReviewFeatures(
  input: PaidReviewEntitlementInput = {},
): PaidReviewEntitlementDecision {
  const env = input.environment ?? process.env
  const depth = normalizeDepth(input)
  const billingMode = (input.billingMode ?? 'unknown').toString()
  const cloudBilling = billingMode === 'critique_cloud' || billingMode === 'critique_managed'
  const paidPlan = input.isPaidPlan === true || isPaidPlanValue(input.plan ?? null)
  const byokOptIn = input.hasUserOpenRouterKey === true
    && (input.explicitOptIn === true || envEnabled(env.CRITIQUE_PAID_REVIEW_OPT_IN))
  const entitled = cloudBilling || paidPlan || byokOptIn
  const entitlementBasis = cloudBilling
    ? `included_cloud_billing:${billingMode}`
    : paidPlan
      ? 'included_paid_plan'
      : byokOptIn
        ? 'included_byok_openrouter_opt_in'
        : 'not_entitled_free_local'

  const globalKill = envEnabled(env.CRITIQUE_DISABLE_PAID_REVIEW)
  const features = {} as PaidReviewFeatureMap
  const reasons = {} as PaidReviewFeatureReasons
  for (const feature of PAID_REVIEW_FEATURES) {
    const killEnv = PAID_REVIEW_KILL_SWITCH_ENV[feature]
    if (globalKill || envEnabled(env[killEnv])) {
      features[feature] = false
      reasons[feature] = globalKill ? 'disabled_global_kill_switch' : `disabled_kill_switch:${killEnv}`
    } else if (depth === 'quick') {
      features[feature] = false
      reasons[feature] = 'excluded_quick_depth'
    } else if (!entitled) {
      features[feature] = false
      reasons[feature] = 'not_entitled_free_local'
    } else {
      features[feature] = true
      reasons[feature] = entitlementBasis
    }
  }
  return {
    ...features,
    features,
    reasons,
    entitled,
    entitlement_basis: entitlementBasis,
    billing_mode: billingMode,
    depth,
  }
}

/**
 * JSON-serializable run-metadata record of an entitlement decision, for
 * `sourceMetadata`, proof environment, or telemetry. Contains no secrets —
 * only the basis, depth, per-feature booleans and reason codes.
 */
export function paidReviewMetadataRecord(
  decision: PaidReviewEntitlementDecision,
): Record<string, unknown> {
  return {
    schema_version: 'critique.paid-review-entitlements.v1',
    entitled: decision.entitled,
    entitlement_basis: decision.entitlement_basis,
    billing_mode: decision.billing_mode,
    depth: decision.depth,
    features: { ...decision.features },
    reasons: { ...decision.reasons },
  }
}
