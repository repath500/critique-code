import { createHash } from 'node:crypto'

import {
  capabilityManifestSchema,
  critiqueCodeReviewRouteSchema,
  critiqueDepthSchema,
  finishCommandSchema,
  type CapabilityManifest,
  type ChangeTrait,
  type CheckCapabilityId,
  type CritiqueCodeReviewRoute,
  type CritiqueDepth,
  type FinishCommand,
  type ReviewRouteReason,
  type ReviewRiskLevel,
} from '@critique/protocol'

import { changeCapsuleSchema, type ChangeCapsule } from '../change-capsule/index.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import { selectNativeReviewTopology } from './review-risk-topology.ts'
import { isShellCheckTargetPath } from './static-check-capabilities.ts'

export type RouteCritiqueCodeReviewInput = {
  review_run_id: string
  repository_state_digest: `sha256:${string}`
  command: FinishCommand
  capsule: ChangeCapsule
  requested_depth?: CritiqueDepth
  capability_manifest?: CapabilityManifest
}

const docsPath = /(?:^|\/)(?:README(?:\.[^/]*)?|CHANGELOG(?:\.[^/]*)?|docs?\/)|\.mdx?$/i
const testPath = /(?:^|\/)(?:test|tests|__tests__|spec)(?:\/|$)|(?:\.test|\.spec)\.[^.\/]+$/i

function routeId(input: unknown): string {
  return `route_${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex').slice(0, 24)}`
}

function unique<T>(values: readonly T[]): T[] { return [...new Set(values)] }

function riskFor(input: {
  traits: readonly ChangeTrait[]
  docsOnly: boolean
  testsOnly: boolean
  exclusions: number
}): ReviewRiskLevel {
  if (input.docsOnly) return 'low'
  if (input.testsOnly) return 'medium'
  const high = input.traits.filter((trait) => [
    'schema_migration', 'public_api', 'auth_tenancy', 'retry_queue', 'error_path', 'concurrency',
  ].includes(trait)).length
  if (input.exclusions > 0 || high >= 2) return 'critical'
  if (high === 1) return 'high'
  return 'medium'
}

function reasonsFor(traits: readonly ChangeTrait[], docsOnly: boolean, testsOnly: boolean, exclusions: number): ReviewRouteReason[] {
  const reasons: ReviewRouteReason[] = []
  if (docsOnly) reasons.push('documentation_only')
  else if (testsOnly) reasons.push('tests_only')
  else reasons.push('general_code')
  if (traits.includes('auth_tenancy')) reasons.push('security_surface')
  if (traits.includes('public_api')) reasons.push('contract_surface')
  if (traits.includes('schema_migration')) reasons.push('migration_surface')
  if (traits.some((trait) => ['retry_queue', 'error_path', 'concurrency'].includes(trait))) reasons.push('stateful_surface')
  if (traits.includes('dependency_change')) reasons.push('dependency_surface')
  if (traits.includes('performance_sensitive')) reasons.push('performance_surface')
  if (traits.includes('ui_behavior')) reasons.push('ui_surface')
  if (exclusions > 0) reasons.push('excluded_content')
  return unique(reasons)
}

