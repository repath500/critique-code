import { operationByCapability } from '../check-capability-operation.ts'
import { createHash } from 'node:crypto'

import type {
  AuthorRequirement,
  CapabilityManifest,
  CheckCapabilityId,
  CheckOperation,
  CheckProofSemantics,
} from '@critique/protocol'
import { checkRequestSchema, type CheckRequest, type RepositoryIntelligenceSnapshot } from '@critique/protocol'

import type { AuthorPlanRecord } from './plan-controller.ts'
import type { AuthorRepositoryContext } from './repository-context.ts'
import { bindRequirementProof, type RequirementProofBinding } from './proof-binder.ts'
import type { CheckRequestController, CheckRequestOutcome, PiCheckToolResult } from '../pi-check-tool.ts'
import { authorRequirementEvidenceId } from './evidence-bridge.ts'

export type AuthorValidationTier = 'mutation_integrity' | 'focused_requirement' | 'affected_regression' | 'project_regression' | 'deep_falsification'

export type AuthorValidationStep = {
  step_id: string
  tier: AuthorValidationTier
  requirement_ids: string[]
  capability: CheckCapabilityId
  operation: CheckOperation
  proof_semantics: CheckProofSemantics
  target_paths: string[]
  target_symbols: string[]
  target_tests: string[]
  expected_observation: string
  reason: string
  required: boolean
}

export type AuthorValidationSchedule = {
  steps: AuthorValidationStep[]
  unavailable_obligations: Array<{
    obligation_id: string
    tier: AuthorValidationTier
    requirement_ids: string[]
    reason: string
    required: boolean
  }>
  limitations: string[]
}

export type AuthorValidationExecution = {
  step: AuthorValidationStep
  request: CheckRequest
  response?: PiCheckToolResult
  outcome?: CheckRequestOutcome
  bindings: RequirementProofBinding[]
  differential?: {
    status: 'compared' | 'inconclusive'
    regressions: string[]
    limitations: string[]
  }
  error?: string
}

function available(manifest: CapabilityManifest, capability: CheckCapabilityId): boolean {
  return manifest.available_capabilities.includes(capability)
}

function firstAvailable(manifest: CapabilityManifest, candidates: readonly CheckCapabilityId[]): CheckCapabilityId | undefined {
  return candidates.find((candidate) => available(manifest, candidate))
}

/** The Check Runtime cannot turn an arbitrary capability into arbitrary proof
 * semantics. Keep the pairing controller-owned so a typecheck is never
 * scheduled as a fake repository-test proof (and report an explicit
 * limitation when a task's policy has no realizable route). */
function proofSemanticsForCapability(capability: CheckCapabilityId): readonly CheckProofSemantics[] {
  if (capability === 'test.focused' || capability === 'test.project' || capability === 'browser.test') return ['repository_test', 'reproduction_probe']
  if (capability === 'browser.probe') return ['reproduction_probe']
  if (capability === 'coverage.changed') return ['coverage_threshold']
  if (capability === 'mutation.changed') return ['mutation_survivors']
  if (capability === 'performance.benchmark') return ['benchmark_regression']
  if (capability === 'contract.openapi' || capability === 'contract.protobuf' || capability === 'contract.graphql') return ['contract_break', 'repository_test']
  if (capability === 'search.structural' || capability === 'reference.trace' || capability === 'architecture.dependencies') return ['structural_presence']
  return ['diagnostic_findings', 'structural_presence']
}

function chooseProofPair(input: {
  requirement: AuthorRequirement
  manifest: CapabilityManifest
}): { capability: CheckCapabilityId; proof_semantics: CheckProofSemantics } | undefined {
  const requested = input.requirement.proof_policy.accepted_capabilities.length > 0
    ? input.requirement.proof_policy.accepted_capabilities
    : ['test.focused', 'test.project', 'browser.test'] as CheckCapabilityId[]
  const acceptedSemantics = input.requirement.proof_policy.accepted_semantics.length > 0
    ? input.requirement.proof_policy.accepted_semantics
    : input.requirement.accepted_proof_semantics
  for (const capability of requested) {
    if (!available(input.manifest, capability)) continue
    const semantics = proofSemanticsForCapability(capability).find((candidate) => acceptedSemantics.includes(candidate))
    if (semantics) return { capability, proof_semantics: semantics }
  }
  return undefined
}

function stepId(input: Pick<AuthorValidationStep, 'tier' | 'requirement_ids' | 'capability' | 'target_paths' | 'target_symbols'>): string {
  return `${input.tier}:${input.capability}:${input.requirement_ids.join(',')}:${input.target_paths.join(',')}:${input.target_symbols.join(',')}`
}

