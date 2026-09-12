import { createHash } from 'node:crypto'

import type {
  CheckExecutionDependency,
  CheckResourceEnvelope,
} from '@critique/protocol'

import type { CheckCapabilityDefinition } from './check-runtime.ts'
import type { InstalledCheckTool } from './static-check-capabilities.ts'

export type ContractComparisonPair = {
  contract_id: string
  candidate_path: string
  baseline: CheckExecutionDependency
}

export type ContractCheckToolset = {
  openapi_diff?: InstalledCheckTool & { policy_dependency: CheckExecutionDependency }
  buf?: InstalledCheckTool & { policy_dependency: CheckExecutionDependency }
  graphql_inspector?: InstalledCheckTool & { policy_dependency: CheckExecutionDependency }
}

const resources: CheckResourceEnvelope = {
  wall_timeout_ms: 3 * 60_000,
  cpu_time_ms: 2 * 60_000,
  memory_mb: 2_048,
  process_limit: 64,
  open_file_limit: 2_048,
  output_bytes: 16 * 1024 * 1024,
  artifact_bytes: 0,
}

function variant(prefix: string, pair: ContractComparisonPair): string {
  return `${prefix}-${createHash('sha256').update(`${pair.contract_id}:${pair.candidate_path}:${pair.baseline.digest}`).digest('hex').slice(0, 12)}`
}

function pairMatches(pair: ContractComparisonPair, capability: 'contract.openapi' | 'contract.protobuf' | 'contract.graphql') {
  return (request: Parameters<NonNullable<CheckCapabilityDefinition['matches']>>[0]): boolean =>
    request.capability === capability
    && request.target.paths.length === 1 && request.target.paths[0] === pair.candidate_path
    && request.target.contract_ids.length === 1 && request.target.contract_ids[0] === pair.contract_id
}

function projectRelative(path: string, cwd: string): string {
  if (cwd === '.') return path
  if (!path.startsWith(`${cwd}/`)) throw new Error(`Contract ${path} is outside project ${cwd}.`)
  return path.slice(cwd.length + 1)
}

function validatePair(pair: ContractComparisonPair): void {
  if (!pair.contract_id.trim() || pair.contract_id.length > 512) throw new Error('Contract comparison requires a bounded contract ID.')
  if (!pair.candidate_path.trim() || pair.candidate_path.startsWith('/') || pair.candidate_path.split('/').includes('..')) {
    throw new Error('Contract comparison candidate path must be repository-relative.')
  }
  if (pair.baseline.kind !== 'runtime') throw new Error('Contract comparison baseline must be a controller-generated runtime artifact.')
}

/** Fixed-argv compatibility checks against controller-captured baseline artifacts. */
export function contractCheckCapabilityDefinitions(input: {
  tools: ContractCheckToolset
  openapi_pairs?: readonly ContractComparisonPair[]
  protobuf_pairs?: readonly ContractComparisonPair[]
  graphql_pairs?: readonly ContractComparisonPair[]
}): CheckCapabilityDefinition[] {
  const definitions: CheckCapabilityDefinition[] = []
  if (input.tools.openapi_diff) {
    if (input.tools.openapi_diff.policy_dependency.kind !== 'config') throw new Error('OpenAPI Diff requires a signed config dependency.')
    for (const pair of input.openapi_pairs ?? []) {
      validatePair(pair)
      definitions.push({
        capability: 'contract.openapi', variant_id: variant('openapi', pair), operations: ['compare'],
        executable: input.tools.openapi_diff.executable, tool: input.tools.openapi_diff.provenance,
        dependencies: [pair.baseline, input.tools.openapi_diff.policy_dependency], resources,
        network: { mode: 'disabled', allowed_hosts: [] }, writes: { mode: 'none', allowed_paths: [] },
        parser: 'contract-state.v1', evidence_policy: 'static-observation.v1', proof_semantics: 'contract_break',
        selection_source: 'critique_managed', matches: pairMatches(pair, 'contract.openapi'),
        buildArguments(request, context) {
          return {
            args: [pair.baseline.path, projectRelative(pair.candidate_path, context.project_cwd),
              '--state', '--fail-on-incompatible', '--config-file', input.tools.openapi_diff!.policy_dependency.path, '--log', 'OFF'],
            relevant_paths: request.target.paths,
          }
        },
      })
    }
  }
  if (input.tools.buf) {
    if (input.tools.buf.policy_dependency.kind !== 'config') throw new Error('Buf breaking requires a signed config dependency.')
    for (const pair of input.protobuf_pairs ?? []) {
      validatePair(pair)
      definitions.push({
        capability: 'contract.protobuf', variant_id: variant('protobuf', pair), operations: ['compare'],
        executable: input.tools.buf.executable, tool: input.tools.buf.provenance,
        dependencies: [pair.baseline, input.tools.buf.policy_dependency], resources,
        network: { mode: 'disabled', allowed_hosts: [] }, writes: { mode: 'none', allowed_paths: [] },
        parser: 'buf-breaking-json.v1', evidence_policy: 'static-observation.v1', proof_semantics: 'contract_break',
        selection_source: 'critique_managed', matches: pairMatches(pair, 'contract.protobuf'),
        buildArguments(request, context) {
          return {
            args: ['breaking', '.', '--against', pair.baseline.path, '--config', input.tools.buf!.policy_dependency.path,
              '--error-format', 'json', '--disable-symlinks', '--timeout', '120s', '--limit-to-input-files',
              '--path', projectRelative(pair.candidate_path, context.project_cwd)],
            relevant_paths: request.target.paths,
          }
        },
      })
    }
  }
  if (input.tools.graphql_inspector) {
    if (input.tools.graphql_inspector.policy_dependency.kind !== 'config') {
      throw new Error('Critique GraphQL Inspector requires a signed config dependency.')
    }
    for (const pair of input.graphql_pairs ?? []) {
      validatePair(pair)
      definitions.push({
        capability: 'contract.graphql', variant_id: variant('graphql', pair), operations: ['compare'],
        executable: input.tools.graphql_inspector.executable, tool: input.tools.graphql_inspector.provenance,
        dependencies: [pair.baseline, input.tools.graphql_inspector.policy_dependency], resources,
        network: { mode: 'disabled', allowed_hosts: [] }, writes: { mode: 'none', allowed_paths: [] },
        parser: 'graphql-inspector-json.v1', evidence_policy: 'static-observation.v1', proof_semantics: 'contract_break',
        selection_source: 'critique_managed', matches: pairMatches(pair, 'contract.graphql'),
        buildArguments(request, context) {
          return {
            args: ['diff', '--baseline', pair.baseline.path,
              '--candidate', projectRelative(pair.candidate_path, context.project_cwd),
              '--config', input.tools.graphql_inspector!.policy_dependency.path,
              '--format', 'critique.graphql-inspector-output.v1'],
            relevant_paths: request.target.paths,
          }
        },
      })
    }
  }
  return definitions
}
