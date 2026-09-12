import { createHash } from 'node:crypto'
import { dirname, delimiter } from 'node:path'
import type {
  CheckCapabilityId,
  CheckOperation,
  CheckResourceEnvelope,
  ToolProvenance,
} from '@critique/protocol'
import {
  CheckRuntime,
  RepositoryCheckRuntime,
  fixedCheckCapability,
  type CheckCapabilityDefinition,
  type CheckResolutionContext,
} from './check-runtime.ts'
import type { CheckRequest } from '@critique/protocol'
import type { InstalledCheckTool } from './static-check-capabilities.ts'
import type { RepositoryCapabilityDiscovery, RepositoryProjectDetail } from './repository-capability-scanner.ts'

export type RepositoryNativeToolset = Partial<Record<
  'node' | 'pnpm' | 'npm' | 'yarn' | 'bun' | 'go' | 'cargo' | 'python' | 'ruff' | 'pyright',
  InstalledCheckTool
>>

export type RepositoryNativeRuntime = {
  runtime: RepositoryCheckRuntime
  unavailable: Array<{ capability: CheckCapabilityId; project_id: string; variant_id?: string; reason: string }>
}

const staticResources: CheckResourceEnvelope = {
  wall_timeout_ms: 3 * 60_000,
  cpu_time_ms: 2 * 60_000,
  memory_mb: 2_048,
  process_limit: 128,
  open_file_limit: 2_048,
  output_bytes: 8 * 1024 * 1024,
  artifact_bytes: 32 * 1024 * 1024,
}

const testResources: CheckResourceEnvelope = {
  ...staticResources,
  wall_timeout_ms: 10 * 60_000,
  cpu_time_ms: 8 * 60_000,
  memory_mb: 4_096,
  process_limit: 256,
  artifact_bytes: 256 * 1024 * 1024,
}

function scriptArgs(manager: string, script: string): string[] {
  return manager === 'npm' ? ['run', script, '--silent'] : ['run', script]
}

function tscArgs(manager: string): string[] {
  if (manager === 'npm') return ['exec', '--', 'tsc', '--noEmit']
  if (manager === 'bun') return ['x', 'tsc', '--noEmit']
  return ['exec', 'tsc', '--noEmit']
}

function playwrightArgs(manager: string): string[] {
  const command = manager === 'npm'
    ? ['exec', '--', 'playwright', 'test']
    : manager === 'bun'
      ? ['x', 'playwright', 'test']
      : ['exec', 'playwright', 'test']
  return [...command, '--reporter=json', '--workers=1', '--retries=0', '--max-failures=1']
}

function scriptName(project: RepositoryProjectDetail, names: readonly string[]): string | undefined {
  return names.find((name) => project.script_names.includes(name))
}

function managedDefinition(input: {
  capability: CheckCapabilityId
  operation: CheckOperation
  tool: InstalledCheckTool
  args: string[]
  resources: CheckResourceEnvelope
  evidence: 'static-observation.v1' | 'behavioral-reproduction.v1'
  source: 'repository_script' | 'repository_tool'
  variant: 'node' | 'go' | 'rust' | 'python'
  matches: (request: CheckRequest, context: CheckResolutionContext) => boolean
  appendTests?: boolean
  parser?: 'exit-code.v1' | 'playwright-json.v1' | 'go-coverprofile.v1'
  network?: 'disabled' | 'localhost_only'
  proofSemantics?: 'repository_test' | 'coverage_threshold'
  artifactCapture?: CheckCapabilityDefinition['artifact_capture']
}): CheckCapabilityDefinition {
  return fixedCheckCapability({
    capability: input.capability,
    variant_id: input.variant,
    operation: input.operation,
    executable: input.tool.executable,
    fixed_args: input.args,
    ...(input.appendTests ? { append_target: 'test_ids' as const, separator_before_target: ['--'] } : {}),
    tool: input.tool.provenance,
    resources: input.resources,
    artifact_capture: input.artifactCapture,
    network: { mode: input.network ?? 'disabled', allowed_hosts: [] },
    writes: input.evidence === 'static-observation.v1'
      ? { mode: 'none', allowed_paths: [] }
      : { mode: 'temporary_only', allowed_paths: [] },
    parser: input.parser ?? 'exit-code.v1',
    evidence_policy: input.evidence,
    proof_semantics: input.evidence === 'static-observation.v1' ? 'diagnostic_findings' : input.proofSemantics ?? 'repository_test',
    selection_source: input.source,
    matches: input.matches,
  })
}

