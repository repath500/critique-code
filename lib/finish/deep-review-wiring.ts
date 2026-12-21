import { createHash } from 'node:crypto'

import type {
  CheckCapabilityId,
  CritiqueCodeReviewRoute,
  DynamicProofRecipe,
  Evidence,
  StateRef,
} from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import {
  resolvePaidReviewFeatures,
  paidReviewMetadataRecord,
  type PaidReviewEntitlementDecision,
} from './paid-review-entitlements.ts'
import {
  readCritiqueFeatureFlagsWithModes,
  shouldRunDeepEvidence,
  type CritiqueFeatureFlagsWithModes,
  type DecisionBackedMode,
} from './feature-flags.ts'
import type { DecisionProvider } from './decision/decision-provider.ts'
import { scoreRouteWithDecisions } from './decision/decision-routing.ts'
import {
  buildDeterministicToolcallPlan,
  createScaleDownToolcallProvider,
  dispatchToolcallRouting,
  type ToolcallDispatchResult,
  type ToolcallProvider,
  type ToolcallToolDef,
} from './decision/toolcall-dispatcher.ts'
import { resignCritiqueCodeReviewRoute, verifyCritiqueCodeReviewRoute } from './review-spend-router.ts'
import {
  checkCodeqlLicence,
  detectCodeqlLanguages,
  runCodeql,
  type CodeqlCommandRunner,
  type CodeqlRunRecord,
} from './codeql/codeql-runner.ts'
import { createDynamicProofRecipe } from './dynamic-proof-capabilities.ts'
import { semanticProviderFromEnv, type SemanticProviders } from './retrieval/providers.ts'

/**
 * One resolution point per run for the paid deep-review stack.
 *
 * Combines the entitlement decision (`resolvePaidReviewFeatures`: cloud /
 * paid plan / BYOK+opt-in, quick excluded, env kill switches) with the
 * opt-in feature flags and their shadow/active modes, and the deep-profile
 * gate for dynamic proof / CodeQL. Every live path (cloud finish route,
 * v1 operations route, local CLI, CritiqueCode kernel) should call
 * `resolveDeepReviewWiring` once and pass the resulting booleans down
 * explicitly; nothing downstream re-reads env flags on its own.
 *
 * Entitlement matrix (with flags on):
 *   free local            -> everything off
 *   BYOK + opt-in local   -> all on (dynamic proof / CodeQL deep only)
 *   cloud quick           -> everything off
 *   cloud standard        -> triage, routing, SCIP, semantic; no dynamic/CodeQL
 *   cloud deep/paranoid   -> everything on (CodeQL also needs the licence gate)
 */

export type DeepReviewWiring = {
  entitlements: PaidReviewEntitlementDecision
  /** Normalized depth: 'quick' | 'standard' | 'deep'. */
  depth: string
  flags: CritiqueFeatureFlagsWithModes
  decisionTriage: boolean
  toolcallRouting: boolean
  scipContext: boolean
  semanticRetrieval: boolean
  dynamicProof: boolean
  codeql: boolean
  decisionTriageMode: DecisionBackedMode
  toolcallRoutingMode: DecisionBackedMode
  isPublicRepo: boolean
  hasDeclaredGhasLicence: boolean
  codeqlLicence: { allowed: boolean; reason: string }
  /** Why CodeQL is off, when it is off; empty when on. */
  codeqlOffReason: string
}

export type DeepReviewWiringInput = {
  billingMode?: string | null
  plan?: string | boolean | null
  isPaidPlan?: boolean
  depth?: string | null
  profile?: string | null
  hasUserOpenRouterKey?: boolean
  explicitOptIn?: boolean
  environment?: Record<string, string | undefined>
  flags?: CritiqueFeatureFlagsWithModes
  /** Repository visibility when the caller knows it; else env CRITIQUE_CODEQL_PUBLIC_REPO, else false. */
  isPublicRepo?: boolean
  /** Declared GHAS/Code Security licence; else env CRITIQUE_GHAS_LICENCE_DECLARED, else false (not licensed). */
  hasDeclaredGhasLicence?: boolean
}

