import { execFile } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

import {
  checkCapabilityIdSchema,
  repositoryProjectCapabilitySchema,
  type CheckCapabilityId,
  type RepositoryProjectCapability,
} from '@critique/protocol'

const execFileAsync = promisify(execFile)
const maximumMetadataBytes = 2 * 1024 * 1024

export interface RepositoryFileInventory {
  list(repositoryRoot: string, options?: { intent?: string }): Promise<string[]>
}

/** Git-backed Adapter; an archive/remote workspace can provide another inventory Adapter. */
export class GitRepositoryFileInventory implements RepositoryFileInventory {
  async list(repositoryRoot: string, _options?: { intent?: string }): Promise<string[]> {
    const { stdout } = await execFileAsync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    })
    return stdout.split('\0').filter(Boolean)
  }
}

export type RepositoryProjectDetail = RepositoryProjectCapability & {
  manifests: string[]
  script_names: string[]
  test_files: string[]
  contract_files: string[]
}

export type RepositoryCapabilityDiscovery = {
  schema_version: 'critique.repository-capability-discovery.v1'
  projects: RepositoryProjectDetail[]
  files_scanned: number
  warnings: Array<{ path?: string; message: string }>
}

export type RepositoryCapabilityScannerOptions = {
  inventory?: RepositoryFileInventory
  max_files?: number
  max_projects?: number
}

const manifestNames = new Set([
  'package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'Gemfile', 'composer.json',
  'pom.xml', 'build.gradle', 'build.gradle.kts',
])

const dependencyNames = new Set([
  ...manifestNames,
  'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb',
  'poetry.lock', 'requirements.txt', 'uv.lock', 'go.sum', 'Cargo.lock', 'Gemfile.lock',
  'composer.lock', 'gradle.lockfile',
])

const languageByExtension: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin',
  rb: 'ruby', php: 'php', cs: 'csharp', fs: 'fsharp', swift: 'swift',
}

