import { createHash } from 'node:crypto'

import {
  repositoryIntelligenceSnapshotSchema,
  type RepositoryIntelligenceFile,
  type RepositoryIntelligenceSnapshot,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'
import { mapBounded } from './check-dag-runner.ts'
import { defaultRepositoryLanguageParsers } from './repository-intelligence-language-parsers.ts'
import type { RepositoryLanguageParser } from './repository-intelligence-parser.ts'
import type { RepositorySourceAdapter } from './repository-intelligence-source.ts'
import type { RepositoryIntelligenceStore } from './repository-intelligence-store.ts'

export type RepositoryIntelligenceBuilderOptions = {
  source: RepositorySourceAdapter
  store: RepositoryIntelligenceStore
  parsers?: readonly RepositoryLanguageParser[]
  now?: () => Date
  /** Bounded parallelism for reading and parsing changed files. Default 8. */
  parse_concurrency?: number
}

export function repositoryKey(identity: string): string {
  return `repo_${createHash('sha256').update(identity).digest('hex').slice(0, 24)}`
}

/**
 * Canonical digest of a snapshot's identity-bearing content. Shared by the
 * builder and by any store that re-verifies a persisted snapshot, so reader
 * and writer can never disagree about what a valid digest is.
 */
export function repositoryIntelligenceSnapshotDigest(input: {
  repository_key: string
  state_digest: string
  files: readonly RepositoryIntelligenceFile[]
}): `sha256:${string}` {
  return snapshotDigest({ repository_key: input.repository_key, state_digest: input.state_digest, files: input.files })
}

function snapshotDigest(input: unknown): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex')}`
}

/** Incremental graph-builder Module; unchanged digest+parser records are reused verbatim. */
export class RepositoryIntelligenceBuilder {
  readonly #source: RepositorySourceAdapter
  readonly #store: RepositoryIntelligenceStore
  readonly #parsers: readonly RepositoryLanguageParser[]
  readonly #now: () => Date
  readonly #parseConcurrency: number

  constructor(options: RepositoryIntelligenceBuilderOptions) {
    this.#parseConcurrency = Math.max(1, Math.min(options.parse_concurrency ?? 8, 64))
    const parsers = options.parsers ?? defaultRepositoryLanguageParsers()
    if (parsers.length === 0) throw new Error('Repository Intelligence requires at least one parser Adapter.')
    const parserIds = new Set(parsers.map((parser) => parser.parser_id))
    if (parserIds.size !== parsers.length) throw new Error('Repository Intelligence parser IDs must be unique.')
    this.#source = options.source
    this.#store = options.store
    this.#parsers = parsers
    this.#now = options.now ?? (() => new Date())
  }

  async build(input: {
    repository_root: string
    repository_key: string
    state_digest: `sha256:${string}`
    intent?: string
  }): Promise<RepositoryIntelligenceSnapshot> {
    const previous = await this.#store.loadLatest(input.repository_key)
    const previousByPath = new Map(previous?.files.map((file) => [file.path, file]) ?? [])
    const descriptors = await this.#source.list(input.repository_root, input.intent ? { intent: input.intent } : undefined)
    const files: RepositoryIntelligenceFile[] = []
    const limitations: string[] = []
    let parsedFiles = 0
    let reusedFiles = 0
    let skippedFiles = 0

    // Bounded-parallel read+parse of changed files; unchanged digest+parser
    // records are reused without touching disk. Outcomes are folded back in
    // descriptor order so counts and limitations stay deterministic.
    type Outcome = { kind: 'skipped' } | { kind: 'reused' | 'parsed'; file: RepositoryIntelligenceFile } | { kind: 'failed'; limitation: string }
    const outcomes = await mapBounded(descriptors, this.#parseConcurrency, async (descriptor): Promise<Outcome> => {
      const parser = this.#parsers.find((candidate) => candidate.supports(descriptor.path))
      if (!parser) return { kind: 'skipped' }
      const prior = previousByPath.get(descriptor.path)
      if (prior?.content_digest === descriptor.content_digest && prior.parser_id === parser.parser_id) {
        return { kind: 'reused', file: prior }
      }
      try {
        const content = await this.#source.read(input.repository_root, descriptor)
        return { kind: 'parsed', file: parser.parse({ ...descriptor, content }) }
      } catch (error) {
        return { kind: 'failed', limitation: `${descriptor.path}: ${error instanceof Error ? error.message : String(error)}` }
      }
    })
    for (const outcome of outcomes) {
      if (outcome.kind === 'skipped') skippedFiles += 1
      else if (outcome.kind === 'failed') {
        limitations.push(outcome.limitation)
        skippedFiles += 1
      } else {
        files.push(outcome.file)
        if (outcome.kind === 'reused') reusedFiles += 1
        else parsedFiles += 1
      }
    }
    files.sort((left, right) => left.path.localeCompare(right.path))
    const currentPaths = new Set(files.map((file) => file.path))
    const removedFiles = previous?.files.filter((file) => !currentPaths.has(file.path)).length ?? 0
    const content = {
      repository_key: input.repository_key,
      state_digest: input.state_digest,
      files,
    }
    const snapshot = repositoryIntelligenceSnapshotSchema.parse({
      schema_version: 'critique.repository-intelligence.v1',
      ...content,
      snapshot_digest: snapshotDigest(content),
      build: {
        parsed_files: parsedFiles,
        reused_files: reusedFiles,
        removed_files: removedFiles,
        skipped_files: skippedFiles,
        indexed_bytes: files.reduce((total, file) => total + file.bytes, 0),
        limitations: limitations.slice(0, 100),
      },
      built_at: this.#now().toISOString(),
    })
    try {
      await this.#store.save(snapshot)
    } catch {
      // A store only enables reuse on a later build. Failing to save must not
      // discard a graph that was built correctly from the current files.
    }
    return structuredClone(snapshot)
  }
}
