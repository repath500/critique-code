import { createHash } from 'node:crypto'

import {
  checkNetworkPolicySchema,
  checkEnvironmentSchema,
  checkExecutionDependencySchema,
  checkRelativePathSchema,
  checkArtifactCaptureSchema,
  checkRequestSchema,
  checkResourceEnvelopeSchema,
  checkWritePolicySchema,
  resolvedCheckSchema,
  toolProvenanceSchema,
  type CheckCapabilityId,
  type CheckArtifactCapture,
  type CheckEvidencePolicyId,
  type CheckExecutionDependency,
  type CheckNetworkPolicy,
  type CheckOperation,
  type CheckParserId,
  type CheckProofSemantics,
  type CheckRequest,
  type CheckResourceEnvelope,
  type CheckWritePolicy,
  type ResolvedCheck,
  type StateRef,
  type ToolProvenance,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'

export type CheckSelectionSource = ResolvedCheck['selection_source']

export type CheckResolutionContext = {
  state: StateRef
  project_cwd: string
}

export type CheckArgumentResolution = {
  args: string[]
  relevant_paths?: string[]
  artifact_capture?: CheckArtifactCapture
  environment?: Readonly<Record<string, string>>
}

export interface CheckResolver {
  capabilities(): CheckCapabilityId[]
  resolve(input: unknown, context: CheckResolutionContext): ResolvedCheck
}

/**
 * Controller-owned definition of one named capability. The callback receives a
 * validated intent-level request and can only construct argv and relevant-path
 * metadata; execution policy remains fixed on the definition.
 */
export type CheckCapabilityDefinition = {
  capability: CheckCapabilityId
  /** Stable controller-owned identity when one capability has multiple Implementations. */
  variant_id?: string
  operations: readonly CheckOperation[]
  executable: string
  tool: ToolProvenance
  dependencies?: readonly CheckExecutionDependency[]
  environment?: Readonly<Record<string, string>>
  resources: CheckResourceEnvelope
  artifact_capture?: CheckArtifactCapture
  network: CheckNetworkPolicy
  writes: CheckWritePolicy
  parser: CheckParserId
  evidence_policy: CheckEvidencePolicyId
  proof_semantics: CheckProofSemantics
  selection_source: CheckSelectionSource
  /** Selects an Implementation from validated intent, never from agent-built command text. */
  matches?(request: CheckRequest, context: CheckResolutionContext): boolean
  buildArguments(request: CheckRequest, context: CheckResolutionContext): CheckArgumentResolution
}

export type FixedCapabilityDefinitionInput = Omit<CheckCapabilityDefinition, 'operations' | 'buildArguments'> & {
  operation: CheckOperation
  fixed_args: readonly string[]
  append_target?: 'paths' | 'symbols' | 'test_ids' | 'contract_ids' | 'query'
  separator_before_target?: readonly string[]
}

function resolvedCheckId(input: Omit<ResolvedCheck, 'check_id' | 'schema_version'>): string {
  return `chk_${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex').slice(0, 24)}`
}

function cloneDefinition(definition: CheckCapabilityDefinition): CheckCapabilityDefinition {
  const tool = toolProvenanceSchema.parse(definition.tool)
  const dependencies = (definition.dependencies ?? []).map((item) => checkExecutionDependencySchema.parse(item))
  if (new Set(dependencies.map((item) => item.dependency_id)).size !== dependencies.length) {
    throw new Error(`Capability ${definition.capability} has duplicate execution dependency identities.`)
  }
  const resources = checkResourceEnvelopeSchema.parse(definition.resources)
  const artifactCapture = checkArtifactCaptureSchema.parse(definition.artifact_capture)
  if (artifactCapture.files.reduce((sum, file) => sum + file.max_bytes, 0) > resources.artifact_bytes) {
    throw new Error(`Capability ${definition.capability} artifact declarations exceed its artifact resource envelope.`)
  }
  const network = checkNetworkPolicySchema.parse(definition.network)
  const writes = checkWritePolicySchema.parse(definition.writes)
  const environment = checkEnvironmentSchema.parse(definition.environment ?? {})
  const operations = [...new Set(definition.operations)]
  if (operations.length === 0) throw new Error(`Capability ${definition.capability} must support at least one operation.`)
  if (!definition.executable.trim()) throw new Error(`Capability ${definition.capability} has no executable.`)
  if (definition.variant_id !== undefined && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(definition.variant_id)) {
    throw new Error(`Capability ${definition.capability} has an invalid variant ID.`)
  }
  return Object.freeze({
    ...definition,
    operations: Object.freeze(operations),
    tool: Object.freeze(tool),
    dependencies: Object.freeze(dependencies.map((item) => Object.freeze(item))),
    resources: Object.freeze(resources),
    artifact_capture: Object.freeze({
      files: Object.freeze(artifactCapture.files.map((file) => Object.freeze(file))),
    }) as CheckArtifactCapture,
    network: Object.freeze({ ...network, allowed_hosts: Object.freeze([...network.allowed_hosts]) }) as CheckNetworkPolicy,
    writes: Object.freeze({ ...writes, allowed_paths: Object.freeze([...writes.allowed_paths]) }) as CheckWritePolicy,
    environment: Object.freeze({ ...environment }),
  })
}

/**
 * Deep Check Runtime Module for capability discovery and resolution. Callers
 * learn two operations: enumerate controller capabilities and resolve a request.
 * Command construction and policy validation remain local to this Module.
 */
export class CheckRuntime {
  readonly #definitions: ReadonlyMap<CheckCapabilityId, readonly CheckCapabilityDefinition[]>

  constructor(definitions: readonly CheckCapabilityDefinition[]) {
    const byCapability = new Map<CheckCapabilityId, CheckCapabilityDefinition[]>()
    for (const input of definitions) {
      const group = byCapability.get(input.capability) ?? []
      group.push(cloneDefinition(input))
      byCapability.set(input.capability, group)
    }
    for (const [capability, group] of byCapability) {
      if (group.length === 1) continue
      if (group.some((definition) => definition.variant_id === undefined)) {
        throw new Error(`Duplicate or multiple Implementations for ${capability} require explicit variant IDs.`)
      }
      const variantIds = new Set(group.map((definition) => definition.variant_id))
      if (variantIds.size !== group.length) {
        throw new Error(`Duplicate check capability variant definition: ${capability}.`)
      }
    }
    this.#definitions = byCapability
  }

  capabilities(): CheckCapabilityId[] {
    return [...this.#definitions.keys()].sort()
  }

  resolve(input: unknown, context: CheckResolutionContext): ResolvedCheck {
    const request = checkRequestSchema.parse(input)
    const definitions = this.#definitions.get(request.capability)
    if (!definitions) throw new Error(`Check capability ${request.capability} is unavailable.`)
    const operationDefinitions = definitions.filter((definition) => definition.operations.includes(request.operation))
    if (operationDefinitions.length === 0) {
      throw new Error(`Check capability ${request.capability} does not support operation ${request.operation}. Use ${[...new Set(definitions.flatMap((definition) => definition.operations))].join(' or ')}.`)
    }
    const matchingDefinitions = operationDefinitions.filter((definition) =>
      definition.matches?.(structuredClone(request), structuredClone(context)) ?? true)
    if (matchingDefinitions.length === 0) {
      throw new Error(`Check capability ${request.capability} has no Implementation matching the requested target.`)
    }
    if (matchingDefinitions.length > 1) {
      throw new Error(`Check capability ${request.capability} is ambiguous for the requested target.`)
    }
    const definition = matchingDefinitions[0]!

    const argumentResolution = definition.buildArguments(structuredClone(request), structuredClone(context))
    const artifactCapture = checkArtifactCaptureSchema.parse(argumentResolution.artifact_capture ?? definition.artifact_capture)
    if (artifactCapture.files.reduce((sum, file) => sum + file.max_bytes, 0) > definition.resources.artifact_bytes) {
      throw new Error(`Resolved ${definition.capability} artifact declarations exceed its artifact resource envelope.`)
    }
    if (!argumentResolution || !Array.isArray(argumentResolution.args)) {
      throw new Error(`Check capability ${request.capability} returned an invalid argument resolution.`)
    }
    const relevantPaths = argumentResolution.relevant_paths ?? request.target.paths
    const partial = {
      request,
      executable: definition.executable,
      args: [...argumentResolution.args],
      cwd: context.project_cwd,
      state: context.state,
      tool: definition.tool,
      dependencies: [...(definition.dependencies ?? [])],
      environment: { ...(definition.environment ?? {}), ...(argumentResolution.environment ?? {}) },
      resources: definition.resources,
      artifact_capture: artifactCapture,
      network: definition.network,
      writes: definition.writes,
      parser: definition.parser,
      evidence_policy: definition.evidence_policy,
      proof_semantics: definition.proof_semantics,
      relevant_paths: [...new Set(relevantPaths)].sort(),
      selection_source: definition.selection_source,
    }
    const resolved = resolvedCheckSchema.parse({
      schema_version: 'critique.resolved-check.v1',
      check_id: resolvedCheckId(partial),
      ...partial,
    })
    return structuredClone(resolved)
  }
}

export type RepositoryCheckProject = {
  project_id: string
  root: string
  runtime: CheckResolver
}

function ownsPath(root: string, path: string): boolean {
  return root === '.' || path === root || path.startsWith(`${root}/`)
}

/**
 * Repository-aware resolver Module. Multiple project-specific Implementations
 * can expose the same capability while ownership and ambiguity remain local to
 * this one Interface.
 */
export class RepositoryCheckRuntime implements CheckResolver {
  readonly #projects: ReadonlyArray<RepositoryCheckProject>

  constructor(projects: readonly RepositoryCheckProject[]) {
    if (projects.length === 0) throw new Error('Repository Check Runtime requires at least one project.')
    const roots = new Set<string>()
    this.#projects = projects.map((project) => {
      const root = checkRelativePathSchema.parse(project.root)
      if (roots.has(root)) throw new Error(`Duplicate repository check project root: ${root}.`)
      roots.add(root)
      if (!project.project_id.trim()) throw new Error('Repository check project requires an ID.')
      return Object.freeze({ ...project, root })
    }).sort((left, right) =>
      Number(left.root === '.') - Number(right.root === '.')
      || right.root.split('/').length - left.root.split('/').length
      || left.root.localeCompare(right.root))
  }

  capabilities(): CheckCapabilityId[] {
    return [...new Set(this.#projects.flatMap((project) => project.runtime.capabilities()))].sort()
  }

  resolve(input: unknown, context: CheckResolutionContext): ResolvedCheck {
    const request = checkRequestSchema.parse(input)
    const capable = this.#projects.filter((project) => project.runtime.capabilities().includes(request.capability))
    if (capable.length === 0) throw new Error(`Check capability ${request.capability} is unavailable.`)
    const paths = request.target.paths
    let selected: RepositoryCheckProject
    if (paths.length === 0) {
      if (capable.length !== 1) {
        throw new Error(`Check capability ${request.capability} is ambiguous across projects; provide a target path.`)
      }
      selected = capable[0]!
    } else {
      const owners = paths.map((path) => this.#projects.find((project) => ownsPath(project.root, path)))
      if (owners.some((owner) => !owner)) {
        throw new Error(`No repository project owns every target path for ${request.capability}.`)
      }
      const ownerRoots = new Set(owners.map((owner) => owner!.root))
      if (ownerRoots.size !== 1) {
        throw new Error(`Check request for ${request.capability} spans multiple projects.`)
      }
      selected = owners[0]!
      if (!selected.runtime.capabilities().includes(request.capability)) {
        throw new Error(`Check capability ${request.capability} is unavailable in owning project ${selected.project_id}.`)
      }
    }
    return selected.runtime.resolve(request, { ...context, project_cwd: selected.root })
  }

  /**
   * Multi-project fan-out. Instead of rejecting a request whose targets span
   * several projects (or that names no target while several projects expose
   * the capability), split it into one deterministic per-project sub-request
   * and resolve each against its owning project. Per-project failures are
   * reported, never thrown, so callers can run what resolves and disclose the
   * rest. A request owned by one project yields exactly the plan `resolve()`
   * would have produced, with the original request identity.
   */
  resolveAcrossProjects(input: unknown, context: CheckResolutionContext): RepositoryCheckFanOut {
    const request = checkRequestSchema.parse(input)
    const capable = this.#projects.filter((project) => project.runtime.capabilities().includes(request.capability))
    const ownerOf = (path: string) => this.#projects.find((project) => ownsPath(project.root, path))
    const target = request.target
    const unowned = new Set<string>()
    const groups = new Map<RepositoryCheckProject, { paths: string[]; regions: typeof target.regions; test_ids: string[] }>()
    const group = (project: RepositoryCheckProject) => {
      const existing = groups.get(project)
      if (existing) return existing
      const created = { paths: [] as string[], regions: [] as typeof target.regions, test_ids: [] as string[] }
      groups.set(project, created)
      return created
    }
    for (const path of target.paths) {
      const owner = ownerOf(path)
      if (owner) group(owner).paths.push(path)
      else unowned.add(path)
    }
    for (const region of target.regions) {
      const owner = ownerOf(region.path)
      if (owner) group(owner).regions.push(region)
      else unowned.add(region.path)
    }
    if (groups.size === 0 && unowned.size === 0) for (const project of capable) group(project)
    // Path-shaped test IDs follow their owning project; opaque IDs go to every
    // participating project because ownership cannot be inferred from them.
    const opaqueTests: string[] = []
    for (const testId of target.test_ids) {
      const owner = testId.includes('/') ? ownerOf(testId) : undefined
      if (owner && groups.has(owner)) groups.get(owner)!.test_ids.push(testId)
      else opaqueTests.push(testId)
    }
    const ordered = [...groups.entries()].sort(([left], [right]) => left.root.localeCompare(right.root))
    const single = ordered.length === 1
    const plans: RepositoryCheckProjectPlan[] = ordered.map(([project, selection]) => {
      const subRequest = checkRequestSchema.parse({
        ...request,
        request_id: single ? request.request_id : `chkreq_${createHash('sha256')
          .update(canonicalCritiqueJson({ parent: request.request_id, project: project.project_id }))
          .digest('hex').slice(0, 24)}`,
        target: {
          ...target,
          paths: [...new Set(selection.paths)].sort(),
          regions: selection.regions,
          test_ids: [...new Set([...selection.test_ids, ...opaqueTests])],
        },
      })
      if (!project.runtime.capabilities().includes(request.capability)) {
        return { project_id: project.project_id, root: project.root, request: subRequest,
          error: `Check capability ${request.capability} is unavailable in owning project ${project.project_id}.` }
      }
      try {
        const resolved = project.runtime.resolve(subRequest, { ...context, project_cwd: project.root })
        return { project_id: project.project_id, root: project.root, request: subRequest, resolved }
      } catch (error) {
        return { project_id: project.project_id, root: project.root, request: subRequest,
          error: error instanceof Error ? error.message : String(error) }
      }
    })
    return { request, plans, unowned_paths: [...unowned].sort() }
  }
}

export type RepositoryCheckProjectPlan = {
  project_id: string
  root: string
  /** The per-project sub-request (original identity when only one project participates). */
  request: CheckRequest
  resolved?: ResolvedCheck
  error?: string
}

export type RepositoryCheckFanOut = {
  request: CheckRequest
  plans: RepositoryCheckProjectPlan[]
  /** Target paths no repository project owns; they are not checked. */
  unowned_paths: string[]
}

/**
 * Builds a fixed-argv capability without exposing argument construction to an
 * agent. Target values are appended as individual argv entries and are never
 * interpreted by a shell.
 */
export function fixedCheckCapability(input: FixedCapabilityDefinitionInput): CheckCapabilityDefinition {
  const fixedArgs = [...input.fixed_args]
  const separator = [...(input.separator_before_target ?? [])]
  return {
    capability: input.capability,
    ...(input.variant_id ? { variant_id: input.variant_id } : {}),
    operations: [input.operation],
    executable: input.executable,
    tool: input.tool,
    dependencies: input.dependencies,
    environment: input.environment,
    resources: input.resources,
    artifact_capture: input.artifact_capture,
    network: input.network,
    writes: input.writes,
    parser: input.parser,
    evidence_policy: input.evidence_policy,
    proof_semantics: input.proof_semantics,
    selection_source: input.selection_source,
    ...(input.matches ? { matches: input.matches } : {}),
    buildArguments(request) {
      const target = input.append_target === 'query'
        ? request.target.query ? [request.target.query] : []
        : input.append_target ? request.target[input.append_target] : []
      return {
        args: [...fixedArgs, ...(target.length > 0 ? separator : []), ...target],
        relevant_paths: request.target.paths,
      }
    },
  }
}
