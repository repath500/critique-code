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
import { runCheckDag } from '../check-dag-runner.ts'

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

const REQUIREMENT_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'must', 'should', 'will',
  'add', 'allow', 'ensure', 'make', 'keep', 'preserve', 'support', 'return', 'value', 'behavior',
  'behaviour', 'existing', 'new', 'change', 'test', 'tests', 'spec', 'src', 'lib',
])

function pathStem(filePath: string): string {
  const base = filePath.split('/').at(-1) ?? filePath
  return base.replace(/\.(?:test|spec)\.[^.]+$/i, '').replace(/\.[^.]+$/, '').toLowerCase()
}

function requirementTokens(requirement: AuthorRequirement): string[] {
  const raw = `${requirement.description} ${requirement.surfaces.join(' ')} ${requirement.symbols.join(' ')}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !REQUIREMENT_STOP_WORDS.has(token))
  return [...new Set(raw)]
}

function symbolsForRequirement(
  requirement: AuthorRequirement,
  repository?: AuthorRepositoryContext,
): string[] {
  if (!repository?.symbols.length) return []
  const explicit = new Set(requirement.symbols)
  if (explicit.size > 0) {
    const exact = repository.symbols
      .filter((symbol) => explicit.has(symbol.name) || explicit.has(symbol.qualified_name))
      .slice(0, 10)
      .map((symbol) => symbol.qualified_name)
    if (exact.length > 0) return exact
  }
  const lower = requirement.description.toLowerCase()
  return repository.symbols
    .filter((symbol) => symbol.name.length >= 4 && lower.includes(symbol.name.toLowerCase()))
    .slice(0, 10)
    .map((symbol) => symbol.qualified_name)
}

export function rankTestsForRequirement(input: {
  requirement: AuthorRequirement
  repository?: AuthorRepositoryContext
  plan?: AuthorPlanRecord
  changed_paths: readonly string[]
  max_tests?: number
}): {
  focused_tests: string[]
  reasons_by_test: Map<string, string[]>
  has_requirement_specific_match: boolean
} {
  const plannedTests = new Set(
    (input.plan?.requirement_steps ?? [])
      .filter((step) => step.requirement_ids.includes(input.requirement.id))
      .flatMap((step) => step.expected_tests),
  )
  const candidates = new Map<string, { score: number; specific: boolean; reasons: string[]; baseScore: number }>()
  const ensure = (path: string, baseScore = 0) => {
    const existing = candidates.get(path)
    if (existing) return existing
    const created = { score: baseScore / 10, specific: false, reasons: [] as string[], baseScore }
    candidates.set(path, created)
    return created
  }
  for (const planned of plannedTests) {
    const entry = ensure(planned, 0)
    entry.score += 100
    entry.specific = true
    entry.reasons.push('planned')
  }
  const reqTokens = requirementTokens(input.requirement)
  const reqSymbols = new Set(input.requirement.symbols.map((symbol) => symbol.toLowerCase()))
  const surfaceStems = new Set([
    ...input.requirement.surfaces.map((surface) => surface.toLowerCase()),
    ...input.changed_paths.map(pathStem),
  ].filter(Boolean))

  for (const item of input.repository?.relevant_tests ?? []) {
    const entry = ensure(item.path, item.score)
    const lowerPath = item.path.toLowerCase()
    const stem = pathStem(item.path)
    const reasonsLower = item.reasons.map((reason) => reason.toLowerCase())
    const hasSymbolEdge = reasonsLower.some((reason) => reason.includes('test-to-symbol') || reason.includes('symbol'))
    const symbolNameHit = [...reqSymbols].some((symbol) =>
      reasonsLower.some((reason) => reason.includes(symbol)) || lowerPath.includes(symbol))
    if (hasSymbolEdge && (reqSymbols.size === 0 || symbolNameHit)) {
      entry.score += 60
      entry.specific = true
      entry.reasons.push('test-to-symbol')
    } else if (symbolNameHit) {
      entry.score += 45
      entry.specific = true
      entry.reasons.push('symbol-match')
    }
    if (stem && surfaceStems.has(stem)) {
      entry.score += 25
      entry.specific = true
      entry.reasons.push('path-stem')
    }
    const tokenHits = reqTokens.filter((token) => lowerPath.includes(token)).length
    if (tokenHits > 0) {
      entry.score += Math.min(30, tokenHits * 10)
      entry.specific = true
      entry.reasons.push('token-overlap')
    }
  }

  const ranked = [...candidates.entries()]
    .filter(([, meta]) => meta.specific)
    .sort(([leftPath, left], [rightPath, right]) =>
      right.score - left.score || right.baseScore - left.baseScore || leftPath.localeCompare(rightPath))
  const cap = Math.max(1, input.max_tests ?? 8)
  const selected = ranked.slice(0, cap)
  const reasonsByTest = new Map(selected.map(([path, meta]) => [path, meta.reasons]))
  return {
    focused_tests: selected.map(([path]) => path),
    reasons_by_test: reasonsByTest,
    has_requirement_specific_match: selected.length > 0,
  }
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
  max_tests_per_requirement?: number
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
  const regressionTier = (tier: AuthorValidationTier) => tier === 'affected_regression' || tier === 'project_regression'
  const canonicalTarget = (step: Omit<AuthorValidationStep, 'step_id'>): string => JSON.stringify([
    step.capability,
    [...new Set(step.target_paths)].sort(),
    [...new Set(step.target_symbols)].sort(),
    [...new Set(step.target_tests)].sort(),
    [...new Set(step.requirement_ids)].sort(),
  ])
  const add = (step: Omit<AuthorValidationStep, 'step_id'>) => {
    const id = stepId(step)
    if (steps.some((candidate) => candidate.step_id === id)) return
    if (regressionTier(step.tier)) {
      // Affected and project regression can resolve to the exact same
      // capability and canonical target. Run that work once, keeping the
      // stronger tier, the required flag, and both tier reasons.
      const signature = canonicalTarget(step)
      const index = steps.findIndex((candidate) => regressionTier(candidate.tier) && canonicalTarget(candidate) === signature)
      if (index >= 0) {
        const existing = steps[index]!
        const merged: AuthorValidationStep = {
          ...existing,
          tier: existing.tier === 'project_regression' || step.tier === 'project_regression' ? 'project_regression' : 'affected_regression',
          required: existing.required || step.required,
          reason: `${existing.reason} ${step.reason} (deduplicated: ${existing.tier} and ${step.tier} resolve to the same ${step.capability} target.)`,
        }
        merged.step_id = stepId(merged)
        steps[index] = merged
        return
      }
    }
    steps.push({ ...step, step_id: id })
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
    const symbols = symbolsForRequirement(requirement, input.repository)
    const ranked = rankTestsForRequirement({
      requirement,
      repository: input.repository,
      plan: input.plan,
      changed_paths: input.changed_paths,
      max_tests: input.max_tests_per_requirement,
    })
    const tests = ranked.focused_tests
    if (!ranked.has_requirement_specific_match && (input.repository?.relevant_tests.length ?? 0) > 0) {
      limitations.push(`No requirement-specific test identified for ${requirement.id}; propose a small behavior test before relying on focused validation.`)
    }
    const semantics = pair.proof_semantics
    const rankedSummary = tests.slice(0, 3).map((testPath) => `${testPath}[${(ranked.reasons_by_test.get(testPath) ?? []).join('+')}]`).join(', ')
    add({
      tier: 'focused_requirement', requirement_ids: [requirement.id], capability, operation: operationByCapability[capability],
      proof_semantics: semantics, target_paths: [...new Set([...input.changed_paths, ...tests])].slice(0, 100), target_symbols: symbols, target_tests: tests,
      expected_observation: `Demonstrate required outcome: ${requirement.description}`,
      reason: rankedSummary
        ? `Controller-mapped proof for ${requirement.description} (tests: ${rankedSummary})`
        : `Controller-mapped proof for ${requirement.description}`,
      required: true,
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
  differential?: (
    request: CheckRequest,
    step: AuthorValidationStep,
    options?: { candidate_outcome?: Promise<CheckRequestOutcome> },
  ) => Promise<{
    status: 'compared' | 'inconclusive'
    regressions?: readonly string[]
    limitations?: readonly string[]
  }>
  /** Maximum concurrently executing validation steps. Default 4; 1 restores
   * strictly sequential execution (including baseline-after-candidate). */
  concurrency?: number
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
  const concurrency = Math.max(1, Math.floor(input.concurrency ?? 4))
  type StepRun = { entry: AuthorValidationExecution; validations: RequirementProofBinding['record'][]; limitations: string[] }
  const runStep = async (step: AuthorValidationStep): Promise<StepRun> => {
    const stepValidations: RequirementProofBinding['record'][] = []
    const stepLimitations: string[] = []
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
    const needsDifferential = step.tier === 'affected_regression'
      || step.tier === 'project_regression'
      || step.tier === 'deep_falsification'
    type DifferentialAttempt = { ok: true; value: Awaited<ReturnType<NonNullable<typeof input.differential>>> } | { ok: false; error: unknown }
    // Execute the candidate check once and forward its promise to the
    // differential adapter so it can overlap baseline execution without
    // running the candidate test suite a second time.
    const candidatePromise = input.controller.execute(structuredClone(request))
    // Prevent an unhandled rejection if differential fails before awaiting.
    candidatePromise.catch(() => undefined)
    const startDifferential = (): Promise<DifferentialAttempt> => input.differential!(
      structuredClone(request),
      step,
      { candidate_outcome: candidatePromise },
    ).then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }))
    const overlapped = needsDifferential && input.differential && concurrency > 1 ? startDifferential() : undefined
    try {
      const outcome = await candidatePromise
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
          stepLimitations.push(`Scheduled validation referenced unknown requirement ${requirementId}.`)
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
        stepValidations.push(binding.record)
      }
      let differential: AuthorValidationExecution['differential']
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
        stepLimitations.push(...differential.limitations)
      } else if (input.differential && needsDifferential) {
        const attempt = await (overlapped ?? startDifferential())
        if (attempt.ok) {
          differential = {
            status: attempt.value.status,
            regressions: [...new Set(attempt.value.regressions ?? [])],
            limitations: [...new Set(attempt.value.limitations ?? [])],
          }
        } else {
          differential = {
            status: 'inconclusive', regressions: [],
            limitations: [`Differential validation could not be completed: ${attempt.error instanceof Error ? attempt.error.message : String(attempt.error)}`],
          }
        }
        stepLimitations.push(...differential.limitations)
      }
      return {
        entry: { step, request, response, outcome, bindings, ...(differential ? { differential } : {}) },
        validations: stepValidations,
        limitations: stepLimitations,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (step.required) stepLimitations.push(`Scheduled ${step.tier} validation failed: ${message}`)
      return { entry: { step, request, bindings: [], error: message }, validations: stepValidations, limitations: stepLimitations }
    }
  }
  // Steps are independent controller-authored checks: run them with bounded
  // concurrency and merge results back in schedule order.
  const settled = await runCheckDag({
    items: input.schedule.steps,
    getId: (_step, index) => String(index),
    concurrency,
    execute: (step) => runStep(step),
  })
  for (const result of settled) {
    if (result.status === 'rejected') throw result.error
    if (result.status !== 'fulfilled') continue
    entries.push(result.value.entry)
    validations.push(...result.value.validations)
    limitations.push(...result.value.limitations)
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