/** Controller policy for incremental and differential validation. */
export function scheduleAuthorValidation(input: {
  requirements: readonly AuthorRequirement[]
  manifest: CapabilityManifest
  repository?: AuthorRepositoryContext
  plan?: AuthorPlanRecord
  changed_paths: readonly string[]
  high_risk?: boolean
  failed_attempts?: number
}): AuthorValidationSchedule {
  const steps: AuthorValidationStep[] = []
  const unavailableObligations: AuthorValidationSchedule['unavailable_obligations'] = []
  const limitations: string[] = []
  const unavailable = (tier: AuthorValidationTier, requirementIds: string[], reason: string, required: boolean) => {
    const obligation_id = `unavailable:${tier}:${requirementIds.join(',') || 'repository'}`
    if (!unavailableObligations.some((item) => item.obligation_id === obligation_id)) {
      unavailableObligations.push({ obligation_id, tier, requirement_ids: requirementIds, reason, required })
    }
    limitations.push(reason)
  }
  const add = (step: Omit<AuthorValidationStep, 'step_id'>) => {
    const id = stepId(step)
    if (!steps.some((candidate) => candidate.step_id === id)) steps.push({ ...step, step_id: id })
  }
  const integrity = firstAvailable(input.manifest, ['search.structural', 'typecheck.native', 'lint.native'])
  if (integrity) add({
    tier: 'mutation_integrity', requirement_ids: [], capability: integrity, operation: operationByCapability[integrity], proof_semantics: 'structural_presence',
    target_paths: [...input.changed_paths], target_symbols: [], target_tests: [], expected_observation: 'Changed files remain parseable and structurally addressable.', reason: 'Confirm the changed workspace remains parseable and structurally addressable.', required: true,
  })
  for (const requirement of input.requirements) {
    const pair = chooseProofPair({ requirement, manifest: input.manifest })
    if (!pair) {
      unavailable('focused_requirement', [requirement.id], `Required focused proof for ${requirement.id} is unavailable because no accepted capability/semantics pair can execute.`, true)
      continue
    }
    const capability = pair.capability
    const symbols = input.repository?.symbols.filter((symbol) =>
      requirement.description.toLowerCase().includes(symbol.name.toLowerCase())).slice(0, 10).map((symbol) => symbol.qualified_name) ?? []
    const tests = input.repository?.relevant_tests.slice(0, 20).map((test) => test.path) ?? []
    const semantics = pair.proof_semantics
    add({
      tier: 'focused_requirement', requirement_ids: [requirement.id], capability, operation: operationByCapability[capability],
      proof_semantics: semantics, target_paths: [...new Set([...input.changed_paths, ...tests])].slice(0, 100), target_symbols: symbols, target_tests: tests,
      expected_observation: `Demonstrate required outcome: ${requirement.description}`,
      reason: `Controller-mapped proof for ${requirement.description}`, required: true,
    })
  }
  const regression = firstAvailable(input.manifest, ['test.project', 'typecheck.native', 'lint.native'])
  if (regression && (input.changed_paths.length > 0 || input.requirements.some((requirement) => requirement.proof_policy.minimum_strength !== 'E0_ASSERTION'))) add({
    tier: 'affected_regression', requirement_ids: [], capability: regression, operation: operationByCapability[regression],
    proof_semantics: regression === 'test.project' ? 'repository_test' : 'diagnostic_findings', target_paths: [...input.changed_paths], target_symbols: input.repository?.public_api.slice(0, 30).map((symbol) => symbol.qualified_name) ?? [], target_tests: input.repository?.relevant_tests.slice(0, 30).map((test) => test.path) ?? [], expected_observation: 'Affected callers and nearby tests retain their prior behavior.', reason: 'Check affected callers and project regressions after focused proof.', required: false,
  })
  const project = firstAvailable(input.manifest, ['test.project', 'typecheck.native', 'lint.native', 'scan.dependencies'])
  const projectRequired = Boolean(input.high_risk)
    || input.plan?.sensitive_surfaces.some((surface) => ['dependency', 'config', 'workflow', 'migration', 'security_boundary', 'public_api'].includes(surface)) === true
    || input.requirements.some((requirement) => requirement.kind === 'compatibility')
  if (project && projectRequired) add({
    tier: 'project_regression', requirement_ids: [], capability: project, operation: operationByCapability[project],
    proof_semantics: project === 'scan.dependencies' ? 'diagnostic_findings' : project === 'test.project' ? 'repository_test' : 'diagnostic_findings',
    target_paths: [...input.changed_paths], target_symbols: input.repository?.public_api.slice(0, 50).map((symbol) => symbol.qualified_name) ?? [],
    target_tests: input.repository?.relevant_tests.slice(0, 50).map((test) => test.path) ?? [],
    expected_observation: 'Project-wide regression and contract checks pass on the candidate workspace.',
    reason: 'Risk policy requires a project-wide regression/contract check in addition to affected checks.', required: true,
  })
  else if (projectRequired) unavailable('project_regression', [], 'Required project regression validation is unavailable because the repository exposes no project test, typecheck, lint, or dependency scan capability.', true)
  const deep = input.high_risk || (input.failed_attempts ?? 0) > 0
  if (deep) {
    const deepCapability = firstAvailable(input.manifest, ['coverage.changed', 'mutation.changed'])
    if (deepCapability) add({
      tier: 'deep_falsification', requirement_ids: [], capability: deepCapability, operation: 'measure', proof_semantics: deepCapability === 'mutation.changed' ? 'mutation_survivors' : 'coverage_threshold', target_paths: [...input.changed_paths], target_symbols: [], target_tests: input.repository?.relevant_tests.slice(0, 30).map((test) => test.path) ?? [], expected_observation: deepCapability === 'mutation.changed' ? 'Required behavior resists relevant mutations.' : 'Changed behavior meets the configured coverage threshold.', reason: 'Elevated risk or a failed attempt warrants falsification-resistant evidence.', required: Boolean(input.high_risk),
    })
    else unavailable('deep_falsification', [], 'Deep falsification is unavailable because no managed coverage or mutation capability can execute.', Boolean(input.high_risk))
  }
  return { steps, unavailable_obligations: unavailableObligations, limitations: [...new Set(limitations)] }
}

