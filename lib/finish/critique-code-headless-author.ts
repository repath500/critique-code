import { CRITIQUE_CODE_VERSION } from './critique-code-version.ts'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, resolve } from 'node:path'

import { authorExpectedEffectSchema, type AuthorExpectedEffect, type AuthorRequirementValidation, type AuthorSessionRecord, type CapabilityManifest, type SpecialistModelIdentity } from '@critique/protocol'

import { buildWorkingTreeCapsule } from '../change-capsule/index.ts'
import { isReadOnlyQuestion } from './author-engine/conversation-intake.ts'
import { compileAuthorTask } from './author-engine/task-compiler.ts'
import { runLocalCritiqueCodeAuthor, type CritiqueCodeLocalAuthorResult } from './critique-code-local-author.ts'
import { parseCritiqueCodeModels } from './critique-code-kernel.ts'
import type { PiCheckLedgerEntry } from './pi-check-tool.ts'
import type { PiKernelDriver, PiProviderGeneration } from './pi-session-harness.ts'
import type { AuthorPlanRecord, PlanRiskSignal } from './author-engine/plan-controller.ts'
import type { AuthorValidationExecution, AuthorValidationStep } from './author-engine/validation-scheduler.ts'
import { FileSessionOpsStore, type CostEntry } from './critique-code-session-ops.ts'
import { defaultCritiqueCodeStoreRoot } from './critique-code-report-store.ts'

export type HeadlessAuthorTask = {
  repository_root: string
  intent: string
  acceptance_criteria?: string[]
  constraints?: string[]
  expected_effect?: AuthorExpectedEffect
  model?: string
  author_models?: SpecialistModelIdentity[]
  budgets?: {
    max_writes?: number
    max_creates?: number
    max_turns?: number
    max_review_cycles?: number
    max_repair_attempts_per_finding?: number
    timeout_ms?: number
  }
  store_root?: string
}

export type HeadlessAuthorArtifact = {
  schema_version: 'critique.author-headless-result.v1'
  harness: { package: '@critiquedotsh/harness'; version: string; commit?: string }
  task: HeadlessAuthorTask
  initial_workspace_digest?: `sha256:${string}`
  final_workspace_digest?: `sha256:${string}`
  compiled_requirements: ReturnType<typeof compileAuthorTask>['requirements']
  phase_history: AuthorSessionRecord['phase_history']
  plan?: AuthorPlanRecord
  risk_signals: PlanRiskSignal[]
  checks: PiCheckLedgerEntry[]
  scheduled_validations: AuthorValidationExecution[]
  requirement_validations: AuthorRequirementValidation[]
  regressions: unknown[]
  reviews: unknown[]
  repairs: unknown[]
  costs: CostEntry[]
  generations: PiProviderGeneration[]
  generation_accounting: { complete: boolean; rows: PiProviderGeneration[] }
  patch: { changed_paths: string[]; files: number }
  termination: 'complete' | 'blocked' | 'timeout' | 'budget' | 'model_error' | 'infrastructure_error' | 'incomplete'
  completion_basis: 'verified' | 'user_override' | 'blocked' | 'not_applicable' | 'unverified'
  result: CritiqueCodeLocalAuthorResult
  limitations: string[]
}


function classify(result: CritiqueCodeLocalAuthorResult): HeadlessAuthorArtifact['termination'] {
  if (result.kind === 'kernel_required') return 'infrastructure_error'
  if (result.finalization === 'complete') return 'complete'
  if (result.finalization === 'blocked') return 'blocked'
  const limitations = [result.limitation, ...(result.validation_limitations ?? [])].filter(Boolean).join(' ')
  if (/timeout|timed out/i.test(limitations)) return 'timeout'
  if (/budget|turn limit/i.test(limitations)) return 'budget'
  return 'incomplete'
}

/**
 * Non-interactive adapter for the same controller-backed author loop. It
 * drives the interactive surface with explicit task lines, then emits an
 * auditable artifact even when the provider or review fails.
 */