const languagePathPatterns = {
  node: /(?:^|\/)(?:package\.json|tsconfig(?:\.[^/]*)?\.json)$|\.[cm]?[jt]sx?$/i,
  go: /(?:^|\/)go\.(?:mod|sum)$|\.go$/i,
  rust: /(?:^|\/)Cargo\.(?:toml|lock)$|\.rs$/i,
  python: /(?:^|\/)(?:pyproject\.toml|requirements\.txt|ruff\.toml|mypy\.ini|pytest\.ini)$|\.py$/i,
} as const

function languageMatcher(project: RepositoryProjectDetail, language: keyof typeof languagePathPatterns) {
  const runnableLanguages = [
    project.package_manager ? 'node' : undefined,
    project.languages.includes('go') ? 'go' : undefined,
    project.languages.includes('rust') ? 'rust' : undefined,
    project.languages.includes('python') ? 'python' : undefined,
  ].filter((value): value is keyof typeof languagePathPatterns => value !== undefined)
  return (request: CheckRequest): boolean => {
    if (request.target.paths.length === 0) return runnableLanguages.length === 1
    return request.target.paths.every((path) => languagePathPatterns[language].test(path))
  }
}

function packageTool(project: RepositoryProjectDetail, tools: RepositoryNativeToolset): InstalledCheckTool | undefined {
  const manager = project.package_manager
  return manager && manager in tools ? tools[manager as keyof RepositoryNativeToolset] : undefined
}

function jsDefinitions(project: RepositoryProjectDetail, tools: RepositoryNativeToolset): CheckCapabilityDefinition[] {
  const tool = packageTool(project, tools)
  if (!tool) return []
  const definitions: CheckCapabilityDefinition[] = []
  const matches = languageMatcher(project, 'node')
  const typeScript = project.languages.includes('typescript')
  const typecheck = scriptName(project, ['typecheck', 'type-check', 'check:types'])
  if (typecheck) {
    definitions.push(managedDefinition({
      capability: 'typecheck.native', operation: 'run', tool, args: scriptArgs(project.package_manager!, typecheck),
      resources: staticResources, evidence: 'static-observation.v1', source: 'repository_script', variant: 'node', matches,
    }))
  } else if (typeScript && project.manifests.some((path) => path.endsWith('tsconfig.json'))
    || typeScript && project.configured_capabilities.includes('typecheck.native')) {
    definitions.push(managedDefinition({
      capability: 'typecheck.native', operation: 'run', tool, args: tscArgs(project.package_manager!),
      resources: staticResources, evidence: 'static-observation.v1', source: 'repository_tool', variant: 'node', matches,
    }))
  }
  const lint = scriptName(project, ['lint', 'check:lint'])
  if (lint) definitions.push(managedDefinition({
    capability: 'lint.native', operation: 'run', tool, args: scriptArgs(project.package_manager!, lint),
    resources: staticResources, evidence: 'static-observation.v1', source: 'repository_script', variant: 'node', matches,
  }))
  const test = scriptName(project, ['test:changed', 'test:unit', 'test'])
  if (test) {
    const args = scriptArgs(project.package_manager!, test)
    definitions.push(managedDefinition({
      capability: 'test.project', operation: 'run', tool, args,
      resources: testResources, evidence: 'behavioral-reproduction.v1', source: 'repository_script', variant: 'node', matches,
    }))
    if (project.test_files.length > 0) definitions.push(managedDefinition({
      capability: 'test.focused', operation: 'reproduce', tool, args,
      resources: testResources, evidence: 'behavioral-reproduction.v1', source: 'repository_script', variant: 'node', matches, appendTests: true,
    }))
  }
  if (project.configured_capabilities.includes('browser.test')) {
    definitions.push(managedDefinition({
      capability: 'browser.test', operation: 'run', tool, args: playwrightArgs(project.package_manager!),
      resources: testResources, evidence: 'behavioral-reproduction.v1', source: 'repository_tool',
      variant: 'node', matches, parser: 'playwright-json.v1', network: 'localhost_only', appendTests: true,
    }))
  }
  const node = tools.node
  if (node) {
    const runtime = {
      dependency_id: `dep_${createHash('sha256').update(node.executable).digest('hex').slice(0, 24)}`,
      kind: 'runtime' as const, path: node.executable, version: node.provenance.version, digest: node.provenance.binary_digest,
    }
    return definitions.map((definition) => ({
      ...definition,
      dependencies: [...(definition.dependencies ?? []), runtime],
      environment: { ...(definition.environment ?? {}), PATH: [dirname(node.executable), dirname(tool.executable), '/usr/bin', '/bin'].join(delimiter) },
    }))
  }
  return definitions
}