export function renderValidationSchedule(schedule: AuthorValidationSchedule): string {
  return [
    'Controller validation schedule:',
    ...schedule.steps.map((step, index) => `${index + 1}. ${step.tier} ${step.capability}/${step.operation} → ${step.requirement_ids.join(', ') || 'regression'}${step.required ? ' [required]' : ' [advisory]'}; ${step.reason}`),
    ...schedule.unavailable_obligations.map((item) => `Unavailable: ${item.tier} → ${item.requirement_ids.join(', ') || 'repository'}${item.required ? ' [required]' : ' [advisory]'}; ${item.reason}`),
    ...(schedule.limitations.length > 0 ? [`Limitations: ${schedule.limitations.join(' | ')}`] : []),
  ].join('\n')
}

function requestId(step: AuthorValidationStep, digest: string): string {
  return `chkreq_${createHash('sha256').update(JSON.stringify({
    step: step.step_id,
    digest,
  })).digest('hex').slice(0, 24)}`
}

function budgetClass(tier: AuthorValidationTier): 'metadata' | 'light' | 'focused' | 'deep' {
  if (tier === 'mutation_integrity') return 'light'
  if (tier === 'deep_falsification') return 'deep'
  if (tier === 'project_regression') return 'focused'
  return 'focused'
}

/**
 * Execute a controller-generated schedule. The author can suggest checks, but
 * this function creates the request identity, binds it to the live digest, and
 * feeds every requirement result through the same semantic proof binder used
 * by the interactive projection.
 */
