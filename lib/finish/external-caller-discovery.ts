import { execFile } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const DEFAULT_MAX_ADDITIONAL_PATHS = 60
const DEFAULT_TIMEOUT_MS = 2_000
const MAX_FILE_BYTES = 512 * 1024
const MAX_WALK_FILES = 5_000

const SKIPPED_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'dist',
  '.next',
  '.turbo',
  'coverage',
  'build',
  'out',
  '.cache',
  'vendor',
])

const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'bun.lock',
  'cargo.lock',
  'poetry.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
])

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar',
  '.pdf', '.exe', '.dll', '.so', '.dylib', '.bin', '.wasm',
  '.mp3', '.mp4', '.mov', '.wav', '.avi',
])

const SOURCE_EXTENSION_PATTERN = /\.(?:[cm]?[jt]sx?)$/

export type ExternalDiscoveryResult = {
  discovered_paths: string[]
  external_tests: string[]
  external_callers: string[]
  companion_files: string[]
  truncated: boolean
  limitations: string[]
}

export type DiscoverExternalOptions = {
  repositoryRoot: string
  changedPaths: readonly string[]
  changedSymbols?: readonly string[]
  /** Co-changed paths from git history, passed through for prioritization. */
  companionPaths?: readonly string[]
  maxAdditionalPaths?: number
  timeoutMs?: number
}

function toPosix(path: string): string {
  return path.split('\\').join('/')
}

function isSkippedPath(posixPath: string): boolean {
  const segments = posixPath.split('/')
  if (segments.some((segment) => SKIPPED_DIRECTORIES.has(segment))) return true
  const name = basename(posixPath).toLowerCase()
  if (LOCKFILE_NAMES.has(name)) return true
  if (BINARY_EXTENSIONS.has(extname(posixPath).toLowerCase())) return true
  return false
}

export function isTestPath(path: string): boolean {
  const posixPath = toPosix(path)
  if (/(^|\/)(tests?|__tests__|specs?|fixtures?)(\/|$)/i.test(posixPath)) return true
  if (/\.(test|spec)\.[^./]+$/i.test(posixPath)) return true
  if (/_test\.[^./]+$/i.test(posixPath)) return true
  if (/(^|\/)test_[^/]+\.[^./]+$/i.test(posixPath)) return true
  return false
}

function moduleStem(path: string): string {
  const base = basename(path)
  const withoutExtension = base.replace(/\.(?:[cm]?[jt]sx?|tsx|jsx|mts|cts|mjs|cjs)$/i, '')
  return withoutExtension.replace(/\.(test|spec)$/i, '')
}

function pathWithoutExtension(path: string): string {
  return path.replace(/\.(?:[cm]?[jt]sx?|tsx|jsx|mts|cts|mjs|cjs)$/i, '')
}

function deriveSearchTerms(
  changedPaths: readonly string[],
  changedSymbols: readonly string[],
): string[] {
  const terms = new Set<string>()
  for (const symbol of changedSymbols) {
    const trimmed = symbol.trim()
    if (trimmed.length >= 2) terms.add(trimmed)
  }
  for (const path of changedPaths) {
    const posixPath = toPosix(path)
    const stem = moduleStem(posixPath)
    // Bare stems are useful except ultra-generic names that match everywhere.
    if (stem.length >= 3 && stem.toLowerCase() !== 'index' && stem.toLowerCase() !== 'main') {
      terms.add(stem)
    }
    const withoutExtension = pathWithoutExtension(posixPath)
    if (withoutExtension.length >= 3) terms.add(withoutExtension)
    if (basename(posixPath).toLowerCase().startsWith('index.')) {
      const parent = basename(dirname(posixPath))
      if (parent.length >= 3) terms.add(parent)
    }
  }
  return [...terms].sort()
}

async function git(
  repositoryRoot: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    timeout: timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  return stdout
}

async function isGitWorkTree(repositoryRoot: string, timeoutMs: number): Promise<boolean> {
  try {
    const output = await git(repositoryRoot, ['rev-parse', '--is-inside-work-tree'], timeoutMs)
    return output.trim() === 'true'
  } catch {
    return false
  }
}

async function discoverViaGitGrep(input: {
  repositoryRoot: string
  terms: readonly string[]
  deadline: number
  timeoutMs: number
  limitations: string[]
}): Promise<Set<string> | null> {
  const found = new Set<string>()
  for (const term of input.terms) {
    const remaining = input.deadline - Date.now()
    if (remaining <= 0) {
      input.limitations.push('External caller discovery timed out; results are partial.')
      break
    }
    try {
      const output = await git(
        input.repositoryRoot,
        ['grep', '-l', '-F', '-I', '-e', term, '--', '.'],
        Math.min(input.timeoutMs, remaining),
      )
      for (const line of output.split('\n')) {
        const candidate = toPosix(line.trim())
        if (candidate) found.add(candidate)
      }
    } catch (error) {
      // git grep exits 1 when there are no matches; that is not a failure.
      const code = error && typeof error === 'object' && 'code' in error ? Number(error.code) : NaN
      if (code === 1) {
        const stdout = error && typeof error === 'object' && 'stdout' in error
          ? String((error as { stdout?: unknown }).stdout ?? '')
          : ''
        for (const line of stdout.split('\n')) {
          const candidate = toPosix(line.trim())
          if (candidate) found.add(candidate)
        }
        continue
      }
      input.limitations.push(`git grep failed for term "${term}"; falling back to bounded walk.`)
      return null
    }
  }
  return found
}