function envFlag(environment: Record<string, string | undefined>, name: string): boolean {
  const value = environment[name]?.trim().toLowerCase()
  return value === '1' || value === 'true'
}

export function resolveDeepReviewWiring(input: DeepReviewWiringInput = {}): DeepReviewWiring {
  const environment = input.environment ?? process.env
  const entitlements = resolvePaidReviewFeatures({
    billingMode: input.billingMode ?? null,
    plan: input.plan ?? null,
    isPaidPlan: input.isPaidPlan,
    depth: input.depth ?? null,
    profile: input.profile ?? null,
    hasUserOpenRouterKey: input.hasUserOpenRouterKey,
    explicitOptIn: input.explicitOptIn,
    environment,
  })
  const flags = input.flags ?? readCritiqueFeatureFlagsWithModes(environment as NodeJS.ProcessEnv)
  const depth = entitlements.depth
  const deep = shouldRunDeepEvidence(flags, depth)
  const isPublicRepo = input.isPublicRepo ?? envFlag(environment, 'CRITIQUE_CODEQL_PUBLIC_REPO')
  const hasDeclaredGhasLicence = input.hasDeclaredGhasLicence ?? envFlag(environment, 'CRITIQUE_GHAS_LICENCE_DECLARED')
  const codeqlLicence = checkCodeqlLicence({ isPublicRepo, hasDeclaredGhasLicence })
  const codeql = entitlements.codeql && deep.codeql && codeqlLicence.allowed
  const codeqlOffReason = codeql
    ? ''
    : !entitlements.codeql
      ? entitlements.reasons.codeql
      : !deep.codeql
        ? 'not_deep_profile'
        : codeqlLicence.reason
  return {
    entitlements,
    depth,
    flags,
    decisionTriage: entitlements.decisionTriage && flags.decision_triage_v1,
    toolcallRouting: entitlements.toolcallRouting && flags.toolcall_routing_v1,
    scipContext: entitlements.scipContext && flags.scip_v1,
    semanticRetrieval: entitlements.semanticRetrieval && flags.semantic_retrieval_v1,
    dynamicProof: entitlements.dynamicProof && deep.dynamicProof,
    codeql,
    decisionTriageMode: flags.decision_triage_mode,
    toolcallRoutingMode: flags.toolcall_routing_mode,
    isPublicRepo,
    hasDeclaredGhasLicence,
    codeqlLicence,
    codeqlOffReason,
  }
}

/** JSON run-metadata record for a wiring decision (no secrets). */
export function deepReviewMetadataRecord(
  wiring: DeepReviewWiring,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...paidReviewMetadataRecord(wiring.entitlements),
    resolved: {
      decisionTriage: wiring.decisionTriage,
      toolcallRouting: wiring.toolcallRouting,
      scipContext: wiring.scipContext,
      semanticRetrieval: wiring.semanticRetrieval,
      dynamicProof: wiring.dynamicProof,
      codeql: wiring.codeql,
      decision_triage_mode: wiring.decisionTriageMode,
      toolcall_routing_mode: wiring.toolcallRoutingMode,
      codeql_licence_allowed: wiring.codeqlLicence.allowed,
      ...(wiring.codeqlOffReason ? { codeql_off_reason: wiring.codeqlOffReason } : {}),
    },
    ...(extra ?? {}),
  }
}

/** Semantic providers for a run, or null when semantic retrieval is off / unconfigured. */
export function semanticProvidersForWiring(
  wiring: DeepReviewWiring,
  environment: NodeJS.ProcessEnv = process.env,
): SemanticProviders | null {
  if (!wiring.semanticRetrieval) return null
  return semanticProviderFromEnv(environment)
}

/** ScaleDown toolcall provider from env (OpenRouter key required), or null. */
export function createScaleDownToolcallProviderFromEnv(
  environment: Record<string, string | undefined> = process.env,
): ToolcallProvider | null {
  const apiKey = environment.CRITIQUE_OPENROUTER_API_KEY?.trim() || environment.OPENROUTER_API_KEY?.trim()
  if (!apiKey) return null
  return createScaleDownToolcallProvider({
    apiKey,
    model: environment.CRITIQUE_TOOLCALL_MODEL?.trim() || undefined,
  })
}

