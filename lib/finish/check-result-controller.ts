import {
  checkExecutionResultSchema,
  resolvedCheckSchema,
  type CheckExecutionResult,
  type EvidenceStrength,
  type ResolvedCheck,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'

export type CheckResultAssessment = {
  binding: 'valid' | 'invalid'
  evidence_eligible: boolean
  maximum_strength: EvidenceStrength
  limitations: string[]
}

const policyStrength: Record<ResolvedCheck['evidence_policy'], EvidenceStrength> = {
  'context-only.v1': 'E0_ASSERTION',
  'static-observation.v1': 'E1_STATIC_OBSERVATION',
  'structural-trace.v1': 'E2_STRUCTURAL_TRACE',
  'behavioral-reproduction.v1': 'E3_BEHAVIORAL_REPRODUCTION',
  'controlled-before-after.v1': 'E4_CONTROLLED_BEFORE_AFTER',
  'falsification-resistant.v1': 'E5_FALSIFICATION_RESISTANT',
}

function sameState(left: ResolvedCheck['state'], right: CheckExecutionResult['state']): boolean {
  return canonicalCritiqueJson(left) === canonicalCritiqueJson(right)
}

/**
 * Validates whether a runner result can enter evidence processing. This Module
 * deliberately does not infer whether a test result proves the requested
 * behavior; parser-specific semantics are evaluated later.
 */
export function assessCheckResult(
  rawCheck: ResolvedCheck,
  rawResult: CheckExecutionResult,
): CheckResultAssessment {
  const check = resolvedCheckSchema.parse(rawCheck)
  const result = checkExecutionResultSchema.parse(rawResult)
  const limitations: string[] = []
  let binding: CheckResultAssessment['binding'] = 'valid'
  let eligible = true

  if (result.check_id !== check.check_id) {
    binding = 'invalid'
    eligible = false
    limitations.push('The runner result belongs to a different resolved check.')
  }
  if (!sameState(check.state, result.state)) {
    binding = 'invalid'
    eligible = false
    limitations.push('The runner result is bound to a different repository or environment state.')
  }
  if (result.attestation.workspace_state_digest !== check.state.tree_digest) {
    binding = 'invalid'
    eligible = false
    limitations.push('The runner attested execution against a different workspace state.')
  }
  if (result.attestation.tool_binary_digest !== check.tool.binary_digest) {
    binding = 'invalid'
    eligible = false
    limitations.push('The executed tool binary does not match the resolved tool provenance.')
  }
  const expectedDependencies = Object.fromEntries(check.dependencies.map((item) => [item.dependency_id, item.digest]))
  if (canonicalCritiqueJson(result.attestation.dependency_digests) !== canonicalCritiqueJson(expectedDependencies)) {
    binding = 'invalid'
    eligible = false
    limitations.push('The executed rules, database, config, or runtime dependencies do not match the Resolved Check.')
  }
  if (result.status !== 'completed') {
    eligible = false
    limitations.push(`The check did not complete: ${result.status}.`)
  }
  if (result.attestation.network === 'unsupported') {
    eligible = false
    limitations.push(`The runner could not enforce the ${check.network.mode} network policy.`)
  }
  if (result.attestation.writes === 'unsupported') {
    eligible = false
    limitations.push(`The runner could not enforce the ${check.writes.mode} write policy.`)
  }

  const mandatoryResources = [
    ['wall timeout', result.attestation.resources.wall_timeout],
    ['output byte limit', result.attestation.resources.output_bytes],
    ['artifact byte limit', result.attestation.resources.artifact_bytes],
  ] as const
  for (const [name, enforcement] of mandatoryResources) {
    if (enforcement !== 'enforced') {
      eligible = false
      limitations.push(`The runner did not fully enforce the ${name}.`)
    }
  }

  const hardeningResources = [
    ['CPU time', result.attestation.resources.cpu_time],
    ['memory', result.attestation.resources.memory],
    ['process count', result.attestation.resources.process_count],
    ['open file', result.attestation.resources.open_files],
  ] as const
  for (const [name, enforcement] of hardeningResources) {
    if (enforcement !== 'enforced') limitations.push(`The runner reported ${enforcement} ${name} enforcement.`)
  }

  let maximumStrength = policyStrength[check.evidence_policy]
  const hardened = hardeningResources.every(([, enforcement]) => enforcement === 'enforced')
  if (maximumStrength === 'E5_FALSIFICATION_RESISTANT' && !hardened) {
    maximumStrength = 'E4_CONTROLLED_BEFORE_AFTER'
    limitations.push('Falsification-resistant evidence requires full CPU, memory, process, and open-file enforcement.')
  }
  if (check.evidence_policy === 'context-only.v1') {
    eligible = false
    limitations.push('This capability is context-only and cannot be promoted to evidence.')
  }

  return {
    binding,
    evidence_eligible: binding === 'valid' && eligible,
    maximum_strength: maximumStrength,
    limitations: [...new Set(limitations)],
  }
}
