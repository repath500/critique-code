import { createHash } from 'node:crypto'
import { dirname } from 'node:path'

import {
  capabilityManifestSchema,
  checkCapabilityIdSchema,
  repositoryProjectCapabilitySchema,
  toolProvenanceSchema,
  type CapabilityManifest,
  type CheckCapabilityId,
  type CheckExecutionDependency,
  type CheckResourceEnvelope,
  type RepositoryProjectCapability,
  type StateRef,
  type ToolProvenance,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'
import type { CheckCapabilityDefinition, CheckResolver } from './check-runtime.ts'

export type InstalledCheckTool = {
  executable: string
  provenance: ToolProvenance
}

export type InstalledStaticAnalysisTool = InstalledCheckTool & {
  policy_dependency: CheckExecutionDependency
  database_dependency?: CheckExecutionDependency
}

/** CodeQL runs through the critique-managed two-step wrapper script. */
export type InstalledCodeqlTool = InstalledCheckTool & {
  /** Absolute path to the real `codeql` binary the wrapper invokes. */
  binary: string
}

export type StaticCheckToolset = {
  ripgrep?: InstalledCheckTool
  ast_grep?: InstalledCheckTool
  gitleaks?: InstalledCheckTool
  shellcheck?: InstalledCheckTool
  codeql?: InstalledCodeqlTool
  semgrep?: InstalledStaticAnalysisTool
  /** Semgrep-compatible fork; used for scan.static only when semgrep is absent. */
  opengrep?: InstalledStaticAnalysisTool
  osv_scanner?: InstalledStaticAnalysisTool
}

const AST_GREP_RULE_PATH = /^\.?[A-Za-z0-9][A-Za-z0-9._/-]*\.ya?ml$/

/** Agent-supplied ast-grep rule files must be workspace-relative YAML paths. */
export function isAstGrepRulePath(query: string): boolean {
  return AST_GREP_RULE_PATH.test(query) && !query.split('/').includes('..')
}

const SHELL_SCRIPT_EXTENSION = /\.(?:sh|bash|ksh|zsh)$/i

export function isShellCheckTargetPath(path: string): boolean {
  return SHELL_SCRIPT_EXTENSION.test(path.replaceAll('\\', '/'))
}

const DEFAULT_SEARCH_RESOURCES: CheckResourceEnvelope = {
  wall_timeout_ms: 15_000,
  cpu_time_ms: 10_000,
  memory_mb: 512,
  process_limit: 16,
  open_file_limit: 256,
  output_bytes: 4_000_000,
  artifact_bytes: 0,
}

const STATIC_ANALYSIS_RESOURCES: CheckResourceEnvelope = {
  wall_timeout_ms: 5 * 60_000,
  cpu_time_ms: 4 * 60_000,
  memory_mb: 2_048,
  process_limit: 64,
  open_file_limit: 2_048,
  output_bytes: 32 * 1024 * 1024,
  artifact_bytes: 0,
}

const CODEQL_RESOURCES: CheckResourceEnvelope = {
  wall_timeout_ms: 30 * 60_000,
  cpu_time_ms: 25 * 60_000,
  memory_mb: 4_096,
  process_limit: 128,
  open_file_limit: 4_096,
  output_bytes: 64 * 1024 * 1024,
  artifact_bytes: 0,
}

const DEPENDENCY_SCAN_RESOURCES: CheckResourceEnvelope = {
  ...STATIC_ANALYSIS_RESOURCES,
  wall_timeout_ms: 3 * 60_000,
  cpu_time_ms: 2 * 60_000,
  memory_mb: 1_024,
}

const SECRET_SCAN_RESOURCES: CheckResourceEnvelope = {
  wall_timeout_ms: 60_000,
  cpu_time_ms: 45_000,
  memory_mb: 512,
  process_limit: 16,
  open_file_limit: 256,
  output_bytes: 8 * 1024 * 1024,
  artifact_bytes: 0,
}

function selectionSource(source: ToolProvenance['source']): CheckCapabilityDefinition['selection_source'] {
  return source === 'critique_managed' ? 'critique_managed' : 'repository_tool'
}

function gitleaksScanTarget(paths: readonly string[], projectCwd: string): string {
  const relative = projectRelativePaths(paths.length > 0 ? paths : ['.'], projectCwd)
  if (relative.includes('.')) return '.'
  if (relative.length === 1) return relative[0]!
  const segments = relative.map((path) => path.split('/'))
  const prefix: string[] = []
  const maxDepth = Math.min(...segments.map((parts) => Math.max(0, parts.length - 1)))
  for (let index = 0; index < maxDepth; index += 1) {
    const part = segments[0]?.[index]
    if (!part || !segments.every((candidate) => candidate[index] === part)) break
    prefix.push(part)
  }
  return prefix.length > 0 ? prefix.join('/') : '.'
}

function requireQuery(query: string | undefined, capability: CheckCapabilityId): string {
  if (!query) throw new Error(`Check capability ${capability} requires a query.`)
  return query
}

function normalizedTool(input: InstalledCheckTool): InstalledCheckTool {
  if (!input.executable.startsWith('/')) throw new Error(`Managed tool ${input.provenance.tool_id} requires an absolute executable path.`)
  return { executable: input.executable, provenance: toolProvenanceSchema.parse(input.provenance) }
}

function projectRelativePaths(paths: readonly string[], projectCwd: string): string[] {
  if (projectCwd === '.') return [...paths]
  return paths.map((path) => {
    if (path === projectCwd) return '.'
    if (!path.startsWith(`${projectCwd}/`)) throw new Error(`Target path ${path} is outside project ${projectCwd}.`)
    return path.slice(projectCwd.length + 1)
  })
}

function osvOfflineEnvironment(databasePath: string): Record<string, string> {
  const cacheDirectory = dirname(databasePath)
  if (cacheDirectory === '/' || cacheDirectory === '.' || cacheDirectory === '') {
    throw new Error('OSV-Scanner offline database must live under a dedicated cache directory, not the filesystem root.')
  }
  return { OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY: cacheDirectory }
}

export function staticCheckCapabilityDefinitions(toolset: StaticCheckToolset): CheckCapabilityDefinition[] {
  const definitions: CheckCapabilityDefinition[] = []
  if (toolset.ripgrep) {
    const tool = normalizedTool(toolset.ripgrep)
    definitions.push({
      capability: 'search.literal',
      operations: ['query'],
      executable: tool.executable,
      tool: tool.provenance,
      resources: DEFAULT_SEARCH_RESOURCES,
      network: { mode: 'disabled', allowed_hosts: [] },
      writes: { mode: 'none', allowed_paths: [] },
      parser: 'ripgrep-json.v1',
      evidence_policy: 'context-only.v1',
      proof_semantics: 'context_only',
      selection_source: tool.provenance.source === 'repository_pinned' ? 'repository_tool' : 'critique_managed',
      buildArguments(request, context) {
        const query = requireQuery(request.target.query, request.capability)
        const paths = request.target.paths.length > 0 ? projectRelativePaths(request.target.paths, context.project_cwd) : ['.']
        return {
          args: ['--json', '--fixed-strings', '--no-heading', '--color', 'never', '--', query, ...paths],
          relevant_paths: request.target.paths,
        }
      },
    })
  }
  if (toolset.ast_grep) {
    const tool = normalizedTool(toolset.ast_grep)
    definitions.push({
      capability: 'search.structural',
      operations: ['query', 'scan'],
      executable: tool.executable,
      tool: tool.provenance,
      resources: DEFAULT_SEARCH_RESOURCES,
      network: { mode: 'disabled', allowed_hosts: [] },
      writes: { mode: 'none', allowed_paths: [] },
      parser: 'ast-grep-json.v1',
      evidence_policy: 'static-observation.v1',
      proof_semantics: 'structural_presence',
      selection_source: tool.provenance.source === 'repository_pinned' ? 'repository_tool' : 'critique_managed',
      buildArguments(request, context) {
        const query = requireQuery(request.target.query, request.capability)
        const paths = request.target.paths.length > 0 ? projectRelativePaths(request.target.paths, context.project_cwd) : ['.']
        // scan: the query names an agent-supplied structural rule file in
        // the workspace (digest-bound by the tree state), run via
        // `ast-grep scan`. query: the query is a structural pattern.
        if (request.operation === 'scan') {
          if (!isAstGrepRulePath(query)) {
            throw new Error('ast-grep scan requires a workspace-relative .yml/.yaml rule file path as its query.')
          }
          return {
            args: ['scan', '--rule', query, '--json', '--', ...paths],
            relevant_paths: request.target.paths,
          }
        }
        return {
          args: ['run', '--pattern', query, '--json', '--', ...paths],
          relevant_paths: request.target.paths,
        }
      },
    })
  }
  if (toolset.shellcheck) {
    const tool = normalizedTool(toolset.shellcheck)
    definitions.push({
      capability: 'lint.shell',
      operations: ['run'],
      executable: tool.executable,
      tool: tool.provenance,
      resources: SECRET_SCAN_RESOURCES,
      network: { mode: 'disabled', allowed_hosts: [] },
      writes: { mode: 'none', allowed_paths: [] },
      parser: 'shellcheck-json.v1',
      evidence_policy: 'static-observation.v1',
      proof_semantics: 'diagnostic_findings',
      selection_source: selectionSource(tool.provenance.source),
      matches(request) {
        return request.target.paths.length === 0 || request.target.paths.some(isShellCheckTargetPath)
      },
      buildArguments(request, context) {
        const shellTargets = request.target.paths.filter(isShellCheckTargetPath)
        const relative = shellTargets.length > 0 ? projectRelativePaths(shellTargets, context.project_cwd) : []
        return {
          args: ['-f', 'json', '--norc', '--', ...relative],
          relevant_paths: shellTargets,
        }
      },
    })
  }
  if (toolset.gitleaks) {
    const tool = normalizedTool(toolset.gitleaks)
    definitions.push({
      capability: 'scan.secrets',
      operations: ['scan'],
      executable: tool.executable,
      tool: tool.provenance,
      resources: SECRET_SCAN_RESOURCES,
      network: { mode: 'disabled', allowed_hosts: [] },
      writes: { mode: 'none', allowed_paths: [] },
      parser: 'gitleaks-json.v1',
      evidence_policy: 'static-observation.v1',
      proof_semantics: 'diagnostic_findings',
      selection_source: selectionSource(tool.provenance.source),
      buildArguments(request, context) {
        const target = gitleaksScanTarget(request.target.paths, context.project_cwd)
        return {
          args: [
            'dir',
            '--report-format', 'json',
            '--report-path', '/dev/stdout',
            '--redact=100',
            '--no-banner',
            '--no-color',
            '--log-level', 'error',
            target,
          ],
          relevant_paths: request.target.paths,
        }
      },
    })
  }
  if (toolset.semgrep) {
    const tool = normalizedTool(toolset.semgrep)
    const rules = toolset.semgrep.policy_dependency
    if (rules.kind !== 'rules') throw new Error('Semgrep requires a digest-bound rules dependency.')
    definitions.push({
      capability: 'scan.static',
      operations: ['scan'],
      executable: tool.executable,
      tool: tool.provenance,
      dependencies: [rules],
      resources: STATIC_ANALYSIS_RESOURCES,
      network: { mode: 'disabled', allowed_hosts: [] },
      writes: { mode: 'none', allowed_paths: [] },
      parser: 'sarif.v2.1.0',
      evidence_policy: 'static-observation.v1',
      proof_semantics: 'diagnostic_findings',
      selection_source: tool.provenance.source === 'repository_pinned' ? 'repository_tool' : 'critique_managed',
      buildArguments(request, context) {
        const paths = request.target.paths.length > 0 ? projectRelativePaths(request.target.paths, context.project_cwd) : ['.']
        return {
          args: [
            'scan', '--config', rules.path, '--sarif', '--metrics', 'off', '--disable-version-check',
            '--jobs', '1', '--max-memory', '1536', '--max-target-bytes', '1000000', '--error', '--', ...paths,
          ],
          relevant_paths: request.target.paths,
        }
      },
    })
  }
  if (toolset.opengrep && !toolset.semgrep) {
    // OpenGrep, the Semgrep-compatible fork, fills the same scan.static slot
    // (SARIF parser, digest-bound rules dependency) when Semgrep itself is
    // not installed. Only Critique's own rules directory may be supplied
    // as the dependency; registry rules are never bundled or fetched.
    const tool = normalizedTool(toolset.opengrep)
    const rules = toolset.opengrep.policy_dependency
    if (rules.kind !== 'rules') throw new Error('OpenGrep requires a digest-bound rules dependency.')
    definitions.push({
      capability: 'scan.static',
      operations: ['scan'],
      executable: tool.executable,
      tool: tool.provenance,
      dependencies: [rules],
      resources: STATIC_ANALYSIS_RESOURCES,
      network: { mode: 'disabled', allowed_hosts: [] },
      writes: { mode: 'none', allowed_paths: [] },
      parser: 'sarif.v2.1.0',
      evidence_policy: 'static-observation.v1',
      proof_semantics: 'diagnostic_findings',
      selection_source: tool.provenance.source === 'repository_pinned' ? 'repository_tool' : 'critique_managed',
      buildArguments(request, context) {
        const paths = request.target.paths.length > 0 ? projectRelativePaths(request.target.paths, context.project_cwd) : ['.']
        return {
          args: [
            'scan', '--config', rules.path, '--sarif', '--metrics', 'off', '--disable-version-check',
            '--jobs', '1', '--max-memory', '1536', '--max-target-bytes', '1000000', '--error', '--', ...paths,
          ],
          relevant_paths: request.target.paths,
        }
      },
    })
  }
  if (toolset.codeql) {
    // CodeQL needs database-create + analyze; the executable is the
    // digest-bound critique-managed wrapper (lib/finish/codeql/codeql-scan.sh)
    // which streams SARIF to stdout for the sarif parser. Licence gating
    // (public repo or declared GHAS) and the deep-profile gate live in
    // lib/finish/codeql/codeql-runner.ts at the call site; this definition
    // only exists when a managed CodeQL toolset was supplied.
    const tool = normalizedTool(toolset.codeql)
    if (!toolset.codeql.binary.startsWith('/')) throw new Error('CodeQL requires an absolute binary path.')
    const binary = toolset.codeql.binary
    definitions.push({
      capability: 'scan.codeql',
      operations: ['scan'],
      executable: tool.executable,
      tool: tool.provenance,
      resources: CODEQL_RESOURCES,
      network: { mode: 'disabled', allowed_hosts: [] },
      writes: { mode: 'temporary_only', allowed_paths: [] },
      parser: 'sarif.v2.1.0',
      evidence_policy: 'static-observation.v1',
      proof_semantics: 'diagnostic_findings',
      selection_source: tool.provenance.source === 'repository_pinned' ? 'repository_tool' : 'critique_managed',
      buildArguments(request, context) {
        const language = request.target.query?.trim()
        if (!language || !/^[a-z][a-z0-9-]*$/.test(language)) {
          throw new Error('scan.codeql requires a single CodeQL language id as its query (e.g. javascript, python, go).')
        }
        return {
          args: [binary, language, context.project_cwd === '.' ? '.' : context.project_cwd],
          relevant_paths: request.target.paths,
        }
      },
    })
  }
  if (toolset.osv_scanner) {
    const tool = normalizedTool(toolset.osv_scanner)
    const config = toolset.osv_scanner.policy_dependency
    if (config.kind !== 'config') throw new Error('OSV-Scanner requires a digest-bound controller config dependency.')
    const database = toolset.osv_scanner.database_dependency
    if (database && database.kind !== 'database') {
      throw new Error('OSV-Scanner offline mode requires a digest-bound vulnerability database dependency.')
    }
    const offline = Boolean(database)
    const environment = database ? osvOfflineEnvironment(database.path) : undefined
    definitions.push({
      capability: 'scan.dependencies',
      operations: ['scan'],
      executable: tool.executable,
      tool: tool.provenance,
      dependencies: database ? [config, database] : [config],
      ...(environment ? { environment } : {}),
      resources: DEPENDENCY_SCAN_RESOURCES,
      network: offline
        ? { mode: 'disabled', allowed_hosts: [] }
        : { mode: 'restricted', allowed_hosts: ['api.osv.dev'] },
      writes: { mode: 'temporary_only', allowed_paths: [] },
      parser: 'sarif.v2.1.0',
      evidence_policy: 'static-observation.v1',
      proof_semantics: 'diagnostic_findings',
      selection_source: tool.provenance.source === 'repository_pinned' ? 'repository_tool' : 'critique_managed',
      buildArguments(request) {
        return {
          args: [
            'scan', 'source', '--format', 'sarif', '--verbosity', 'error', `--config=${config.path}`,
            ...(offline ? ['--offline', '--offline-vulnerabilities'] : []),
            '--recursive', '.',
          ],
          relevant_paths: request.target.paths,
        }
      },
    })
  }
  return definitions
}

function manifestDigest(input: unknown): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex')}`
}

