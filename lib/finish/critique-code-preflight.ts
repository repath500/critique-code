import { operationByCapability } from './check-capability-operation.ts'
import { createHash } from 'node:crypto'

import {
  capabilityManifestSchema,
  checkExecutionResultSchema,
  checkProofSemanticsSchema,
  checkRequestSchema,
  critiqueCodePhasedPreflightSchema,
  critiqueCodeReviewRouteSchema,
  toolObservationSchema,
  type CapabilityManifest,
  type CheckBudgetClass,
  type CheckCapabilityId,
  type CheckRequest,
  type CritiqueCodePhasedPreflight,
  type CritiqueCodePreflight,
  type CritiqueCodePreflightCheck,
  type CritiqueCodePreflightPhase,
  type CritiqueCodeReviewRoute,
  type RepositoryProjectCapability,
} from '@critique/protocol'

import { changeCapsuleSchema, redactCapsuleText, type ChangeCapsule } from '../change-capsule/index.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'
import { verifyCritiqueCodeReviewRoute } from './review-spend-router.ts'
import { runCheckDag, type CheckDagNodeResult } from './check-dag-runner.ts'

export type CritiqueCodePreflightControllerOptions = {
  checks: CheckRequestController
  now?: () => Date
  /** Maximum concurrently executing non-gate precheck scopes. Default 4. */
  concurrency?: number
}

export type RunCritiqueCodePreflightInput = {
  route: CritiqueCodeReviewRoute
  capsule: ChangeCapsule
  capability_manifest?: CapabilityManifest
}

/**
 * Result of {@link CritiqueCodePreflightController.runSplit}. `gatePreflight`
 * resolves as soon as the blocking gate (secret scanning) settles. When the
 * gate allows model spend it is a `gate_only` record and `advisoryComplete`
 * settles with the `complete` record once advisory checks finish; otherwise
 * both carry the same complete, blocked record.
 */
export type CritiqueCodePreflightSplit = {
  gatePreflight: CritiqueCodePhasedPreflight
  advisoryComplete: Promise<CritiqueCodePhasedPreflight>
}

/** The Preflight Seam consumed by review sessions; `runSplit` is optional. */
export type CritiqueCodePreflightRunner = {
  run(input: RunCritiqueCodePreflightInput): Promise<CritiqueCodePreflight>
  runSplit?(input: RunCritiqueCodePreflightInput): Promise<CritiqueCodePreflightSplit>
}

type PreflightRequirement = CritiqueCodeReviewRoute['prechecks'][number]
type PreflightScope = ReturnType<typeof scopesFor>[number]
type PreflightUnit = { id: string; requirement_index: number; requirement: PreflightRequirement; scope?: PreflightScope }
type PreflightUnitResult = CheckDagNodeResult<PreflightUnit, CritiqueCodePreflightCheck>

const GATE_BLOCKED_LIMITATION = 'Secret scanning blocked downstream deterministic preflight spend.'

function isGateRequirement(requirement: PreflightRequirement): boolean {
  return requirement.capability === 'scan.secrets' || requirement.importance === 'blocking'
}



function budgetClass(capability: CheckCapabilityId): CheckBudgetClass {
  if (['scan.dataflow', 'performance.benchmark'].includes(capability)) return 'deep'
  if (['test.project', 'browser.test'].includes(capability) || capability.startsWith('contract.')) return 'focused'
  return 'light'
}

function identifier(prefix: 'prechk' | 'preflight' | 'chkreq', input: unknown): string {
  return `${prefix}_${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex').slice(0, 24)}`
}

function safeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return redactCapsuleText(raw).text.trim().slice(0, 2_000) || 'Preflight failed without a usable error message.'
}

function projectOwner(path: string, projects: readonly RepositoryProjectCapability[]): RepositoryProjectCapability | undefined {
  return [...projects].filter((project) => project.root === '.' || path === project.root || path.startsWith(`${project.root}/`))
    .sort((left, right) => right.root.split('/').length - left.root.split('/').length || left.root.localeCompare(right.root))[0]
}

