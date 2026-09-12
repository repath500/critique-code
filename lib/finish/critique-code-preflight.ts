import { operationByCapability } from './check-capability-operation.ts'
import { createHash } from 'node:crypto'

import {
  capabilityManifestSchema,
  checkExecutionResultSchema,
  checkProofSemanticsSchema,
  checkRequestSchema,
  critiqueCodePreflightSchema,
  critiqueCodeReviewRouteSchema,
  toolObservationSchema,
  type CapabilityManifest,
  type CheckBudgetClass,
  type CheckCapabilityId,
  type CheckRequest,
  type CritiqueCodePreflight,
  type CritiqueCodePreflightCheck,
  type CritiqueCodeReviewRoute,
  type RepositoryProjectCapability,
} from '@critique/protocol'

import { changeCapsuleSchema, redactCapsuleText, type ChangeCapsule } from '../change-capsule/index.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'
import { verifyCritiqueCodeReviewRoute } from './review-spend-router.ts'

export type CritiqueCodePreflightControllerOptions = {
  checks: CheckRequestController
  now?: () => Date
}

export type RunCritiqueCodePreflightInput = {
  route: CritiqueCodeReviewRoute
  capsule: ChangeCapsule
  capability_manifest?: CapabilityManifest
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

function preflightStatic(value: Omit<CritiqueCodePreflight, 'preflight_id' | 'completed_at'>): unknown { return value }

export function verifyCritiqueCodePreflight(raw: CritiqueCodePreflight): CritiqueCodePreflight {
  const preflight = critiqueCodePreflightSchema.parse(raw)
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
 * Deterministic pre-agent Module. It executes the routed candidate checks in
 * fixed order and prevents any model session when secret scanning is absent,
 * inconclusive, or material. Advisory failures become context, never a pass.
 */
export class CritiqueCodePreflightController {
  readonly #checks: CheckRequestController
  readonly #now: () => Date

  constructor(options: CritiqueCodePreflightControllerOptions) {
    this.#checks = options.checks
    this.#now = options.now ?? (() => new Date())
  }

  async run(input: RunCritiqueCodePreflightInput): Promise<CritiqueCodePreflight> {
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
    if (route.spend_tier === 'deterministic_only') return this.#record(route, [], [], [])

    const paths = [...new Set([...capsule.changed_paths, ...capsule.untracked_files.map((file) => file.path)])].sort()
    const checks: CritiqueCodePreflightCheck[] = []
    let secretBlocked = false
    for (const requirement of route.prechecks) {
      if (secretBlocked && requirement.capability !== 'scan.secrets') {
        checks.push(buildCheck({
          capability: requirement.capability, attempted: false, disposition: 'unavailable', observations: [],
          limitations: ['Secret scanning blocked downstream deterministic preflight spend.'],
        }))
        continue
      }
      if (requirement.availability === 'unavailable' || !manifest) {
        checks.push(buildCheck({
          capability: requirement.capability, attempted: false, disposition: 'unavailable', observations: [],
          limitations: [requirement.reason],
        }))
        if (requirement.capability === 'scan.secrets') secretBlocked = true
        continue
      }
      const scopes = scopesFor(requirement.capability, paths, manifest)
      const capabilityChecks: CritiqueCodePreflightCheck[] = []
      for (const scope of scopes) {
        if (scope.unavailable) {
          capabilityChecks.push(buildCheck({
            capability: requirement.capability, ...(scope.project_id ? { project_id: scope.project_id } : {}),
            attempted: false, disposition: 'unavailable', observations: [], limitations: [scope.unavailable],
          }))
          continue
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
          capabilityChecks.push(buildCheck({
            capability: requirement.capability, ...(scope.project_id ? { project_id: scope.project_id } : {}),
            attempted: true, disposition: usable ? material ? 'material_observation' : 'clean' : 'unavailable',
            request, result: outcome.result, proof_semantics: outcome.proof_semantics,
            observations: outcome.observations, limitations: [...new Set(limitations)].slice(0, 50),
          }))
        } catch (error) {
          capabilityChecks.push(buildCheck({
            capability: requirement.capability, ...(scope.project_id ? { project_id: scope.project_id } : {}),
            attempted: false, disposition: 'unavailable', observations: [],
            limitations: [`Unable to run ${requirement.capability}: ${safeError(error)}`],
          }))
        }
      }
      checks.push(...capabilityChecks)
      if (requirement.capability === 'scan.secrets'
        && capabilityChecks.some((check) => check.disposition !== 'clean')) secretBlocked = true
    }
    const blockingReasons = secretBlocked
      ? checks.filter((check) => check.capability === 'scan.secrets' && check.disposition !== 'clean')
        .flatMap((check) => check.limitations.length > 0 ? check.limitations : ['Secret scanning produced material observations.'])
      : []
    const limitations = checks.filter((check) => check.disposition === 'unavailable').flatMap((check) => check.limitations)
    return this.#record(route, checks, blockingReasons, limitations)
  }

  #record(
    route: CritiqueCodeReviewRoute,
    checks: CritiqueCodePreflightCheck[],
    blockingReasons: string[],
    limitations: string[],
  ): CritiqueCodePreflight {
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
    }
    return critiqueCodePreflightSchema.parse({
      ...staticFields,
      preflight_id: identifier('preflight', preflightStatic(staticFields)),
      completed_at: this.#now().toISOString(),
    })
  }
}
