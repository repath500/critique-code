import { createHash } from 'node:crypto'

import {
  repositoryIntelligenceSnapshotSchema,
  type RepositoryIntelligenceFile,
  type RepositoryIntelligenceSnapshot,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'
import { defaultRepositoryLanguageParsers } from './repository-intelligence-language-parsers.ts'
import type { RepositoryLanguageParser } from './repository-intelligence-parser.ts'
import type { RepositorySourceAdapter } from './repository-intelligence-source.ts'
import type { RepositoryIntelligenceStore } from './repository-intelligence-store.ts'

export type RepositoryIntelligenceBuilderOptions = {
  source: RepositorySourceAdapter
  store: RepositoryIntelligenceStore
  parsers?: readonly RepositoryLanguageParser[]
  now?: () => Date
}

export function repositoryKey(identity: string): string {
  return `repo_${createHash('sha256').update(identity).digest('hex').slice(0, 24)}`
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

  constructor(options: RepositoryIntelligenceBuilderOptions) {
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

    for (const descriptor of descriptors) {
      const parser = this.#parsers.find((candidate) => candidate.supports(descriptor.path))
      if (!parser) {
        skippedFiles += 1
        continue
      }
      const prior = previousByPath.get(descriptor.path)
      if (prior?.content_digest === descriptor.content_digest && prior.parser_id === parser.parser_id) {
        files.push(prior)
        reusedFiles += 1
        continue
      }
      try {
        const content = await this.#source.read(input.repository_root, descriptor)
        files.push(parser.parse({ ...descriptor, content }))
        parsedFiles += 1
      } catch (error) {
        limitations.push(`${descriptor.path}: ${error instanceof Error ? error.message : String(error)}`)
        skippedFiles += 1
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
    await this.#store.save(snapshot)
    return structuredClone(snapshot)
  }
}
