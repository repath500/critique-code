import { join } from 'node:path'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import type { RepositoryIntelligenceSnapshot, StateRef, ThreatModel } from '@critique/protocol'
import type { EvidenceRegistrySnapshot } from './evidence-registry.ts'
import {
  discoverExternalRelatedPaths,
  type ExternalDiscoveryResult,
} from './external-caller-discovery.ts'
import { deriveReviewMemoryEntries, FileReviewMemoryProvider } from './file-review-memory.ts'
import {
  collectGitHistoryIntelligence,
  formatGitHistoryContextLines,
  type GitHistoryIntelligence,
} from './git-history-intelligence.ts'
import type {
  ReviewHistoryCoChange,
  ReviewHistoryCommit,
  ReviewHistoryRevert,
  ReviewHistoryToolBackend,
  ReviewKnowledgeBaseEntry,
} from './pi-history-tool.ts'
import {
  FileRepoKnowledgeBase,
  type RelevantKnowledge,
} from './repo-knowledge-base.ts'
import type { RepositoryFileInventory } from './repository-capability-scanner.ts'
import { RepositoryIntelligenceBuilder, repositoryKey } from './repository-intelligence-builder.ts'
import { LocalRepositorySourceAdapter } from './repository-intelligence-source.ts'
import { MemoryRepositoryIntelligenceStore } from './repository-intelligence-store.ts'
import type { ReviewMemoryEntry } from './runtime-providers.ts'
import { compileStructuralThreatModel } from './threat-model-controller.ts'

const MAX_INDEXED_PATHS = 140
const REVIEW_MEMORY_DIR = 'review-memory'
const REPO_KNOWLEDGE_BASE_DIR = 'repo-knowledge-base'

