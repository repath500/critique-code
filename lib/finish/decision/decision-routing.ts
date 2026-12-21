import {
  critiqueCodeReviewRouteSchema,
  type CritiqueCodeReviewRoute,
  type CritiqueDepth,
  type ReviewSpendTier,
} from '@critique/protocol'

import type { DecisionProvider, DecisionQuestionInput, DecisionResult } from './decision-provider.ts'

/**
 * Decision-assisted routing over `critique.review-route.v1`.
 *
 * The deterministic route stays authoritative: blocking prechecks are
 * carried over untouched (secret scanning still blocks model spend), and
 * the decision output may only raise or lower the spend tier within
 * bounds — at most `maxDeltaLevels` depth levels from the deterministic
 * recommendation, never on a no-change route, and never against an
 * explicit requested depth. The route schema derives `spend_tier` from
 * `selected_depth` and `selected_depth` from `requested_depth ??
 * recommended_depth`, so a legitimate adjustment moves the recommended
 * depth (and with it the tier) and revalidates the whole route.
 */
export type DecisionRoutingConfig = {
  /** Max depth levels the decision output may move the recommendation. Default 1. */
  maxDeltaLevels: number
  /** Minimum winner probability for a risk/spend suggestion to apply. Default 0.5. */
  minSuggestionConfidence: number
}

export const DEFAULT_DECISION_ROUTING_CONFIG: DecisionRoutingConfig = {
  maxDeltaLevels: 1,
  minSuggestionConfidence: 0.5,
}

const DEPTHS: CritiqueDepth[] = ['quick', 'standard', 'paranoid']

export function spendTierForDepth(depth: CritiqueDepth): Exclude<ReviewSpendTier, 'deterministic_only'> {
  return depth === 'quick' ? 'single_pass' : depth === 'standard' ? 'specialist_panel' : 'deep_panel'
}

export function depthForSpendTier(tier: ReviewSpendTier): CritiqueDepth | null {
  if (tier === 'single_pass') return 'quick'
  if (tier === 'specialist_panel') return 'standard'
  if (tier === 'deep_panel') return 'paranoid'
  return null
}

export type SpendTierAdjustment = {
  route: CritiqueCodeReviewRoute
  changed: boolean
  reason: string
}

/**
 * Pure bounded adjustment of a deterministic route toward a suggested
 * depth. Returns the original route object untouched (same reference)
 * whenever no adjustment is allowed.
 */
export function adjustRouteSpendTier(
  route: CritiqueCodeReviewRoute,
  suggestedDepth: CritiqueDepth,
  config: Partial<DecisionRoutingConfig> = {},
): SpendTierAdjustment {
  const maxDelta = Math.max(0, Math.trunc(config.maxDeltaLevels ?? DEFAULT_DECISION_ROUTING_CONFIG.maxDeltaLevels))
  if (route.reasons.includes('no_change')) {
    return { route, changed: false, reason: 'no_change_route_decision_not_applied' }
  }
  if (route.requested_depth) {
    return { route, changed: false, reason: 'explicit_requested_depth_decision_not_applied' }
  }
  const recommendedIndex = DEPTHS.indexOf(route.recommended_depth)
  const suggestedIndex = DEPTHS.indexOf(suggestedDepth)
  const clampedIndex = Math.min(
    DEPTHS.length - 1,
    Math.max(0, recommendedIndex + Math.max(-maxDelta, Math.min(maxDelta, suggestedIndex - recommendedIndex))),
  )
  const clamped = DEPTHS[clampedIndex]!
  if (clamped === route.recommended_depth) {
    return { route, changed: false, reason: 'suggestion_within_current_depth' }
  }
  const candidate: CritiqueCodeReviewRoute = {
    ...route,
    recommended_depth: clamped,
    selected_depth: clamped,
    spend_tier: spendTierForDepth(clamped),
    under_provisioned: false,
    limitations: [
      ...route.limitations,
      `Decision-assisted routing moved recommended depth ${route.recommended_depth} -> ${clamped} (spend tier ${route.spend_tier} -> ${spendTierForDepth(clamped)}); deterministic prechecks unchanged.`,
    ].slice(0, 100),
  }
  try {
    return { route: critiqueCodeReviewRouteSchema.parse(candidate), changed: true, reason: 'decision_adjusted_within_bounds' }
  } catch {
    return { route, changed: false, reason: 'adjusted_route_failed_schema_validation' }
  }
}

