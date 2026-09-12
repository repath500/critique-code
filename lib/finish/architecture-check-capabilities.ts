import type { CheckResourceEnvelope } from '@critique/protocol'

import type { CheckCapabilityDefinition } from './check-runtime.ts'
import type { InstalledStaticAnalysisTool } from './static-check-capabilities.ts'

const resources: CheckResourceEnvelope = {
  wall_timeout_ms: 3 * 60_000,
  cpu_time_ms: 2 * 60_000,
  memory_mb: 2_048,
  process_limit: 64,
  open_file_limit: 2_048,
  output_bytes: 64 * 1024 * 1024,
  artifact_bytes: 0,
}

function projectRelative(path: string, cwd: string): string {
  if (cwd === '.') return path
  if (path === cwd) return '.'
  if (!path.startsWith(`${cwd}/`)) throw new Error(`Architecture target ${path} is outside project ${cwd}.`)
  return path.slice(cwd.length + 1)
}

/** Signed-rule dependency validation for JS/TS module architecture. */
export function architectureCheckCapabilityDefinitions(input: {
  dependency_cruiser?: InstalledStaticAnalysisTool
}): CheckCapabilityDefinition[] {
  if (!input.dependency_cruiser) return []
  const tool = input.dependency_cruiser
  if (tool.policy_dependency.kind !== 'config') throw new Error('dependency-cruiser requires a signed JSON config dependency.')
  return [{
    capability: 'architecture.dependencies', operations: ['scan'], executable: tool.executable, tool: tool.provenance,
    dependencies: [tool.policy_dependency], resources,
    network: { mode: 'disabled', allowed_hosts: [] }, writes: { mode: 'none', allowed_paths: [] },
    parser: 'dependency-cruiser-json.v1', evidence_policy: 'structural-trace.v1', proof_semantics: 'diagnostic_findings',
    selection_source: tool.provenance.source === 'repository_pinned' ? 'repository_tool' : 'critique_managed',
    buildArguments(request, context) {
      const targets = request.target.paths.length > 0
        ? request.target.paths.map((path) => projectRelative(path, context.project_cwd)) : ['.']
      return {
        args: ['--config', tool.policy_dependency.path, '--output-type', 'json', '--no-metrics', '--', ...targets],
        relevant_paths: request.target.paths,
      }
    },
  }]
}
