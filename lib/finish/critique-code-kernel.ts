import { createHash } from 'node:crypto'

import {
  specialistModelIdentitySchema,
  type CapabilityManifest,
  type CritiqueDepth,
  type RepositoryIntelligenceSnapshot,
  type SpecialistModelIdentity,
  type StateRef,
} from '@critique/protocol'
import { z } from 'zod'

import { ContextPackCompiler } from './context-pack-compiler.ts'
import type { ScipCodeGraph } from './scip/scip-index.ts'
import type { SemanticProviders } from './retrieval/providers.ts'
import { CritiqueCodeHarness } from './critique-code-harness.ts'
import type { DecisionEventStore, DecisionScheduler } from './decision-model/index.ts'
import { EgressController, PatternSecretScannerAdapter } from './egress-controller.ts'
import { PiAdjudicatorController } from './pi-adjudicator.ts'
import { PiCheckToolProjection, createPiCheckProjectedTool, type CheckRequestController, type PiProjectedTool } from './pi-check-tool.ts'
import {
  PiHistoryToolProjection,
  createPiHistoryProjectedTool,
  type ReviewHistoryToolBackend,
} from './pi-history-tool.ts'
import { PiIntelligenceToolProjection, createPiIntelligenceProjectedTool } from './pi-intelligence-tool.ts'
import { PiReviewSessionProvider, type PiKernelDriver, type PiProviderGeneration } from './pi-session-harness.ts'
import {
  PiSourceToolProjection,
  PortableSourceReadAdapter,
  createPiSourceProjectedTool,
} from './pi-source-tool.ts'
import { PiSpecialistPanelController } from './pi-specialist-panel.ts'
import { ProofCampaignController } from './proof-campaign-controller.ts'
import { ProofExecutionController } from './proof-execution-controller.ts'
import { LocalRepositorySourceAdapter } from './repository-intelligence-source.ts'
import type { WorkspaceLease, WorkspaceProvider } from './runtime-providers.ts'

const PATTERN_EGRESS_DIGEST = `sha256:${createHash('sha256').update('critique-secret-patterns.v1').digest('hex')}` as const

export type CritiqueCodeKernel = {
  harness: Pick<CritiqueCodeHarness, 'review'>
  specialist_models: SpecialistModelIdentity[]
  adjudicator_models: SpecialistModelIdentity[]
  close?: () => Promise<void>
}

export type ComposeCritiqueCodeKernelInput = {
  checks: CheckRequestController
  workspaces: WorkspaceProvider
  driver: PiKernelDriver
  agent_root: string
  specialist_models: readonly SpecialistModelIdentity[]
  adjudicator_models?: readonly SpecialistModelIdentity[]
  manifest: CapabilityManifest
  state: StateRef
  now?: () => Date
  intelligence?: RepositoryIntelligenceSnapshot
  /** Optional bounded read-only history & knowledge-base backend for `critique_history`. */
  history_backend?: ReviewHistoryToolBackend
  /** Optional shadow/active-optional decision scheduler for context & investigation ranking. */
  decision_scheduler?: Pick<DecisionScheduler, 'decide'>
  /** Optional outcome sink linked to `decision_scheduler` for closed-loop counterfactual learning. */
  decision_outcomes?: Pick<DecisionEventStore, 'appendOutcome'>
  egress?: EgressController
  /**
   * Paid deep-review context wiring, resolved once per run by the caller
   * (`resolveDeepReviewWiring`): SCIP exact candidates and hybrid semantic
   * retrieval feed the Context Pack compiler only when entitled + flagged.
   */
  deep_review?: {
    scipContext?: boolean
    semanticRetrieval?: boolean
    scipIndex?: ScipCodeGraph | null
    scipIndexProvider?: (input: {
      repository_root: string
      repository_state_digest: string
      capsule: import('../change-capsule/index.ts').ChangeCapsule
    }) => Promise<ScipCodeGraph | null>
    retrievalProviders?: SemanticProviders | null
  }
  on_generation?: (generation: PiProviderGeneration) => void | Promise<void>
  close?: () => Promise<void>
}

