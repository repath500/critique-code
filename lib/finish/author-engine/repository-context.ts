import type {
  CapabilityManifest,
  RepositoryIntelligenceSnapshot,
  RepositorySymbol,
} from '@critique/protocol'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { ChangeCapsule } from '../../change-capsule/index.ts'
import { RepositoryIntelligenceBuilder, repositoryKey } from '../repository-intelligence-builder.ts'
import { GitRepositoryFileInventory, type RepositoryFileInventory } from '../repository-capability-scanner.ts'
import { LocalRepositorySourceAdapter } from '../repository-intelligence-source.ts'
import { MemoryRepositoryIntelligenceStore, type RepositoryIntelligenceStore } from '../repository-intelligence-store.ts'
import { RepositoryIntelligenceQueries, type ReferenceLocation, type DependencyNeighborhood, type SymbolLocation } from '../repository-intelligence-query.ts'
import { buildAuthorRepositoryMap, type AuthorRepositoryMap } from './repository-map.ts'

export type RankedPath = { path: string; score: number; reasons: string[] }
export type RankedSymbol = SymbolLocation & { score: number; reasons: string[] }

export type AuthorRepositoryContext = {
  schema_version: 'critique.author-repository-context.v1'
  workspace_digest: `sha256:${string}`
  files_indexed: number
  symbols: RankedSymbol[]
  references: Array<ReferenceLocation & { score: number; reasons: string[] }>
  likely_entrypoints: RankedPath[]
  public_api: RankedSymbol[]
  relevant_tests: RankedPath[]
  dependency_neighborhoods: DependencyNeighborhood[]
  unresolved_specifiers: string[]
  unsupported_languages: string[]
  limitations: string[]
  map: AuthorRepositoryMap
  intelligence?: RepositoryIntelligenceSnapshot
}

/**
 * Long-lived adapter for one author session. Keeping the builder/store alive
 * lets Repository Intelligence reuse unchanged digest+parser records after a
 * mutation instead of rebuilding a second graph from scratch every turn.
 */