function requiredPrechecks(input: {
  traits: readonly ChangeTrait[]
  paths: readonly string[]
  docsOnly: boolean
}): Array<{ capability: CheckCapabilityId; importance: 'blocking' | 'advisory'; purpose: string }> {
  const checks: Array<{ capability: CheckCapabilityId; importance: 'blocking' | 'advisory'; purpose: string }> = [{
    capability: 'scan.secrets', importance: 'blocking', purpose: 'Prevent changed credentials or tokens from reaching model or report egress.',
  }]
  const add = (capability: CheckCapabilityId, purpose: string) => checks.push({ capability, importance: 'advisory', purpose })
  if (input.docsOnly) add('docs.check', 'Validate changed documentation and executable examples before model spend.')
  else {
    add('typecheck.native', 'Reject type-invalid candidate states before model analysis.')
    add('lint.native', 'Collect deterministic candidate diagnostics before model analysis.')
    add('test.project', 'Establish repository regression status before specialist investigation.')
  }
  if (input.traits.includes('dependency_change')) add('scan.dependencies', 'Inspect changed dependency manifests and locks for known risk.')
  if (input.traits.includes('auth_tenancy')) {
    add('scan.static', 'Inspect the changed authorization surface with deterministic rules.')
    add('scan.dataflow', 'Trace untrusted data and authorization-sensitive flows.')
  }
  if (input.traits.includes('schema_migration')) add('architecture.dependencies', 'Inspect migration and runtime dependency ordering.')
  if (input.traits.includes('public_api')) add('reference.trace', 'Trace callers and consumers of the changed public surface.')
  if (input.paths.some((path) => /(?:openapi|swagger)/i.test(path))) add('contract.openapi', 'Compare the OpenAPI contract against the baseline.')
  if (input.paths.some((path) => path.endsWith('.proto'))) add('contract.protobuf', 'Check protobuf compatibility against the baseline.')
  if (input.paths.some((path) => /\.graphqls?$/.test(path))) add('contract.graphql', 'Check GraphQL schema compatibility against the baseline.')
  if (input.paths.some(isShellCheckTargetPath)) add('lint.shell', 'Collect ShellCheck diagnostics for changed shell scripts before model analysis.')
  if (input.traits.includes('refactor')) add('search.structural', 'Find structurally stale call sites after the refactor.')
  if (input.traits.includes('performance_sensitive')) add('performance.benchmark', 'Measure the changed hot path under a bounded benchmark.')
  if (input.traits.includes('ui_behavior')) add('browser.test', 'Exercise the changed user flow in a real browser.')
  const uniqueChecks = new Map(checks.map((item) => [item.capability, item]))
  return [...uniqueChecks.values()]
}

function unavailableReason(manifest: CapabilityManifest | undefined, capability: CheckCapabilityId): string {
  if (!manifest) return 'No state-bound Capability Manifest was supplied; the check cannot run before agent spend.'
  const declared = manifest.unavailable_capabilities.filter((item) => item.capability === capability).map((item) => item.reason)
  return declared.length > 0
    ? unique(declared).join(' ').slice(0, 2_000)
    : `Capability ${capability} is not available in the state-bound manifest.`
}

function staticRoute(route: Omit<CritiqueCodeReviewRoute, 'route_id' | 'routed_at'>): unknown { return route }

/**
 * Recompute a route's identity after a controller-owned adjustment
 * (decision-assisted depth or toolcall-plan precheck reorder). The caller
 * must only pass routes derived from a verified route; this never invents
 * content, it only re-signs the adjusted static fields.
 */
export function resignCritiqueCodeReviewRoute(route: CritiqueCodeReviewRoute): CritiqueCodeReviewRoute {
  const { route_id: _routeId, routed_at: _routedAt, ...staticFields } = route
  return critiqueCodeReviewRouteSchema.parse({
    ...route,
    route_id: routeId(staticRoute(staticFields)),
  })
}

export function verifyCritiqueCodeReviewRoute(raw: CritiqueCodeReviewRoute): CritiqueCodeReviewRoute {
  const route = critiqueCodeReviewRouteSchema.parse(raw)
  const { route_id: _routeId, routed_at: _routedAt, ...staticFields } = route
  if (route.route_id !== routeId(staticRoute(staticFields))) throw new Error('Review Route identity does not match its controller-owned content.')
  return route
}

/**
 * Deep pre-agent spend Module. It owns risk classification, depth recommendation,
 * capability-aware deterministic gates, and the explicit-depth tradeoff. Pi
 * receives the selected route but has no Interface for increasing its own spend.
 */
export class CritiqueCodeReviewRouter {
  readonly #now: () => Date