export async function executeAuthorValidationSchedule(input: {
  schedule: AuthorValidationSchedule
  requirements: readonly AuthorRequirement[]
  workspace_digest: `sha256:${string}`
  task?: { task_id: string; revision: number }
  controller: CheckRequestController
  intelligence?: RepositoryIntelligenceSnapshot
  /** Optional controller adapter for baseline/candidate checks. It receives
   * the exact controller-authored request; callers must enforce identical
   * tool/environment policy and return `inconclusive` when they cannot. */
  differential?: (request: CheckRequest, step: AuthorValidationStep) => Promise<{
    status: 'compared' | 'inconclusive'
    regressions?: readonly string[]
    limitations?: readonly string[]
  }>
  now?: () => Date
}): Promise<{
  entries: AuthorValidationExecution[]
  validations: RequirementProofBinding['record'][]
  required_failures: string[]
  limitations: string[]
}> {
  const now = input.now ?? (() => new Date())
  const requirementMap = new Map(input.requirements.map((requirement) => [requirement.id, requirement]))
  const entries: AuthorValidationExecution[] = []
  const validations: RequirementProofBinding['record'][] = []
  const limitations = [...input.schedule.limitations]
  for (const step of input.schedule.steps) {
    const request = checkRequestSchema.parse({
      schema_version: 'critique.check-request.v1',
      request_id: requestId(step, input.workspace_digest),
      capability: step.capability,
      operation: step.operation,
      target: {
        paths: [...new Set(step.target_paths)],
        symbols: [...new Set(step.target_symbols)],
        test_ids: [...new Set(step.target_tests)],
        contract_ids: [...new Set(step.requirement_ids)],
      },
      purpose: step.reason,
      expected_observation: step.expected_observation,
      budget_class: budgetClass(step.tier),
    })
    try {
      const outcome = await input.controller.execute(structuredClone(request))
      const response: PiCheckToolResult = {
        request_id: request.request_id,
        check_id: outcome.result.check_id,
        status: outcome.result.status,
        ...(outcome.result.exit_code === undefined ? {} : { exit_code: outcome.result.exit_code }),
        evidence_eligible: outcome.assessment.evidence_eligible,
        maximum_strength: outcome.assessment.maximum_strength,
        proof_semantics: outcome.proof_semantics,
        binding: outcome.assessment.binding,
        workspace_digest: outcome.result.attestation.workspace_state_digest,
        observations: structuredClone(outcome.observations),
        limitations: [...outcome.assessment.limitations],
      }
      const bindings: RequirementProofBinding[] = []
      for (const requirementId of step.requirement_ids) {
        const requirement = requirementMap.get(requirementId)
        if (!requirement) {
          limitations.push(`Scheduled validation referenced unknown requirement ${requirementId}.`)
          continue
        }
        const evidenceId = input.task && outcome.resolved_check
          ? authorRequirementEvidenceId({
              task: input.task,
              requirement,
              request,
              check: outcome.resolved_check,
              result: outcome.result,
            })
          : undefined
        const binding = bindRequirementProof({
          requirement,
          request,
          response,
          // A schedule is controller-authored; contract IDs are still only
          // selectors, so semantic targets and observations remain required.
          binding_basis: 'controller_semantic_match',
          workspace_digest: input.workspace_digest,
          ...(evidenceId ? { evidence_id: evidenceId, task_revision: input.task!.revision } : {}),
          ...(input.intelligence ? { intelligence: input.intelligence } : {}),
          now,
        })
        bindings.push(binding)
        validations.push(binding.record)
      }
      let differential: AuthorValidationExecution['differential']
      const needsDifferential = step.tier === 'affected_regression'
        || step.tier === 'project_regression'
        || step.tier === 'deep_falsification'
      if (needsDifferential && !input.differential) {
        // Do not silently treat a candidate-only green run as a regression
        // proof.  Advisory affected checks remain useful evidence, while a
        // required project/deep tier blocks until an identical baseline is
        // available.
        differential = {
          status: 'inconclusive',
          regressions: [],
          limitations: ['No controller differential adapter was available; baseline/candidate attribution is inconclusive.'],
        }
        limitations.push(...differential.limitations)
      } else if (input.differential && needsDifferential) {
        try {
          const compared = await input.differential(structuredClone(request), step)
          differential = {
            status: compared.status,
            regressions: [...new Set(compared.regressions ?? [])],
            limitations: [...new Set(compared.limitations ?? [])],
          }
          limitations.push(...differential.limitations)
        } catch (error) {
          differential = {
            status: 'inconclusive', regressions: [],
            limitations: [`Differential validation could not be completed: ${error instanceof Error ? error.message : String(error)}`],
          }
          limitations.push(...differential.limitations)
        }
      }
      entries.push({ step, request, response, outcome, bindings, ...(differential ? { differential } : {}) })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      entries.push({ step, request, bindings: [], error: message })
      if (step.required) limitations.push(`Scheduled ${step.tier} validation failed: ${message}`)
    }
  }
  const requiredFailures = [
    ...input.schedule.unavailable_obligations.filter((item) => item.required).map((item) => item.obligation_id),
    ...entries.flatMap((entry) => {
    if (!entry.step.required) return []
    if (entry.error) return [entry.step.step_id]
    if (entry.bindings.some((binding) => !binding.sufficient)) return [entry.step.step_id]
    if (entry.response && (entry.response.status !== 'completed' || entry.response.exit_code !== 0)) return [entry.step.step_id]
    if (entry.differential && (entry.differential.status !== 'compared' || entry.differential.regressions.length > 0)) return [entry.step.step_id]
    return []
    }),
  ]
  return {
    entries,
    validations,
    required_failures: [...new Set(requiredFailures)],
    limitations: [...new Set(limitations)],
  }
}