export class AuthorRepositoryContextBuilder {
  readonly #builder: RepositoryIntelligenceBuilder
  readonly #store: RepositoryIntelligenceStore & { flush?: () => Promise<void> }
  constructor(options: {
    max_files?: number
    max_total_bytes?: number
    /**
     * Where parse results live between builds. Defaults to session memory. A
     * persistent store only changes what can be reused: every build still
     * re-verifies each selected file's current content digest.
     */
    store?: RepositoryIntelligenceStore & { flush?: () => Promise<void> }
  } = {}) {
    const maxFiles = options.max_files ?? 10_000
    this.#store = options.store ?? new MemoryRepositoryIntelligenceStore()
    this.#builder = new RepositoryIntelligenceBuilder({
      source: new LocalRepositorySourceAdapter({
        inventory: new BoundedGitInventory(maxFiles),
        max_files: maxFiles,
        max_total_bytes: options.max_total_bytes ?? 1_000_000_000,
      }),
      store: this.#store,
    })
  }

  /** Publishes any unsaved parse results. Safe to call more than once; never throws. */
  async flush(): Promise<void> {
    await this.#store.flush?.().catch(() => {})
  }

  async build(input: Omit<Parameters<typeof buildAuthorRepositoryContext>[0], 'intelligence_builder'>): Promise<AuthorRepositoryContext> {
    return buildAuthorRepositoryContext({ ...input, intelligence_builder: this.#builder })
  }
}

class BoundedGitInventory implements RepositoryFileInventory {
  readonly #inner = new GitRepositoryFileInventory()
  readonly #max: number
  constructor(max: number) { this.#max = Math.max(1, Math.min(max, 100_000)) }
  async list(root: string, options?: { intent?: string }): Promise<string[]> {
    const paths = await this.#inner.list(root)
    const tokens = taskTokens(options?.intent ?? '')
    const score = (path: string) => {
      const lower = path.toLowerCase()
      const filename = lower.split('/').at(-1) ?? ''
      return tokens.reduce((total, token) => total + (filename.includes(token) ? 100 : lower.includes(token) ? 30 : 0), 0)
    }
    return paths.sort((left, right) => score(right) - score(left) || left.localeCompare(right)).slice(0, this.#max)
  }
}

function taskTokens(intent: string): string[] {
  return [...new Set(intent.toLowerCase().match(/[a-z][a-z0-9_]{2,}/g) ?? [])]
}

function scorePath(path: string, tokens: readonly string[], reasons: string[]): number {
  const lower = path.toLowerCase()
  let score = 0
  for (const token of tokens) {
    const filename = lower.split('/').at(-1) ?? ''
    if (filename.includes(token)) { score += 50; reasons.push(`filename:${token}`) }
    else if (lower.includes(token)) { score += 15; reasons.push(`path:${token}`) }
  }
  if (/(^|\/)(index|main|app|api|cmd|cli)\.[^.]+$/i.test(path)) { score += 10; reasons.push('likely-entrypoint') }
  return score
}

function rankedPath(path: string, tokens: readonly string[], extraScore = 0, extraReasons: readonly string[] = []): RankedPath {
  const reasons: string[] = [...extraReasons]
  return { path, score: scorePath(path, tokens, reasons) + extraScore, reasons: [...new Set(reasons)] }
}

function rankedSymbol(symbol: SymbolLocation, tokens: readonly string[], extraScore = 0, extraReasons: readonly string[] = []): RankedSymbol {
  const reasons: string[] = [...extraReasons]
  let score = scorePath(symbol.path, tokens, reasons) + extraScore
  if (tokens.includes(symbol.name.toLowerCase()) || tokens.includes(symbol.qualified_name.toLowerCase())) {
    score += 100; reasons.push('exact-symbol')
  }
  if (symbol.exported) { score += 90; reasons.push('public-export') }
  return { ...symbol, score, reasons: [...new Set(reasons)] }
}

function uniqueSorted<T>(items: readonly T[], key: (item: T) => string): T[] {
  const map = new Map<string, T>()
  for (const item of items) map.set(key(item), item)
  return [...map.values()].sort((left, right) => key(left).localeCompare(key(right)))
}

async function literalPathHits(input: {
  repository_root: string
  paths: readonly string[]
  tokens: readonly string[]
  max_files: number
}): Promise<RankedPath[]> {
  if (input.tokens.length === 0) return []
  const candidates = [...input.paths].sort().slice(0, input.max_files).filter((path) => /\.[A-Za-z0-9]+$/.test(path))
  const hits: RankedPath[] = []
  const batchSize = 16
  for (let i = 0; i < candidates.length; i += batchSize) {
    const batch = candidates.slice(i, i + batchSize)
    const results = await Promise.all(batch.map(async (path) => {
      try {
        const content = await readFile(resolve(input.repository_root, path), 'utf8')
        const lower = content.toLowerCase()
        const matched = input.tokens.filter((token) => lower.includes(token))
        if (matched.length === 0) return undefined
        return rankedPath(path, input.tokens, 10, matched.map((token) => `literal:${token}`))
      } catch {
        return undefined
      }
    }))
    for (const hit of results) {
      if (hit) hits.push(hit)
    }
  }
  return hits
}

/**
 * Author-facing adapter over the existing Repository Intelligence builder and
 * named query API. It returns ranked context while preserving explicit
 * limitations when the bounded index is incomplete.
 */
export async function buildAuthorRepositoryContext(input: {
  repository_root: string
  capsule: ChangeCapsule
  manifest: CapabilityManifest
  intent: string
  max_files?: number
  max_results?: number
  intelligence_builder?: RepositoryIntelligenceBuilder
  existing_map?: AuthorRepositoryMap
}): Promise<AuthorRepositoryContext> {
  const maxResults = Math.max(1, Math.min(input.max_results ?? 120, 500))
  const map = input.existing_map ?? await buildAuthorRepositoryMap({
    workspace_root: input.repository_root,
    manifest: input.manifest,
    task_intent: input.intent,
    max_files: input.max_files,
  })
  const limitations: string[] = []
  let intelligence: RepositoryIntelligenceSnapshot | undefined
  try {
    const intelligenceBuilder = input.intelligence_builder ?? new RepositoryIntelligenceBuilder({
      source: new LocalRepositorySourceAdapter({
        inventory: new BoundedGitInventory(input.max_files ?? 10_000),
        max_files: input.max_files ?? 10_000,
        max_total_bytes: 1_000_000_000,
      }),
      store: new MemoryRepositoryIntelligenceStore(),
    })
    intelligence = await intelligenceBuilder.build({
      repository_root: input.repository_root,
      repository_key: repositoryKey(input.repository_root),
      state_digest: input.capsule.digest,
      intent: input.intent,
    })
    limitations.push(...intelligence.build.limitations)
    if (intelligence.build.skipped_files > 0) limitations.push(`${intelligence.build.skipped_files} files were unsupported or skipped by Repository Intelligence.`)
  } catch (error) {
    limitations.push(`Repository Intelligence unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }

  const tokens = taskTokens(input.intent)
  const literalHits = await literalPathHits({
    repository_root: input.repository_root,
    paths: map.paths,
    tokens,
    max_files: Math.min(input.max_files ?? 1_000, 500),
  })
  if (literalHits.length > 0) limitations.push(`Literal task-term search found ${literalHits.length} candidate file(s); these hits are navigation evidence, not proof.`)
  const symbols: RankedSymbol[] = []
  const references: Array<ReferenceLocation & { score: number; reasons: string[] }> = []
  const tests: RankedPath[] = []
  const neighborhoods: DependencyNeighborhood[] = []
  const publicApi: RankedSymbol[] = []
  if (intelligence) {
    const queries = new RepositoryIntelligenceQueries(intelligence)
    // Task language is normalized for deterministic ranking, while source
    // symbols retain their authored casing (`getValue`, not `getvalue`).
    // Query the existing named API first, then add a case-insensitive adapter
    // edge without weakening the underlying exact query semantics.
    const candidates = uniqueSorted(tokens.flatMap((token) => [
      ...queries.definitions(token),
      ...intelligence.files.flatMap((file) => file.symbols
        .filter((symbol) => symbol.name.toLowerCase() === token || symbol.qualified_name.toLowerCase() === token)
        .map((symbol) => ({ ...symbol, path: file.path }))),
    ]), (item) => `${item.path}:${item.symbol_id}`)
    for (const symbol of candidates) {
      const ranked = rankedSymbol(symbol, tokens)
      symbols.push(ranked)
      if (symbol.exported) publicApi.push(ranked)
      const refs = queries.references(symbol)
      for (const reference of refs) {
        references.push({ ...reference, score: 30 + (reference.kind === 'call' ? 10 : 0), reasons: [reference.kind === 'call' ? 'call-edge' : 'import-edge'] })
      }
      for (const path of queries.testsForSymbol(symbol)) tests.push(rankedPath(path, tokens, 40, ['test-to-symbol']))
      try { neighborhoods.push(queries.dependencyNeighborhood(symbol.path, 1)) } catch { /* stale/unsupported path */ }
    }
    for (const path of input.capsule.changed_paths) {
      try {
        const neighborhood = queries.dependencyNeighborhood(path, 1)
        neighborhoods.push(neighborhood)
        for (const candidate of [...neighborhood.dependencies, ...neighborhood.dependents]) {
          tests.push(rankedPath(candidate, tokens, 25, ['dependency-edge']))
        }
      } catch { /* changed path may be unparseable or deleted */ }
    }
  }
  const likelyEntrypoints = [...literalHits, ...map.source_paths.map((path) => rankedPath(path, tokens))]
  for (const path of input.capsule.changed_paths) likelyEntrypoints.push(rankedPath(path, tokens, 60, ['changed-path']))
  const relevantTests = [...tests, ...map.test_paths.map((path) => rankedPath(path, tokens, 0)), ...literalHits.filter((item) => /(?:^|\/)(?:test|tests|__tests__|spec)(?:\/|$)|(?:\.test|\.spec)\./i.test(item.path))]
  const sortedSymbols = symbols.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path) || left.start_line - right.start_line).slice(0, maxResults)
  const sortedPublic = publicApi.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path)).slice(0, maxResults)
  const sortedReferences = references.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path) || left.line - right.line).slice(0, maxResults)
  const sortedEntrypoints = uniqueSorted(likelyEntrypoints, (item) => item.path).sort((left, right) => right.score - left.score || left.path.localeCompare(right.path)).slice(0, maxResults)
  const sortedTests = uniqueSorted(relevantTests, (item) => item.path).sort((left, right) => right.score - left.score || left.path.localeCompare(right.path)).slice(0, maxResults)
  const uniqueNeighborhoods = uniqueSorted(neighborhoods, (item) => item.center).slice(0, maxResults)
  const unresolved = uniqueSorted(uniqueNeighborhoods.flatMap((item) => item.unresolved_specifiers), (item) => item)
  const unsupported = map.languages.filter((language) => !['TypeScript', 'JavaScript', 'Python', 'Go', 'Rust'].includes(language))
  if (unsupported.length > 0) limitations.push(`No Repository Intelligence parser is configured for: ${unsupported.join(', ')}.`)
  if ((map.files_discovered ?? map.files_indexed) > map.files_indexed) {
    limitations.push(`Repository map indexed ${map.files_indexed} of ${map.files_discovered} discovered files; absence from context is not proof of absence from the repository.`)
  }
  return {
    schema_version: 'critique.author-repository-context.v1',
    workspace_digest: input.capsule.digest,
    files_indexed: intelligence?.files.length ?? map.files_indexed,
    symbols: sortedSymbols,
    references: sortedReferences,
    likely_entrypoints: sortedEntrypoints,
    public_api: sortedPublic,
    relevant_tests: sortedTests,
    dependency_neighborhoods: uniqueNeighborhoods,
    unresolved_specifiers: unresolved,
    unsupported_languages: unsupported,
    limitations: [...new Set(limitations)].slice(0, 100),
    map,
    ...(intelligence ? { intelligence } : {}),
  }
}

export function renderAuthorRepositoryContext(context: AuthorRepositoryContext, maxBytes = 24_000): string {
  const lines = [
    'Repository Intelligence context (controller-owned, state-bound)',
    `Workspace: ${context.workspace_digest}; indexed files: ${context.files_indexed}.`,
    context.symbols.length > 0
      ? `Ranked symbols: ${context.symbols.slice(0, 40).map((item) => `${item.name} (${item.path}:${item.start_line}) [${item.reasons.join(',')}]`).join('; ')}`
      : 'Ranked symbols: none identified (this is not proof that none exist).',
    context.public_api.length > 0
      ? `Public API: ${context.public_api.slice(0, 30).map((item) => `${item.name} (${item.path}:${item.start_line})`).join('; ')}`
      : 'Public API: none identified.',
    context.references.length > 0
      ? `References/callers: ${context.references.slice(0, 40).map((item) => `${item.path}:${item.line} (${item.kind})`).join('; ')}`
      : 'References/callers: none identified (coverage may be partial).',
    context.relevant_tests.length > 0 ? `Relevant tests: ${context.relevant_tests.slice(0, 30).map((item) => item.path).join(', ')}` : 'Relevant tests: none identified.',
    context.likely_entrypoints.length > 0 ? `Likely entrypoints: ${context.likely_entrypoints.slice(0, 30).map((item) => item.path).join(', ')}` : 'Likely entrypoints: none identified.',
    context.unresolved_specifiers.length > 0 ? `Unresolved imports: ${context.unresolved_specifiers.slice(0, 30).join(', ')}` : undefined,
    context.limitations.length > 0 ? `Limitations: ${context.limitations.join(' | ')}` : undefined,
    'Context guides exploration; only controller checks can qualify a requirement.',
  ].filter((line): line is string => Boolean(line))
  let rendered = lines.join('\n')
  if (Buffer.byteLength(rendered) > maxBytes) rendered = rendered.slice(0, Math.max(0, maxBytes - 80)) + '\n[context clipped]'
  return rendered
}