  constructor(options: { now?: () => Date } = {}) { this.#now = options.now ?? (() => new Date()) }

  route(input: RouteCritiqueCodeReviewInput): CritiqueCodeReviewRoute {
    if (!/^review_[A-Za-z0-9_-]{1,128}$/.test(input.review_run_id)) throw new Error('Invalid CritiqueCode review run identity.')
    const command = finishCommandSchema.parse(input.command)
    const capsule = changeCapsuleSchema.parse(input.capsule) as ChangeCapsule
    const requestedDepth = input.requested_depth ? critiqueDepthSchema.parse(input.requested_depth) : undefined
    if (capsule.digest !== input.repository_state_digest) throw new Error('Review Route repository state does not match the Change Capsule.')
    const manifest = input.capability_manifest ? capabilityManifestSchema.parse(input.capability_manifest) : undefined
    if (manifest && manifest.repository_state.tree_digest !== input.repository_state_digest) {
      throw new Error('Review Route Capability Manifest is stale for the candidate state.')
    }
    const noChange = capsule.changed_paths.length === 0 && capsule.untracked_files.length === 0 && !capsule.patch.trim()
    if (noChange) {
      const withoutIdentity = {
        schema_version: 'critique.review-route.v1' as const,
        review_run_id: input.review_run_id, repository_state_digest: input.repository_state_digest,
        capsule_digest: capsule.digest,
        ...(manifest ? { capability_manifest_digest: manifest.manifest_digest } : {}),
        ...(requestedDepth ? { requested_depth: requestedDepth } : {}),
        recommended_depth: 'quick' as const, selected_depth: 'quick' as const,
        spend_tier: 'deterministic_only' as const, risk_level: 'none' as const, under_provisioned: false,
        traits: [], lenses: [], obligation_ids: [], reasons: ['no_change' as const], prechecks: [], limitations: [],
      }
      return critiqueCodeReviewRouteSchema.parse({
        ...withoutIdentity, route_id: routeId(staticRoute(withoutIdentity)), routed_at: this.#now().toISOString(),
      })
    }

    const paths = unique([...capsule.changed_paths, ...capsule.untracked_files.map((file) => file.path)]).sort()
    const docsOnly = paths.length > 0 && paths.every((path) => docsPath.test(path))
    const testsOnly = !docsOnly && paths.length > 0 && paths.every((path) => testPath.test(path))
    const topology = selectNativeReviewTopology(capsule, { focuses: command.review_focus })
    const risk = riskFor({ traits: topology.traits, docsOnly, testsOnly, exclusions: capsule.exclusions.length })
    const recommendedDepth: CritiqueDepth = risk === 'low' ? 'quick' : risk === 'medium' ? 'standard' : 'paranoid'
    const selectedDepth = requestedDepth ?? recommendedDepth
    const depthRank = { quick: 0, standard: 1, paranoid: 2 } as const
    const requirements = requiredPrechecks({ traits: topology.traits, paths, docsOnly })
    const available = new Set(manifest?.available_capabilities ?? [])
    const prechecks = requirements.map((item) => ({
      capability: item.capability,
      importance: item.importance,
      availability: available.has(item.capability) ? 'available' as const : 'unavailable' as const,
      reason: available.has(item.capability) ? item.purpose : unavailableReason(manifest, item.capability),
    }))
    const reasons = reasonsFor(topology.traits, docsOnly, testsOnly, capsule.exclusions.length)
    if (requestedDepth) reasons.push('explicit_depth')
    if (prechecks.some((item) => item.availability === 'unavailable')) reasons.push('capability_gap')
    const limitations = [
      ...(depthRank[selectedDepth] < depthRank[recommendedDepth]
        ? [`Explicit ${selectedDepth} depth under-provisions the controller-recommended ${recommendedDepth} review for this risk surface.`] : []),
      ...(capsule.exclusions.length > 0
        ? [`${capsule.exclusions.length} changed path(s) were excluded from the Change Capsule; unseen content raises routing risk and remains unreviewed.`] : []),
      ...(!manifest ? ['No Capability Manifest was supplied, so deterministic prechecks are disclosed as unavailable.'] : []),
      ...(!available.has('scan.secrets') ? ['Secret scanning is unavailable; deterministic preflight must block model spend until it is restored.'] : []),
    ]
    const withoutIdentity = {
      schema_version: 'critique.review-route.v1' as const,
      review_run_id: input.review_run_id, repository_state_digest: input.repository_state_digest,
      capsule_digest: capsule.digest,
      ...(manifest ? { capability_manifest_digest: manifest.manifest_digest } : {}),
      ...(requestedDepth ? { requested_depth: requestedDepth } : {}),
      recommended_depth: recommendedDepth, selected_depth: selectedDepth,
      spend_tier: selectedDepth === 'quick' ? 'single_pass' as const
        : selectedDepth === 'standard' ? 'specialist_panel' as const : 'deep_panel' as const,
      risk_level: risk,
      under_provisioned: depthRank[selectedDepth] < depthRank[recommendedDepth],
      traits: topology.traits,
      lenses: topology.lenses,
      obligation_ids: topology.obligations.map((item) => item.id),
      reasons: unique(reasons),
      prechecks,
      limitations,
    }
    return critiqueCodeReviewRouteSchema.parse({
      ...withoutIdentity, route_id: routeId(staticRoute(withoutIdentity)), routed_at: this.#now().toISOString(),
    })
  }
}
