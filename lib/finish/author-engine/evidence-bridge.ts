import { createHash } from 'node:crypto'

import {
  assessEvidenceValidity,
  claimSchema,
  evidenceSchema,
  type AuthorRequirement,
  type AuthorRequirementValidation,
  type CheckExecutionResult,
  type CheckRequest,
  type Evidence,
  type ResolvedCheck,
  type ToolObservation,
} from '@critique/protocol'

import { EvidenceRegistry } from '../evidence-registry.ts'
import type { PiCheckToolResult } from '../pi-check-tool.ts'
import { canonicalCritiqueJson } from '../handoff.ts'
import { isControllerProducedRequirementValidation, linkControllerProducedRequirementValidation } from './proof-binder.ts'

type AuthorEvidenceTask = {
  task_id: string
  revision: number
}

export type RecordAuthorRequirementEvidenceInput = {
  registry: EvidenceRegistry
  task: AuthorEvidenceTask
  requirement: AuthorRequirement
  request: CheckRequest
  response: PiCheckToolResult
  validation: AuthorRequirementValidation
  check: ResolvedCheck
  result: CheckExecutionResult
  observations: readonly ToolObservation[]
  implementation?: { paths?: readonly string[]; symbols?: readonly string[] }
  now?: () => Date
}

function stableId(prefix: 'ev' | 'cl', value: unknown): `${typeof prefix}_${string}` {
  return `${prefix}_${createHash('sha256').update(canonicalCritiqueJson(value)).digest('hex').slice(0, 24)}`
}

export function authorRequirementEvidenceId(input: Pick<RecordAuthorRequirementEvidenceInput,
  'task' | 'requirement' | 'request' | 'check' | 'result'>): `ev_${string}` {
  return stableId('ev', {
    task_id: input.task.task_id,
    task_revision: input.task.revision,
    requirement_id: input.requirement.id,
    request_id: input.request.request_id,
    check_id: input.check.check_id,
    state: input.result.state,
    stdout_digest: input.result.stdout_digest,
    stderr_digest: input.result.stderr_digest,
    artifacts: input.result.artifacts,
  }) as `ev_${string}`
}

function evidenceType(input: RecordAuthorRequirementEvidenceInput): Evidence['type'] {
  if (input.response.proof_semantics === 'reproduction_probe') return 'reproduction'
  if (input.request.capability.startsWith('test.') || input.request.capability === 'browser.test') return 'test_execution'
  if (input.request.capability === 'typecheck.native') return 'type_checker'
  if (input.request.capability === 'lint.native') return 'linter'
  if (input.request.capability === 'reference.trace') return 'api_reference_tracing'
  if (input.request.capability === 'architecture.dependencies') return 'dependency_analysis'
  return 'deterministic_command'
}

function quoteArgument(value: string): string {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`
}

function outputDigest(result: CheckExecutionResult): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(canonicalCritiqueJson({
    stdout_digest: result.stdout_digest,
    stderr_digest: result.stderr_digest,
    artifacts: result.artifacts,
  })).digest('hex')}`
}

function unique(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))]
}

/**
 * Promote one controller-produced validation into the canonical truth store.
 * The author can request the check and propose the implementation claim, but
 * this seam alone binds executable provenance, repository state, and proof.
 */