function relevantPaths(capability: CheckCapabilityId, paths: readonly string[]): string[] {
  const filtered = capability === 'scan.dependencies'
    ? paths.filter((path) => /(?:package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|pyproject\.toml|requirements|Cargo\.(?:toml|lock)|go\.(?:mod|sum)|Gemfile|composer\.(?:json|lock))$/i.test(path))
    : capability === 'contract.openapi'
      ? paths.filter((path) => /(?:openapi|swagger).*\.(?:json|ya?ml)$/i.test(path))
      : capability === 'contract.protobuf'
        ? paths.filter((path) => path.endsWith('.proto'))
        : capability === 'contract.graphql'
          ? paths.filter((path) => /\.graphqls?$/.test(path))
          : capability === 'docs.check'
            ? paths.filter((path) => /(?:^|\/)(?:README|CHANGELOG|docs?\/)|\.mdx?$/i.test(path))
            : capability === 'browser.test'
              ? paths.filter((path) => /\.(?:tsx|jsx|vue|svelte)$/i.test(path))
              : [...paths]
  return [...new Set(filtered)].sort()
}

function scopesFor(
  capability: CheckCapabilityId,
  paths: readonly string[],
  manifest: CapabilityManifest,
): Array<{ project_id?: string; paths: string[]; unavailable?: string }> {
  const targets = relevantPaths(capability, paths)
  if (targets.length === 0) return [{ paths: [], unavailable: `No changed path is a valid target for ${capability}.` }]
  const groups = new Map<string, { project: RepositoryProjectCapability; paths: string[] }>()
  for (const path of targets) {
    const project = projectOwner(path, manifest.projects)
    if (!project) return [{ paths: [], unavailable: `No owning project was discovered for ${path}.` }]
    const current = groups.get(project.project_id) ?? { project, paths: [] }
    current.paths.push(path)
    groups.set(project.project_id, current)
  }
  return [...groups.values()].sort((left, right) => left.project.root.localeCompare(right.project.root)).map(({ project, paths: projectPaths }) => ({
    project_id: project.project_id,
    paths: [...new Set(projectPaths)].sort(),
    ...(!project.configured_capabilities.includes(capability)
      ? { unavailable: `Project ${project.project_id} does not configure ${capability}.` } : {}),
  }))
}

