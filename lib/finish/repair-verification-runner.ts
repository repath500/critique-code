import { createHash } from 'node:crypto'

import {
  checkExecutionResultSchema,
  checkProofSemanticsSchema,
  checkRequestSchema,
  repairCandidateRecordSchema,
  repairPortfolioPlanSchema,
  repairVerificationKindSchema,
  toolObservationSchema,
  type CheckCapabilityId,
  type CheckRequest,
  type RepairCandidateRecord,
  type RepairPortfolioPlan,
  type RepairVerificationKind,
  type ToolObservation,
} from '@critique/protocol'

import { redactCapsuleText } from '../change-capsule/index.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'
import type { RepairVerificationRunner } from './pi-repair-portfolio.ts'
import type { WorkspaceLease } from './runtime-providers.ts'

export type RepairVerificationRecipe = {
  kind: RepairVerificationKind
  request: Omit<CheckRequest, 'schema_version' | 'request_id'>
}

export interface RepairVerificationRecipeBook {
  resolve(input: {
    portfolio: RepairPortfolioPlan
    candidate: RepairCandidateRecord
    workspace: WorkspaceLease
    kind: RepairVerificationKind
  }): Promise<RepairVerificationRecipe | undefined> | RepairVerificationRecipe | undefined
}

export interface RepairCheckControllerFactory {
  create(input: {
    workspace: WorkspaceLease
    portfolio: RepairPortfolioPlan
    candidate: RepairCandidateRecord
  }): CheckRequestController
}

export type ControllerOwnedRepairVerificationOptions = {
  recipes: RepairVerificationRecipeBook
  checks: RepairCheckControllerFactory
  now?: () => Date
}

const order: Record<RepairVerificationKind, number> = {
  secret_scan: 0,
  original_reproduction: 1,
  focused_test: 2,
  nearby_regression: 3,
  contract_compatibility: 3,
  exploit_reproduction: 3,
  changed_line_coverage: 4,
  mutation: 5,
  falsification: 6,
}

const allowedCapabilities: Record<RepairVerificationKind, ReadonlySet<CheckCapabilityId>> = {
  original_reproduction: new Set(['test.focused', 'browser.probe', 'browser.test']),
  focused_test: new Set(['test.focused', 'browser.test']),
  nearby_regression: new Set(['test.focused', 'test.project', 'browser.test']),
  changed_line_coverage: new Set(['coverage.changed']),
  mutation: new Set(['mutation.changed']),
  contract_compatibility: new Set(['contract.openapi', 'contract.protobuf', 'contract.graphql']),
  exploit_reproduction: new Set(['test.focused', 'browser.probe', 'browser.test']),
  secret_scan: new Set(['scan.secrets']),
  falsification: new Set(['test.focused', 'browser.probe', 'browser.test']),
}

const allowedOperations: Record<RepairVerificationKind, ReadonlySet<CheckRequest['operation']>> = {
  original_reproduction: new Set(['reproduce', 'run']),
  focused_test: new Set(['run', 'reproduce']),
  nearby_regression: new Set(['run']),
  changed_line_coverage: new Set(['measure']),
  mutation: new Set(['measure']),
  contract_compatibility: new Set(['compare']),
  exploit_reproduction: new Set(['reproduce']),
  secret_scan: new Set(['scan']),
  falsification: new Set(['reproduce']),
}

function hash(prefix: 'chkreq' | 'ev', input: unknown): string {
  return `${prefix}_${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex').slice(0, 24)}`
}

