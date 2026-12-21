import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import {
  findingSchema,
  type CritiqueCodeFinding,
  type CritiqueCodeReviewOutcome,
  type CritiqueCodeReviewReport,
  type Finding,
  type RepairPortfolioRun,
  type SpecialistModelIdentity,
} from '@critique/protocol'

import { buildWorkingTreeCapsule, findRepositoryRoot, type ChangeCapsule } from '../change-capsule/index.ts'
import {
  applyFilesToAuthorWorkspace,
  materializeRepairCandidateFiles,
  selectVerifiedRepairCandidate,
  type ApplyFilesToAuthorWorkspaceResult,
} from './critique-code-author-apply.ts'
import { resolveHarnessModels } from './critique-code-model-defaults.ts'
import { composeCritiqueCodeRepairKernel } from './critique-code-repair-kernel.ts'
import {
  defaultCritiqueCodeStoreRoot,
  FileAppliedRepairStore,
  FileCritiqueCodeOutcomeStore,
  type CritiqueCodeOutcomeStore,
} from './critique-code-report-store.ts'
import {
  openLocalCritiqueCodeChecks,
  resolveOptionalPiDriver,
} from './critique-code-local-session.ts'
import { createCapsuleStateRef } from './handoff.ts'
import type { PiKernelDriver, PiProviderGeneration } from './pi-session-harness.ts'
import type { WorkspaceProvider } from './runtime-providers.ts'
import { tryBuildVerifiedAutofixPackage, type VerifiedAutofixPackage } from './verified-autofix-package.ts'
import { createLocalWorktreePool } from './worktree-pool.ts'

export { defaultCritiqueCodeStoreRoot } from './critique-code-report-store.ts'
export { selectVerifiedRepairCandidate } from './critique-code-author-apply.ts'

export type CritiqueCodeLocalRepairInput = {
  cwd?: string
  review_run_id: string
  store_root?: string
  store?: Pick<CritiqueCodeOutcomeStore, 'load'>
  now?: () => Date
  env?: NodeJS.ProcessEnv
  driver?: PiKernelDriver
  specialist_models?: readonly SpecialistModelIdentity[]
  apply_winner?: boolean
  workspaces?: WorkspaceProvider
  agent_root?: string
  portfolio?: {
    run(input: { outcome: CritiqueCodeReviewOutcome; findings: Finding[] }): Promise<RepairPortfolioRun[]>
  }
  on_generation?: (generation: PiProviderGeneration) => void | Promise<void>
}

export type CritiqueCodeAppliedRepair = {
  repair_run_id: string
  selected_candidate_id: string
  result: ApplyFilesToAuthorWorkspaceResult
}

export type CritiqueCodeLocalRepairResult =
  | { kind: 'not_found'; review_run_id: string; limitation: string }
  | { kind: 'not_reviewed'; review_run_id: string; status: CritiqueCodeReviewOutcome['status']; limitation: string }
  | {
      kind: 'no_repairable_findings'
      review_run_id: string
      outcome: CritiqueCodeReviewOutcome
      limitation: string
    }
  | { kind: 'ineligible_findings'; review_run_id: string; limitation: string }
  | { kind: 'stale_capsule'; review_run_id: string; limitation: string }
  | { kind: 'kernel_required'; review_run_id: string; limitation: string }
  | {
      kind: 'portfolio'
      review_run_id: string
      outcome: CritiqueCodeReviewOutcome
      runs: RepairPortfolioRun[]
      applied?: CritiqueCodeAppliedRepair[]
      autofix_packages?: VerifiedAutofixPackage[]
    }

const NONE_PROMOTED = 'none_promoted is not a correctness proof; there is no Repair Portfolio work on this Outcome.'
const KERNEL_REQUIRED = 'Repair Portfolio execution requires a live Pi driver and at least one model (provider key, CRITIQUE_CODE_MODELS, or --models), or an injected portfolio runner.'

export function repairableCritiqueFindings(outcome: CritiqueCodeReviewOutcome): CritiqueCodeFinding[] {
  return (outcome.report?.findings ?? []).filter((item) => item.proof_state === 'PROVEN' || item.proof_state === 'SUPPORTED')
}