export type DeepReviewUsage = {
  costUsd?: number
  inputTokens?: number
  outputTokens?: number
  latencyMs: number
}

/** Sum metered usage across decision / toolcall / embedding stages so no paid cost is dropped. */
export function sumDeepReviewUsage(
  usages: ReadonlyArray<{ costUsd?: number; inputTokens?: number; outputTokens?: number; latencyMs?: number } | undefined | null>,
): DeepReviewUsage {
  const total: DeepReviewUsage = { latencyMs: 0 }
  for (const usage of usages) {
    if (!usage) continue
    total.latencyMs += usage.latencyMs ?? 0
    if (usage.costUsd !== undefined) total.costUsd = (total.costUsd ?? 0) + usage.costUsd
    if (usage.inputTokens !== undefined) total.inputTokens = (total.inputTokens ?? 0) + usage.inputTokens
    if (usage.outputTokens !== undefined) total.outputTokens = (total.outputTokens ?? 0) + usage.outputTokens
  }
  return total
}

// ---------------------------------------------------------------------------
// Decision-assisted routing (shadow records the proposal only)
// ---------------------------------------------------------------------------

export type DecisionRoutingApplication = {
  route: CritiqueCodeReviewRoute
  changed: boolean
  reason: string
  /** Shadow-mode proposal (depths only); undefined when nothing was scored. */
  proposal?: { recommended_depth: string; selected_depth: string; spend_tier: string }
  usage?: DeepReviewUsage
  fallbackReason?: string
}

export async function applyDecisionRouting(input: {
  route: CritiqueCodeReviewRoute
  provider: DecisionProvider | null
  wiring: DeepReviewWiring
  context?: string
}): Promise<DecisionRoutingApplication> {
  const { route, wiring } = input
  if (!wiring.decisionTriage) {
    return { route, changed: false, reason: 'decision_routing_not_entitled_or_flag_off' }
  }
  if (!input.provider) {
    return { route, changed: false, reason: 'decision_provider_unavailable', fallbackReason: 'decision_provider_unavailable' }
  }
  const scored = await scoreRouteWithDecisions({ route, provider: input.provider, context: input.context })
  const usage = scored.decision ? sumDeepReviewUsage([scored.decision.totalUsage]) : undefined
  const proposal = {
    recommended_depth: scored.route.recommended_depth,
    selected_depth: scored.route.selected_depth,
    spend_tier: scored.route.spend_tier,
  }
  if (wiring.decisionTriageMode !== 'active') {
    // Shadow (the default): the deterministic route is returned untouched;
    // the proposal is recorded for telemetry only.
    return { route, changed: false, reason: 'shadow_mode_proposal_recorded', proposal, usage, fallbackReason: scored.fallbackReason }
  }
  if (!scored.changed) {
    return { route, changed: false, reason: scored.reason, proposal, usage, fallbackReason: scored.fallbackReason }
  }
  // Active: re-sign the adjusted route and prove blocking prechecks are
  // byte-identical before accepting it; any doubt falls back to the
  // deterministic route.
  try {
    if (JSON.stringify(scored.route.prechecks) !== JSON.stringify(route.prechecks)) {
      return { route, changed: false, reason: 'prechecks_altered_by_adjustment', proposal, usage }
    }
    const resigned = resignCritiqueCodeReviewRoute(scored.route)
    verifyCritiqueCodeReviewRoute(resigned)
    return { route: resigned, changed: true, reason: scored.reason, proposal, usage }
  } catch {
    return { route, changed: false, reason: 'adjusted_route_failed_verification', proposal, usage }
  }
}

// ---------------------------------------------------------------------------
// ScaleDown toolcall routing (shadow by default; blocking checks never skip)
// ---------------------------------------------------------------------------

export function toolcallToolsForRoute(route: CritiqueCodeReviewRoute): ToolcallToolDef[] {
  const tools: ToolcallToolDef[] = route.prechecks.map((precheck) => ({
    name: precheck.capability,
    description: `Deterministic check ${precheck.capability} (${precheck.importance}): ${precheck.reason}`,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    capability: precheck.capability,
  }))
  for (const lens of route.lenses) {
    tools.push({
      name: `lens:${lens}`,
      description: `Review lens ${lens}`,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      lens,
    })
  }
  return tools
}

