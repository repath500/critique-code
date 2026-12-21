import { createHash } from 'node:crypto'

import {
  checkRequestSchema,
  checkExecutionResultSchema,
  checkProofSemanticsSchema,
  evidenceStrengthSchema,
  hypothesisLedgerRecordSchema,
  proofExecutionRecordSchema,
  proofQueueEntrySchema,
  toolObservationSchema,
  type CheckProofSemantics,
  type DefectClass,
  type HypothesisLedgerRecord,
  type ProofExecutionRecord,
  type ProofQueueEntry,
  type ToolObservation,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'

const materialKinds = new Set<ToolObservation['kind']>([
  'diagnostic', 'secret', 'vulnerability', 'contract_change', 'test_result',
  'coverage', 'mutation', 'benchmark',
])

function identifier(prefix: 'chkreq' | 'ev' | 'proofx', input: unknown): string {
  return `${prefix}_${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex').slice(0, 24)}`
}

function materialObservations(outcome: CheckRequestOutcome): ToolObservation[] {
  return outcome.observations.filter((observation) => materialKinds.has(observation.kind)
    && observation.severity !== 'info')
}

function validatedOutcome(raw: CheckRequestOutcome): CheckRequestOutcome {
  const result = checkExecutionResultSchema.parse(raw.result)
  const observations = raw.observations.map((observation) => toolObservationSchema.parse(observation))
  if (observations.some((observation) => observation.check_id !== result.check_id)) {
    throw new Error('Proof Check returned an Observation for a different check.')
  }
  if (raw.assessment.binding !== 'valid' && raw.assessment.binding !== 'invalid') {
    throw new Error('Proof Check returned an invalid binding assessment.')
  }
  return {
    result,
    observations,
    proof_semantics: checkProofSemanticsSchema.parse(raw.proof_semantics),
    assessment: {
      binding: raw.assessment.binding,
      evidence_eligible: Boolean(raw.assessment.evidence_eligible),
      maximum_strength: evidenceStrengthSchema.parse(raw.assessment.maximum_strength),
      limitations: raw.assessment.limitations.map((limitation) => String(limitation).slice(0, 2_000)),
    },
  }
}

const EMPTY_TEST_RUN_PATTERN = /(?:\b(?:0 tests?|no tests? (?:found|ran|run|executed|matched)|collected 0 items)\b|^#\s*tests\s+0\b)/im
const SETUP_FAILURE_PATTERN = /\b(?:ECONNREFUSED|ENOTFOUND|MODULE_NOT_FOUND|Cannot find module|fixture missing|setup failed|beforeAll failed|test runner crashed|ERR_MODULE_NOT_FOUND)\b/i

function numericMeta(metadata: Record<string, unknown>, key: string): number | undefined {
  const value = metadata[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function interpretRepositoryTest(outcome: CheckRequestOutcome): {
  disposition?: 'supports' | 'refutes'
  limitation?: string
} {
  if (outcome.result.status !== 'completed') {
    return { limitation: `Test execution ended with status ${outcome.result.status}; timeouts, blocks, or runner errors cannot settle a Hypothesis.` }
  }
  const exitCode = outcome.result.exit_code
  const testResults = outcome.observations.filter((observation) => observation.kind === 'test_result')
  const summary = outcome.result.output_summary

  if (exitCode === 0) {
    const reportedEmptySelection = testResults.some((observation) => {
      const executed = numericMeta(observation.metadata, 'executed')
      const selected = numericMeta(observation.metadata, 'selected')
      const passed = numericMeta(observation.metadata, 'passed')
      const skipped = numericMeta(observation.metadata, 'skipped')
      if (executed === 0 || selected === 0) return true
      if (skipped !== undefined && skipped > 0 && passed === 0) return true
      return observation.metadata.status === 'skipped'
    })
    const allSkipped = testResults.length > 0 && testResults.every((observation) => observation.metadata.status === 'skipped')
    if (reportedEmptySelection || allSkipped || EMPTY_TEST_RUN_PATTERN.test(summary)) {
      return { limitation: 'Test command exited 0 with zero executed or all-skipped test cases; an empty or skipped selection cannot refute a Hypothesis.' }
    }
    return { disposition: 'refutes' }
  }

  const explicitSetupFailure = testResults.some((observation) =>
    observation.metadata.setup_error === true
    || observation.metadata.outcome === 'infra_error'
    || observation.metadata.outcome === 'setup_error')
  const hasAssertionFailure = testResults.some((observation) =>
    observation.severity === 'error' || observation.severity === 'critical'
      ? observation.metadata.setup_error !== true && observation.metadata.outcome !== 'infra_error' && observation.metadata.outcome !== 'setup_error'
      : false)
  if (explicitSetupFailure && !hasAssertionFailure) {
    return { limitation: 'Test command failed during setup or environment initialization rather than a behavioral assertion; setup failures are inconclusive.' }
  }
  if (testResults.length === 0 && SETUP_FAILURE_PATTERN.test(summary)) {
    return { limitation: 'Test command output indicates a setup, fixture, or module-resolution error rather than a behavioral regression; rerun with a valid environment.' }
  }
  return { disposition: 'supports' }
}

function interpretation(semantics: CheckProofSemantics, defectClass: DefectClass, outcome: CheckRequestOutcome): {
  disposition?: 'supports' | 'refutes'
  limitation?: string
} {
  const material = materialObservations(outcome)
  const exitCode = outcome.result.exit_code
  if (semantics === 'context_only') return { limitation: 'Context-only checks cannot settle a Hypothesis.' }
  if (semantics === 'repository_test') return interpretRepositoryTest(outcome)
  if (semantics === 'reproduction_probe') {
    if (exitCode === 0) return { disposition: 'supports' }
    if (exitCode === 1) return { disposition: 'refutes' }
    return { limitation: 'Reproduction probes reserve exit 0 for reproduced and exit 1 for not reproduced; another exit is inconclusive.' }
  }
  if (semantics === 'diagnostic_findings') {
    return material.length > 0
      ? { disposition: 'supports' }
      : { limitation: 'No material diagnostic Observation was produced; absence is not treated as refutation.' }
  }
  if (semantics === 'structural_presence') return { disposition: outcome.observations.length > 0 ? 'supports' : 'refutes' }
  if (semantics === 'contract_break') {
    if (!['contract', 'migration'].includes(defectClass)) {
      return { limitation: 'Contract comparison can settle only contract or migration Hypotheses.' }
    }
    const breaks = outcome.observations.filter((observation) => observation.kind === 'contract_change'
      && ['error', 'critical'].includes(observation.severity))
    if (breaks.length > 0) return { disposition: 'supports' }
    if (exitCode === 0) return { disposition: 'refutes' }
    return { limitation: 'Contract comparison failed without a normalized breaking-change Observation; tool or input failure is not contract evidence.' }
  }
  if (semantics === 'coverage_threshold') {
    if (defectClass !== 'test_gap') return { limitation: 'Changed-region coverage is test-sufficiency evidence, not evidence for a production defect.' }
    if (exitCode !== 0) return { limitation: 'Changed-region coverage is inconclusive because the selected test execution did not pass.' }
    const coverage = outcome.observations.filter((observation) => observation.kind === 'coverage')
    if (coverage.length === 0) return { limitation: 'Coverage proof produced no normalized coverage Observation.' }
    return { disposition: coverage.some((observation) => observation.severity !== 'info') ? 'supports' : 'refutes' }
  }
  if (semantics === 'mutation_survivors') {
    if (defectClass !== 'test_gap') return { limitation: 'Mutation survival is test-sufficiency evidence, not evidence for a production defect.' }
    const mutations = outcome.observations.filter((observation) => observation.kind === 'mutation')
    if (mutations.length === 0) return { limitation: 'Mutation proof produced no normalized mutation Observation.' }
    return { disposition: mutations.some((observation) => observation.severity !== 'info') ? 'supports' : 'refutes' }
  }
  if (defectClass !== 'performance') return { limitation: 'Benchmark comparison can settle only performance Hypotheses.' }
  const benchmarks = outcome.observations.filter((observation) => observation.kind === 'benchmark')
  if (benchmarks.length === 0) return { limitation: 'Benchmark proof produced no normalized benchmark Observation.' }
  return { disposition: benchmarks.some((observation) => observation.severity !== 'info') ? 'supports' : 'refutes' }
}

export type ProofExecutionControllerOptions = {
  checks: CheckRequestController
  now?: () => Date
}

/**
 * Deep proof-execution Module. It owns request identity, Check dispatch, proof
 * semantics, and evidence binding so specialist and adjudicator callers cannot
 * reinterpret the same result differently.
 */
export class ProofExecutionController {
  readonly #checks: CheckRequestController
  readonly #now: () => Date

  constructor(options: ProofExecutionControllerOptions) {
    this.#checks = options.checks
    this.#now = options.now ?? (() => new Date())
  }

  async execute(rawHypothesis: HypothesisLedgerRecord, rawEntry: ProofQueueEntry): Promise<ProofExecutionRecord> {
    const hypothesis = hypothesisLedgerRecordSchema.parse(rawHypothesis)
    const entry = proofQueueEntrySchema.parse(rawEntry)
    if (entry.hypothesis_id !== hypothesis.hypothesis_id) throw new Error('Proof queue entry targets a different Hypothesis.')
    const request = checkRequestSchema.parse({
      schema_version: 'critique.check-request.v1',
      request_id: identifier('chkreq', { hypothesis_id: hypothesis.hypothesis_id, queue_id: entry.queue_id, request: entry.request }),
      ...entry.request,
      target: {
        ...entry.request.target,
        paths: [...new Set([
          ...entry.request.target.paths,
          ...hypothesis.subject.affected_code.filter((location) => location.start_line).map((location) => location.path),
        ])].sort(),
        regions: hypothesis.subject.affected_code.flatMap((location) => location.start_line ? [{
          path: location.path,
          start_line: location.start_line,
          end_line: location.end_line ?? location.start_line,
        }] : []),
      },
    })
    const outcome = validatedOutcome(await this.#checks.execute(request))
    const limitations = [...outcome.assessment.limitations]
    let interpreted: ReturnType<typeof interpretation> = {}
    if (outcome.assessment.evidence_eligible) interpreted = interpretation(outcome.proof_semantics, hypothesis.subject.defect_class, outcome)
    else limitations.push('The Check Result was not eligible for evidence interpretation.')
    if (interpreted.limitation) limitations.push(interpreted.limitation)
    const stateMatches = outcome.result.state.tree_digest === hypothesis.repository_state_digest
    if (interpreted.disposition && !stateMatches) {
      limitations.push('Check evidence was produced against a different Hypothesis repository state.')
    }
    const disposition = stateMatches ? interpreted.disposition : undefined
    const evidence = disposition ? {
      evidence_id: identifier('ev', { hypothesis_id: hypothesis.hypothesis_id, check_id: outcome.result.check_id, disposition }),
      check_id: outcome.result.check_id,
      repository_state_digest: outcome.result.state.tree_digest,
      strength: outcome.assessment.maximum_strength,
      disposition,
      controller_validated: true,
    } as const : undefined
    const content = {
      hypothesis_id: hypothesis.hypothesis_id,
      queue_id: entry.queue_id,
      check_id: outcome.result.check_id,
      proof_semantics: outcome.proof_semantics,
      outcome: disposition ?? 'inconclusive',
      ...(evidence ? { evidence } : {}),
      limitations: [...new Set(limitations)].slice(0, 50),
    }
    return proofExecutionRecordSchema.parse({
      schema_version: 'critique.proof-execution.v1',
      proof_execution_id: identifier('proofx', content),
      ...content,
      interpreted_at: this.#now().toISOString(),
    })
  }
}
