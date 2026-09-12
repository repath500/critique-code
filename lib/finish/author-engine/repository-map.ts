import { readdir } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'

import type { CapabilityManifest } from '@critique/protocol'

const SKIPPED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  '.yarn',
  'bower_components',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'target',
  'vendor',
])

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  c: 'C',
  cc: 'C++',
  cpp: 'C++',
  cs: 'C#',
  css: 'CSS',
  go: 'Go',
  h: 'C',
  hpp: 'C++',
  html: 'HTML',
  java: 'Java',
  js: 'JavaScript',
  jsx: 'JavaScript',
  kt: 'Kotlin',
  mjs: 'JavaScript',
  php: 'PHP',
  py: 'Python',
  rb: 'Ruby',
  rs: 'Rust',
  sh: 'Shell',
  sql: 'SQL',
  swift: 'Swift',
  ts: 'TypeScript',
  tsx: 'TypeScript',
  vue: 'Vue',
}

const CONFIGURATION_NAMES = new Set([
  'biome.json',
  'deno.json',
  'deno.jsonc',
  'dockerfile',
  'jest.config.js',
  'jest.config.ts',
  'package.json',
  'playwright.config.ts',
  'pnpm-lock.yaml',
  'pyproject.toml',
  'pytest.ini',
  'requirements.txt',
  'ruff.toml',
  'tsconfig.json',
  'turbo.json',
  'uv.lock',
  'vite.config.ts',
  'vitest.config.ts',
])

const PACKAGE_MANAGER_BY_LOCKFILE: Readonly<Record<string, string>> = {
  'bun.lockb': 'bun',
  'deno.lock': 'deno',
  'package-lock.json': 'npm',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
}

export type AuthorRepositoryMap = {
  schema_version: 'critique.author-repository-map.v1'
  files_indexed: number
  files_discovered?: number
  languages: string[]
  package_managers: string[]
  projects: Array<{
    project_id: string
    root: string
    configured_capabilities: string[]
  }>
  validation_capabilities: string[]
  paths: string[]
  source_paths: string[]
  test_paths: string[]
  configuration_paths: string[]
}

export type BuildAuthorRepositoryMapInput = {
  workspace_root: string
  manifest: CapabilityManifest
  task_intent?: string
  max_files?: number
  max_paths?: number
}

function normalizedPath(path: string): string {
  return path.split(sep).join('/')
}

function extension(path: string): string {
  const filename = path.split('/').at(-1) ?? ''
  const lastDot = filename.lastIndexOf('.')
  return lastDot > 0 ? filename.slice(lastDot + 1).toLowerCase() : ''
}

function pathKind(path: string): 'source' | 'test' | 'configuration' | undefined {
  const filename = path.split('/').at(-1)?.toLowerCase() ?? ''
  if (CONFIGURATION_NAMES.has(filename) || filename.startsWith('.eslintrc') || filename.startsWith('.prettierrc')) return 'configuration'
  if (/(^|\/)(__tests__|test|tests|spec)(\/|$)/i.test(path) || /\.(test|spec)\.[^.]+$/i.test(filename)) return 'test'
  if (/(^|\/)(app|cmd|internal|lib|packages|src)(\/|$)/i.test(path) && LANGUAGE_BY_EXTENSION[extension(path)]) return 'source'
  return undefined
}

function taskTokens(intent: string | undefined): string[] {
  return [...new Set((intent ?? '').toLowerCase().match(/[a-z][a-z0-9_]{2,}/g) ?? [])]
}

function relevance(path: string, tokens: readonly string[], test: boolean): number {
  const normalized = path.toLowerCase()
  return tokens.reduce((score, token) => {
    const filename = normalized.split('/').at(-1) ?? ''
    if (filename.includes(token)) return score + 50 + (test ? 40 : 0)
    if (normalized.includes(token)) return score + 15 + (test ? 40 : 0)
    return score
  }, 0)
}

function limited(paths: readonly string[], maxPaths: number, tokens: readonly string[], test = false): string[] {
  return [...paths].sort((left, right) => relevance(right, tokens, test) - relevance(left, tokens, test) || left.localeCompare(right)).slice(0, maxPaths)
}

/**
 * Builds a bounded, deterministic repository map before the author model is
 * asked to navigate. This is a preparation Module: it never invokes project
 * code and deliberately exposes only relative path metadata.
 */