export type ToolcallRoutingApplication = {
  result: ToolcallDispatchResult
  usage: DeepReviewUsage
  /** True when the blocking-presence guard reverted an active plan. */
  guardFallback: boolean
}

export async function planToolcallRouting(input: {
  route: CritiqueCodeReviewRoute
  tools: readonly ToolcallToolDef[]
  provider: ToolcallProvider | null
  wiring: DeepReviewWiring
  context?: string
}): Promise<ToolcallRoutingApplication> {
  const deterministic = buildDeterministicToolcallPlan({ route: input.route, tools: input.tools })
  const fallback = (reason: string, partial?: ToolcallDispatchResult): ToolcallRoutingApplication => ({
    result: partial ?? {
      mode: input.wiring.toolcallRoutingMode,
      applied: false,
      steps: deterministic,
      stoppedByModel: false,
      fallbackReason: reason,
      usage: { calls: 0, latencyMs: 0 },
    },
    usage: sumDeepReviewUsage([partial?.usage]),
    guardFallback: true,
  })
  if (!input.wiring.toolcallRouting) {
    return {
      result: {
        mode: input.wiring.toolcallRoutingMode,
        applied: false,
        steps: deterministic,
        stoppedByModel: false,
        fallbackReason: 'toolcall_routing_not_entitled_or_flag_off',
        usage: { calls: 0, latencyMs: 0 },
      },
      usage: { latencyMs: 0 },
      guardFallback: false,
    }
  }
  let result: ToolcallDispatchResult
  try {
    result = await dispatchToolcallRouting({
      route: input.route,
      tools: input.tools,
      provider: input.provider,
      mode: input.wiring.toolcallRoutingMode,
      context: input.context,
    })
  } catch {
    return fallback('dispatcher_error')
  }
  const usage = sumDeepReviewUsage([result.usage])
  if (!result.applied) {
    // Shadow mode (or provider fallback inside the dispatcher): steps are
    // already the deterministic plan.
    return { result, usage, guardFallback: false }
  }
  // Active-mode guard: a blocking precheck (e.g. secret scanning / Gitleaks)
  // present in the deterministic plan must survive any model reordering.
  const blockingCapabilities = new Set(
    input.route.prechecks.filter((item) => item.importance === 'blocking').map((item) => item.capability),
  )
  const capabilityByTool = new Map(input.tools.map((tool) => [tool.name, tool.capability]))
  const plannedCapabilities = new Set(result.steps.map((step) => capabilityByTool.get(step.tool)).filter(Boolean))
  const missingBlocking = [...blockingCapabilities].filter(
    (capability) => deterministic.some((step) => capabilityByTool.get(step.tool) === capability) && !plannedCapabilities.has(capability),
  )
  if (missingBlocking.length > 0) {
    return {
      result: {
        ...result,
        applied: false,
        steps: deterministic.map((step) => ({ ...step, source: 'fallback' as const })),
        fallbackReason: `blocking_check_would_be_skipped:${missingBlocking.join(',')}`,
        proposal: result.steps,
      },
      usage,
      guardFallback: true,
    }
  }
  return { result, usage, guardFallback: false }
}

/**
 * Apply an applied (active) toolcall plan to a route: keep every blocking
 * precheck first, then advisory prechecks in planned order, drop advisory
 * prechecks the plan skipped, and re-sign. Shadow/unapplied plans return
 * the route byte-identical.
 */