function optionalReproduction(value: unknown): unknown {
  if (!value || typeof value !== 'object') return undefined
  return (value as { reproduction?: unknown }).reproduction
}

function sourceReproduction(
  finding: CritiqueCodeFinding,
  report: CritiqueCodeReviewReport,
): Finding['reproduction'] | undefined {
  const reviewCase = report.cases?.find((item) => item.hypothesis.hypothesis_id === finding.hypothesis_id)
  const candidates = [
    optionalReproduction(finding),
    optionalReproduction(reviewCase),
    optionalReproduction(reviewCase?.campaign),
  ]
  const base = {
    id: `f_${finding.hypothesis_id.slice(4)}`,
    fingerprint: `sha256:${createHash('sha256').update(finding.hypothesis_id).digest('hex')}`,
    claim: finding.claim,
    impact: finding.expected_bad_behavior,
    affected_code: finding.affected_code.map((item) => ({
      file: item.path,
      ...(item.start_line ? { start_line: item.start_line } : {}),
      ...(item.end_line ? { end_line: item.end_line } : {}),
      ...(item.symbol ? { symbol: item.symbol } : {}),
    })),
    independent_sources: 1,
    evidence_ids: finding.evidence_ids,
    confidence: 0.7,
    dependencies: [],
  }
  for (const candidate of candidates) {
    const parsed = findingSchema.safeParse({
      ...base,
      rank: 'proven',
      lifecycle: 'PROVEN',
      reproduction: candidate,
    })
    if (parsed.success && parsed.data.reproduction
      && finding.evidence_ids.includes(parsed.data.reproduction.evidence_id)) {
      return parsed.data.reproduction
    }
  }
  return undefined
}

export function toRepairPortfolioFinding(finding: CritiqueCodeFinding, report: CritiqueCodeReviewReport): Finding {
  // The current CritiqueCode outcome contains evidence bindings, not the
  // command/output digest needed for an independent replay. Preserve a fully
  // materialized reproduction when an outcome projection supplies one, but
  // never synthesize it from a proof request or an evidence ID alone.
  const reproduction = sourceReproduction(finding, report)
  const proven = finding.proof_state === 'PROVEN' && reproduction !== undefined
  return findingSchema.parse({
    id: `f_${finding.hypothesis_id.slice(4)}`,
    fingerprint: `sha256:${createHash('sha256').update(finding.hypothesis_id).digest('hex')}`,
    claim: finding.claim,
    impact: finding.expected_bad_behavior,
    affected_code: finding.affected_code.map((item) => ({
      file: item.path,
      ...(item.start_line ? { start_line: item.start_line } : {}),
      ...(item.end_line ? { end_line: item.end_line } : {}),
      ...(item.symbol ? { symbol: item.symbol } : {}),
    })),
    rank: proven ? 'proven' : 'verified',
    independent_sources: 1,
    lifecycle: proven ? 'PROVEN' : 'VERIFIED',
    evidence_ids: finding.evidence_ids,
    ...(reproduction ? { reproduction } : {}),
    confidence: 0.7,
    dependencies: [],
  })
}

async function applyVerifiedWinners(input: {
  runs: RepairPortfolioRun[]
  source_repository: string
  capsule: ChangeCapsule
  workspaces: WorkspaceProvider
  applied: FileAppliedRepairStore
}): Promise<CritiqueCodeAppliedRepair[]> {
  const applied: CritiqueCodeAppliedRepair[] = []
  for (const run of input.runs) {
    const candidate = selectVerifiedRepairCandidate(run)
    if (!candidate) continue
    if (await input.applied.has(run.plan.repair_run_id, candidate.assignment.candidate_id)) {
      throw new Error('Verified repair candidate was already applied to this author workspace.')
    }
    const files = await materializeRepairCandidateFiles({
      source_repository: input.source_repository,
      capsule: input.capsule,
      candidate,
      workspaces: input.workspaces,
    })
    const result = await applyFilesToAuthorWorkspace({
      workspace_root: input.source_repository,
      files,
    })
    await input.applied.record(run.plan.repair_run_id, candidate.assignment.candidate_id)
    applied.push({
      repair_run_id: run.plan.repair_run_id,
      selected_candidate_id: candidate.assignment.candidate_id,
      result,
    })
  }
  return applied
}

