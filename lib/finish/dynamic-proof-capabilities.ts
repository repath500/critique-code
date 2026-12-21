import { createHash } from 'node:crypto'

import {
  dynamicProofRecipeSchema,
  type CheckArtifactCapture,
  type CheckCapabilityId,
  type CheckResourceEnvelope,
  type DynamicProofRecipe,
} from '@critique/protocol'

import type { CheckCapabilityDefinition } from './check-runtime.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import type { InstalledCheckTool } from './static-check-capabilities.ts'

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, Extract<K, keyof T>> : never
export type DynamicProofRecipeInput = DistributiveOmit<DynamicProofRecipe, 'recipe_id'>

export type DynamicProofToolset = {
  browser_probe?: InstalledCheckTool
  javascript_coverage?: InstalledCheckTool
  python_coverage?: InstalledCheckTool
  javascript_mutation?: InstalledCheckTool
  python_mutation?: InstalledCheckTool
  javascript_property?: InstalledCheckTool
  python_property?: InstalledCheckTool
  benchmark?: InstalledCheckTool
}

const resources: Record<'browser' | 'coverage' | 'mutation' | 'property' | 'benchmark', CheckResourceEnvelope> = {
  browser: {
    wall_timeout_ms: 10 * 60_000, cpu_time_ms: 8 * 60_000, memory_mb: 4_096,
    process_limit: 256, open_file_limit: 4_096, output_bytes: 16 * 1024 * 1024, artifact_bytes: 96 * 1024 * 1024,
  },
  coverage: {
    wall_timeout_ms: 15 * 60_000, cpu_time_ms: 12 * 60_000, memory_mb: 4_096,
    process_limit: 256, open_file_limit: 4_096, output_bytes: 16 * 1024 * 1024, artifact_bytes: 64 * 1024 * 1024,
  },
  mutation: {
    wall_timeout_ms: 30 * 60_000, cpu_time_ms: 25 * 60_000, memory_mb: 8_192,
    process_limit: 256, open_file_limit: 8_192, output_bytes: 32 * 1024 * 1024, artifact_bytes: 128 * 1024 * 1024,
  },
  property: {
    wall_timeout_ms: 15 * 60_000, cpu_time_ms: 12 * 60_000, memory_mb: 4_096,
    process_limit: 256, open_file_limit: 4_096, output_bytes: 16 * 1024 * 1024, artifact_bytes: 32 * 1024 * 1024,
  },
  benchmark: {
    wall_timeout_ms: 20 * 60_000, cpu_time_ms: 18 * 60_000, memory_mb: 4_096,
    process_limit: 128, open_file_limit: 4_096, output_bytes: 16 * 1024 * 1024, artifact_bytes: 32 * 1024 * 1024,
  },
}

function recipeIdentity(content: DynamicProofRecipeInput): string {
  return `dpr_${createHash('sha256').update(canonicalCritiqueJson(content)).digest('hex').slice(0, 24)}`
}

export function createDynamicProofRecipe(input: DynamicProofRecipeInput): DynamicProofRecipe {
  const provisional = dynamicProofRecipeSchema.parse({ ...input, recipe_id: `dpr_${'0'.repeat(24)}` })
  const { recipe_id: _recipeId, ...content } = provisional
  return dynamicProofRecipeSchema.parse({ ...content, recipe_id: recipeIdentity(content) })
}

export function verifyDynamicProofRecipe(raw: DynamicProofRecipe): DynamicProofRecipe {
  const recipe = dynamicProofRecipeSchema.parse(raw)
  const { recipe_id: _recipeId, ...content } = recipe
  if (recipe.recipe_id !== recipeIdentity(content)) throw new Error(`Dynamic Proof recipe ${recipe.recipe_id} has a forged identity.`)
  return recipe
}

function same(left: readonly string[], right: readonly string[]): boolean {
  return canonicalCritiqueJson(left) === canonicalCritiqueJson(right)
}