export async function runHeadlessAuthor(input: {
  task: HeadlessAuthorTask
  env?: NodeJS.ProcessEnv
  driver?: PiKernelDriver
  review?: typeof import('./critique-code-local-session.ts').runLocalCritiqueCodeReview
  manifest?: CapabilityManifest
  checks?: import('./pi-check-tool.ts').CheckRequestController
  differential?: (request: import('@critique/protocol').CheckRequest, step: AuthorValidationStep) => Promise<{
    status: 'compared' | 'inconclusive'
    regressions?: readonly string[]
    limitations?: readonly string[]
  }>
  now?: () => Date
}): Promise<HeadlessAuthorArtifact> {
  const task = {
    ...input.task,
    acceptance_criteria: [...(input.task.acceptance_criteria ?? [])],
    constraints: [...(input.task.constraints ?? [])],
    expected_effect: authorExpectedEffectSchema.parse(input.task.expected_effect ?? 'mutation_required'),
  }
  const modelPolicyLimitations: string[] = []
  let resolvedAuthorModels = task.author_models
  if ((!resolvedAuthorModels || resolvedAuthorModels.length === 0) && task.model) {
    try {
      resolvedAuthorModels = parseCritiqueCodeModels(task.model)
    } catch (error) {
      // Keep the task artifact useful even when model policy is malformed; the
      // local adapter will return an explicit kernel/infrastructure result.
      resolvedAuthorModels = []
      modelPolicyLimitations.push(`The requested author model policy could not be parsed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const now = input.now ?? (() => new Date())
  const storeRoot = task.store_root ?? defaultCritiqueCodeStoreRoot(task.repository_root)
  const silent = { write(_chunk: string) {} }
  // Capture before any driver/provider code runs. If local session creation
  // fails before it persists its own baseline, the artifact must never relabel
  // a post-failure state as the initial repository state.
  let initial: `sha256:${string}` | undefined
  const compiled = compileAuthorTask({
    intent: task.intent,
    acceptance_criteria: task.acceptance_criteria,
    constraints: task.constraints,
    expected_effect: task.expected_effect,
  })
  const turns = Math.max(1, Math.min(task.budgets?.max_turns ?? 8, 64))
  const readOnly = !task.expected_effect && !task.acceptance_criteria?.length && isReadOnlyQuestion(task.intent)
  const lines = readOnly ? [task.intent] : [task.intent, ...Array.from({ length: Math.max(0, turns - 1) }, () => 'Continue from the controller context and finish the implementation.'), '/done']
  const ops = new FileSessionOpsStore(storeRoot)
  await ops.load()
  const priorCostKeys = new Set(ops.state().costs.map((entry) => `${entry.call_id ?? ''}:${entry.at}:${entry.input_tokens}:${entry.output_tokens}`))
  let result: CritiqueCodeLocalAuthorResult
  const limitations: string[] = [...modelPolicyLimitations]
  try {
    initial = (await buildWorkingTreeCapsule({ repositoryRoot: task.repository_root })).digest
  } catch (error) {
    limitations.push(`Initial workspace capture failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    result = await runLocalCritiqueCodeAuthor({
      cwd: task.repository_root,
      env: input.env,
      ...(input.driver ? { driver: input.driver } : {}),
      ...(input.review ? { review: input.review } : {}),
      ...(input.manifest ? { manifest: input.manifest } : {}),
      ...(input.checks ? { checks: input.checks } : {}),
      ...(input.differential ? { differential: input.differential } : {}),
      intent: task.intent,
      acceptance_criteria: task.acceptance_criteria,
      constraints: task.constraints,
      expected_effect: task.expected_effect,
      ...(task.budgets?.max_writes === undefined && task.budgets?.max_creates === undefined ? {} : {
        write_budget: {
          max_writes: task.budgets?.max_writes ?? 40,
          max_creates: task.budgets?.max_creates ?? 20,
        },
      }),
      lines,
      now,
      stdout: silent,
      stderr: silent,
      ...(resolvedAuthorModels && resolvedAuthorModels.length > 0 ? { author_models: resolvedAuthorModels, specialist_models: resolvedAuthorModels } : {}),
      ...(task.store_root ? { store_root: task.store_root } : {}),
      timeout_ms: task.budgets?.timeout_ms,
      total_timeout_ms: task.budgets?.timeout_ms,
      cycle_budget: {
        max_author_turns: turns,
        ...(task.budgets?.max_review_cycles ? { max_review_cycles: task.budgets.max_review_cycles } : {}),
        ...(task.budgets?.max_repair_attempts_per_finding ? { max_repair_attempts_per_finding: task.budgets.max_repair_attempts_per_finding } : {}),
      },
      scheduled_validation: true,
    })
  } catch (error) {
    limitations.push(error instanceof Error ? error.message : String(error))
    result = { kind: 'session_ended', reason: 'exit', finalization: 'incomplete', limitation: limitations[0] }
  }
  const session = result.kind === 'session_ended' ? result.session : undefined
  let final: `sha256:${string}` | undefined = session?.current_workspace_digest as `sha256:${string}` | undefined
  let changedPaths: string[] = session?.changed_paths ? [...session.changed_paths] : []
  initial = (session?.initial_workspace_digest as `sha256:${string}` | undefined) ?? initial
  {
    try {
      const capsule = await buildWorkingTreeCapsule({ repositoryRoot: task.repository_root })
      final = capsule.digest
      changedPaths = [...capsule.changed_paths]
    } catch (error) {
      limitations.push(`Final workspace capture failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  await ops.load()
  const costs = ops.state().costs.filter((entry) => !priorCostKeys.has(`${entry.call_id ?? ''}:${entry.at}:${entry.input_tokens}:${entry.output_tokens}`))
  const generations = result.kind === 'session_ended'
    ? (result.generations ?? [])
    : []
  const generationRows = generations.length > 0
    ? generations
    : costs.filter((entry) => entry.source === 'author' && entry.call_id).map((entry): PiProviderGeneration => ({
      call_id: entry.call_id as `picall_${string}`,
      session_id: 'unknown',
      phase: entry.phase ?? 'author',
      provider: entry.model.split('/')[0] ?? 'unknown',
      model: entry.model,
      ...(entry.provider_generation_id ? { provider_generation_id: entry.provider_generation_id } : {}),
      request_started_at: entry.at,
      response_completed_at: entry.at,
      usage: {
        input_tokens: entry.input_tokens,
        output_tokens: entry.output_tokens,
        reasoning_tokens: 0,
        ...(entry.cost_usd === undefined ? {} : { cost_usd: entry.cost_usd }),
      },
      source: entry.accounting === 'reconciled' ? 'provider_response' : 'local_fallback',
      accounting: entry.accounting ?? 'unreconciled',
    }))
  const authoritativeGenerations = generationRows.length > 0 && generationRows.every((row) => row.accounting === 'reconciled'
    && Boolean(row.provider_generation_id)
    && row.source !== 'local_fallback')
  if (generationRows.length === 0) limitations.push('No provider generation records were captured; usage and cost are unavailable for this run.')
  else if (!authoritativeGenerations) limitations.push('At least one provider generation lacks an authoritative provider identity/receipt; cost is unavailable as a complete benchmark metric.')
  const validations = session?.requirements.flatMap((requirement) => requirement.validations) ?? []
  const artifact: HeadlessAuthorArtifact = {
    schema_version: 'critique.author-headless-result.v1',
    harness: { package: '@critiquedotsh/harness', version: CRITIQUE_CODE_VERSION, commit: process.env.CRITIQUE_CODE_COMMIT },
    task,
    ...(initial ? { initial_workspace_digest: initial } : {}),
    ...(final ? { final_workspace_digest: final } : {}),
    compiled_requirements: compiled.requirements,
    phase_history: session?.phase_history ?? [],
    ...(result.kind === 'session_ended' && result.plan ? { plan: result.plan } : {}),
    risk_signals: result.kind === 'session_ended' ? (result.risk_signals ?? []) : [],
    checks: result.kind === 'session_ended' ? (result.checks ?? []) : [],
    requirement_validations: validations,
    regressions: result.kind === 'session_ended' ? (result.regressions ?? []) : [],
    scheduled_validations: result.kind === 'session_ended' ? (result.scheduled_validations ?? []) : [],
    reviews: result.kind === 'session_ended' ? (result.reviews ?? (result.last_review ? [result.last_review] : [])) : [],
    repairs: result.kind === 'session_ended' ? (result.repairs ?? []) : [],
    generations: generationRows,
    costs,
    generation_accounting: { complete: authoritativeGenerations, rows: generationRows },
    patch: { changed_paths: changedPaths, files: changedPaths.length },
    termination: classify(result),
    completion_basis: result.kind === 'session_ended'
      ? result.completion_basis ?? (readOnly && result.finalization === 'complete' ? 'not_applicable' : 'unverified')
      : 'unverified',
    result,
    limitations: [...new Set([
      ...(result.kind === 'session_ended' && result.limitation ? [result.limitation] : []),
      ...(result.kind === 'session_ended' ? (result.validation_limitations ?? []) : []),
      ...limitations,
    ])],
  }
  return artifact
}

export async function runHeadlessAuthorFromFiles(input: {
  task_path: string
  result_path: string
  cwd?: string
  env?: NodeJS.ProcessEnv
  driver?: PiKernelDriver
  now?: () => Date
}): Promise<HeadlessAuthorArtifact> {
  const parsed = JSON.parse(await readFile(input.task_path, 'utf8')) as HeadlessAuthorTask
  const task = {
    ...parsed,
    repository_root: isAbsolute(parsed.repository_root)
      ? parsed.repository_root
      : resolve(input.cwd ?? process.cwd(), parsed.repository_root),
  }
  const artifact = await runHeadlessAuthor({ ...input, task })
  const resultPath = isAbsolute(input.result_path)
    ? input.result_path
    : resolve(input.cwd ?? process.cwd(), input.result_path)
  await mkdir(dirname(resultPath), { recursive: true, mode: 0o700 })
  await writeFile(resultPath, `${JSON.stringify(artifact)}\n`, { encoding: 'utf8', mode: 0o600 })
  return artifact
}

export function headlessArtifactDigest(artifact: HeadlessAuthorArtifact): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(JSON.stringify(artifact)).digest('hex')}`
}