export function buildCapabilityManifest(options: {
  state: StateRef
  runtime: CheckResolver
  projects: readonly RepositoryProjectCapability[]
  unavailable?: ReadonlyArray<{ capability: CheckCapabilityId; project_id?: string; variant_id?: string; reason: string }>
  tool_manifest_digest?: `sha256:${string}`
  dependency_manifest_digest?: `sha256:${string}`
  discovered_at?: string
}): CapabilityManifest {
  const projects = options.projects.map((project) => repositoryProjectCapabilitySchema.parse(project))
    .sort((left, right) => left.project_id.localeCompare(right.project_id))
  const availableCapabilities = options.runtime.capabilities()
  const unavailableCapabilities = (options.unavailable ?? []).map((item) => ({
    capability: checkCapabilityIdSchema.parse(item.capability),
    ...(item.project_id ? { project_id: item.project_id } : {}),
    ...(item.variant_id ? { variant_id: item.variant_id } : {}),
    reason: item.reason,
  })).sort((left, right) => left.capability.localeCompare(right.capability)
    || (left.project_id ?? '').localeCompare(right.project_id ?? '')
    || (left.variant_id ?? '').localeCompare(right.variant_id ?? ''))
  const content = {
    repository_state: options.state,
    projects,
    available_capabilities: availableCapabilities,
    unavailable_capabilities: unavailableCapabilities,
    ...(options.tool_manifest_digest ? { tool_manifest_digest: options.tool_manifest_digest } : {}),
    ...(options.dependency_manifest_digest ? { dependency_manifest_digest: options.dependency_manifest_digest } : {}),
  }
  return capabilityManifestSchema.parse({
    schema_version: 'critique.capability-manifest.v1',
    ...content,
    manifest_digest: manifestDigest(content),
    discovered_at: options.discovered_at ?? new Date().toISOString(),
  })
}