/**
 * Loads a stored Review Outcome and runs the Repair Portfolio for promoted
 * Findings. Unproven claims cannot enter the portfolio. This is not the review
 * entry; `runLocalCritiqueCodeReview` remains the only review path.
 */
export async function runLocalCritiqueCodeRepair(input: CritiqueCodeLocalRepairInput): Promise<CritiqueCodeLocalRepairResult> {
  if (!/^review_[A-Za-z0-9_-]{1,128}$/.test(input.review_run_id)) {
    throw new Error('Invalid CritiqueCode review run identity.')
  }
  const now = input.now ?? (() => new Date())
  const env = input.env ?? process.env
  const repositoryRoot = await findRepositoryRoot(input.cwd ?? process.cwd())
  const storeRoot = input.store_root ?? defaultCritiqueCodeStoreRoot(repositoryRoot)
  const store = input.store ?? new FileCritiqueCodeOutcomeStore(storeRoot)
  const outcome = await store.load(input.review_run_id)
  if (!outcome) {
    return {
      kind: 'not_found',
      review_run_id: input.review_run_id,
      limitation: `No stored CritiqueCode Outcome exists for ${input.review_run_id}.`,
    }
  }
  if (outcome.status !== 'reviewed' || !outcome.report) {
    return {
      kind: 'not_reviewed',
      review_run_id: input.review_run_id,
      status: outcome.status,
      limitation: 'Repair requires a reviewed Outcome with a native report.',
    }
  }
  if (outcome.report.status && outcome.report.status !== 'complete') {
    return {
      kind: 'not_reviewed',
      review_run_id: input.review_run_id,
      status: outcome.status,
      limitation: `Repair requires a complete review report; the stored report is ${outcome.report.status}.`,
    }
  }
  const selected = repairableCritiqueFindings(outcome)
  if (selected.length === 0) {
    return {
      kind: 'no_repairable_findings',
      review_run_id: input.review_run_id,
      outcome,
      limitation: outcome.report.conclusion === 'none_promoted'
        ? NONE_PROMOTED
        : 'This Outcome has no PROVEN or SUPPORTED Findings eligible for a Repair Portfolio.',
    }
  }
  const findings: Finding[] = []
  const skipped: string[] = []
  for (const item of selected) {
    try {
      findings.push(toRepairPortfolioFinding(item, outcome.report))
    } catch (error) {
      skipped.push(error instanceof Error ? error.message : String(error))
    }
  }
  if (findings.length === 0) {
    return {
      kind: 'ineligible_findings',
      review_run_id: input.review_run_id,
      limitation: skipped[0] ?? 'This Outcome has no Repair Portfolio-eligible Findings.',
    }
  }

  const capsule = await buildWorkingTreeCapsule({ repositoryRoot })
  if (capsule.digest !== outcome.route.capsule_digest) {
    return {
      kind: 'stale_capsule',
      review_run_id: input.review_run_id,
      limitation: 'Repair Portfolio cannot run against a working tree that no longer matches the reviewed Change Capsule.',
    }
  }

  let close: (() => Promise<void>) | undefined
  let workspaces = input.workspaces
  let runs: RepairPortfolioRun[]
  let applied: CritiqueCodeAppliedRepair[] | undefined
  try {
    if (input.portfolio) {
      runs = await input.portfolio.run({ outcome, findings })
    } else {
      let models: SpecialistModelIdentity[]
      try {
        models = input.specialist_models && input.specialist_models.length > 0
          ? [...input.specialist_models]
          : await resolveHarnessModels({ role: 'review', env })
      } catch (error) {
        return {
          kind: 'kernel_required',
          review_run_id: input.review_run_id,
          limitation: error instanceof Error ? error.message : String(error),
        }
      }
      const driver = await resolveOptionalPiDriver({ driver: input.driver, env })
      if (models.length === 0 || !driver) {
        return {
          kind: 'kernel_required',
          review_run_id: input.review_run_id,
          limitation: KERNEL_REQUIRED,
        }
      }
      const opened = await openLocalCritiqueCodeChecks({
        cwd: repositoryRoot,
        now,
        host_tools: 'discover',
        env,
      })
      const agentRoot = input.agent_root ?? join(tmpdir(), 'critique-code-pi-agent')
      if (!isAbsolute(agentRoot)) {
        return {
          kind: 'kernel_required',
          review_run_id: input.review_run_id,
          limitation: 'Pi agent root must be an absolute controller-owned directory.',
        }
      }
      if (!input.agent_root) await mkdir(agentRoot, { recursive: true })
      const pool = workspaces ? undefined : await createLocalWorktreePool({ env })
      workspaces = workspaces ?? pool
      const kernel = composeCritiqueCodeRepairKernel({
        checks: opened.controller,
        check_runtime: opened.checks.runtime,
        workspaces: workspaces!,
        driver,
        agent_root: agentRoot,
        models,
        manifest: opened.checks.manifest,
        now,
        store_root: storeRoot,
        ...(input.on_generation ? { on_generation: input.on_generation } : {}),
        ...(pool ? { close: () => pool.dispose() } : {}),
      })
      close = kernel.close
      const state = await createCapsuleStateRef({ capsule, repositoryRoot, observedAt: now() })
      runs = await kernel.run({
        outcome,
        findings,
        originals: selected,
        capsule,
        source_repository: repositoryRoot,
        state,
      })
    }

    if (input.apply_winner !== false && workspaces) {
      applied = await applyVerifiedWinners({
        runs,
        source_repository: repositoryRoot,
        capsule,
        workspaces,
        applied: new FileAppliedRepairStore(storeRoot),
      })
    }
  } finally {
    await close?.()
  }

  const autofixPackages = packageVerifiedAutofixes({
    runs,
    originals: selected,
    capsule,
    generatedAt: now().toISOString(),
  })

  return {
    kind: 'portfolio',
    review_run_id: input.review_run_id,
    outcome,
    runs,
    ...(applied && applied.length > 0 ? { applied } : {}),
    ...(autofixPackages.length > 0 ? { autofix_packages: autofixPackages } : {}),
  }
}