class ExplicitPathInventory implements RepositoryFileInventory {
  readonly #paths: readonly string[]
  constructor(paths: readonly string[]) {
    this.#paths = [...new Set(paths)].filter(Boolean).sort().slice(0, MAX_INDEXED_PATHS)
  }
  async list(): Promise<string[]> {
    return [...this.#paths]
  }
}

export type LocalReviewContext = {
  intelligence?: RepositoryIntelligenceSnapshot
  threat_models: ThreatModel[]
  review_memory?: ReviewMemoryEntry[]
  git_history?: GitHistoryIntelligence
  external_discovery?: ExternalDiscoveryResult
  knowledge_base_relevant?: RelevantKnowledge
  history_highlights?: string[]
  history_backend?: ReviewHistoryToolBackend
}

export function formatReviewMemoryContext(entries: readonly ReviewMemoryEntry[], maxItems = 8): string[] {
  return entries.slice(0, Math.max(0, maxItems)).map((entry) =>
    `Prior state-bound review memory [${entry.kind}] (context only, not Evidence): ${entry.summary}`,
  )
}

export function formatLocalReviewHistoryHighlights(input: {
  gitHistory?: GitHistoryIntelligence
  relevantKnowledge?: RelevantKnowledge
  maxItems?: number
}): string[] {
  const cap = Math.max(0, input.maxItems ?? 12)
  const lines: string[] = []
  const push = (line: string) => {
    if (lines.length < cap && line.trim()) lines.push(line.trim())
  }
  if (input.gitHistory) {
    for (const event of input.gitHistory.revert_events) {
      push(`Revert ${event.hash.slice(0, 12)} (${event.author_date}): ${event.subject}`)
    }
    for (const file of input.gitHistory.file_history) {
      if (file.commits_last_90_days >= 5 || file.recent_commits.some((c) => c.is_hotfix || c.is_revert)) {
        push(`High-activity history on ${file.path}: ${file.commits_last_90_days} commits/90d (churn ${file.churn_score})`)
      }
      if (file.companion_files.length > 0) {
        const top = file.companion_files.slice(0, 2).map((c) => `${c.path} (x${c.co_change_count})`).join(', ')
        push(`Co-changed companions for ${file.path}: ${top}`)
      }
    }
    if (lines.length === 0) {
      for (const fallbackLine of formatGitHistoryContextLines(input.gitHistory, Math.min(4, cap))) {
        if (!fallbackLine.startsWith('Git history limitation:')) push(fallbackLine)
      }
    }
  }
  if (input.relevantKnowledge) {
    for (const invariant of input.relevantKnowledge.contract_invariants) {
      push(`Historical invariant [verify against current code]: ${invariant.summary}`)
    }
    for (const incident of input.relevantKnowledge.reverts_and_incidents) {
      push(`Prior incident/revert: ${incident.summary}`)
    }
    for (const dismissal of input.relevantKnowledge.dismissal_patterns) {
      push(`Prior dismissal guard: ${dismissal.summary} (guard: ${dismissal.guard_condition})`)
    }
  }
  return [...new Set(lines)].slice(0, cap)
}

export function createLocalReviewHistoryBackend(input: {
  repositoryRoot: string
  repositoryKey?: string
  storeRoot?: string
  gitHistory?: GitHistoryIntelligence
  knowledgeBase?: FileRepoKnowledgeBase
}): ReviewHistoryToolBackend {
  const repoKey = input.repositoryKey ?? repositoryKey(input.repositoryRoot)
  const kb = input.knowledgeBase ?? (input.storeRoot
    ? new FileRepoKnowledgeBase({ root: join(input.storeRoot, REPO_KNOWLEDGE_BASE_DIR) })
    : undefined)
  const historyByPath = new Map(
    (input.gitHistory?.file_history ?? []).map((entry) => [entry.path, entry]),
  )

  return {
    async recent_commits({ path, limit }): Promise<readonly ReviewHistoryCommit[]> {
      const existing = historyByPath.get(path)
      if (existing) {
        return existing.recent_commits.slice(0, limit).map((commit) => ({
          commit: commit.hash,
          subject: commit.subject,
          authored_at: commit.author_date,
          paths: [path],
          reverted: commit.is_revert,
        }))
      }
      const collected = await collectGitHistoryIntelligence({
        repositoryRoot: input.repositoryRoot,
        changedPaths: [path],
        maxPaths: 1,
        maxCommitsPerPath: limit,
        maxSymbols: 0,
      })
      const entry = collected.file_history[0]
      if (!entry) return []
      historyByPath.set(path, entry)
      return entry.recent_commits.slice(0, limit).map((commit) => ({
        commit: commit.hash,
        subject: commit.subject,
        authored_at: commit.author_date,
        paths: [path],
        reverted: commit.is_revert,
      }))
    },
    async revert_history({ paths, limit }): Promise<readonly ReviewHistoryRevert[]> {
      const source = input.gitHistory?.revert_events ?? []
      const pathSet = paths?.length ? new Set(paths) : null
      const filtered = pathSet
        ? source.filter((event) => event.paths.some((p) => pathSet.has(p)))
        : source
      return filtered.slice(0, limit).map((event) => ({
        revert_commit: event.hash,
        reverted_commit: event.reverted_sha ?? 'unknown',
        subject: event.subject,
        paths: event.paths,
        reverted_at: event.author_date,
      }))
    },
    async co_changed_files({ path, limit }): Promise<readonly ReviewHistoryCoChange[]> {
      const existing = historyByPath.get(path)
      const entry = existing ?? (await collectGitHistoryIntelligence({
        repositoryRoot: input.repositoryRoot,
        changedPaths: [path],
        maxPaths: 1,
        maxCompanionFiles: limit,
        maxSymbols: 0,
      })).file_history[0]
      if (!entry) return []
      return entry.companion_files.slice(0, limit).map((companion) => ({
        path: companion.path,
        count: companion.co_change_count,
      }))
    },
    async knowledge_base_lookup({ paths, symbols, limit }): Promise<readonly ReviewKnowledgeBaseEntry[]> {
      if (!kb) return []
      const relevant = await kb.queryRelevant({
        repositoryKey: repoKey,
        changedPaths: paths ?? [],
        changedSymbols: symbols ?? [],
        maxItems: limit,
      })
      const entries: ReviewKnowledgeBaseEntry[] = []
      for (const invariant of relevant.contract_invariants) {
        entries.push({
          entry_id: invariant.id,
          kind: 'invariant',
          summary: invariant.summary,
          paths: invariant.applicable_paths,
          symbols: invariant.applicable_symbols,
          recorded_at: invariant.created_at,
        })
      }
      for (const area of relevant.areas) {
        entries.push({
          entry_id: area.id,
          kind: 'risk_area',
          summary: `${area.directory}: ${area.risk_tags.join(', ') || 'module'} (${area.files.length} files, ${area.test_files.length} tests)`,
          paths: area.files,
          symbols: area.exported_symbols,
        })
      }
      for (const dismissal of relevant.dismissal_patterns) {
        entries.push({
          entry_id: dismissal.id,
          kind: 'dismissal_note',
          summary: `${dismissal.summary} (guard: ${dismissal.guard_condition})`,
          paths: dismissal.applicable_paths,
          symbols: dismissal.applicable_symbols,
          recorded_at: dismissal.created_at,
        })
      }
      return entries.slice(0, limit)
    },
  }
}

export async function recordLocalReviewMemory(input: {
  repositoryRoot: string
  storeRoot: string
  registry: EvidenceRegistrySnapshot
  now?: Date
  ttlDays?: number
}): Promise<number> {
  const entries = deriveReviewMemoryEntries({
    repositoryKey: repositoryKey(input.repositoryRoot),
    registry: input.registry,
    now: input.now,
    ttlDays: input.ttlDays,
  })
  if (entries.length === 0) return 0
  const provider = new FileReviewMemoryProvider({ root: join(input.storeRoot, REVIEW_MEMORY_DIR) })
  await provider.remember(entries)
  return entries.length
}

/**
 * Bounded changed-path + external-caller intelligence for local CritiqueCode reviews.
 * Full-tree AST indexing stays out of the CLI hot path; instead we pair changed paths
 * with bounded reverse-reference discovery (unchanged callers & tests), bounded git
 * history/revert signals, and the living local Repo Knowledge Base.
 */
export async function buildLocalReviewContext(input: {
  repositoryRoot: string
  capsule: ChangeCapsule
  storeRoot?: string
  state?: StateRef
  memoryLimit?: number
  discoverExternal?: boolean
  includeGitHistory?: boolean
  maxExternalPaths?: number
  now?: () => Date
}): Promise<LocalReviewContext> {
  const paths = [...new Set([...input.capsule.changed_paths, ...input.capsule.untracked_files.map((file) => file.path)])]
  const repoKey = repositoryKey(input.repositoryRoot)
  const nowDate = input.now ? input.now() : new Date()
  const knowledgeBase = input.storeRoot
    ? new FileRepoKnowledgeBase({ root: join(input.storeRoot, REPO_KNOWLEDGE_BASE_DIR) })
    : undefined
  const memoryPromise: Promise<ReviewMemoryEntry[]> = input.storeRoot && input.state
    ? new FileReviewMemoryProvider({ root: join(input.storeRoot, REVIEW_MEMORY_DIR) })
      .recall({
        repository_key: repoKey,
        state: input.state,
        limit: input.memoryLimit ?? 12,
      })
      .catch(() => [])
    : Promise.resolve([])
  if (paths.length === 0) {
    const reviewMemory = await memoryPromise
    return {
      threat_models: [],
      ...(reviewMemory.length > 0 ? { review_memory: reviewMemory } : {}),
    }
  }
  try {
    const gitHistoryPromise: Promise<GitHistoryIntelligence | undefined> = input.includeGitHistory === false
      ? Promise.resolve(undefined)
      : collectGitHistoryIntelligence({
        repositoryRoot: input.repositoryRoot,
        changedPaths: paths,
        now: nowDate,
      }).catch(() => undefined)

    const [gitHistory, reviewMemory] = await Promise.all([gitHistoryPromise, memoryPromise])

    const companionPaths = gitHistory
      ? [...new Set(gitHistory.file_history.flatMap((entry) => entry.companion_files.map((c) => c.path)))]
      : []

    const externalDiscovery: ExternalDiscoveryResult | undefined = input.discoverExternal === false
      ? undefined
      : await discoverExternalRelatedPaths({
        repositoryRoot: input.repositoryRoot,
        changedPaths: paths,
        companionPaths,
        maxAdditionalPaths: input.maxExternalPaths ?? 60,
      }).catch(() => undefined)

    const indexPaths = externalDiscovery
      ? [...paths, ...externalDiscovery.discovered_paths]
      : paths

    const intelligence = await new RepositoryIntelligenceBuilder({
      source: new LocalRepositorySourceAdapter({ inventory: new ExplicitPathInventory(indexPaths) }),
      store: new MemoryRepositoryIntelligenceStore(),
      now: input.now,
    }).build({
      repository_root: input.repositoryRoot,
      repository_key: repoKey,
      state_digest: input.capsule.digest,
    })

    const changedSet = new Set(paths)
    const changedSymbols = [...new Set(
      intelligence.files
        .filter((file) => changedSet.has(file.path))
        .flatMap((file) => file.symbols.filter((s) => s.exported).map((s) => s.name)),
    )]

    let relevantKnowledge: RelevantKnowledge | undefined
    if (knowledgeBase) {
      await knowledgeBase.refreshFromSnapshotAndHistory({
        repositoryKey: repoKey,
        snapshot: intelligence,
        history: gitHistory,
        now: nowDate,
      }).catch(() => undefined)
      const queried = await knowledgeBase.queryRelevant({
        repositoryKey: repoKey,
        changedPaths: paths,
        changedSymbols,
        maxItems: 12,
        now: nowDate,
      }).catch(() => undefined)
      if (queried && (
        queried.areas.length > 0
        || queried.reverts_and_incidents.length > 0
        || queried.contract_invariants.length > 0
        || queried.dismissal_patterns.length > 0
      )) {
        relevantKnowledge = queried
      }
    }

    const historyHighlights = formatLocalReviewHistoryHighlights({
      gitHistory,
      relevantKnowledge,
    })
    const historyBackend = createLocalReviewHistoryBackend({
      repositoryRoot: input.repositoryRoot,
      repositoryKey: repoKey,
      storeRoot: input.storeRoot,
      gitHistory,
      knowledgeBase,
    })
    const threatModel = compileStructuralThreatModel({
      repository_state_digest: input.capsule.digest,
      changed_paths: paths,
      intelligence,
      now: input.now,
    })
    return {
      intelligence,
      threat_models: threatModel ? [threatModel] : [],
      ...(reviewMemory.length > 0 ? { review_memory: reviewMemory } : {}),
      ...(gitHistory ? { git_history: gitHistory } : {}),
      ...(externalDiscovery ? { external_discovery: externalDiscovery } : {}),
      ...(relevantKnowledge ? { knowledge_base_relevant: relevantKnowledge } : {}),
      ...(historyHighlights.length > 0 ? { history_highlights: historyHighlights } : {}),
      history_backend: historyBackend,
    }
  } catch {
    const reviewMemory = await memoryPromise
    return {
      threat_models: [],
      ...(reviewMemory.length > 0 ? { review_memory: reviewMemory } : {}),
    }
  }
}