export function applyToolcallPlanToRoute(
  route: CritiqueCodeReviewRoute,
  application: ToolcallRoutingApplication,
  tools: readonly ToolcallToolDef[],
): CritiqueCodeReviewRoute {
  if (!application.result.applied) return route
  const capabilityByTool = new Map(tools.map((tool) => [tool.name, tool.capability]))
  const plannedOrder = application.result.steps
    .map((step) => capabilityByTool.get(step.tool))
    .filter((capability): capability is CheckCapabilityId => Boolean(capability))
  const blocking = route.prechecks.filter((item) => item.importance === 'blocking')
  const advisoryByCapability = new Map(
    route.prechecks.filter((item) => item.importance !== 'blocking').map((item) => [item.capability, item]),
  )
  const advisory = plannedOrder
    .filter((capability) => advisoryByCapability.has(capability))
    .map((capability) => advisoryByCapability.get(capability)!)
  const reordered = [...blocking, ...advisory]
  if (JSON.stringify(reordered) === JSON.stringify(route.prechecks)) return route
  try {
    const resigned = resignCritiqueCodeReviewRoute({ ...route, prechecks: reordered })
    verifyCritiqueCodeReviewRoute(resigned)
    return resigned
  } catch {
    return route
  }
}

// ---------------------------------------------------------------------------
// Dynamic proof recipes (default derivation for the cloud executor)
// ---------------------------------------------------------------------------

function recipeDependency(seed: string) {
  return {
    dependency_id: `dep_${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`,
    kind: 'config' as const,
    path: '/critique/dynamic-proof',
    version: '1',
    digest: `sha256:${createHash('sha256').update(seed).digest('hex')}` as `sha256:${string}`,
  }
}

/** Derive bounded mutation recipes for changed JS/TS and Python paths. */
export function defaultDynamicProofRecipes(capsule: Pick<ChangeCapsule, 'changed_paths'>): DynamicProofRecipe[] {
  const recipes: DynamicProofRecipe[] = []
  const jsPaths = capsule.changed_paths.filter((path) => /\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(path)).slice(0, 20)
  if (jsPaths.length > 0) {
    recipes.push(createDynamicProofRecipe({
      schema_version: 'critique.dynamic-proof-recipe.v1',
      project_root: '.',
      target_paths: jsPaths,
      test_ids: [],
      capability: 'mutation.changed',
      implementation: 'javascript-stryker',
      recipe_dependency: recipeDependency('critique-dynamic-proof-stryker-config-v1'),
    }))
  }
  const pyPaths = capsule.changed_paths.filter((path) => /\.py$/.test(path)).slice(0, 20)
  if (pyPaths.length > 0) {
    recipes.push(createDynamicProofRecipe({
      schema_version: 'critique.dynamic-proof-recipe.v1',
      project_root: '.',
      target_paths: pyPaths,
      test_ids: [],
      capability: 'mutation.changed',
      implementation: 'python-mutmut',
      recipe_dependency: recipeDependency('critique-dynamic-proof-mutmut-config-v1'),
    }))
  }
  return recipes
}

// ---------------------------------------------------------------------------
// CodeQL evidence (deep profile + licence gate, SARIF via runCodeql)
// ---------------------------------------------------------------------------

export type DeepCodeqlResult = {
  records: CodeqlRunRecord[]
  evidence: Evidence[]
  note: string
}

export async function runDeepCodeqlEvidence(input: {
  wiring: DeepReviewWiring
  runId: string
  state: StateRef
  targetPaths: readonly string[]
  runner: CodeqlCommandRunner
  cwd?: string
  timeoutMs?: number
}): Promise<DeepCodeqlResult> {
  if (!input.wiring.codeql) {
    return { records: [], evidence: [], note: input.wiring.codeqlOffReason || 'codeql_not_enabled' }
  }
  const languages = detectCodeqlLanguages(input.targetPaths)
  if (languages.length === 0) return { records: [], evidence: [], note: 'no_codeql_languages_in_changed_paths' }
  const records = await runCodeql({
    runId: input.runId,
    state: input.state,
    depth: 'paranoid',
    codeql: true,
    isPublicRepo: input.wiring.isPublicRepo,
    hasDeclaredGhasLicence: input.wiring.hasDeclaredGhasLicence,
    repositoryRoot: input.cwd ?? '.',
    cwd: input.cwd ?? '.',
    languages,
    targetPaths: input.targetPaths,
    timeoutMs: input.timeoutMs,
    runner: input.runner,
  })
  return {
    records,
    evidence: records.flatMap((record) => record.evidence),
    note: records.map((record) => record.note).filter(Boolean).join('; '),
  }
}