function exactMatch(recipe: DynamicProofRecipe) {
  return (request: Parameters<NonNullable<CheckCapabilityDefinition['matches']>>[0], context: Parameters<NonNullable<CheckCapabilityDefinition['matches']>>[1]): boolean => {
    if (context.project_cwd !== recipe.project_root || request.capability !== recipe.capability
      || !same(request.target.paths, recipe.target_paths) || !same(request.target.test_ids, recipe.test_ids)
      || request.target.symbols.length > 0 || request.target.contract_ids.length > 0 || request.target.query !== undefined) return false
    const regional = ['coverage.changed', 'mutation.changed'].includes(recipe.capability)
    return regional
      ? request.target.regions.length > 0 && request.target.regions.every((region) => recipe.target_paths.includes(region.path))
      : request.target.regions.length === 0
  }
}

function projectRelative(path: string, root: string): string {
  if (root === '.') return path
  if (!path.startsWith(`${root}/`)) throw new Error(`Dynamic Proof target ${path} is outside project ${root}.`)
  return path.slice(root.length + 1)
}

function regionArguments(recipe: DynamicProofRecipe, regions: Parameters<CheckCapabilityDefinition['buildArguments']>[0]['target']['regions']): string[] {
  return regions.flatMap((region) => [
    '--region', `${projectRelative(region.path, recipe.project_root)}:${region.start_line}-${region.end_line}`,
  ])
}

function outputStem(recipe: DynamicProofRecipe): string { return recipe.recipe_id.slice('dpr_'.length, 'dpr_'.length + 16) }
function selectionSource(tool: InstalledCheckTool): CheckCapabilityDefinition['selection_source'] {
  return tool.provenance.source === 'critique_managed' ? 'critique_managed' : 'repository_tool'
}

function report(path: string, mediaType: string, maxBytes: number): CheckArtifactCapture['files'][number] {
  return { path, media_type: mediaType, required: true, max_bytes: maxBytes }
}

function toolFor(recipe: DynamicProofRecipe, tools: DynamicProofToolset): InstalledCheckTool | undefined {
  if (recipe.capability === 'browser.probe') return tools.browser_probe
  if (recipe.capability === 'coverage.changed') {
    return recipe.implementation === 'javascript-c8' ? tools.javascript_coverage : tools.python_coverage
  }
  if (recipe.capability === 'mutation.changed') {
    return recipe.implementation === 'javascript-stryker' ? tools.javascript_mutation : tools.python_mutation
  }
  if (recipe.capability === 'proof.property') {
    return recipe.implementation === 'javascript-fast-check' ? tools.javascript_property : tools.python_property
  }
  return tools.benchmark
}

function browserDefinition(recipe: Extract<DynamicProofRecipe, { capability: 'browser.probe' }>, tool: InstalledCheckTool): CheckCapabilityDefinition {
  const stem = outputStem(recipe)
  const reportPath = `.critique-browser-probe-${stem}.json`
  const tracePath = `.critique-browser-probe-${stem}.zip`
  const screenshotPath = `.critique-browser-probe-${stem}.png`
  const artifacts: CheckArtifactCapture['files'] = [report(reportPath, 'application/vnd.critique.browser-probe+json', 8 * 1024 * 1024)]
  if (recipe.capture_trace) artifacts.push(report(tracePath, 'application/zip', 64 * 1024 * 1024))
  if (recipe.capture_screenshot) artifacts.push(report(screenshotPath, 'image/png', 24 * 1024 * 1024))
  return {
    capability: recipe.capability, variant_id: `browser-${stem}`, operations: ['reproduce'], executable: tool.executable,
    tool: tool.provenance, dependencies: [recipe.recipe_dependency, recipe.runtime_dependency], resources: resources.browser,
    artifact_capture: { files: artifacts }, network: { mode: 'localhost_only', allowed_hosts: [] },
    writes: { mode: 'temporary_only', allowed_paths: [] }, parser: 'browser-probe-json.v1',
    evidence_policy: 'behavioral-reproduction.v1', proof_semantics: 'reproduction_probe', selection_source: selectionSource(tool),
    matches: exactMatch(recipe),
    buildArguments(request) {
      return {
        args: ['run', '--recipe', recipe.recipe_dependency.path, '--runtime', recipe.runtime_dependency.path,
          '--recipe-id', recipe.recipe_id, '--report', reportPath,
          ...(recipe.capture_trace ? ['--trace', tracePath] : []),
          ...(recipe.capture_screenshot ? ['--screenshot', screenshotPath] : []),
          '--workers', '1', '--retries', '0'],
        relevant_paths: request.target.paths,
      }
    },
  }
}