function goDefinitions(project: RepositoryProjectDetail, tools: RepositoryNativeToolset): CheckCapabilityDefinition[] {
  const tool = tools.go
  if (!tool || !project.languages.includes('go')) return []
  const matches = languageMatcher(project, 'go')
  const coverageMatches = (request: CheckRequest) => matches(request) && request.target.regions.length > 0
  return [
    managedDefinition({ capability: 'typecheck.native', operation: 'run', tool, args: ['vet', './...'], resources: staticResources, evidence: 'static-observation.v1', source: 'repository_tool', variant: 'go', matches }),
    managedDefinition({ capability: 'lint.native', operation: 'run', tool, args: ['vet', './...'], resources: staticResources, evidence: 'static-observation.v1', source: 'repository_tool', variant: 'go', matches }),
    managedDefinition({ capability: 'test.project', operation: 'run', tool, args: ['test', './...'], resources: testResources, evidence: 'behavioral-reproduction.v1', source: 'repository_tool', variant: 'go', matches }),
    managedDefinition({
      capability: 'coverage.changed', operation: 'measure', tool,
      args: ['test', '-covermode=count', '-coverprofile=.critique-coverage.out', './...'],
      resources: testResources, evidence: 'behavioral-reproduction.v1', source: 'repository_tool', variant: 'go',
      matches: coverageMatches, parser: 'go-coverprofile.v1', proofSemantics: 'coverage_threshold',
      artifactCapture: { files: [{
        path: '.critique-coverage.out', media_type: 'text/vnd.golang.coverprofile', required: true, max_bytes: 32 * 1024 * 1024,
      }] },
    }),
  ]
}

function pythonDefinitions(project: RepositoryProjectDetail, tools: RepositoryNativeToolset): CheckCapabilityDefinition[] {
  if (!project.languages.includes('python')) return []
  const matches = languageMatcher(project, 'python')
  const definitions: CheckCapabilityDefinition[] = []
  if (tools.pyright) {
    definitions.push(managedDefinition({
      capability: 'typecheck.native', operation: 'run', tool: tools.pyright, args: [],
      resources: staticResources, evidence: 'static-observation.v1', source: 'repository_tool', variant: 'python', matches,
    }))
  }
  if (tools.ruff) {
    definitions.push(managedDefinition({
      capability: 'lint.native', operation: 'run', tool: tools.ruff, args: ['check', '.', '--no-fix'],
      resources: staticResources, evidence: 'static-observation.v1', source: 'repository_tool', variant: 'python', matches,
    }))
  }
  if (tools.python) {
    definitions.push(managedDefinition({
      capability: 'test.project', operation: 'run', tool: tools.python, args: ['-m', 'unittest', 'discover', '-q'],
      resources: testResources, evidence: 'behavioral-reproduction.v1', source: 'repository_tool', variant: 'python', matches,
    }))
    if (project.test_files.length > 0 || project.configured_capabilities.includes('test.focused')) {
      definitions.push(managedDefinition({
        capability: 'test.focused', operation: 'reproduce', tool: tools.python, args: ['-m', 'unittest'],
        resources: testResources, evidence: 'behavioral-reproduction.v1', source: 'repository_tool', variant: 'python',
        matches, appendTests: true,
      }))
    }
  }
  return definitions
}