export async function buildAuthorRepositoryMap(input: BuildAuthorRepositoryMapInput): Promise<AuthorRepositoryMap> {
  const root = resolve(input.workspace_root)
  const maxFiles = Math.max(1, Math.min(input.max_files ?? 2_500, 10_000))
  const maxPaths = Math.max(1, Math.min(input.max_paths ?? 48, 200))
  const files: string[] = []
  const pending = [root]
  // Discover a wider deterministic window before truncating. The old walker
  // stopped at the first lexicographic `maxFiles`, so a task-relevant symbol
  // later in the tree could never reach the ranking pass. A hard scan cap
  // preserves bounded metadata work while giving relevance ranking a chance.
  const maxScanFiles = Math.min(100_000, Math.max(maxFiles, maxFiles * 8))

  while (pending.length > 0 && files.length < maxScanFiles) {
    const directory = pending.pop()!
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (files.length >= maxScanFiles) break
      const absolute = resolve(directory, entry.name)
      const path = normalizedPath(relative(root, absolute))
      if (!path || path.startsWith('../')) continue
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) pending.push(absolute)
        continue
      }
      if (entry.isFile()) files.push(path)
    }
  }

  files.sort((left, right) => left.localeCompare(right))
  const tokens = taskTokens(input.task_intent)
  const indexedFiles = [...files]
    .sort((left, right) => relevance(right, tokens, false) - relevance(left, tokens, false) || left.localeCompare(right))
    .slice(0, maxFiles)
  const languages = new Set(input.manifest.projects.flatMap((project) => project.languages))
  const packageManagers = new Set(input.manifest.projects.flatMap((project) => project.package_manager ? [project.package_manager] : []))
  const sourcePaths: string[] = []
  const testPaths: string[] = []
  const configurationPaths: string[] = []
  for (const path of indexedFiles) {
    const language = LANGUAGE_BY_EXTENSION[extension(path)]
    if (language) languages.add(language)
    const packageManager = PACKAGE_MANAGER_BY_LOCKFILE[path.split('/').at(-1) ?? '']
    if (packageManager) packageManagers.add(packageManager)
    const kind = pathKind(path)
    if (kind === 'source') sourcePaths.push(path)
    if (kind === 'test') testPaths.push(path)
    if (kind === 'configuration') configurationPaths.push(path)
  }
  return {
    schema_version: 'critique.author-repository-map.v1',
    files_indexed: indexedFiles.length,
    ...(files.length > indexedFiles.length ? { files_discovered: files.length } : {}),
    languages: [...languages].sort((left, right) => left.localeCompare(right)),
    package_managers: [...packageManagers].sort((left, right) => left.localeCompare(right)),
    projects: input.manifest.projects.map((project) => ({
      project_id: project.project_id,
      root: project.root,
      configured_capabilities: [...project.configured_capabilities].sort((left, right) => left.localeCompare(right)),
    })).sort((left, right) => left.project_id.localeCompare(right.project_id)),
    validation_capabilities: [...input.manifest.available_capabilities].sort((left, right) => left.localeCompare(right)),
    paths: limited(indexedFiles, maxPaths, tokens),
    source_paths: limited(sourcePaths, maxPaths, tokens),
    test_paths: limited(testPaths, maxPaths, tokens, true),
    configuration_paths: limited(configurationPaths, maxPaths, tokens),
  }
}

function itemList(items: readonly string[]): string {
  return items.length > 0 ? items.join(', ') : 'none identified'
}

/** Compact prompt representation of the map. Treat it as navigation evidence,
 * not behavioral proof: the author still reads files and runs checks normally. */
export function renderAuthorRepositoryMap(map: AuthorRepositoryMap): string {
  const projects = map.projects.length > 0
    ? map.projects.map((project) => `${project.project_id} (${project.root})`).join(', ')
    : 'none declared'
  return [
    'Repository map (prepared deterministically before authoring)',
    `Indexed files: ${map.files_indexed}${map.files_discovered ? ` of ${map.files_discovered} discovered` : ''}. Projects: ${projects}.`,
    `Languages: ${itemList(map.languages)}. Package managers: ${itemList(map.package_managers)}.`,
    `Validation capabilities: ${itemList(map.validation_capabilities)}.`,
    `Configuration: ${itemList(map.configuration_paths)}.`,
    `Likely source paths: ${itemList(map.source_paths)}.`,
    `Likely test paths: ${itemList(map.test_paths)}.`,
    'Use this map to choose the first inspection. Re-read relevant files before editing; the map is not evidence that a requirement is implemented.',
  ].join('\n')
}
