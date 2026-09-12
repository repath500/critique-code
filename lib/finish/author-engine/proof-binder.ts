import {
  authorRequirementValidationSchema,
  type AuthorRequirement,
  type AuthorRequirementValidation,
  type CheckCapabilityId,
  type CheckProofSemantics,
  type EvidenceStrength,
  type RepositoryIntelligenceSnapshot,
} from '@critique/protocol'

import type { CheckRequest } from '@critique/protocol'
import type { PiCheckToolResult } from '../pi-check-tool.ts'

const strengthRank: Record<EvidenceStrength, number> = {
  E0_ASSERTION: 0,
  E1_STATIC_OBSERVATION: 1,
  E2_STRUCTURAL_TRACE: 2,
  E3_BEHAVIORAL_REPRODUCTION: 3,
  E4_CONTROLLED_BEFORE_AFTER: 4,
  E5_FALSIFICATION_RESISTANT: 5,
}

function hasTarget(request: CheckRequest): boolean {
  const target = request.target
  return target.paths.length > 0 || target.regions.length > 0 || target.symbols.length > 0
    || target.test_ids.length > 0 || Boolean(target.query)
}

const GENERIC_REQUIREMENT_TERMS = new Set([
  'add', 'allow', 'and', 'api', 'change', 'create', 'existing', 'expose', 'for', 'from', 'get', 'implement',
  'make', 'new', 'preserve', 'return', 'support', 'the', 'this', 'value', 'with', 'without', 'in', 'on', 'to',
])

function requirementTerms(requirement: AuthorRequirement): string[] {
  const textTerms = requirement.description.toLowerCase().match(/[a-z][a-z0-9_$-]{2,}/g) ?? []
  return [...new Set([
    ...requirement.symbols.map((symbol) => symbol.toLowerCase()),
    ...requirement.surfaces.map((surface) => surface.toLowerCase()),
    ...textTerms.filter((term) => !GENERIC_REQUIREMENT_TERMS.has(term)),
  ])].filter((term) => term.length >= 3)
}

function textHasTerm(text: string, terms: readonly string[]): boolean {
  const lower = text.toLowerCase()
  return terms.some((term) => lower.includes(term))
}

function hasSemanticTarget(input: {
  requirement: AuthorRequirement
  request: CheckRequest
  response: PiCheckToolResult
  intelligence?: RepositoryIntelligenceSnapshot
}): boolean {
  const { requirement, request, response, intelligence } = input
  const target = request.target
  const targetPaths = new Set([...target.paths, ...target.regions.map((region) => region.path)])
  const requirementSymbols = requirement.symbols.map((symbol) => symbol.toLowerCase())
  const targetSymbols = target.symbols.map((symbol) => symbol.toLowerCase())
  const terms = requirementTerms(requirement)
  const observedText = response.observations.map((observation) => {
    const metadata = Object.values(observation.metadata ?? {})
      .filter((value): value is string => typeof value === 'string')
      .join(' ')
    return `${observation.path ?? ''} ${observation.message} ${metadata}`.toLowerCase()
  })
  if (targetSymbols.length > 0
    && (requirementSymbols.length === 0
      || targetSymbols.some((symbol) => requirementSymbols.some((expected) => symbol === expected || symbol.endsWith(`.${expected}`))))
    && observedText.some((text) => targetSymbols.some((symbol) => text.includes(symbol))
      || terms.some((term) => text.includes(term)))) return true
  // A test selector is still an author assertion until the controller returns
  // a concrete test observation. Require either a mapped test path or an
  // observation whose id/path/message carries the requested selector and task
  // terms; arbitrary `test_ids` plus a green exit is not semantic proof.
  if (target.test_ids.length > 0) {
    const testObservations = response.observations.filter((observation) => observation.kind === 'test_result')
    if (testObservations.some((observation) => {
      const metadata = Object.values(observation.metadata ?? {}).filter((value): value is string => typeof value === 'string').join(' ')
      const selector = `${observation.message} ${metadata}`.toLowerCase()
      return target.test_ids.some((testId) => selector.includes(testId.toLowerCase()))
        && (terms.length === 0 || textHasTerm(selector, terms))
    })) return true
  }
  if (targetPaths.size > 0) {
    const known = new Set(intelligence?.files.map((file) => file.path) ?? [])
    const observed = response.observations.some((observation) => {
      if (!observation.path || !targetPaths.has(observation.path)) return false
      return terms.length === 0 || textHasTerm(`${observation.path} ${observation.message}`, terms)
    })
    // A controller-indexed path is useful only when it also intersects an
    // explicit task symbol/surface. For a newly-created path, an observation
    // can establish the edge even though it was absent from the initial index.
    if (observed) return true
    if (!intelligence && [...targetPaths].some((path) => path.length > 0)) return false
    // Repository Intelligence proves that a target exists, not that this
    // particular check exercised it. Keep the semantic edge requirement even
    // for a generic requirement description.
    if ([...targetPaths].some((path) => known.has(path)) && observed) return true
  }
  // A bounded query is a semantic target only when the controller returned an
  // observation that points at the requested requirement surface.
  if (target.query && response.observations.some((observation) => {
    const text = `${observation.path ?? ''} ${observation.message}`
    return (observation.path || observation.kind === 'test_result') && (terms.length === 0 || textHasTerm(text, terms))
  })) return true
  return false
}