type WalkState = {
  root: string
  terms: readonly string[]
  deadline: number
  scanned: number
  truncated: boolean
  limitations: string[]
}

async function walkDirectory(dir: string, state: WalkState, found: Set<string>): Promise<void> {
  if (Date.now() > state.deadline) {
    if (!state.truncated) {
      state.truncated = true
      state.limitations.push('External caller discovery timed out during fallback walk; results are partial.')
    }
    return
  }
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue
      await walkDirectory(join(dir, entry.name), state, found)
      continue
    }
    if (!entry.isFile()) continue
    const fullPath = join(dir, entry.name)
    const relativePath = toPosix(relative(state.root, fullPath))
    if (isSkippedPath(relativePath)) continue
    if (state.scanned >= MAX_WALK_FILES) {
      if (!state.truncated) {
        state.truncated = true
        state.limitations.push(`External caller discovery capped at ${MAX_WALK_FILES} scanned files.`)
      }
      return
    }
    state.scanned += 1
    try {
      const info = await stat(fullPath)
      if (info.size > MAX_FILE_BYTES) continue
      const content = await readFile(fullPath, 'utf8')
      if (state.terms.some((term) => content.includes(term))) found.add(relativePath)
    } catch {
      // Unreadable files are skipped; discovery is best-effort context.
    }
  }
}

async function discoverViaWalk(input: {
  repositoryRoot: string
  terms: readonly string[]
  deadline: number
  limitations: string[]
}): Promise<{ found: Set<string>; truncated: boolean }> {
  const state: WalkState = {
    root: resolve(input.repositoryRoot),
    terms: input.terms,
    deadline: input.deadline,
    scanned: 0,
    truncated: false,
    limitations: input.limitations,
  }
  const found = new Set<string>()
  await walkDirectory(state.root, state, found)
  return { found, truncated: state.truncated }
}

/**
 * Find unchanged repository files that reference a change: external tests
 * (highest priority), external callers, and co-changed companions passed in
 * from git history. Uses bounded `git grep -l -F` inside a git work tree and
 * falls back to a bounded pure-JS directory walk otherwise. Results are
 * context for review planning, never Evidence.
 */
export async function discoverExternalRelatedPaths(
  options: DiscoverExternalOptions,
): Promise<ExternalDiscoveryResult> {
  const limitations: string[] = []
  const maxAdditional = Math.max(0, Math.min(
    options.maxAdditionalPaths ?? DEFAULT_MAX_ADDITIONAL_PATHS,
    500,
  ))
  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 30_000))
  const deadline = Date.now() + timeoutMs
  const changed = new Set(options.changedPaths.map((path) => toPosix(path.trim())).filter(Boolean))
  const terms = deriveSearchTerms(options.changedPaths, options.changedSymbols ?? [])

  const empty: ExternalDiscoveryResult = {
    discovered_paths: [],
    external_tests: [],
    external_callers: [],
    companion_files: [],
    truncated: false,
    limitations,
  }
  if (terms.length === 0) {
    limitations.push('No search terms derived from changed paths/symbols; external discovery skipped.')
    return empty
  }

  let matched: Set<string> | null = null
  let walkTruncated = false
  const inGit = await isGitWorkTree(resolve(options.repositoryRoot), Math.min(timeoutMs, Math.max(1, deadline - Date.now())))
  if (inGit) {
    matched = await discoverViaGitGrep({
      repositoryRoot: resolve(options.repositoryRoot),
      terms,
      deadline,
      timeoutMs,
      limitations,
    })
  }
  if (matched === null) {
    if (!inGit) limitations.push('Not a git work tree; using bounded filesystem walk for external discovery.')
    const walked = await discoverViaWalk({
      repositoryRoot: resolve(options.repositoryRoot),
      terms,
      deadline,
      limitations,
    })
    matched = walked.found
    walkTruncated = walked.truncated
    if (!inGit) {
      // already noted above
    }
  }

  const candidates = [...matched]
    .map((path) => toPosix(path))
    .filter((path) => path && !changed.has(path) && !isSkippedPath(path))
    .sort()

  const externalTests = candidates.filter((path) => isTestPath(path))
  const externalCallers = candidates.filter((path) => !isTestPath(path))
  const companionFiles = [...new Set((options.companionPaths ?? []).map((path) => toPosix(path.trim())))]
    .filter((path) => path && !changed.has(path) && !isSkippedPath(path))
    .filter((path) => !externalTests.includes(path) && !externalCallers.includes(path))
    .sort()

  // Priority order: tests first, then callers, then companions.
  const prioritized = [...externalTests, ...externalCallers, ...companionFiles]
  const truncatedByCap = prioritized.length > maxAdditional
  const kept = prioritized.slice(0, maxAdditional)
  const keptSet = new Set(kept)

  return {
    discovered_paths: kept,
    external_tests: externalTests.filter((path) => keptSet.has(path)),
    external_callers: externalCallers.filter((path) => keptSet.has(path)),
    companion_files: companionFiles.filter((path) => keptSet.has(path)),
    truncated: truncatedByCap || walkTruncated,
    limitations,
  }
}