function normalizeOutcome(raw: CheckRequestOutcome): CheckRequestOutcome {
  const result = checkExecutionResultSchema.parse(raw.result)
  const observations = raw.observations.map((item) => toolObservationSchema.parse(item))
  if (observations.some((item) => item.check_id !== result.check_id)) {
    throw new Error('Preflight received an Observation for a different resolved Check.')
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

function checkStatic(check: Omit<CritiqueCodePreflightCheck, 'preflight_check_id'>): unknown { return check }

function buildCheck(raw: Omit<CritiqueCodePreflightCheck, 'preflight_check_id'>): CritiqueCodePreflightCheck {
  return {
    ...raw,
    preflight_check_id: identifier('prechk', checkStatic(raw)),
  }
}

function preflightStatic(value: Omit<CritiqueCodePhasedPreflight, 'preflight_id' | 'completed_at'>): unknown { return value }

export function verifyCritiqueCodePreflight(raw: CritiqueCodePhasedPreflight): CritiqueCodePhasedPreflight {
  const preflight = critiqueCodePhasedPreflightSchema.parse(raw)
  for (const check of preflight.checks) {
    const { preflight_check_id: _checkId, ...staticFields } = check
    if (check.preflight_check_id !== identifier('prechk', checkStatic(staticFields))) {
      throw new Error('Preflight Check identity does not match controller-owned content.')
    }
  }
  const { preflight_id: _preflightId, completed_at: _completedAt, ...staticFields } = preflight
  if (preflight.preflight_id !== identifier('preflight', preflightStatic(staticFields))) {
    throw new Error('Preflight identity does not match controller-owned content.')
  }
  return preflight
}

/**
 * Deterministic pre-agent Module. It executes secret scanning first as a hard
 * gate, then the remaining routed candidate checks with bounded concurrency,
 * reporting them in fixed route order. It prevents any model session when secret scanning is absent,
 * inconclusive, or material. Advisory failures become context, never a pass.
 */
export class CritiqueCodePreflightController {
  readonly #checks: CheckRequestController
  readonly #now: () => Date
  readonly #concurrency: number

  constructor(options: CritiqueCodePreflightControllerOptions) {
    this.#checks = options.checks
    this.#now = options.now ?? (() => new Date())
    this.#concurrency = Math.max(1, Math.floor(options.concurrency ?? 4))
  }

  async run(input: RunCritiqueCodePreflightInput): Promise<CritiqueCodePreflight> {
    const prepared = this.#prepare(input)
    if (prepared.deterministic) return this.#record(prepared.route, [], [], [])
    const { route, units } = prepared
    // Secret scanning is a hard gate: it runs first, and a non-clean result
    // skips every other deterministic precheck. Remaining requirement scopes
    // run concurrently (bounded) and are reassembled in route order.
    const settled = await runCheckDag<PreflightUnit, CritiqueCodePreflightCheck>({
      items: units,
      getId: (unit) => unit.id,
      concurrency: this.#concurrency,
      failFastIds: units.filter((unit) => unit.requirement.capability === 'scan.secrets').map((unit) => unit.id),
      isGateFailure: (check) => check.disposition !== 'clean',
      execute: (unit) => this.#runUnit(route, unit.requirement, unit.scope),
    })
    return this.#assemble(route, settled)
  }

  /**
   * Gate-first variant of {@link run}. Blocking gate checks run first and the
   * returned `gatePreflight` is available as soon as they settle, so model
   * spend can start without waiting for slow advisory checks. A failed gate
   * never launches advisory checks.
   */
  async runSplit(input: RunCritiqueCodePreflightInput): Promise<CritiqueCodePreflightSplit> {
    const prepared = this.#prepare(input)
    if (prepared.deterministic) {
      const complete = this.#record(prepared.route, [], [], [], 'complete')
      return { gatePreflight: complete, advisoryComplete: Promise.resolve(complete) }
    }
    const { route, units } = prepared
    const gateUnits = units.filter((unit) => isGateRequirement(unit.requirement))
    const advisoryUnits = units.filter((unit) => !isGateRequirement(unit.requirement))
    const gateSettled = await runCheckDag<PreflightUnit, CritiqueCodePreflightCheck>({
      items: gateUnits,
      getId: (unit) => unit.id,
      concurrency: this.#concurrency,
      execute: (unit) => this.#runUnit(route, unit.requirement, unit.scope),
    })
    const gateRejected = gateSettled.find((entry) => entry.status === 'rejected')
    if (gateRejected?.status === 'rejected') throw gateRejected.error
    const gateChecks = gateSettled.flatMap((entry) => entry.status === 'fulfilled' ? [entry.value] : [])
    const gateBlocked = gateChecks.filter((check) => check.capability === 'scan.secrets').length === 0
      || gateChecks.some((check) => check.disposition !== 'clean')
    const skipped = (reason: 'gate_failed' | 'dependency_failed') => advisoryUnits.map((unit): PreflightUnitResult => ({
      id: unit.id, index: units.indexOf(unit), item: unit, status: 'skipped', reason,
    }))
    if (gateBlocked) {
      const blocked = this.#assemble(route, [...gateSettled, ...skipped('gate_failed')], 'complete')
      return { gatePreflight: blocked, advisoryComplete: Promise.resolve(blocked) }
    }
    const pending = this.#assemble(route, [...gateSettled, ...skipped('dependency_failed')], 'gate_only', (requirement) =>
      `Advisory precheck ${requirement.capability} is still running; the complete Preflight supersedes this gate-only record.`)
    const advisoryComplete = runCheckDag<PreflightUnit, CritiqueCodePreflightCheck>({
      items: advisoryUnits,
      getId: (unit) => unit.id,
      concurrency: this.#concurrency,
      execute: (unit) => this.#runUnit(route, unit.requirement, unit.scope),
    }).then((advisorySettled) => this.#assemble(route, [...gateSettled, ...advisorySettled], 'complete'))
    // Callers own the outcome; this handler only prevents an unobserved
    // rejection from becoming a process-level unhandled rejection.
    advisoryComplete.catch(() => undefined)
    return { gatePreflight: pending, advisoryComplete }
  }

  #prepare(input: RunCritiqueCodePreflightInput):
    | { deterministic: true; route: CritiqueCodeReviewRoute }
    | { deterministic: false; route: CritiqueCodeReviewRoute; units: PreflightUnit[] } {
    const route = verifyCritiqueCodeReviewRoute(critiqueCodeReviewRouteSchema.parse(input.route))
    const capsule = changeCapsuleSchema.parse(input.capsule) as ChangeCapsule
    if (capsule.digest !== route.capsule_digest || capsule.digest !== route.repository_state_digest) {
      throw new Error('Preflight Change Capsule does not match the enforced Review Route.')
    }
    const manifest = input.capability_manifest ? capabilityManifestSchema.parse(input.capability_manifest) : undefined
    if (route.capability_manifest_digest !== manifest?.manifest_digest) {
      throw new Error('Preflight Capability Manifest does not match the enforced Review Route.')
    }
    if (manifest?.repository_state.tree_digest !== undefined
      && manifest.repository_state.tree_digest !== route.repository_state_digest) {
      throw new Error('Preflight Capability Manifest is stale for the routed candidate state.')
    }
    if (route.spend_tier === 'deterministic_only') return { deterministic: true, route }

    const paths = [...new Set([...capsule.changed_paths, ...capsule.untracked_files.map((file) => file.path)])].sort()
    const units: PreflightUnit[] = []
    route.prechecks.forEach((requirement, requirementIndex) => {
      if (requirement.availability === 'unavailable' || !manifest) {
        units.push({ id: `${requirementIndex}:unavailable`, requirement_index: requirementIndex, requirement })
        return
      }
      scopesFor(requirement.capability, paths, manifest).forEach((scope, scopeIndex) => {
        units.push({ id: `${requirementIndex}:${scopeIndex}`, requirement_index: requirementIndex, requirement, scope })
      })
    })
    return { deterministic: false, route, units }
  }

  /**
   * Reassemble settled units in route order. A requirement whose units were
   * all skipped becomes one unattempted placeholder; `pendingReason` (gate-only
   * records) describes skipped-as-pending requirements instead of gate blocks.
   */
  #assemble(
    route: CritiqueCodeReviewRoute,
    settled: readonly PreflightUnitResult[],
    phase?: CritiqueCodePreflightPhase,
    pendingReason?: (requirement: PreflightRequirement) => string,
  ): CritiqueCodePhasedPreflight {
    const firstRejected = settled.find((entry) => entry.status === 'rejected')
    if (firstRejected?.status === 'rejected') throw firstRejected.error
    const checks: CritiqueCodePreflightCheck[] = []
    route.prechecks.forEach((requirement, requirementIndex) => {
      const own = settled.filter((entry) => entry.item.requirement_index === requirementIndex)
      if (own.length > 0 && own.every((entry) => entry.status === 'skipped')) {
        const pending = pendingReason !== undefined && own.every((entry) => entry.status === 'skipped' && entry.reason === 'dependency_failed')
        checks.push(buildCheck({
          capability: requirement.capability, attempted: false, disposition: 'unavailable', observations: [],
          limitations: [pending ? pendingReason(requirement) : GATE_BLOCKED_LIMITATION],
        }))
        return
      }
      for (const entry of own) if (entry.status === 'fulfilled') checks.push(entry.value)
    })
    const secretBlocked = checks.some((check) => check.capability === 'scan.secrets' && check.disposition !== 'clean')
    const blockingReasons = secretBlocked
      ? checks.filter((check) => check.capability === 'scan.secrets' && check.disposition !== 'clean')
        .flatMap((check) => check.limitations.length > 0 ? check.limitations : ['Secret scanning produced material observations.'])
      : []
    const limitations = checks.filter((check) => check.disposition === 'unavailable').flatMap((check) => check.limitations)
    return this.#record(route, checks, blockingReasons, limitations, phase)
  }

  async #runUnit(
    route: CritiqueCodeReviewRoute,
    requirement: PreflightRequirement,
    scope: PreflightScope | undefined,
  ): Promise<CritiqueCodePreflightCheck> {
    if (!scope) {
      return buildCheck({
        capability: requirement.capability, attempted: false, disposition: 'unavailable', observations: [],
        limitations: [requirement.reason],
      })
    }
    if (scope.unavailable) {
      return buildCheck({
        capability: requirement.capability, ...(scope.project_id ? { project_id: scope.project_id } : {}),
        attempted: false, disposition: 'unavailable', observations: [], limitations: [scope.unavailable],
      })
    }
    const request = checkRequestSchema.parse({
      schema_version: 'critique.check-request.v1',
      request_id: identifier('chkreq', {
        route_id: route.route_id, capability: requirement.capability,
        project_id: scope.project_id, paths: scope.paths,
      }),
      capability: requirement.capability,
      operation: operationByCapability[requirement.capability],
      target: { paths: scope.paths },
      purpose: requirement.reason,
      expected_observation: `A deterministic ${requirement.capability} result bound to the routed candidate state.`,
      budget_class: budgetClass(requirement.capability),
    })
    try {
      const outcome = normalizeOutcome(await this.#checks.execute(request))
      const limitations = [...outcome.assessment.limitations]
      const stateMatches = outcome.result.state.tree_digest === route.repository_state_digest
        && outcome.result.attestation.workspace_state_digest === route.repository_state_digest
      if (!stateMatches) limitations.push('Check Runtime output is not bound to the routed candidate state.')
      if (outcome.result.status !== 'completed' || outcome.assessment.binding !== 'valid') {
        limitations.push(`Check Runtime did not produce usable preflight output (${outcome.result.status}).`)
      }
      const usable = outcome.result.status === 'completed' && outcome.assessment.binding === 'valid' && stateMatches
      if (usable && !outcome.assessment.evidence_eligible) {
        limitations.push('Check Runtime output is usable for preflight gating but is not evidence-eligible.')
      }
      const material = outcome.result.exit_code !== 0 || outcome.observations.some((item) => item.severity !== 'info')
      return buildCheck({
        capability: requirement.capability, ...(scope.project_id ? { project_id: scope.project_id } : {}),
        attempted: true, disposition: usable ? material ? 'material_observation' : 'clean' : 'unavailable',
        request, result: outcome.result, proof_semantics: outcome.proof_semantics,
        observations: outcome.observations, limitations: [...new Set(limitations)].slice(0, 50),
      })
    } catch (error) {
      return buildCheck({
        capability: requirement.capability, ...(scope.project_id ? { project_id: scope.project_id } : {}),
        attempted: false, disposition: 'unavailable', observations: [],
        limitations: [`Unable to run ${requirement.capability}: ${safeError(error)}`],
      })
    }
  }

  #record(
    route: CritiqueCodeReviewRoute,
    checks: CritiqueCodePreflightCheck[],
    blockingReasons: string[],
    limitations: string[],
    phase?: CritiqueCodePreflightPhase,
  ): CritiqueCodePhasedPreflight {
    const requirements = new Map(route.prechecks.map((item) => [item.capability, item]))
    const noChange = route.spend_tier === 'deterministic_only'
    const secrets = checks.filter((item) => item.capability === 'scan.secrets')
    const blocked = !noChange && (secrets.length === 0 || secrets.some((item) => item.disposition !== 'clean'))
    const partial = checks.some((item) => requirements.get(item.capability)?.importance === 'advisory'
      && item.disposition === 'unavailable')
    const status = noChange ? 'deterministic_complete' as const : blocked ? 'blocked' as const : partial ? 'partial' as const : 'ready' as const
    const staticFields = {
      schema_version: 'critique.review-preflight.v1' as const, route, status,
      model_spend_allowed: status === 'ready' || status === 'partial', checks,
      blocking_reasons: status === 'blocked' ? [...new Set(blockingReasons)].slice(0, 50) : [],
      limitations: [...new Set(limitations)].slice(0, 200),
      ...(phase ? { phase } : {}),
    }
    return critiqueCodePhasedPreflightSchema.parse({
      ...staticFields,
      preflight_id: identifier('preflight', preflightStatic(staticFields)),
      completed_at: this.#now().toISOString(),
    })
  }
}