function trackingWorkspaces(inner: WorkspaceProvider): {
  provider: WorkspaceProvider
  resolve(workspaceId: string): { root: string }
} {
  const leases = new Map<string, WorkspaceLease>()
  return {
    provider: {
      kind: inner.kind,
      async allocate(input) {
        const lease = await inner.allocate(input)
        leases.set(lease.id, lease)
        return {
          id: lease.id,
          root: lease.root,
          purpose: lease.purpose,
          isolation: lease.isolation,
          captureDiff: () => lease.captureDiff(),
          reset: () => lease.reset(),
          async release() {
            leases.delete(lease.id)
            await lease.release()
          },
        }
      },
      health: () => inner.health(),
      ...(inner.collectGarbage ? { collectGarbage: () => inner.collectGarbage!() } : {}),
    },
    resolve(workspaceId) {
      const lease = leases.get(workspaceId)
      if (!lease) throw new Error(`Unknown workspace ${workspaceId}.`)
      return { root: lease.root }
    },
  }
}

/** Cheap pattern egress used when a managed secret scanner is not bound to Pi I/O. */
export function patternSecretEgress(): EgressController {
  return new EgressController({
    scanner: new PatternSecretScannerAdapter({
      tool_id: 'critique-secret-patterns',
      version: '1.0.0',
      binary_digest: PATTERN_EGRESS_DIGEST,
      source: 'critique_managed',
      license_class: 'permissive',
    }),
  })
}

export function proofBudgetForDepth(depth: CritiqueDepth): number {
  if (depth === 'quick') return 16
  if (depth === 'standard') return 48
  return 120
}

export function timeoutForDepth(depth: CritiqueDepth): number {
  if (depth === 'quick') return 120_000
  if (depth === 'standard') return 480_000
  return 900_000
}

const DIRECT_SLASH_PROVIDERS = new Set([
  'anthropic',
  'openai',
  'google',
  'xai',
  'groq',
  'deepseek',
  'llmgateway',
  'vercel-ai-gateway',
  'custom-openai',
  'critique',
  'openrouter',
])

function familyFromProvider(provider: string, modelId: string): string {
  if (provider === 'anthropic' || modelId.startsWith('claude')) return 'claude'
  if (provider === 'openai' || modelId.startsWith('gpt') || modelId.startsWith('o')) return 'gpt'
  if (provider === 'google' || modelId.startsWith('gemini')) return 'gemini'
  const head = modelId.split('/')[0]?.trim()
  return head && head !== provider ? head : provider
}