function packageVerifiedAutofixes(input: {
  runs: readonly RepairPortfolioRun[]
  originals: readonly CritiqueCodeFinding[]
  capsule: ChangeCapsule
  generatedAt: string
}): VerifiedAutofixPackage[] {
  const byFindingId = new Map(input.originals.map((item) => [`f_${item.hypothesis_id.slice(4)}`, item]))
  const packages: VerifiedAutofixPackage[] = []
  for (const run of input.runs) {
    const candidate = selectVerifiedRepairCandidate(run)
    if (!candidate) continue
    const verification = run.verifications.find((item) => item.candidate_id === candidate.assignment.candidate_id)
    if (!verification || verification.status !== 'verified') continue
    const original = byFindingId.get(run.plan.finding.id) ?? input.originals[0]
    if (!original) continue
    const built = tryBuildVerifiedAutofixPackage({
      finding: original,
      candidate: {
        candidate_id: candidate.assignment.candidate_id,
        status: candidate.status,
        summary: candidate.summary,
        patch: candidate.patch,
        patch_digest: candidate.patch_digest,
        touched_paths: candidate.changed_paths,
      },
      verification: {
        status: verification.status,
        checks: verification.checks.map((check) => ({
          check_id: check.check_id,
          kind: check.kind,
          status: check.status,
          evidence_ids: check.evidence_ids,
        })),
        falsification_attempts: verification.falsification_attempts,
        completed_at: verification.completed_at,
      },
      base_ref: input.capsule.base_ref,
      base_sha: input.capsule.base_sha,
      base_digest: input.capsule.digest,
      generated_at: input.generatedAt,
    })
    if (built.ok) packages.push(built.package)
  }
  return packages
}