function coverageDefinition(recipe: Extract<DynamicProofRecipe, { capability: 'coverage.changed' }>, tool: InstalledCheckTool): CheckCapabilityDefinition {
  const stem = outputStem(recipe)
  const javascript = recipe.implementation === 'javascript-c8'
  const reportPath = javascript ? `.critique-coverage-${stem}/lcov.info` : `.critique-coverage-${stem}.json`
  const attestationPath = javascript ? `.critique-coverage-${stem}/attestation.json` : undefined
  const artifacts = [report(reportPath, javascript ? 'application/lcov' : 'application/vnd.coverage.py+json', 48 * 1024 * 1024)]
  if (attestationPath) artifacts.push(report(attestationPath, 'application/vnd.critique.javascript-coverage+json', 1024 * 1024))
  return {
    capability: recipe.capability, variant_id: `coverage-${stem}`, operations: ['measure'], executable: tool.executable,
    tool: tool.provenance, dependencies: [recipe.recipe_dependency, recipe.runtime_dependency], resources: resources.coverage,
    artifact_capture: { files: artifacts },
    network: { mode: 'disabled', allowed_hosts: [] }, writes: { mode: 'temporary_only', allowed_paths: [] },
    parser: javascript ? 'attested-lcov.v1' : 'coverage-py-json.v1', evidence_policy: 'behavioral-reproduction.v1',
    proof_semantics: 'coverage_threshold', selection_source: selectionSource(tool), matches: exactMatch(recipe),
    buildArguments(request) {
      return {
        args: ['measure', '--recipe', recipe.recipe_dependency.path, '--runtime', recipe.runtime_dependency.path,
          '--recipe-id', recipe.recipe_id, '--report', reportPath,
          '--clean', '--include-unloaded', ...regionArguments(recipe, request.target.regions)],
        relevant_paths: request.target.paths,
      }
    },
  }
}

function mutationDefinition(recipe: Extract<DynamicProofRecipe, { capability: 'mutation.changed' }>, tool: InstalledCheckTool): CheckCapabilityDefinition {
  const stem = outputStem(recipe)
  const reportPath = `.critique-mutation-${stem}.json`
  return {
    capability: recipe.capability, variant_id: `mutation-${stem}`, operations: ['measure'], executable: tool.executable,
    tool: tool.provenance, dependencies: [recipe.recipe_dependency], resources: resources.mutation,
    artifact_capture: { files: [report(reportPath, 'application/vnd.mutation-testing-report+json', 96 * 1024 * 1024)] },
    network: { mode: 'disabled', allowed_hosts: [] }, writes: { mode: 'temporary_only', allowed_paths: [] },
    parser: 'mutation-testing-report.v2', evidence_policy: 'falsification-resistant.v1',
    proof_semantics: 'mutation_survivors', selection_source: selectionSource(tool), matches: exactMatch(recipe),
    buildArguments(request) {
      return {
        args: ['measure', '--recipe', recipe.recipe_dependency.path, '--report', reportPath,
          '--concurrency', '1', '--no-incremental', ...regionArguments(recipe, request.target.regions)],
        relevant_paths: request.target.paths,
      }
    },
  }
}