function identityFromSlashRef(item: string): SpecialistModelIdentity {
  const slash = item.indexOf('/')
  if (slash <= 0 || slash === item.length - 1) {
    throw new Error('Model identity must be provider:family:model_id or provider/model.')
  }
  const provider = item.slice(0, slash)
  const rest = item.slice(slash + 1)
  if (provider === 'openrouter') {
    return specialistModelIdentitySchema.parse({
      provider: 'openrouter',
      family: familyFromProvider('openrouter', rest),
      model_id: item,
    })
  }
  if (provider === 'critique') {
    const publicId = rest === 'auto' || rest === 'auto-fast' || rest === 'auto-best'
      ? `critique/${rest}`
      : rest
    return specialistModelIdentitySchema.parse({
      provider: 'critique',
      family: publicId.replace(/^critique\//, '').split('/')[0] || 'auto',
      model_id: `critique/${publicId}`,
    })
  }
  if (DIRECT_SLASH_PROVIDERS.has(provider) && !rest.includes('/')) {
    return specialistModelIdentitySchema.parse({
      provider,
      family: familyFromProvider(provider, rest),
      model_id: item,
    })
  }
  return specialistModelIdentitySchema.parse({
    provider: 'openrouter',
    family: provider,
    model_id: `openrouter/${item}`,
  })
}

/**
 * Parses specialist identities from JSON, `provider:family:model_id` lists,
 * or direct-provider/OpenRouter-style `provider/model` ids
 * (`deepseek/deepseek-v4-flash-0731`, `openrouter/deepseek/deepseek-v4-flash-0731`).
 */
export function parseCritiqueCodeModels(value: string | undefined): SpecialistModelIdentity[] {
  if (!value?.trim()) return []
  const trimmed = value.trim()
  if (trimmed.startsWith('[')) {
    return z.array(specialistModelIdentitySchema).parse(JSON.parse(trimmed))
  }
  return trimmed.split(',').flatMap((part) => {
    const item = part.trim()
    if (!item) return []
    const slash = item.indexOf('/')
    const firstColon = item.indexOf(':')
    // Colon-delimited `provider:family:model_id` has its first `:` before any `/`.
    // Slash-delimited OpenRouter ids may carry `:free` / `:nitro` / `:exacto` suffixes after `/`.
    if (firstColon >= 0 && (slash === -1 || firstColon < slash)) {
      const separator = firstColon
      const familySeparator = item.indexOf(':', separator + 1)
      if (separator <= 0 || familySeparator <= separator + 1 || familySeparator === item.length - 1) {
        throw new Error('Model identity must be provider:family:model_id or provider/model.')
      }
      return [specialistModelIdentitySchema.parse({
        provider: item.slice(0, separator),
        family: item.slice(separator + 1, familySeparator),
        model_id: item.slice(familySeparator + 1),
      })]
    }
    if (slash > 0) return [identityFromSlashRef(item)]
    throw new Error('Model identity must be provider:family:model_id or provider/model.')
  })
}

/**
 * Composes the native CritiqueCode Harness behind one Pi driver. Callers still
 * own Route and Preflight; this Module only becomes eligible after spend is allowed.
 */
export function composeCritiqueCodeKernel(input: ComposeCritiqueCodeKernelInput): CritiqueCodeKernel {
  const specialistModels = input.specialist_models.map((model) => specialistModelIdentitySchema.parse(model))
  if (specialistModels.length === 0) throw new Error('CritiqueCode kernel requires at least one specialist model.')
  const adjudicatorModels = (input.adjudicator_models ?? specialistModels)
    .map((model) => specialistModelIdentitySchema.parse(model))
  const now = input.now ?? (() => new Date())
  const egress = input.egress ?? patternSecretEgress()
  const sourceAdapter = new PortableSourceReadAdapter()
  const tracked = trackingWorkspaces(input.workspaces)
  const sessions = new PiReviewSessionProvider({
    driver: input.driver,
    agent_root: input.agent_root,
    ...(input.on_generation ? { on_generation: input.on_generation } : {}),
    resolve_workspace: (workspaceId) => tracked.resolve(workspaceId),
    tools: ({ session_id, role, workspace_id }) => {
      const workspace = tracked.resolve(workspace_id)
      const tools: PiProjectedTool[] = [
        createPiSourceProjectedTool(new PiSourceToolProjection({
          role,
          workspace_root: workspace.root,
          state: input.state,
          adapter: sourceAdapter,
          egress,
        })),
        createPiCheckProjectedTool(new PiCheckToolProjection({
          session_id,
          role,
          manifest: input.manifest,
          controller: input.checks,
          now,
        })),
      ]
      if (input.intelligence) {
        tools.push(createPiIntelligenceProjectedTool(new PiIntelligenceToolProjection({
          role,
          snapshot: input.intelligence,
        })))
      }
      if (input.history_backend) {
        tools.push(createPiHistoryProjectedTool(new PiHistoryToolProjection({
          role,
          backend: input.history_backend,
        })))
      }
      return tools
    },
  })
  const panel = new PiSpecialistPanelController({
    sessions,
    workspaces: tracked.provider,
    now: () => now().toISOString(),
    context_packs: new ContextPackCompiler({
      source: new LocalRepositorySourceAdapter(),
      egress,
      now,
      ...(input.decision_scheduler ? { decision_scheduler: input.decision_scheduler } : {}),
      ...(input.deep_review?.scipContext
        ? {
            scip: true,
            ...(input.deep_review.scipIndex ? { scipIndex: input.deep_review.scipIndex } : {}),
            ...(input.deep_review.scipIndexProvider ? { scipIndexProvider: input.deep_review.scipIndexProvider } : {}),
          }
        : {}),
      ...(input.deep_review?.semanticRetrieval
        ? {
            semanticRetrieval: true,
            retrievalProviders: input.deep_review.retrievalProviders ?? null,
          }
        : {}),
    }),
  })
  const campaigns = new ProofCampaignController({
    proofs: new ProofExecutionController({ checks: input.checks, now }),
    now,
  })
  const adjudicator = new PiAdjudicatorController({
    sessions,
    workspaces: tracked.provider,
    now,
  })
  return {
    harness: new CritiqueCodeHarness({
      panel,
      campaigns,
      adjudicator,
      now,
      ...(input.decision_scheduler ? { decision_scheduler: input.decision_scheduler } : {}),
      ...(input.decision_outcomes ? { decision_outcomes: input.decision_outcomes } : {}),
    }),
    specialist_models: specialistModels,
    adjudicator_models: adjudicatorModels,
    ...(input.close ? { close: input.close } : {}),
  }
}