function contentDigest(value: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function safeLimitation(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return redactCapsuleText(raw).text.trim().slice(0, 2_000) || 'The verification check failed without a usable diagnostic.'
}

function dependencies(kind: RepairVerificationKind, required: ReadonlySet<RepairVerificationKind>): RepairVerificationKind[] {
  const result: RepairVerificationKind[] = []
  if (kind !== 'secret_scan' && required.has('secret_scan')) result.push('secret_scan')
  if (!['secret_scan', 'original_reproduction'].includes(kind) && required.has('original_reproduction')) {
    result.push('original_reproduction')
  }
  if (kind === 'changed_line_coverage' && required.has('focused_test')) result.push('focused_test')
  if (kind === 'mutation' && required.has('changed_line_coverage')) result.push('changed_line_coverage')
  if (kind === 'falsification' && required.has('nearby_regression')) result.push('nearby_regression')
  return [...new Set(result)]
}

function validateRecipe(recipe: RepairVerificationRecipe, expectedKind: RepairVerificationKind): RepairVerificationRecipe {
  const kind = repairVerificationKindSchema.parse(recipe.kind)
  if (kind !== expectedKind) throw new Error(`Recipe book returned ${kind} for required ${expectedKind}.`)
  const request = checkRequestSchema.parse({
    schema_version: 'critique.check-request.v1',
    request_id: 'chkreq_recipe_validation',
    ...recipe.request,
  })
  if (!allowedCapabilities[kind].has(request.capability)) {
    throw new Error(`${kind} cannot use Check capability ${request.capability}.`)
  }
  if (!allowedOperations[kind].has(request.operation)) {
    throw new Error(`${kind} cannot use Check operation ${request.operation}.`)
  }
  const { schema_version: _schemaVersion, request_id: _requestId, ...intent } = request
  return { kind, request: intent }
}

function normalizeOutcome(raw: CheckRequestOutcome): CheckRequestOutcome {
  const result = checkExecutionResultSchema.parse(raw.result)
  const observations = raw.observations.map((item) => toolObservationSchema.parse(item))
  if (observations.some((item) => item.check_id !== result.check_id)) {
    throw new Error('Repair verification received an Observation for a different Check.')
  }
  return {
    result,
    observations,
    proof_semantics: checkProofSemanticsSchema.parse(raw.proof_semantics),
    assessment: {
      binding: raw.assessment.binding,
      evidence_eligible: Boolean(raw.assessment.evidence_eligible),
      maximum_strength: raw.assessment.maximum_strength,
      limitations: raw.assessment.limitations.map((item) => String(item).slice(0, 2_000)),
    },
  }
}

type Evaluation = { status: 'passed' | 'failed' | 'unavailable'; metric?: number; limitation?: string }

function regionalMetric(
  observations: readonly ToolObservation[],
  request: CheckRequest,
  kind: 'coverage' | 'mutation',
): { observations: ToolObservation[]; missing: string[] } {
  const relevant = observations.filter((item) => item.kind === kind)
  const missing = request.target.regions.filter((region) => !relevant.some((item) =>
    item.path === region.path && item.start_line === region.start_line && item.end_line === region.end_line))
    .map((region) => `${region.path}:${region.start_line}-${region.end_line}`)
  return { observations: relevant, missing }
}

function evaluate(kind: RepairVerificationKind, request: CheckRequest, outcome: CheckRequestOutcome): Evaluation {
  if (outcome.result.status !== 'completed') {
    return { status: 'unavailable', limitation: `Check Runtime ended with ${outcome.result.status}; resume after restoring the declared capability.` }
  }
  if (outcome.assessment.binding !== 'valid' || !outcome.assessment.evidence_eligible) {
    return {
      status: 'unavailable',
      limitation: [...outcome.assessment.limitations, 'Check Runtime did not produce evidence-eligible, validly bound output.'].join(' ').slice(0, 2_000),
    }
  }
  const exitCode = outcome.result.exit_code!
  if (kind === 'changed_line_coverage') {
    const regional = regionalMetric(outcome.observations, request, 'coverage')
    if (request.target.regions.length === 0 || regional.missing.length > 0 || regional.observations.length === 0) {
      return { status: 'unavailable', limitation: `Coverage did not instrument every changed region${regional.missing.length ? `: ${regional.missing.join(', ')}` : '.'}`.slice(0, 2_000) }
    }
    const uncovered = regional.observations.reduce((sum, item) => sum + Number(item.metadata.uncovered ?? 0), 0)
    const instrumented = regional.observations.reduce((sum, item) => sum + Number(item.metadata.instrumented ?? 0), 0)
    if (!Number.isFinite(instrumented) || instrumented <= 0) return { status: 'unavailable', limitation: 'Coverage reported no instrumented changed-region units.' }
    return { status: exitCode === 0 && uncovered === 0 ? 'passed' : 'failed', metric: ((instrumented - uncovered) / instrumented) * 100 }
  }
  if (kind === 'mutation') {
    const regional = regionalMetric(outcome.observations, request, 'mutation')
    if (request.target.regions.length === 0 || regional.missing.length > 0 || regional.observations.length === 0) {
      return { status: 'unavailable', limitation: `Mutation testing did not assess every changed region${regional.missing.length ? `: ${regional.missing.join(', ')}` : '.'}`.slice(0, 2_000) }
    }
    const assessed = regional.observations.reduce((sum, item) => sum + Number(item.metadata.assessed ?? 0), 0)
    const killed = regional.observations.reduce((sum, item) => sum + Number(item.metadata.killed ?? 0), 0)
    const weak = regional.observations.reduce((sum, item) =>
      sum + Number(item.metadata.survived ?? 0) + Number(item.metadata.no_coverage ?? 0), 0)
    if (!Number.isFinite(assessed) || assessed <= 0) return { status: 'unavailable', limitation: 'Mutation testing reported no assessed changed-region mutants.' }
    return { status: exitCode === 0 && weak === 0 ? 'passed' : 'failed', metric: (killed / assessed) * 100 }
  }
  const material = outcome.observations.filter((item) => item.severity !== 'info')
  if (kind === 'secret_scan') {
    const secrets = material.filter((item) => item.kind === 'secret')
    return { status: exitCode === 0 && secrets.length === 0 ? 'passed' : 'failed', metric: secrets.length }
  }
  if (kind === 'contract_compatibility') {
    const breaks = outcome.observations.filter((item) => item.kind === 'contract_change'
      && ['error', 'critical'].includes(item.severity))
    return { status: exitCode === 0 && breaks.length === 0 ? 'passed' : 'failed', metric: breaks.length }
  }
  if (['original_reproduction', 'exploit_reproduction', 'falsification'].includes(kind)) {
    if (outcome.proof_semantics === 'reproduction_probe') return { status: exitCode === 1 ? 'passed' : 'failed' }
    if (outcome.proof_semantics === 'repository_test') return { status: exitCode === 0 ? 'passed' : 'failed' }
    return { status: 'unavailable', limitation: `${kind} requires repository_test or reproduction_probe semantics.` }
  }
  if (outcome.proof_semantics !== 'repository_test') {
    return { status: 'unavailable', limitation: `${kind} requires repository_test semantics.` }
  }
  return { status: exitCode === 0 ? 'passed' : 'failed' }
}

/**
 * Repair-verification Module. It owns ordering, dependency gates, Check Runtime
 * dispatch, state binding, pass criteria, and Evidence identity. Pi supplies a
 * blind falsification strategy, but never decides whether a repair is fixed.
 */
export class ControllerOwnedRepairVerificationRunner implements RepairVerificationRunner {
  readonly #recipes: RepairVerificationRecipeBook
  readonly #checks: RepairCheckControllerFactory
  readonly #now: () => Date

  constructor(options: ControllerOwnedRepairVerificationOptions) {
    this.#recipes = options.recipes
    this.#checks = options.checks
    this.#now = options.now ?? (() => new Date())
  }

  async verify(input: Parameters<RepairVerificationRunner['verify']>[0]): ReturnType<RepairVerificationRunner['verify']> {
    const portfolio = repairPortfolioPlanSchema.parse(input.portfolio)
    const candidate = repairCandidateRecordSchema.parse(input.candidate)
    if (candidate.status !== 'completed' || !candidate.patch_state_digest) throw new Error('Only a completed, state-bound candidate can be verified.')
    if (candidate.assignment.candidate_id !== input.candidate.assignment.candidate_id) throw new Error('Repair candidate identity changed during validation.')
    const required = input.required_checks.map((kind) => repairVerificationKindSchema.parse(kind))
    if (new Set(required).size !== required.length) throw new Error('Repair verification kinds must be unique.')
    if (canonicalCritiqueJson(required) !== canonicalCritiqueJson(portfolio.required_verification)) {
      throw new Error('Repair verification request does not match the controller Portfolio plan.')
    }
    const controller = this.#checks.create({ workspace: input.workspace, portfolio, candidate })
    const startedAt = this.#now().getTime()
    const requiredSet = new Set(required)
    const statuses = new Map<RepairVerificationKind, Evaluation['status']>()
    const checks: Awaited<ReturnType<RepairVerificationRunner['verify']>>['checks'] = []
    const sorted = [...required].sort((left, right) => order[left] - order[right] || left.localeCompare(right))

    for (const kind of sorted) {
      const blockedBy = dependencies(kind, requiredSet).filter((dependency) => statuses.get(dependency) !== 'passed')
      if (blockedBy.length > 0) {
        statuses.set(kind, 'unavailable')
        checks.push({ kind, status: 'unavailable', evidence_ids: [], limitation: `Resume ${kind} after prerequisite checks pass: ${blockedBy.join(', ')}.` })
        continue
      }
      if (this.#now().getTime() - startedAt >= input.timeout_ms) {
        statuses.set(kind, 'unavailable')
        checks.push({ kind, status: 'unavailable', evidence_ids: [], limitation: `Verification budget expired before ${kind}; resume this exact check against the same patch state.` })
        continue
      }
      let recipe: RepairVerificationRecipe | undefined
      try {
        const rawRecipe = await this.#recipes.resolve({ portfolio, candidate, workspace: input.workspace, kind })
        recipe = rawRecipe ? validateRecipe(rawRecipe, kind) : undefined
      } catch (error) {
        statuses.set(kind, 'unavailable')
        checks.push({ kind, status: 'unavailable', evidence_ids: [], limitation: `Invalid ${kind} recipe: ${safeLimitation(error)}` })
        continue
      }
      if (!recipe) {
        statuses.set(kind, 'unavailable')
        checks.push({ kind, status: 'unavailable', evidence_ids: [], limitation: `No declarative ${kind} recipe is available for this repository state.` })
        continue
      }
      const request = checkRequestSchema.parse({
        schema_version: 'critique.check-request.v1',
        request_id: hash('chkreq', {
          portfolio_id: portfolio.portfolio_id,
          candidate_id: candidate.assignment.candidate_id,
          patch_state_digest: candidate.patch_state_digest,
          recipe,
        }),
        ...recipe.request,
      })
      let baseline: NonNullable<Awaited<ReturnType<RepairVerificationRunner['verify']>>['checks'][number]['baseline']> | undefined
      if (kind === 'original_reproduction' && portfolio.original_reproduction) {
        const reference = portfolio.original_reproduction
        const baselineWorkspace = input.baseline_workspace
        const testId = request.target.test_ids.length === 1 ? request.target.test_ids[0] : undefined
        const recipeIdentity = testId ? contentDigest(canonicalCritiqueJson({ kind: 'test_id', value: testId })) : undefined
        if (!baselineWorkspace || recipeIdentity !== reference.recipe_identity_digest) {
          statuses.set(kind, 'unavailable')
          checks.push({
            kind,
            status: 'unavailable',
            evidence_ids: [],
            limitation: !baselineWorkspace
              ? 'The frozen original reproduction could not be replayed because no defective-state workspace was available.'
              : 'The original reproduction recipe no longer matches the controller-frozen recipe identity.',
          })
          continue
        }
        const baselineRequest = checkRequestSchema.parse({
          ...request,
          request_id: hash('chkreq', {
            portfolio_id: portfolio.portfolio_id,
            baseline_state_digest: reference.baseline_state_digest,
            recipe,
          }),
        })
        try {
          const baselineController = this.#checks.create({ workspace: baselineWorkspace, portfolio, candidate })
          const baselineOutcome = normalizeOutcome(await baselineController.execute(baselineRequest))
          const baselineOutputDigest = contentDigest(baselineOutcome.result.output_summary)
          const baselineValid = baselineOutcome.result.status === 'completed'
            && baselineOutcome.assessment.binding === 'valid'
            && baselineOutcome.assessment.evidence_eligible
            && baselineOutcome.result.state.tree_digest === reference.baseline_state_digest
            && baselineOutcome.result.attestation.workspace_state_digest === reference.baseline_state_digest
            && baselineOutcome.result.exit_code === reference.baseline_exit_code
            && baselineOutputDigest === reference.baseline_output_digest
          if (!baselineValid) {
            statuses.set(kind, 'unavailable')
            checks.push({ kind, status: 'unavailable', evidence_ids: [], limitation: 'The frozen reproduction did not reproduce the recorded defective-state result under current bindings.' })
            continue
          }
          baseline = {
            request_id: baselineRequest.request_id,
            runtime_check_id: baselineOutcome.result.check_id,
            proof_semantics: baselineOutcome.proof_semantics,
            repository_state_digest: reference.baseline_state_digest,
            exit_code: baselineOutcome.result.exit_code!,
            output_digest: baselineOutputDigest,
            evidence_id: reference.evidence_id,
          }
        } catch (error) {
          statuses.set(kind, 'unavailable')
          checks.push({ kind, status: 'unavailable', evidence_ids: [], limitation: `Unable to replay the defective-state reproduction: ${safeLimitation(error)}` })
          continue
        }
      }
      try {
        const outcome = normalizeOutcome(await controller.execute(request))
        if (outcome.result.state.tree_digest !== candidate.patch_state_digest
          || outcome.result.attestation.workspace_state_digest !== candidate.patch_state_digest) {
          throw new Error('Check Runtime result is not bound to the exact candidate patch state.')
        }
        const evaluation = evaluate(kind, request, outcome)
        statuses.set(kind, evaluation.status)
        if (evaluation.status === 'unavailable') {
          checks.push({ kind, status: 'unavailable', evidence_ids: [], limitation: evaluation.limitation ?? `The ${kind} check was inconclusive.` })
          continue
        }
        const evidenceId = hash('ev', {
          portfolio_id: portfolio.portfolio_id,
          candidate_id: candidate.assignment.candidate_id,
          patch_state_digest: candidate.patch_state_digest,
          kind,
          request_id: request.request_id,
          check_id: outcome.result.check_id,
          status: evaluation.status,
          observation_fingerprints: outcome.observations.map((item) => item.fingerprint).sort(),
        })
        checks.push({
          kind,
          status: evaluation.status,
          request_id: request.request_id,
          runtime_check_id: outcome.result.check_id,
          proof_semantics: outcome.proof_semantics,
          evidence_ids: [evidenceId],
          ...(baseline ? { baseline } : {}),
          ...(evaluation.metric === undefined ? {} : { metric: evaluation.metric }),
          ...(evaluation.status === 'failed' ? { limitation: `${kind} did not satisfy its controller-owned pass criteria.` } : {}),
        })
      } catch (error) {
        statuses.set(kind, 'unavailable')
        checks.push({ kind, status: 'unavailable', evidence_ids: [], limitation: `Unable to execute ${kind}: ${safeLimitation(error)}` })
      }
    }
    return {
      checks,
      limitations: checks.filter((item) => item.status === 'unavailable').map((item) => item.limitation!).slice(0, 20),
    }
  }
}

/** Immutable recipe book for controller-compiled repository verification plans. */
export class StaticRepairVerificationRecipeBook implements RepairVerificationRecipeBook {
  readonly #recipes: ReadonlyMap<RepairVerificationKind, RepairVerificationRecipe>

  constructor(recipes: readonly RepairVerificationRecipe[]) {
    const parsed = recipes.map((recipe) => validateRecipe(recipe, recipe.kind))
    if (new Set(parsed.map((item) => item.kind)).size !== parsed.length) throw new Error('Repair verification recipes must be unique by kind.')
    this.#recipes = new Map(parsed.map((item) => [item.kind, structuredClone(item)]))
  }

  resolve(input: { kind: RepairVerificationKind }): RepairVerificationRecipe | undefined {
    const recipe = this.#recipes.get(input.kind)
    return recipe ? structuredClone(recipe) : undefined
  }
}
