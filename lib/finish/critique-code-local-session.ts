import { createHash, randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import {
  critiqueCodeReviewOutcomeSchema,
  finishCommandSchema,
  type CapabilityManifest,
  type CritiqueCodeFinding,
  type CritiqueCodePhasedPreflight,
  type CritiqueCodeReviewOutcome,
  type CritiqueCodeReviewRoute,
  type CritiqueDepth,
  type FinishCommand,
  type RepositoryIntelligenceSnapshot,
  type ReviewFocus,
  type SpecialistModelIdentity,
  type ThreatModel,
} from '@critique/protocol'

import { buildWorkingTreeCapsule, findRepositoryRoot, type ChangeCapsule } from '../change-capsule/index.ts'
import { CheckController } from './check-controller.ts'
import { CheckExecutor, PortableProcessCheckAdapter } from './check-execution.ts'
import { CheckOutputParserRegistry, defaultCheckOutputParsers } from './check-output-parser.ts'
import {
  composeCritiqueCodeKernel,
  parseCritiqueCodeModels,
  patternSecretEgress,
  proofBudgetForDepth,
  timeoutForDepth,
  type CritiqueCodeKernel,
} from './critique-code-kernel.ts'
import { resolveHarnessModels } from './critique-code-model-defaults.ts'
import { buildLocalReviewContext, formatReviewMemoryContext } from './critique-code-local-intelligence.ts'
import {
  CritiqueCodePreflightController,
  verifyCritiqueCodePreflight,
  type CritiqueCodePreflightRunner,
  type CritiqueCodePreflightSplit,
  type RunCritiqueCodePreflightInput,
} from './critique-code-preflight.ts'
import { defaultCritiqueCodeStoreRoot, FileCritiqueCodeOutcomeStore } from './critique-code-report-store.ts'
import { canonicalCritiqueJson, createCapsuleStateRef } from './handoff.ts'
import { discoverLocalCheckTools } from './local-check-tool-discovery.ts'
import type { PiKernelDriver, PiProviderGeneration } from './pi-session-harness.ts'
import { buildRepositoryCheckHarness, type RepositoryCheckHarness } from './repository-check-harness.ts'
import type { RepositoryNativeToolset } from './repository-native-capabilities.ts'
import { CritiqueCodeReviewRouter } from './review-spend-router.ts'
import {
  applyDecisionRouting,
  applyToolcallPlanToRoute,
  createScaleDownToolcallProviderFromEnv,
  deepReviewMetadataRecord,
  planToolcallRouting,
  resolveDeepReviewWiring,
  semanticProvidersForWiring,
  sumDeepReviewUsage,
  toolcallToolsForRoute,
  type DeepReviewWiring,
} from './deep-review-wiring.ts'
import { createOpenRouterDecisionsProviderFromEnv } from './decision/openrouter-decisions.ts'
import type { DecisionProvider } from './decision/decision-provider.ts'
import type { ToolcallProvider } from './decision/toolcall-dispatcher.ts'
import { ScipGraphCache } from './scip/scip-cache.ts'
import { detectScipTool, runScipIndexing } from './scip/scip-runner.ts'
import type { WorkspaceProvider } from './runtime-providers.ts'
import type { StaticCheckToolset } from './static-check-capabilities.ts'
import { createLocalWorktreePool } from './worktree-pool.ts'

export type CritiqueCodeLocalReviewInput = {
  cwd?: string
  base_ref?: string
  intent?: string
  acceptance_criteria?: readonly string[]
  constraints?: readonly string[]
  depth?: CritiqueDepth
  review_focus?: readonly ReviewFocus[]
  /** Optional explicit run identity for idempotent retry delivery of one attempt. */
  review_run_id?: string
  store_root?: string
  expected_capsule_digest?: `sha256:${string}`
  now?: () => Date
  host_tools?: 'discover' | 'none'
  env?: NodeJS.ProcessEnv
  static_tools?: StaticCheckToolset
  native_tools?: RepositoryNativeToolset
  kernel?: CritiqueCodeKernel
  driver?: PiKernelDriver
  workspaces?: WorkspaceProvider
  agent_root?: string
  specialist_models?: readonly SpecialistModelIdentity[]
  adjudicator_models?: readonly SpecialistModelIdentity[]
  threat_models?: readonly ThreatModel[]
  intelligence?: RepositoryIntelligenceSnapshot
  on_generation?: (generation: PiProviderGeneration) => void | Promise<void>
  /** Optional observer invoked as each promoted finding is adjudicated in risk order. */
  on_finding?: (finding: CritiqueCodeFinding) => void | Promise<void>
  /**
   * Preflight Seam override (tests and alternate check substrates). Defaults to
   * the deterministic controller over the local Check Runtime. `runSplit` is
   * preferred when present; a runner with only `run` gets no early start.
   */
  preflight?: CritiqueCodePreflightRunner
  /**
   * Caller-resolved paid deep-review wiring (one resolution per run). When
   * omitted it is resolved here from billing-less local inputs: BYOK
   * OpenRouter key + env opt-in only, so free local runs get nothing paid.
   */
  deep_review?: DeepReviewWiring
  /** Test seams for the decision / ScaleDown providers (fakes in tests). */
  decision_provider?: DecisionProvider | null
  toolcall_provider?: ToolcallProvider | null
  /** Receives the deep-review record (entitlements, routing proposals, usage). */
  on_deep_review?: (record: Record<string, unknown>) => void | Promise<void>
}

export type CritiqueCodeLocalReviewResult =
  | { kind: 'outcome'; outcome: CritiqueCodeReviewOutcome }
  | {
      kind: 'kernel_required'
      route: CritiqueCodeReviewRoute
      preflight: CritiqueCodePhasedPreflight
      limitation: string
    }

function splitPreflight(
  runner: CritiqueCodePreflightRunner,
  input: RunCritiqueCodePreflightInput,
): Promise<CritiqueCodePreflightSplit> {
  if (runner.runSplit) return runner.runSplit(input)
  return runner.run(input).then((complete) => ({ gatePreflight: complete, advisoryComplete: Promise.resolve(complete) }))
}

/**
 * Settle the advisory half of a split Preflight. The complete record replaces
 * the gate-only record only when it verifies and keeps the same route and
 * spend decision; otherwise the gate-only record stays, and it already
 * discloses every advisory check that never finished.
 */
async function completedPreflight(split: CritiqueCodePreflightSplit): Promise<CritiqueCodePhasedPreflight> {
  try {
    const complete = verifyCritiqueCodePreflight(await split.advisoryComplete)
    if (complete.route.route_id === split.gatePreflight.route.route_id
      && complete.model_spend_allowed === split.gatePreflight.model_spend_allowed) {
      return complete
    }
  } catch {
    // Fall through to the gate-only record.
  }
  return split.gatePreflight
}

/**
 * Stable comparison key for two reviews over the same workspace state and
 * review configuration. Kept separate from the unique per-run identity so
 * explicit reruns coexist immutably in the local outcome store.
 */
export function reviewComparisonKey(input: {
  capsule: ChangeCapsule
  command: FinishCommand
  depth?: CritiqueDepth
  host_tools?: 'discover' | 'none'
  specialist_models?: readonly SpecialistModelIdentity[]
  adjudicator_models?: readonly SpecialistModelIdentity[]
}): `sha256:${string}` {
  const payload = canonicalCritiqueJson({
    capsule_digest: input.capsule.digest,
    base_sha: input.capsule.base_sha,
    candidate_sha: input.capsule.candidate_sha,
    intent: input.command.intent,
    acceptance_criteria: input.command.acceptance_criteria,
    constraints: input.command.constraints,
    review_focus: input.command.review_focus,
    depth: input.depth ?? 'auto',
    host_tools: input.host_tools ?? 'discover',
    specialist_models: input.specialist_models ?? [],
    adjudicator_models: input.adjudicator_models ?? [],
  })
  return `sha256:${createHash('sha256').update(payload).digest('hex')}`
}

function reviewRunId(comparisonKey: `sha256:${string}`, explicitRunId?: string): string {
  if (explicitRunId) return explicitRunId
  const prefix = comparisonKey.slice('sha256:'.length, 'sha256:'.length + 12)
  const nonce = randomBytes(6).toString('hex')
  return `review_${prefix}_${nonce}`
}

export async function openLocalCritiqueCodeChecks(input: {
  cwd?: string
  base_ref?: string
  now: () => Date
  host_tools?: 'discover' | 'none'
  env?: NodeJS.ProcessEnv
  static_tools?: StaticCheckToolset
  native_tools?: RepositoryNativeToolset
}): Promise<{
  repositoryRoot: string
  capsule: ChangeCapsule
  checks: RepositoryCheckHarness
  controller: CheckController
}> {
  const prepared = await localHarness(input)
  return {
    ...prepared,
    controller: new CheckController({
      runtime: prepared.checks.runtime,
      executor: new CheckExecutor(new PortableProcessCheckAdapter()),
      parsers: new CheckOutputParserRegistry(defaultCheckOutputParsers()),
      context: {
        state: prepared.checks.manifest.repository_state,
        project_cwd: '.',
        workspace_root: prepared.repositoryRoot,
      },
    }),
  }
}

async function localHarness(input: {
  cwd?: string
  base_ref?: string
  now: () => Date
  host_tools?: 'discover' | 'none'
  env?: NodeJS.ProcessEnv
  static_tools?: StaticCheckToolset
  native_tools?: RepositoryNativeToolset
}): Promise<{ repositoryRoot: string; capsule: ChangeCapsule; checks: RepositoryCheckHarness }> {
  const repositoryRoot = await findRepositoryRoot(input.cwd)
  // Capsule capture and host-tool discovery are independent; overlap them.
  const [capsule, discovered] = await Promise.all([
    buildWorkingTreeCapsule({
      repositoryRoot,
      ...(input.base_ref ? { baseRef: input.base_ref } : {}),
    }),
    input.host_tools === 'none'
      ? Promise.resolve({ static_tools: {}, native_tools: {}, unavailable: [] })
      : discoverLocalCheckTools({ env: input.env }),
  ])
  const state = await createCapsuleStateRef({ capsule, repositoryRoot, observedAt: input.now() })
  const static_tools = { ...discovered.static_tools, ...input.static_tools }
  const checks = await buildRepositoryCheckHarness({
    repository_root: repositoryRoot,
    state,
    native_tools: { ...discovered.native_tools, ...input.native_tools },
    static_tools,
    static_unavailable: discovered.unavailable.filter((item) =>
      (item.capability !== 'scan.secrets' || !static_tools.gitleaks)
      && (item.capability !== 'lint.shell' || !static_tools.shellcheck)
    ),
    discovered_at: input.now().toISOString(),
  })
  return { repositoryRoot, capsule, checks }
}

const KERNEL_MODELS_REQUIRED = 'Route and Preflight completed; CritiqueCode will not spend model budget until Critique Inference is connected (/login) or a provider key is configured (/settings, CRITIQUE_CODE_MODELS, --models, CRITIQUE_API_KEY, OPENROUTER_API_KEY). Default is Critique Inference critique/auto.'
const KERNEL_DRIVER_REQUIRED = 'Route and Preflight completed; specialist models are configured, but the Pi Agent Kernel driver is not available in this process. Install the open-source Pi coding agent package (@earendil-works/pi-coding-agent), or inject a driver in tests. Set CRITIQUE_CODE_PI_DRIVER=off to disable auto-detection.'

export async function tryLivePiDriver(env: NodeJS.ProcessEnv = process.env): Promise<PiKernelDriver | undefined> {
  try {
    const { EarendilPiDriver, resolveEarendilPiModel } = await import('./earendil-pi-driver.ts')
    const driver = new EarendilPiDriver({
      resolve_model: (model) => resolveEarendilPiModel(model, { env }),
      egress: patternSecretEgress(),
    })
    const health = await driver.health()
    return health.ok ? driver : undefined
  } catch {
    return undefined
  }
}

export async function resolveOptionalPiDriver(input: {
  driver?: PiKernelDriver
  env?: NodeJS.ProcessEnv
}): Promise<PiKernelDriver | undefined> {
  if (input.driver) return input.driver
  const env = input.env ?? process.env
  const flag = env.CRITIQUE_CODE_PI_DRIVER?.trim().toLowerCase()
  if (flag === 'off' || flag === 'none' || flag === '0') return undefined
  return tryLivePiDriver(env)
}

async function resolveLocalKernel(input: {
  review: CritiqueCodeLocalReviewInput
  env: NodeJS.ProcessEnv
  checks: CheckController
  manifest: CapabilityManifest
  now: () => Date
  deepReview: DeepReviewWiring
}): Promise<{ kernel?: CritiqueCodeKernel; limitation?: string }> {
  if (input.review.kernel) return { kernel: input.review.kernel }
  let specialistModels: SpecialistModelIdentity[]
  let adjudicatorModels: SpecialistModelIdentity[]
  try {
    specialistModels = input.review.specialist_models && input.review.specialist_models.length > 0
      ? [...input.review.specialist_models]
      : await resolveHarnessModels({ role: 'review', env: input.env })
    adjudicatorModels = input.review.adjudicator_models && input.review.adjudicator_models.length > 0
      ? [...input.review.adjudicator_models]
      : parseCritiqueCodeModels(input.env.CRITIQUE_CODE_ADJUDICATOR_MODELS)
    if (adjudicatorModels.length === 0 && specialistModels.length > 0) {
      adjudicatorModels = [...specialistModels]
    }
  } catch (error) {
    return { limitation: error instanceof Error ? error.message : String(error) }
  }
  if (specialistModels.length === 0) return { limitation: KERNEL_MODELS_REQUIRED }
  const driver = await resolveOptionalPiDriver({ driver: input.review.driver, env: input.env })
  if (!driver) return { limitation: KERNEL_DRIVER_REQUIRED }
  const agentRoot = input.review.agent_root ?? join(tmpdir(), 'critique-code-pi-agent')
  if (!isAbsolute(agentRoot)) return { limitation: 'Pi agent root must be an absolute controller-owned directory.' }
  if (!input.review.agent_root) await mkdir(agentRoot, { recursive: true })
  const pool = input.review.workspaces ? undefined : await createLocalWorktreePool({ env: input.env })
  const scipCache = new ScipGraphCache()
  return {
    kernel: composeCritiqueCodeKernel({
      checks: input.checks,
      workspaces: input.review.workspaces ?? pool!,
      driver,
      agent_root: agentRoot,
      specialist_models: specialistModels,
      ...(adjudicatorModels.length > 0 ? { adjudicator_models: adjudicatorModels } : {}),
      manifest: input.manifest,
      state: input.manifest.repository_state,
      now: input.now,
      ...(input.review.intelligence ? { intelligence: input.review.intelligence } : {}),
      ...(input.review.on_generation ? { on_generation: input.review.on_generation } : {}),
      deep_review: {
        scipContext: input.deepReview.scipContext,
        semanticRetrieval: input.deepReview.semanticRetrieval,
        retrievalProviders: semanticProvidersForWiring(input.deepReview, input.env),
        // Local SCIP: index on demand through the per-tree-digest cache;
        // returns null (heuristic fallback) when no indexer binary exists.
        scipIndexProvider: async ({ repository_root, repository_state_digest }) => {
          const key = ScipGraphCache.key({ treeDigest: repository_state_digest, tool: 'scip-typescript' })
          const cached = scipCache.get(key)
          if (cached) return cached
          if (!await detectScipTool('scip-typescript', undefined, repository_root).catch(() => false)) return null
          const graph = await runScipIndexing({ repositoryRoot: repository_root, tool: 'scip-typescript' }).catch(() => null)
          if (graph) scipCache.set(key, graph)
          return graph
        },
      },
      ...(pool ? { close: () => pool.dispose() } : {}),
    }),
  }
}

async function reviewedOutcome(input: {
  kernel: CritiqueCodeKernel
  route: CritiqueCodeReviewRoute
  preflight: CritiqueCodePreflightSplit
  command: FinishCommand
  capsule: ChangeCapsule
  repositoryRoot: string
  storeRoot?: string
  threatModels?: readonly ThreatModel[]
  intelligence?: RepositoryIntelligenceSnapshot
  onFinding?: (finding: CritiqueCodeFinding) => void | Promise<void>
  now: () => Date
}): Promise<CritiqueCodeReviewOutcome> {
  // Specialists start from the gate preflight; advisory checks keep running
  // and their complete record is merged into the saved Outcome.
  const advisory = completedPreflight(input.preflight)
  try {
    const depth = input.route.selected_depth
    const report = await input.kernel.harness.review({
      review_run_id: input.route.review_run_id,
      repository_state_digest: input.route.repository_state_digest as `sha256:${string}`,
      source_repository: input.repositoryRoot,
      command: input.command,
      depth,
      capsule: input.capsule,
      specialist_models: input.kernel.specialist_models,
      adjudicator_models: input.kernel.adjudicator_models,
      proof_budget_units: proofBudgetForDepth(depth),
      timeout_ms: timeoutForDepth(depth),
      preflight: input.preflight.gatePreflight,
      ...(input.threatModels ? { threat_models: input.threatModels } : {}),
      ...(input.intelligence ? { intelligence: input.intelligence } : {}),
      ...(input.onFinding ? { on_finding: input.onFinding } : {}),
    })
    const outcome = critiqueCodeReviewOutcomeSchema.parse({
      schema_version: 'critique.code-review-outcome.v1',
      route: input.route,
      preflight: await advisory,
      status: report.status === 'failed' ? 'failed' : 'reviewed',
      report,
      completed_at: input.now().toISOString(),
    })
    if (input.storeRoot) await new FileCritiqueCodeOutcomeStore(input.storeRoot).save(outcome)
    return outcome
  } finally {
    // `completedPreflight` never rejects; waiting here keeps background
    // advisory checks from outliving the review even when the harness throws.
    await advisory
    await input.kernel.close?.()
  }
}

/**
 * Local composition Module for the CritiqueCode CLI. It captures a Change Capsule,
 * discovers capabilities, and runs Route → Preflight. When spend is allowed it
 * composes a Pi kernel when models and a driver are present; otherwise it refuses
 * to emit a reviewed Outcome.
 */
export async function runLocalCritiqueCodeReview(input: CritiqueCodeLocalReviewInput = {}): Promise<CritiqueCodeLocalReviewResult> {
  const now = input.now ?? (() => new Date())
  const env = input.env ?? process.env
  const { repositoryRoot, capsule, checks, controller } = await openLocalCritiqueCodeChecks({
    cwd: input.cwd,
    now,
    ...(input.base_ref ? { base_ref: input.base_ref } : {}),
    ...(input.host_tools ? { host_tools: input.host_tools } : {}),
    ...(input.env ? { env: input.env } : {}),
    ...(input.static_tools ? { static_tools: input.static_tools } : {}),
    ...(input.native_tools ? { native_tools: input.native_tools } : {}),
  })
  if (input.expected_capsule_digest && capsule.digest !== input.expected_capsule_digest) {
    throw new Error(`CritiqueCode review expected capsule digest ${input.expected_capsule_digest}, but captured ${capsule.digest}. The workspace changed after the review handoff.`)
  }
  const command = finishCommandSchema.parse({
    intent: input.intent?.trim() || 'Review the candidate working tree.',
    acceptance_criteria: [...(input.acceptance_criteria ?? [])],
    constraints: [...(input.constraints ?? [])],
    repair: 'none',
    review_focus: input.review_focus && input.review_focus.length > 0 ? [...input.review_focus] : ['general'],
    model: 'auto',
  })
  const comparisonKey = reviewComparisonKey({
    capsule,
    command,
    ...(input.depth ? { depth: input.depth } : {}),
    ...(input.host_tools ? { host_tools: input.host_tools } : {}),
    ...(input.specialist_models ? { specialist_models: input.specialist_models } : {}),
    ...(input.adjudicator_models ? { adjudicator_models: input.adjudicator_models } : {}),
  })
  let route = new CritiqueCodeReviewRouter({ now }).route({
    review_run_id: reviewRunId(comparisonKey, input.review_run_id),
    repository_state_digest: capsule.digest,
    command,
    capsule,
    ...(input.depth ? { requested_depth: input.depth } : {}),
    capability_manifest: checks.manifest,
  })
  // One paid-review resolution per run (entitlement + flags + modes), then
  // decision-assisted routing and ScaleDown toolcall planning. Both default
  // to shadow: the deterministic route/prechecks stay byte-identical and
  // only proposals + metered usage are recorded.
  const deepReview = input.deep_review ?? resolveDeepReviewWiring({
    depth: input.depth,
    hasUserOpenRouterKey: Boolean(env.OPENROUTER_API_KEY?.trim() || env.CRITIQUE_OPENROUTER_API_KEY?.trim()),
    environment: env,
  })
  const decisionApplication = await applyDecisionRouting({
    route,
    wiring: deepReview,
    provider: input.decision_provider !== undefined
      ? input.decision_provider
      : deepReview.decisionTriage
        ? createOpenRouterDecisionsProviderFromEnv(env)
        : null,
  })
  route = decisionApplication.route
  const toolcallTools = toolcallToolsForRoute(route)
  const toolcallApplication = await planToolcallRouting({
    route,
    tools: toolcallTools,
    wiring: deepReview,
    provider: input.toolcall_provider !== undefined
      ? input.toolcall_provider
      : deepReview.toolcallRouting
        ? createScaleDownToolcallProviderFromEnv(env)
        : null,
  })
  route = applyToolcallPlanToRoute(route, toolcallApplication, toolcallTools)
  if (input.on_deep_review) {
    const usage = sumDeepReviewUsage([decisionApplication.usage, toolcallApplication.usage])
    await input.on_deep_review(deepReviewMetadataRecord(deepReview, {
      decision_routing: {
        mode: deepReview.decisionTriageMode,
        changed: decisionApplication.changed,
        reason: decisionApplication.reason,
        ...(decisionApplication.proposal ? { proposal: decisionApplication.proposal } : {}),
        ...(decisionApplication.fallbackReason ? { fallback_reason: decisionApplication.fallbackReason } : {}),
      },
      toolcall_routing: {
        mode: toolcallApplication.result.mode,
        applied: toolcallApplication.result.applied,
        steps: toolcallApplication.result.steps.map((step) => step.tool),
        ...(toolcallApplication.result.proposal ? { proposal: toolcallApplication.result.proposal.map((step) => step.tool) } : {}),
        ...(toolcallApplication.result.fallbackReason ? { fallback_reason: toolcallApplication.result.fallbackReason } : {}),
        guard_fallback: toolcallApplication.guardFallback,
      },
      usage: {
        ...(usage.costUsd !== undefined ? { cost_usd: usage.costUsd } : {}),
        ...(usage.inputTokens !== undefined ? { input_tokens: usage.inputTokens } : {}),
        ...(usage.outputTokens !== undefined ? { output_tokens: usage.outputTokens } : {}),
        latency_ms: usage.latencyMs,
      },
    }))
  }
  const storeRoot = input.store_root ?? defaultCritiqueCodeStoreRoot(repositoryRoot)
  // Speculatively build local changed-path intelligence while deterministic
  // preflight runs (zero model calls, zero spend before preflight allows it).
  const shouldPrestageContext = route.spend_tier !== 'deterministic_only' && (!input.intelligence || !input.threat_models)
  const preflightRunner = input.preflight ?? new CritiqueCodePreflightController({ checks: controller, now })
  const splitPromise = splitPreflight(preflightRunner, { route, capsule, capability_manifest: checks.manifest })
    .then((split) => {
      // A custom runner's advisory promise may reject before anyone awaits it.
      split.advisoryComplete.catch(() => undefined)
      return split
    })
  const localContextPromise = shouldPrestageContext
    ? createCapsuleStateRef({ capsule, repositoryRoot, observedAt: now() })
      .catch(() => undefined)
      .then((state) => buildLocalReviewContext({ repositoryRoot, capsule, storeRoot, ...(state ? { state } : {}), now }))
    : Promise.resolve(undefined)
  const [split, localContext] = await Promise.all([splitPromise, localContextPromise])
  if (split.gatePreflight.model_spend_allowed) {
    const intelligence = input.intelligence ?? localContext?.intelligence
    const threatModels = input.threat_models ?? localContext?.threat_models
    const memoryConstraints = formatReviewMemoryContext(localContext?.review_memory ?? [])
    const reviewCommand = memoryConstraints.length > 0
      ? finishCommandSchema.parse({
          ...command,
          constraints: [...command.constraints, ...memoryConstraints].slice(0, 50),
        })
      : command
    const resolved = await resolveLocalKernel({
      review: {
        ...input,
        ...(intelligence ? { intelligence } : {}),
      },
      env, checks: controller, manifest: checks.manifest, now, deepReview,
    })
    if (!resolved.kernel) {
      return {
        kind: 'kernel_required',
        route,
        preflight: await completedPreflight(split),
        limitation: resolved.limitation ?? KERNEL_MODELS_REQUIRED,
      }
    }
    return {
      kind: 'outcome',
      outcome: await reviewedOutcome({
        kernel: resolved.kernel,
        route,
        preflight: split,
        command: reviewCommand,
        capsule,
        repositoryRoot,
        now,
        storeRoot,
        ...(threatModels && threatModels.length > 0 ? { threatModels } : {}),
        ...(intelligence ? { intelligence } : {}),
        ...(input.on_finding ? { onFinding: input.on_finding } : {}),
      }),
    }
  }
  const preflight = await completedPreflight(split)
  const outcome = critiqueCodeReviewOutcomeSchema.parse({
    schema_version: 'critique.code-review-outcome.v1',
    route,
    preflight,
    status: preflight.status === 'deterministic_complete' ? 'deterministic_complete' : 'blocked',
    completed_at: now().toISOString(),
  })
  if (storeRoot) await new FileCritiqueCodeOutcomeStore(storeRoot).save(outcome)
  return { kind: 'outcome', outcome }
}

export async function discoverLocalCritiqueCodeCapabilities(input: {
  cwd?: string
  now?: () => Date
  host_tools?: 'discover' | 'none'
  env?: NodeJS.ProcessEnv
  static_tools?: StaticCheckToolset
} = {}): Promise<{ repository_root: string; manifest: CapabilityManifest }> {
  const now = input.now ?? (() => new Date())
  const { repositoryRoot, checks } = await localHarness({
    cwd: input.cwd,
    now,
    ...(input.host_tools ? { host_tools: input.host_tools } : {}),
    ...(input.env ? { env: input.env } : {}),
    ...(input.static_tools ? { static_tools: input.static_tools } : {}),
  })
  return { repository_root: repositoryRoot, manifest: checks.manifest }
}
