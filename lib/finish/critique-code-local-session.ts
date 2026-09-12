import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import {
  critiqueCodeReviewOutcomeSchema,
  finishCommandSchema,
  type CapabilityManifest,
  type CritiqueCodePreflight,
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
import { buildLocalReviewContext } from './critique-code-local-intelligence.ts'
import { CritiqueCodePreflightController } from './critique-code-preflight.ts'
import { defaultCritiqueCodeStoreRoot, FileCritiqueCodeOutcomeStore } from './critique-code-report-store.ts'
import { createCapsuleStateRef } from './handoff.ts'
import { discoverLocalCheckTools } from './local-check-tool-discovery.ts'
import type { PiKernelDriver, PiProviderGeneration } from './pi-session-harness.ts'
import { buildRepositoryCheckHarness, type RepositoryCheckHarness } from './repository-check-harness.ts'
import type { RepositoryNativeToolset } from './repository-native-capabilities.ts'
import { CritiqueCodeReviewRouter } from './review-spend-router.ts'
import type { WorkspaceProvider } from './runtime-providers.ts'
import type { StaticCheckToolset } from './static-check-capabilities.ts'
import { createEphemeralWorktreePool } from './worktree-pool.ts'

export type CritiqueCodeLocalReviewInput = {
  cwd?: string
  base_ref?: string
  intent?: string
  acceptance_criteria?: readonly string[]
  constraints?: readonly string[]
  depth?: CritiqueDepth
  review_focus?: readonly ReviewFocus[]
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
}

export type CritiqueCodeLocalReviewResult =
  | { kind: 'outcome'; outcome: CritiqueCodeReviewOutcome }
  | {
      kind: 'kernel_required'
      route: CritiqueCodeReviewRoute
      preflight: CritiqueCodePreflight
      limitation: string
    }

function reviewRunId(capsule: ChangeCapsule, command: FinishCommand): string {
  return `review_${createHash('sha256').update(`${capsule.digest}\0${command.intent}`).digest('hex').slice(0, 24)}`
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
  const capsule = await buildWorkingTreeCapsule({
    repositoryRoot,
    ...(input.base_ref ? { baseRef: input.base_ref } : {}),
  })
  const state = await createCapsuleStateRef({ capsule, repositoryRoot, observedAt: input.now() })
  const discovered = input.host_tools === 'none'
    ? { static_tools: {}, native_tools: {}, unavailable: [] }
    : await discoverLocalCheckTools({ env: input.env })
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
  const pool = input.review.workspaces ? undefined : await createEphemeralWorktreePool()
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
      ...(pool ? { close: () => pool.dispose() } : {}),
    }),
  }
}

async function reviewedOutcome(input: {
  kernel: CritiqueCodeKernel
  route: CritiqueCodeReviewRoute
  preflight: CritiqueCodePreflight
  command: FinishCommand
  capsule: ChangeCapsule
  repositoryRoot: string
  storeRoot?: string
  threatModels?: readonly ThreatModel[]
  intelligence?: RepositoryIntelligenceSnapshot
  now: () => Date
}): Promise<CritiqueCodeReviewOutcome> {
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
      preflight: input.preflight,
      ...(input.threatModels ? { threat_models: input.threatModels } : {}),
      ...(input.intelligence ? { intelligence: input.intelligence } : {}),
    })
    const outcome = critiqueCodeReviewOutcomeSchema.parse({
      schema_version: 'critique.code-review-outcome.v1',
      route: input.route,
      preflight: input.preflight,
      status: report.status === 'failed' ? 'failed' : 'reviewed',
      report,
      completed_at: input.now().toISOString(),
    })
    if (input.storeRoot) await new FileCritiqueCodeOutcomeStore(input.storeRoot).save(outcome)
    return outcome
  } finally {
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
  const route = new CritiqueCodeReviewRouter({ now }).route({
    review_run_id: reviewRunId(capsule, command),
    repository_state_digest: capsule.digest,
    command,
    capsule,
    ...(input.depth ? { requested_depth: input.depth } : {}),
    capability_manifest: checks.manifest,
  })
  const storeRoot = input.store_root ?? defaultCritiqueCodeStoreRoot(repositoryRoot)
  const preflight = await new CritiqueCodePreflightController({ checks: controller, now }).run({
    route, capsule, capability_manifest: checks.manifest,
  })
  if (preflight.model_spend_allowed) {
    const localContext = (!input.intelligence || !input.threat_models)
      ? await buildLocalReviewContext({ repositoryRoot, capsule, now })
      : undefined
    const intelligence = input.intelligence ?? localContext?.intelligence
    const threatModels = input.threat_models ?? localContext?.threat_models
    const resolved = await resolveLocalKernel({
      review: {
        ...input,
        ...(intelligence ? { intelligence } : {}),
      },
      env, checks: controller, manifest: checks.manifest, now,
    })
    if (!resolved.kernel) {
      return {
        kind: 'kernel_required',
        route,
        preflight,
        limitation: resolved.limitation ?? KERNEL_MODELS_REQUIRED,
      }
    }
    return {
      kind: 'outcome',
      outcome: await reviewedOutcome({
        kernel: resolved.kernel,
        route,
        preflight,
        command,
        capsule,
        repositoryRoot,
        now,
        storeRoot,
        ...(threatModels && threatModels.length > 0 ? { threatModels } : {}),
        ...(intelligence ? { intelligence } : {}),
      }),
    }
  }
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
