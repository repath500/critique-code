import { createHash } from 'node:crypto'

import {
  type CapabilityManifest,
  type CritiqueCodeFinding,
  type CritiqueCodeReviewOutcome,
  type Finding,
  type RepairPortfolioRun,
  type SpecialistModelIdentity,
  type StateRef,
} from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import { CheckController } from './check-controller.ts'
import { CheckExecutor, PortableProcessCheckAdapter } from './check-execution.ts'
import { CheckOutputParserRegistry, defaultCheckOutputParsers } from './check-output-parser.ts'
import type { CheckResolver } from './check-runtime.ts'
import { patternSecretEgress, timeoutForDepth } from './critique-code-kernel.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import { PiCheckToolProjection, createPiCheckProjectedTool, type CheckRequestController, type PiProjectedTool } from './pi-check-tool.ts'
import { PiRepairPortfolioController, safeReproductionCommand } from './pi-repair-portfolio.ts'
import { PiRepairWriteScopeRegistry } from './pi-repair-tool.ts'
import { PiReviewSessionProvider, type PiKernelDriver, type PiProviderGeneration } from './pi-session-harness.ts'
import {
  PiSourceToolProjection,
  PortableSourceReadAdapter,
  createPiSourceProjectedTool,
} from './pi-source-tool.ts'
import {
  ControllerOwnedRepairVerificationRunner,
  type RepairVerificationRecipe,
} from './repair-verification-runner.ts'
import { FileRepairPortfolioStore } from './repair-portfolio-store.ts'
import type { WorkspaceLease, WorkspaceProvider } from './runtime-providers.ts'

export type CritiqueCodeRepairKernel = {
  run(input: {
    outcome: CritiqueCodeReviewOutcome
    findings: Finding[]
    originals: readonly CritiqueCodeFinding[]
    capsule: ChangeCapsule
    source_repository: string
    state: StateRef
  }): Promise<RepairPortfolioRun[]>
  workspaces: WorkspaceProvider
  close?: () => Promise<void>
}