function rustDefinitions(project: RepositoryProjectDetail, tools: RepositoryNativeToolset): CheckCapabilityDefinition[] {
  const tool = tools.cargo
  if (!tool || !project.languages.includes('rust')) return []
  const matches = languageMatcher(project, 'rust')
  return [
    managedDefinition({ capability: 'typecheck.native', operation: 'run', tool, args: ['check', '--locked'], resources: staticResources, evidence: 'static-observation.v1', source: 'repository_tool', variant: 'rust', matches }),
    managedDefinition({ capability: 'lint.native', operation: 'run', tool, args: ['clippy', '--locked'], resources: staticResources, evidence: 'static-observation.v1', source: 'repository_tool', variant: 'rust', matches }),
    managedDefinition({ capability: 'test.project', operation: 'run', tool, args: ['test', '--locked'], resources: testResources, evidence: 'behavioral-reproduction.v1', source: 'repository_tool', variant: 'rust', matches }),
  ]
}

/** Returns native check Implementations for one discovered project. */
export function repositoryNativeCapabilityDefinitions(
  project: RepositoryProjectDetail,
  tools: RepositoryNativeToolset,
): CheckCapabilityDefinition[] {
  return [
    ...jsDefinitions(project, tools),
    ...goDefinitions(project, tools),
    ...rustDefinitions(project, tools),
    ...pythonDefinitions(project, tools),
  ]
}

function missingToolReason(project: RepositoryProjectDetail, capability: CheckCapabilityId, tools: RepositoryNativeToolset): string | undefined {
  if (!project.configured_capabilities.includes(capability)) return undefined
  if (project.languages.includes('go') && !tools.go) return 'The pinned Go toolchain is unavailable.'
  if (project.languages.includes('rust') && !tools.cargo) return 'The pinned Cargo toolchain is unavailable.'
  if (project.languages.includes('python') && !packageTool(project, tools)) {
    if (capability === 'lint.native' && !tools.ruff) return 'The pinned Ruff executable is unavailable.'
    if (capability === 'typecheck.native' && !tools.pyright) return 'The pinned Pyright executable is unavailable.'
    if ((capability === 'test.project' || capability === 'test.focused') && !tools.python) {
      return 'The pinned Python interpreter is unavailable.'
    }
  }
  if (project.package_manager && !packageTool(project, tools)) return `The pinned ${project.package_manager} executable is unavailable.`
  return undefined
}

/** Creates per-project native Implementations behind one repository resolver Interface. */
export function buildRepositoryNativeRuntime(
  discovery: RepositoryCapabilityDiscovery,
  tools: RepositoryNativeToolset,
): RepositoryNativeRuntime {
  const projects = discovery.projects.map((project) => {
    const definitions = repositoryNativeCapabilityDefinitions(project, tools)
    return { project_id: project.project_id, root: project.root, runtime: new CheckRuntime(definitions) }
  })
  const unavailable: RepositoryNativeRuntime['unavailable'] = []
  for (const project of discovery.projects) {
    for (const capability of ['typecheck.native', 'lint.native', 'test.project', 'test.focused', 'browser.test', 'coverage.changed'] as const) {
      const reason = missingToolReason(project, capability, tools)
      if (reason) unavailable.push({ capability, project_id: project.project_id, reason })
    }
  }
  return { runtime: new RepositoryCheckRuntime(projects), unavailable }
}

export function installedTool(executable: string, provenance: ToolProvenance): InstalledCheckTool {
  return { executable, provenance }
}