export function buildRouteDecisionContext(route: CritiqueCodeReviewRoute, extra?: string): string {
  return [
    'Review routing context for a code change.',
    `Deterministic traits: ${route.traits.join(', ') || '(none)'}`,
    `Deterministic risk level: ${route.risk_level}`,
    `Recommended depth: ${route.recommended_depth}; spend tier: ${route.spend_tier}`,
    `Lenses: ${route.lenses.join(', ') || '(none)'}`,
    `Obligations: ${route.obligation_ids.join(', ') || '(none)'}`,
    ...(extra ? ['', extra] : []),
  ].join('\n')
}

export function buildRouteDecisionQuestions(route: CritiqueCodeReviewRoute): DecisionQuestionInput[] {
  const questions: DecisionQuestionInput[] = [
    {
      id: 'risk_level', kind: 'choice',
      prompt: 'What is the overall review risk level of this change?',
      options: {
        none: 'None: no reviewable risk',
        low: 'Low: isolated, well-tested change',
        medium: 'Medium: behavior change with some blast radius',
        high: 'High: contracts, auth, data or concurrency surface',
        critical: 'Critical: security, migration or money movement at risk',
      },
    },
    {
      id: 'spend_suggestion', kind: 'choice',
      prompt: 'What review spend tier does this change warrant?',
      options: {
        single_pass: 'Single quick pass',
        specialist_panel: 'Standard specialist panel',
        deep_panel: 'Deep panel with parallel specialists',
      },
    },
  ]
  for (const trait of route.traits.slice(0, 50)) {
    questions.push({
      id: `trait_${trait}`,
      kind: 'yes_no',
      prompt: `Does this change involve the trait "${trait.replaceAll('_', ' ')}"?`,
    })
  }
  return questions
}

export type DecisionRoutingResult = SpendTierAdjustment & {
  decision?: DecisionResult
  fallbackReason?: string
}

function suggestedDepthFromAnswers(result: DecisionResult): { depth: CritiqueDepth; confidence: number } | null {
  const spend = result.answers.spend_suggestion
  if (spend?.choice) {
    const depth = depthForSpendTier(spend.choice as ReviewSpendTier)
    const confidence = spend.probabilities[spend.choice] ?? spend.confidence ?? 0
    if (depth) return { depth, confidence }
  }
  const risk = result.answers.risk_level
  if (risk?.choice) {
    const confidence = risk.probabilities[risk.choice] ?? risk.confidence ?? 0
    const depth: CritiqueDepth = risk.choice === 'critical' || risk.choice === 'high'
      ? 'paranoid'
      : risk.choice === 'medium'
        ? 'standard'
        : 'quick'
    return { depth, confidence }
  }
  return null
}

/**
 * Score traits/risk with the decision provider and adjust the spend tier
 * within bounds. Any provider failure returns the deterministic route
 * unchanged; prechecks (including blocking secret scans) are never altered.
 */
export async function scoreRouteWithDecisions(input: {
  route: CritiqueCodeReviewRoute
  context?: string
  provider: DecisionProvider | null
  config?: Partial<DecisionRoutingConfig>
}): Promise<DecisionRoutingResult> {
  const { route } = input
  if (!input.provider) {
    return { route, changed: false, reason: 'decision_provider_unavailable', fallbackReason: 'decision_provider_unavailable' }
  }
  const questions = buildRouteDecisionQuestions(route)
  let result: DecisionResult | null
  try {
    result = await input.provider.ask({
      context: buildRouteDecisionContext(route, input.context),
      questions,
    })
  } catch {
    result = null
  }
  if (!result) {
    return { route, changed: false, reason: 'decision_provider_error', fallbackReason: 'decision_provider_error' }
  }
  const suggestion = suggestedDepthFromAnswers(result)
  const minConfidence = input.config?.minSuggestionConfidence ?? DEFAULT_DECISION_ROUTING_CONFIG.minSuggestionConfidence
  if (!suggestion) {
    return { route, changed: false, reason: 'no_usable_decision_suggestion', decision: result }
  }
  if (suggestion.confidence < minConfidence) {
    return { route, changed: false, reason: 'decision_suggestion_below_confidence', decision: result }
  }
  const adjustment = adjustRouteSpendTier(route, suggestion.depth, input.config)
  return { ...adjustment, decision: result }
}