export function recordAuthorRequirementEvidence(input: RecordAuthorRequirementEvidenceInput): {
  evidence: Evidence
  claim: ReturnType<EvidenceRegistry['settleClaim']>
  validation: AuthorRequirementValidation
} {
  if (!isControllerProducedRequirementValidation(input.validation)) {
    throw new Error('Author evidence requires a controller-produced proof binding.')
  }
  if (input.validation.result !== 'passed' || input.validation.qualification !== 'qualifying'
    || input.validation.binding !== 'valid' || !input.validation.evidence_eligible) {
    throw new Error('Only qualifying controller-bound validation can settle an author requirement claim.')
  }
  if (input.validation.requirement_id !== input.requirement.id
    || input.validation.request_id !== input.request.request_id
    || input.validation.check_id !== input.check.check_id
    || input.result.check_id !== input.check.check_id) {
    throw new Error('Author evidence identities do not match the controller proof binding.')
  }
  if (input.validation.workspace_digest !== input.result.state.tree_digest
    || input.response.workspace_digest !== input.result.state.tree_digest
    || input.check.state.tree_digest !== input.result.state.tree_digest) {
    throw new Error('Author evidence is not bound to one repository state.')
  }

  const evidenceId = authorRequirementEvidenceId(input)
  const claimId = stableId('cl', {
    task_id: input.task.task_id,
    task_revision: input.task.revision,
    requirement_id: input.requirement.id,
    workspace_digest: input.result.state.tree_digest,
  }) as `cl_${string}`
  const implementationPaths = unique(input.implementation?.paths ?? [])
  const relevantPaths = unique([
    ...input.check.relevant_paths,
    ...input.request.target.paths,
    ...input.request.target.regions.map((region) => region.path),
    ...input.observations.map((observation) => observation.path),
    ...implementationPaths,
  ])
  const evidence = evidenceSchema.parse({
    id: evidenceId,
    type: evidenceType(input),
    trust_domain: 'critique_executed',
    claim: `Requirement ${input.requirement.id} is satisfied: ${input.requirement.description}`,
    command: [input.check.executable, ...input.check.args].map(quoteArgument).join(' '),
    exit_code: input.result.exit_code,
    cwd: input.check.cwd,
    duration_ms: input.result.duration_ms,
    output_digest: outputDigest(input.result),
    output_summary: input.result.output_summary,
    state: input.result.state,
    relevant_paths: relevantPaths,
    dependency_paths: input.check.dependencies.map((dependency) => dependency.path),
    tool_version: `${input.check.tool.tool_id}@${input.check.tool.version}`,
    created_by: 'critique',
    created_at: (input.now ?? (() => new Date()))().toISOString(),
  })
  const proposedClaim = claimSchema.parse({
    id: claimId,
    text: input.requirement.description,
    importance: 'high',
    source: 'author',
    author_context: {
      task_id: input.task.task_id,
      task_revision: input.task.revision,
      requirement_ids: [input.requirement.id],
      implementation_paths: implementationPaths,
      implementation_symbols: unique(input.implementation?.symbols ?? []),
    },
    target: { files: relevantPaths, criteria: [input.requirement.description] },
    status: 'unverified',
    evidence_ids: [],
  })

  const validity = assessEvidenceValidity(evidence, input.registry.snapshot().state)
  if (validity.status !== 'VALID') {
    throw new Error(`Author evidence is stale for the current repository state: ${validity.reason}`)
  }

  const snapshot = input.registry.snapshot()
  const existingClaim = snapshot.claims.find((claim) => claim.id === claimId)
  if (!existingClaim) input.registry.addClaim(proposedClaim)
  else if (canonicalCritiqueJson({ ...existingClaim, status: 'unverified', evidence_ids: [] })
    !== canonicalCritiqueJson(proposedClaim)) {
    throw new Error(`Registry claim ${claimId} already contains different author context.`)
  }
  const existingEvidence = snapshot.evidence.find((item) => item.id === evidenceId)
  if (!existingEvidence) input.registry.addEvidence(evidence)
  else if (canonicalCritiqueJson(existingEvidence) !== canonicalCritiqueJson(evidence)) {
    throw new Error(`Registry evidence ${evidenceId} already contains different data.`)
  }

  const currentClaim = input.registry.claim(claimId)!
  const evidenceIds = [...new Set([...currentClaim.evidence_ids, evidenceId])]
  const settled = currentClaim.status === 'confirmed' && currentClaim.evidence_ids.includes(evidenceId)
    ? currentClaim
    : input.registry.settleClaim({ claimId, status: 'confirmed', evidenceIds })
  return {
    evidence,
    claim: settled,
    validation: linkControllerProducedRequirementValidation(input.validation, {
      evidence_id: evidenceId,
      task_revision: input.task.revision,
    }),
  }
}