function benchmarkDefinition(recipe: Extract<DynamicProofRecipe, { capability: 'performance.benchmark' }>, tool: InstalledCheckTool): CheckCapabilityDefinition {
  const stem = outputStem(recipe)
  const reportPath = `.critique-benchmark-${stem}.json`
  return {
    capability: recipe.capability, variant_id: `benchmark-${stem}`, operations: ['measure'], executable: tool.executable,
    tool: tool.provenance, dependencies: [recipe.recipe_dependency, recipe.baseline_dependency], resources: resources.benchmark,
    artifact_capture: { files: [report(reportPath, 'application/vnd.hyperfine+json', 16 * 1024 * 1024)] },
    network: { mode: 'disabled', allowed_hosts: [] }, writes: { mode: 'temporary_only', allowed_paths: [] },
    parser: 'hyperfine-json.v1', evidence_policy: 'controlled-before-after.v1', proof_semantics: 'benchmark_regression',
    selection_source: selectionSource(tool), matches: exactMatch(recipe),
    buildArguments(request) {
      return {
        args: ['compare', '--recipe', recipe.recipe_dependency.path, '--baseline', recipe.baseline_dependency.path,
          '--report', reportPath, '--shell', 'none', '--warmup', String(recipe.warmup_runs), '--runs', String(recipe.measured_runs),
          '--maximum-regression-percent', String(recipe.maximum_regression_percent)],
        relevant_paths: request.target.paths,
      }
    },
  }
}

function propertyDefinition(recipe: Extract<DynamicProofRecipe, { capability: 'proof.property' }>, tool: InstalledCheckTool): CheckCapabilityDefinition {
  const stem = outputStem(recipe)
  return {
    capability: recipe.capability, variant_id: `property-${stem}`, operations: ['reproduce'], executable: tool.executable,
    tool: tool.provenance, dependencies: [recipe.recipe_dependency], resources: resources.property,
    artifact_capture: { files: [] }, network: { mode: 'disabled', allowed_hosts: [] },
    writes: { mode: 'temporary_only', allowed_paths: [] }, parser: 'exit-code.v1',
    evidence_policy: 'falsification-resistant.v1', proof_semantics: 'repository_test',
    selection_source: selectionSource(tool), matches: exactMatch(recipe),
    buildArguments(request) {
      return {
        args: ['run', '--recipe', recipe.recipe_dependency.path, '--recipe-id', recipe.recipe_id],
        relevant_paths: request.target.paths,
      }
    },
  }
}

/**
 * Deep Dynamic Proof Recipe Module. Callers provide content-bound recipes and
 * installed Adapters; exact matching, argv, artifact, policy, and semantics
 * remain local to this Implementation.
 */
export function dynamicProofCapabilityDefinitions(input: {
  recipes: readonly DynamicProofRecipe[]
  tools: DynamicProofToolset
}): CheckCapabilityDefinition[] {
  const recipes = input.recipes.map((item) => verifyDynamicProofRecipe(item))
  if (new Set(recipes.map((item) => item.recipe_id)).size !== recipes.length) throw new Error('Dynamic Proof recipe identities must be unique.')
  const definitions: CheckCapabilityDefinition[] = []
  for (const recipe of recipes) {
    const tool = toolFor(recipe, input.tools)
    if (!tool) continue
    if (recipe.capability === 'browser.probe') definitions.push(browserDefinition(recipe, tool))
    else if (recipe.capability === 'coverage.changed') definitions.push(coverageDefinition(recipe, tool))
    else if (recipe.capability === 'mutation.changed') definitions.push(mutationDefinition(recipe, tool))
    else if (recipe.capability === 'proof.property') definitions.push(propertyDefinition(recipe, tool))
    else definitions.push(benchmarkDefinition(recipe, tool))
  }
  return definitions
}

export function unavailableDynamicProofCapabilities(input: {
  recipes: readonly DynamicProofRecipe[]
  tools: DynamicProofToolset
}): Array<{ capability: CheckCapabilityId; project_id: string; variant_id: string; reason: string }> {
  const missing = input.recipes.map((item) => verifyDynamicProofRecipe(item)).filter((recipe) => !toolFor(recipe, input.tools))
  return missing.map((recipe) => ({
    capability: recipe.capability,
    project_id: recipe.project_root === '.' ? 'root' : recipe.project_root,
    variant_id: recipe.recipe_id.slice('dpr_'.length, 'dpr_'.length + 16),
    reason: `The pinned Dynamic Proof Adapter for ${recipe.capability} is unavailable for recipe ${recipe.recipe_id}.`,
  })).sort((left, right) => left.capability.localeCompare(right.capability) || left.variant_id.localeCompare(right.variant_id))
}
