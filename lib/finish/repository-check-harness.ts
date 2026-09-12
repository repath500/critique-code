import type { CapabilityManifest, StateRef } from '@critique/protocol'
import { architectureCheckCapabilityDefinitions } from './architecture-check-capabilities.ts'
import { CheckRuntime, RepositoryCheckRuntime, type CheckCapabilityDefinition } from './check-runtime.ts'
import {
  contractCheckCapabilityDefinitions,
  type ContractCheckToolset,
  type ContractComparisonPair,
} from './contract-check-capabilities.ts'
import {
  RepositoryCapabilityScanner,
  type RepositoryCapabilityDiscovery,
  type RepositoryCapabilityScannerOptions,
} from './repository-capability-scanner.ts'
import {
  buildRepositoryNativeRuntime,
  repositoryNativeCapabilityDefinitions,
  type RepositoryNativeRuntime,
  type RepositoryNativeToolset,
} from './repository-native-capabilities.ts'
import {
  buildCapabilityManifest,
  staticCheckCapabilityDefinitions,
  type InstalledStaticAnalysisTool,
  type StaticCheckToolset,
} from './static-check-capabilities.ts'
import {
  dynamicProofCapabilityDefinitions,
  unavailableDynamicProofCapabilities,
  type DynamicProofToolset,
} from './dynamic-proof-capabilities.ts'
import type { DynamicProofRecipe } from '@critique/protocol'

export type RepositoryCheckHarness = {
  discovery: RepositoryCapabilityDiscovery
  runtime: RepositoryCheckRuntime
  manifest: CapabilityManifest
  unavailable: CapabilityManifest['unavailable_capabilities']
}

export type RepositoryCheckHarnessOptions = {
  repository_root: string
  state: StateRef
  native_tools: RepositoryNativeToolset
  static_tools?: StaticCheckToolset
  static_unavailable?: CapabilityManifest['unavailable_capabilities']
  architecture_tool?: InstalledStaticAnalysisTool
  contract_tools?: ContractCheckToolset
  openapi_pairs?: readonly ContractComparisonPair[]
  protobuf_pairs?: readonly ContractComparisonPair[]
  graphql_pairs?: readonly ContractComparisonPair[]
  dynamic_proof_tools?: DynamicProofToolset
  dynamic_proof_recipes?: readonly DynamicProofRecipe[]
  scanner?: RepositoryCapabilityScanner
  scanner_options?: RepositoryCapabilityScannerOptions
  discovered_at?: string
  tool_manifest_digest?: `sha256:${string}`
  dependency_manifest_digest?: `sha256:${string}`
}

function projectRuntime(
  discovery: RepositoryCapabilityDiscovery,
  nativeTools: RepositoryNativeToolset,
  sharedDefinitions: readonly CheckCapabilityDefinition[],
): RepositoryCheckRuntime {
  return new RepositoryCheckRuntime(discovery.projects.map((project) => ({
    project_id: project.project_id,
    root: project.root,
    runtime: new CheckRuntime([
      ...sharedDefinitions,
      ...repositoryNativeCapabilityDefinitions(project, nativeTools),
    ]),
  })))
}

/**
 * Composition Module joining deterministic discovery, project-local check
 * Implementations, and the state-bound manifest projected into Pi sessions.
 */
export async function buildRepositoryCheckHarness(options: RepositoryCheckHarnessOptions): Promise<RepositoryCheckHarness> {
  const scanner = options.scanner ?? new RepositoryCapabilityScanner(options.scanner_options)
  const discovery = await scanner.discover(options.repository_root)
  const sharedDefinitions = [
    ...staticCheckCapabilityDefinitions(options.static_tools ?? {}),
    ...architectureCheckCapabilityDefinitions({ dependency_cruiser: options.architecture_tool }),
    ...contractCheckCapabilityDefinitions({
      tools: options.contract_tools ?? {},
      openapi_pairs: options.openapi_pairs,
      protobuf_pairs: options.protobuf_pairs,
      graphql_pairs: options.graphql_pairs,
    }),
    ...dynamicProofCapabilityDefinitions({
      tools: options.dynamic_proof_tools ?? {}, recipes: options.dynamic_proof_recipes ?? [],
    }),
  ]
  const runtime = projectRuntime(discovery, options.native_tools, sharedDefinitions)
  const native = buildRepositoryNativeRuntime(discovery, options.native_tools)
  const manifest = buildCapabilityManifest({
    state: options.state,
    runtime,
    projects: discovery.projects.map((project) => ({
      project_id: project.project_id,
      root: project.root,
      languages: project.languages,
      ...(project.package_manager ? { package_manager: project.package_manager } : {}),
      configured_capabilities: project.configured_capabilities,
    })),
    unavailable: [
      ...native.unavailable,
      ...unavailableDynamicProofCapabilities({
        tools: options.dynamic_proof_tools ?? {}, recipes: options.dynamic_proof_recipes ?? [],
      }),
      ...(options.static_unavailable ?? []),
      ...(!options.static_tools?.gitleaks
        && !(options.static_unavailable ?? []).some((item) => item.capability === 'scan.secrets')
        ? [{ capability: 'scan.secrets' as const, reason: 'No digest-attested Gitleaks executable is available for scan.secrets.' }]
        : []),
      ...(!options.static_tools?.shellcheck
        && !(options.static_unavailable ?? []).some((item) => item.capability === 'lint.shell')
        ? [{ capability: 'lint.shell' as const, reason: 'No digest-attested ShellCheck executable is available for lint.shell.' }]
        : []),
    ],
    ...(options.discovered_at ? { discovered_at: options.discovered_at } : {}),
    ...(options.tool_manifest_digest ? { tool_manifest_digest: options.tool_manifest_digest } : {}),
    ...(options.dependency_manifest_digest ? { dependency_manifest_digest: options.dependency_manifest_digest } : {}),
  })
  return { discovery, runtime, manifest, unavailable: manifest.unavailable_capabilities }
}