function normalizedPath(path: string): string {
  const normalized = path.replaceAll('\\', '/').replace(/^\.\//, '')
  if (!normalized || normalized.includes('\0') || normalized.includes('\r') || normalized.includes('\n')
    || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized) || normalized.split('/').includes('..')) {
    throw new Error(`Repository inventory returned an unsafe path: ${path}`)
  }
  return normalized
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function extension(path: string): string {
  const name = basename(path)
  const index = name.lastIndexOf('.')
  return index === -1 ? '' : name.slice(index + 1).toLowerCase()
}

function pathWithin(root: string, candidate: string): boolean {
  const nested = relative(root, candidate)
  return nested === '' || (nested !== '..' && !nested.startsWith(`..${sep}`) && !isAbsolute(nested))
}

async function readMetadata(repositoryRoot: string, path: string): Promise<string> {
  const root = await realpath(repositoryRoot)
  const target = await realpath(resolve(root, path))
  if (!pathWithin(root, target)) throw new Error('Repository metadata path escapes the repository through a symlink.')
  const metadata = await stat(target)
  if (!metadata.isFile()) throw new Error('Repository metadata target is not a regular file.')
  if (metadata.size > maximumMetadataBytes) throw new Error(`Repository metadata exceeds ${maximumMetadataBytes} bytes.`)
  return readFile(target, 'utf8')
}

function rootForManifest(path: string): string {
  const root = dirname(path).replaceAll('\\', '/')
  return root === '.' ? '.' : root
}

function ownerFor(path: string, roots: readonly string[]): string {
  for (const root of roots) {
    if (root === '.' || path === root || path.startsWith(`${root}/`)) return root
  }
  return '.'
}

function isTest(path: string): boolean {
  return /(?:^|\/)(?:test|tests|__tests__|spec)(?:\/|$)|(?:\.test|\.spec)\.[^.\/]+$/i.test(path)
}

function isContract(path: string): boolean {
  return /(?:^|\/)(?:openapi|swagger)(?:\.[^/]+)?\.(?:json|ya?ml)$|\.proto$|\.graphqls?$|schema\.graphql$/i.test(path)
}

function packageManagerFromFiles(root: string, files: ReadonlySet<string>, declared?: string): string | undefined {
  const declaration = declared?.split('@')[0]
  if (declaration && ['pnpm', 'npm', 'yarn', 'bun'].includes(declaration)) return declaration
  const at = (name: string) => root === '.' ? name : `${root}/${name}`
  if (files.has(at('pnpm-lock.yaml'))) return 'pnpm'
  if (files.has(at('yarn.lock'))) return 'yarn'
  if (files.has(at('bun.lock')) || files.has(at('bun.lockb'))) return 'bun'
  if (files.has(at('package-lock.json'))) return 'npm'
  // npm is Node's default even before a project has installed dependencies.
  return undefined
}

function inheritedPackageManager(root: string, managers: ReadonlyMap<string, string>): string | undefined {
  let cursor = root
  while (true) {
    const manager = managers.get(cursor)
    if (manager) return manager
    if (cursor === '.') return undefined
    const parent = dirname(cursor).replaceAll('\\', '/')
    cursor = parent === '.' ? '.' : parent
  }
}

function configuredCapabilities(input: {
  root: string
  files: string[]
  manifests: string[]
  scripts: string[]
  languages: string[]
  contracts: string[]
}): CheckCapabilityId[] {
  const names = new Set(input.files.map(basename))
  const scripts = new Set(input.scripts)
  const capabilities = new Set<CheckCapabilityId>(['scan.secrets'])
  const hasCode = input.languages.length > 0
  if (hasCode) capabilities.add('scan.static')
  if (input.manifests.some((path) => dependencyNames.has(basename(path)))) capabilities.add('scan.dependencies')
  if (input.languages.some((language) => language === 'typescript' || language === 'javascript')) {
    capabilities.add('architecture.dependencies')
    if (names.has('tsconfig.json') || ['typecheck', 'type-check', 'check:types'].some((name) => scripts.has(name))) capabilities.add('typecheck.native')
    if (['lint', 'check:lint'].some((name) => scripts.has(name)) || [...names].some((name) => /^(?:eslint|biome)\./.test(name))) capabilities.add('lint.native')
  }
  if (input.languages.includes('go')) {
    capabilities.add('typecheck.native')
    capabilities.add('test.project')
    capabilities.add('lint.native')
    capabilities.add('coverage.changed')
  }
  if (input.languages.includes('rust')) {
    capabilities.add('typecheck.native')
    capabilities.add('test.project')
    capabilities.add('lint.native')
  }
  if (input.languages.includes('python')) {
    capabilities.add('typecheck.native')
    capabilities.add('lint.native')
    capabilities.add('test.project')
  }
  if (['test', 'test:unit', 'test:changed'].some((name) => scripts.has(name))) capabilities.add('test.project')
  if (input.files.some(isTest)) capabilities.add('test.focused')
  if (input.files.some((path) => /(?:^|\/)playwright\.config\.[cm]?[jt]s$/.test(path))) capabilities.add('browser.test')
  if (input.contracts.some((path) => /(?:openapi|swagger)/i.test(basename(path)))) capabilities.add('contract.openapi')
  if (input.contracts.some((path) => path.endsWith('.proto'))) capabilities.add('contract.protobuf')
  if (input.contracts.some((path) => /\.graphqls?$/.test(path))) capabilities.add('contract.graphql')
  if (input.files.some((path) => /(?:^|\/)(?:README|docs?\/)|\.mdx?$/i.test(path))) capabilities.add('docs.check')
  return [...capabilities].map((capability) => checkCapabilityIdSchema.parse(capability)).sort()
}

/**
 * Deep capability-discovery Module. Its Interface returns project ownership and
 * named capabilities; metadata parsing, inheritance, safety, and monorepo
 * locality remain inside the Implementation.
 */
export class RepositoryCapabilityScanner {
  readonly #inventory: RepositoryFileInventory
  readonly #maxFiles: number
  readonly #maxProjects: number

  constructor(options: RepositoryCapabilityScannerOptions = {}) {
    this.#inventory = options.inventory ?? new GitRepositoryFileInventory()
    this.#maxFiles = Math.max(1, Math.min(options.max_files ?? 100_000, 500_000))
    this.#maxProjects = Math.max(1, Math.min(options.max_projects ?? 1_000, 10_000))
  }

  async discover(repositoryRoot: string): Promise<RepositoryCapabilityDiscovery> {
    const repository = await realpath(repositoryRoot)
    const inventory = await this.#inventory.list(repository)
    if (inventory.length > this.#maxFiles) throw new Error(`Repository inventory exceeds ${this.#maxFiles} files.`)
    const warnings: RepositoryCapabilityDiscovery['warnings'] = []
    const files = [...new Set(inventory.map(normalizedPath))].sort()
    const projectRoots = new Set<string>(['.'])
    for (const path of files) {
      if (manifestNames.has(basename(path))) projectRoots.add(rootForManifest(path))
    }
    if (projectRoots.size > this.#maxProjects) throw new Error(`Repository capability discovery exceeds ${this.#maxProjects} projects.`)
    const roots = [...projectRoots].sort((left, right) =>
      Number(left === '.') - Number(right === '.')
      || right.split('/').length - left.split('/').length
      || left.localeCompare(right))
    const filesByRoot = new Map(roots.map((root) => [root, [] as string[]]))
    for (const path of files) filesByRoot.get(ownerFor(path, roots))!.push(path)

    const scriptNames = new Map<string, string[]>()
    const declaredManagers = new Map<string, string>()
    for (const path of files.filter((candidate) => basename(candidate) === 'package.json')) {
      const root = rootForManifest(path)
      try {
        const parsed = JSON.parse(await readMetadata(repository, path)) as { scripts?: unknown; packageManager?: unknown }
        if (parsed.scripts && typeof parsed.scripts === 'object' && !Array.isArray(parsed.scripts)) {
          scriptNames.set(root, Object.entries(parsed.scripts as Record<string, unknown>)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
            .map(([name]) => name)
            .filter((name) => /^[A-Za-z0-9:_-]{1,100}$/.test(name))
            .sort())
        }
        if (typeof parsed.packageManager === 'string') declaredManagers.set(root, parsed.packageManager)
      } catch (error) {
        warnings.push({ path, message: error instanceof Error ? error.message : String(error) })
      }
    }

    const fileSet = new Set(files)
    const localManagers = new Map<string, string>()
    for (const root of roots) {
      const manager = packageManagerFromFiles(root, fileSet, declaredManagers.get(root))
      if (manager) localManagers.set(root, manager)
    }

    const projects = roots.map((root): RepositoryProjectDetail => {
      const owned = filesByRoot.get(root) ?? []
      const manifests = owned.filter((path) => dependencyNames.has(basename(path)))
      const languages = [...new Set(owned.map((path) => languageByExtension[extension(path)]).filter((value): value is string => Boolean(value)))].sort()
      const scripts = scriptNames.get(root) ?? []
      const contracts = owned.filter(isContract)
      const configured = configuredCapabilities({ root, files: owned, manifests, scripts, languages, contracts })
      const manager = inheritedPackageManager(root, localManagers) ?? (manifests.some((path) => basename(path) === 'package.json') ? 'npm' : undefined)
      const project = repositoryProjectCapabilitySchema.parse({
        project_id: root === '.' ? 'root' : root,
        root,
        languages,
        ...(manager ? { package_manager: manager } : {}),
        configured_capabilities: configured,
      })
      return {
        ...project,
        manifests,
        script_names: scripts,
        test_files: owned.filter(isTest),
        contract_files: contracts,
      }
    }).sort((left, right) => left.root.localeCompare(right.root))

    return {
      schema_version: 'critique.repository-capability-discovery.v1',
      projects,
      files_scanned: files.length,
      warnings,
    }
  }
}