function targetMatchesIntelligence(input: {
  request: CheckRequest
  response: PiCheckToolResult
  intelligence?: RepositoryIntelligenceSnapshot
}): boolean {
  const { request, response, intelligence } = input
  if (!intelligence) return true
  const files = new Set(intelligence.files.map((file) => file.path))
  const paths = [...request.target.paths, ...request.target.regions.map((region) => region.path)]
  return paths.length === 0 || paths.some((path) => files.has(path)
    || response.observations.some((observation) => observation.path === path))
}

export type RequirementProofBinding = {
  record: AuthorRequirementValidation
  sufficient: boolean
}

// A validation record is deliberately branded by this module before it can
// enter the Author Coordinator.  The public protocol shape is still plain
// JSON for durable replay, but the live ingestion seam cannot be satisfied by
// constructing an object with `binding: 'valid'` and `evidence_eligible: true`.
// WeakSet keeps the brand out of serialized records and out of model-visible
// tool results; only this controller-side binder can mint it.
const controllerProducedRecords = new WeakSet<object>()

/**
 * Keep the live receipt immutable after it has crossed the controller seam.
 * The protocol intentionally remains JSON-shaped for persistence, but a
 * caller must not be able to mint a valid receipt and then mutate its targets,
 * digest, or qualification after the WeakSet brand has been applied.
 */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

export function isControllerProducedRequirementValidation(value: unknown): value is AuthorRequirementValidation {
  return Boolean(value && typeof value === 'object' && controllerProducedRecords.has(value))
}

/** Add canonical evidence links without dropping the controller-only live
 * provenance brand. */
export function linkControllerProducedRequirementValidation(
  validation: AuthorRequirementValidation,
  links: { evidence_id: `ev_${string}`; task_revision: number },
): AuthorRequirementValidation {
  if (!isControllerProducedRequirementValidation(validation)) {
    throw new Error('Only a controller-produced validation can receive evidence links.')
  }
  const linked = deepFreeze(authorRequirementValidationSchema.parse({ ...validation, ...links }))
  controllerProducedRecords.add(linked)
  return linked
}

/**
 * Controller-side semantic binder.  `contract_ids` is only a selector from
 * the model; this function decides whether the resolved Check can actually
 * satisfy the requirement and records why it was accepted or rejected.
 */