export type ComposeCritiqueCodeRepairKernelInput = {
  checks: CheckRequestController
  check_runtime: CheckResolver
  workspaces: WorkspaceProvider
  driver: PiKernelDriver
  agent_root: string
  models: readonly SpecialistModelIdentity[]
  manifest: CapabilityManifest
  now?: () => Date
  store_root?: string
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

/** Controller-owned recipes from repository capabilities. Never a synthesized shell command. */
export function localRepairVerificationRecipes(input: {
  finding: Finding
  capabilities: readonly string[]
}): RepairVerificationRecipe[] {
  const available = new Set(input.capabilities)
  const paths = input.finding.affected_code.map((item) => item.file)
  const target = { paths, regions: [], symbols: [], test_ids: [] as string[], contract_ids: [] }
  const recipes: RepairVerificationRecipe[] = []
  if (available.has('scan.secrets')) {
    recipes.push({
      kind: 'secret_scan',
      request: {
        capability: 'scan.secrets',
        operation: 'scan',
        target,
        purpose: 'Secret-scan the patched files before any other verification.',
        budget_class: 'light',
      },
    })
  }
  if (available.has('test.focused')) {
    recipes.push({
      kind: 'focused_test',
      request: {
        capability: 'test.focused',
        operation: 'run',
        target,
        purpose: 'Run focused tests against the patched files.',
        budget_class: 'focused',
      },
    })
    recipes.push({
      kind: 'nearby_regression',
      request: available.has('test.project')
        ? {
            capability: 'test.project',
            operation: 'run',
            target: { paths: [], regions: [], symbols: [], test_ids: [], contract_ids: [] },
            purpose: 'Run project regression tests to verify unchanged callers and consumers still pass.',
            budget_class: 'deep',
          }
        : {
            capability: 'test.focused',
            operation: 'run',
            target,
            purpose: 'Run nearby tests against the patched files.',
            budget_class: 'focused',
          },
    })
    const testId = safeReproductionCommand(input.finding)
    if (testId) {
      recipes.push({
        kind: 'original_reproduction',
        request: {
          capability: 'test.focused',
          operation: 'reproduce',
          target: { ...target, test_ids: [testId] },
          purpose: 'Reproduce the campaign-owned original check against the patched state.',
          budget_class: 'focused',
        },
      })
    }
  }
  return recipes
}

function originalForFinding(
  mapped: Finding,
  originals: readonly CritiqueCodeFinding[],
): CritiqueCodeFinding | undefined {
  return originals.find((item) => `f_${item.hypothesis_id.slice(4)}` === mapped.id)
}

/**
 * Repair-capable kernel: isolated worktrees, CAS allowlist writes, blind
 * verification, no bash. Review kernels stay read-only.
 */
export function composeCritiqueCodeRepairKernel(input: ComposeCritiqueCodeRepairKernelInput): CritiqueCodeRepairKernel {
  const models = [...input.models]
  if (models.length === 0) throw new Error('Repair kernel requires at least one model.')
  const now = input.now ?? (() => new Date())
  const egress = patternSecretEgress()
  const sourceAdapter = new PortableSourceReadAdapter()
  const tracked = trackingWorkspaces(input.workspaces)
  const repairWrites = new PiRepairWriteScopeRegistry()
  const parsers = new CheckOutputParserRegistry(defaultCheckOutputParsers())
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
          state: input.manifest.repository_state,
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
        ...repairWrites.tools({ role, workspace_id, workspace_root: workspace.root }),
      ]
      return tools
    },
  })
  const portfolio = new PiRepairPortfolioController({
    sessions,
    workspaces: tracked.provider,
    repair_writes: repairWrites,
    verification: new ControllerOwnedRepairVerificationRunner({
      concurrency: 4,
      recipes: {
        resolve({ kind, portfolio: plan }) {
          return localRepairVerificationRecipes({
            finding: plan.finding,
            capabilities: input.manifest.available_capabilities,
          }).find((recipe) => recipe.kind === kind)
        },
      },
      checks: {
        create({ workspace }) {
          return new CheckController({
            runtime: input.check_runtime,
            executor: new CheckExecutor(new PortableProcessCheckAdapter()),
            parsers,
            context: {
              state: input.manifest.repository_state,
              project_cwd: '.',
              workspace_root: workspace.root,
            },
          })
        },
      },
      now,
    }),
    ...(input.store_root ? { store: new FileRepairPortfolioStore(joinStore(input.store_root)) } : {}),
    now,
  })

  return {
    workspaces: tracked.provider,
    ...(input.close ? { close: input.close } : {}),
    async run({ outcome, findings, originals, capsule, source_repository, state }) {
      const depth = outcome.report?.depth ?? outcome.route.selected_depth
      const runs: RepairPortfolioRun[] = []
      for (const finding of findings) {
        const original = originalForFinding(finding, originals)
        const allowed = [...new Set((original?.affected_code ?? []).map((item) => item.path)
          .concat(finding.affected_code.map((item) => item.file)))].sort()
        if (allowed.length === 0) continue
        const repairRunId = `repair_${createHash('sha256')
          .update(canonicalCritiqueJson({ review: outcome.route.review_run_id, finding: finding.id }))
          .digest('hex')
          .slice(0, 24)}`
        const reproductionLimitation = original && !safeReproductionCommand(finding)
          ? `Original ${original.proof_state} CritiqueCode finding has no replay-safe reproduction command and output digest in the review outcome. Do not synthesize one; verify candidates with the remaining controller-owned checks.`
          : undefined
        const plan = portfolio.plan({
          repair_run_id: repairRunId,
          finding,
          base_state: state,
          severity: original?.severity ?? 'medium',
          defect_class: original?.defect_class ?? 'correctness',
          depth,
          allowed_paths: allowed,
          ...(reproductionLimitation ? { preservation_constraints: [reproductionLimitation] } : {}),
          models: models.map((model) => ({ model, cost_tier: 'standard' as const })),
        })
        runs.push(await portfolio.run({
          plan,
          source_repository,
          capsule,
          verifier_models: models,
          timeout_ms: timeoutForDepth(depth),
        }))
      }
      return runs
    },
  }
}

function joinStore(storeRoot: string): string {
  return `${storeRoot.replace(/\/$/, '')}/portfolios`
}