export function bindRequirementProof(input: {
  requirement: AuthorRequirement
  request: CheckRequest
  response: PiCheckToolResult
  workspace_digest: `sha256:${string}`
  binding_basis: AuthorRequirementValidation['binding_basis']
  evidence_id?: `ev_${string}`
  task_revision?: number
  intelligence?: RepositoryIntelligenceSnapshot
  now?: () => Date
}): RequirementProofBinding {
  const { requirement, request, response } = input
  const reasons: string[] = []
  const explicitTarget = request.target.contract_ids.includes(requirement.id)
  if (response.request_id !== request.request_id) {
    reasons.push('The Check Runtime response is bound to a different request identity.')
  }
  if (response.observations.some((observation) => observation.check_id !== response.check_id)) {
    reasons.push('The Check Runtime response contains an Observation for a different resolved check.')
  }
  if (!explicitTarget && input.binding_basis === 'explicit_contract_target') {
    reasons.push('The resolved check did not explicitly target this requirement contract ID.')
  }
  if (input.binding_basis === 'single_requirement_default' && request.target.contract_ids.length > 0
    && !explicitTarget) {
    reasons.push('A single-requirement default cannot override a conflicting contract target.')
  }
  if (response.status !== 'completed' || response.exit_code !== 0) reasons.push('The resolved check did not complete successfully.')
  if (response.binding !== 'valid') reasons.push('The Check Runtime rejected the state, tool, dependency, or policy binding.')
  if (!response.evidence_eligible) reasons.push('The Check Runtime marked this result ineligible as evidence.')
  if (response.workspace_digest !== input.workspace_digest) reasons.push('The check result is bound to a different workspace state.')
  const acceptedSemantics = requirement.proof_policy.accepted_semantics.length > 0
    ? requirement.proof_policy.accepted_semantics
    : requirement.accepted_proof_semantics
  if (!acceptedSemantics.includes(response.proof_semantics)) {
    reasons.push(`Proof semantics ${response.proof_semantics} are not accepted by this requirement.`)
  }
  if (requirement.proof_policy.accepted_capabilities.length > 0
    && !requirement.proof_policy.accepted_capabilities.includes(request.capability)) {
    reasons.push(`Capability ${request.capability} is not accepted by this requirement.`)
  }
  if (requirement.proof_policy.regression_only_capabilities.includes(request.capability)
    && requirement.kind !== 'compatibility') {
    reasons.push(`Capability ${request.capability} is regression-only and cannot certify a new ${requirement.kind} requirement.`)
  }
  if (strengthRank[response.maximum_strength] < strengthRank[requirement.proof_policy.minimum_strength]) {
    reasons.push(`Evidence strength ${response.maximum_strength} is below ${requirement.proof_policy.minimum_strength}.`)
  }
  if (requirement.proof_policy.require_target && !hasTarget(request)) {
    reasons.push('Requirement proof must target a path, symbol, test, contract, or bounded query.')
  }
  if (requirement.proof_policy.require_target && !hasSemanticTarget({ requirement, request, response, intelligence: input.intelligence })) {
    reasons.push('The check target has no controller-verifiable semantic edge to this requirement; contract IDs alone are not proof.')
  }
  if (!targetMatchesIntelligence({ request, response, intelligence: input.intelligence })) {
    reasons.push('The requested target is absent from the controller Repository Intelligence snapshot.')
  }
  const sufficient = reasons.length === 0
  const record = deepFreeze<AuthorRequirementValidation>({
    ...(input.evidence_id ? { evidence_id: input.evidence_id } : {}),
    ...(input.task_revision ? { task_revision: input.task_revision } : {}),
    requirement_id: requirement.id,
    request_id: response.request_id,
    check_id: response.check_id,
    workspace_digest: input.workspace_digest,
    capability: request.capability as CheckCapabilityId,
    proof_semantics: response.proof_semantics as CheckProofSemantics,
    binding: sufficient ? 'valid' : 'invalid',
    evidence_eligible: response.evidence_eligible,
    maximum_strength: response.maximum_strength,
    binding_basis: input.binding_basis,
    binding_reasons: reasons,
    reasons,
    targeted_paths: [...request.target.paths],
    targeted_symbols: [...request.target.symbols],
    targeted_tests: [...request.target.test_ids],
    ...(request.target.query ? { targeted_query: request.target.query } : {}),
    targeted_regions: [...request.target.regions],
    qualification: sufficient ? 'qualifying' : response.status === 'completed' && response.exit_code === 0 ? 'supporting' : 'rejected',
    result: sufficient ? 'passed' : 'failed',
    verified_at: (input.now ?? (() => new Date()))().toISOString(),
  })
  controllerProducedRecords.add(record)
  return { record, sufficient }
}

export function evidenceStrengthAtLeast(actual: EvidenceStrength, minimum: EvidenceStrength): boolean {
  return strengthRank[actual] >= strengthRank[minimum]
}
