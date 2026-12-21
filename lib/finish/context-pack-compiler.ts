import { createHash } from 'node:crypto'

import {
  contextPackSchema,
  contextPackSectionSchema,
  repositoryIntelligenceSnapshotSchema,
  type ContextPack,
  type ContextPackSection,
  type RepositoryIntelligenceSnapshot,
  type ReviewLens,
} from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import type { DecisionScheduler } from './decision-model/index.ts'
import type { EgressController } from './egress-controller.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import { RepositoryIntelligenceQueries } from './repository-intelligence-query.ts'
import type { ScipCodeGraph } from './scip/scip-index.ts'
import { hybridRetrievalCandidates } from './retrieval/hybrid-retrieval.ts'
import type { SemanticProviders } from './retrieval/providers.ts'
import type { RepositorySourceAdapter, RepositorySourceDescriptor } from './repository-intelligence-source.ts'

type SectionReason = ContextPackSection['reason']
type Candidate = { path: string; reason: SectionReason; priority: number; ranges?: Array<{ start: number; end: number }>; source?: 'heuristic' | 'scip' | 'bm25' | 'semantic' }

/** Merge extra (SCIP / retrieval) candidates into heuristic ones, preserving the map-merge rules of candidateMap. */
export function applyExtraCandidates(candidates: readonly Candidate[], extras: readonly Candidate[]): Candidate[] {
  const byPath = new Map(candidates.map((candidate) => [candidate.path, { ...candidate }]))
  for (const extra of extras) {
    const prior = byPath.get(extra.path)
    if (!prior) { byPath.set(extra.path, { ...extra }); continue }
    const wholeFile = (!prior.ranges?.length && prior.reason !== 'caller' && prior.reason !== 'callee')
      || (!extra.ranges?.length && extra.reason !== 'caller' && extra.reason !== 'callee')
    const mergedRanges = wholeFile ? undefined : [...(prior.ranges ?? []), ...(extra.ranges ?? [])]
    const winner = extra.priority > prior.priority ? extra : prior
    byPath.set(extra.path, {
      path: extra.path,
      reason: winner.reason,
      priority: Math.max(prior.priority, extra.priority),
      source: winner.source,
      ...(mergedRanges?.length ? { ranges: mergedRanges } : {}),
    })
  }
  return [...byPath.values()].sort((left, right) => right.priority - left.priority || left.path.localeCompare(right.path))
}

export type ContextPackDecisionContext = {
  parent_run_id: string
  step_id?: string
  task_revision?: string
  is_private_repo?: boolean
  data_boundary?: string
}

function candidateDecisionFeatures(candidate: Candidate) {
  const distance = candidate.reason === 'changed_region' || candidate.reason === 'changed_file'
    ? 0
    : candidate.reason === 'test' || candidate.reason === 'caller' || candidate.reason === 'callee'
      ? 1
      : 2
  const obligationPriority = Math.min(1, Math.max(0, candidate.priority / 1_000))
  const isTest = candidate.reason === 'test' ? 1 : 0
  const isCaller = candidate.reason === 'caller' ? 0.9 : candidate.reason === 'dependent' ? 0.65 : 0.4
  return {
    graph_distance: distance,
    trait_weight: isCaller,
    obligation_priority: obligationPriority,
    test_coverage: isTest,
    specialist_disagreement: 0,
  }
}

function digest(value: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function stableId(prefix: 'ctx' | 'ctxs', value: unknown): string {
  return `${prefix}_${createHash('sha256').update(canonicalCritiqueJson(value)).digest('hex').slice(0, 24)}`
}

/** Parses only unified-diff destination hunks; malformed lines are ignored. */
export function changedLineRanges(patch: string): Map<string, Array<{ start: number; end: number }>> {
  const result = new Map<string, Array<{ start: number; end: number }>>()
  let path: string | undefined
  for (const line of patch.split(/\r?\n/)) {
    const file = /^\+\+\+ b\/(.+)$/.exec(line)
    if (file) { path = file[1]; continue }
    if (line === '+++ /dev/null') { path = undefined; continue }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!path || !hunk) continue
    const start = Number(hunk[1])
    const count = hunk[2] === undefined ? 1 : Number(hunk[2])
    const end = count === 0 ? start : start + count - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) continue
    result.set(path, [...(result.get(path) ?? []), { start, end }])
  }
  return result
}

function mergeRanges(ranges: readonly { start: number; end: number }[], totalLines: number, contextLines: number): Array<{ start: number; end: number }> {
  const expanded = ranges.map((range) => ({
    start: Math.max(1, range.start - contextLines), end: Math.min(totalLines, range.end + contextLines),
  })).sort((left, right) => left.start - right.start || left.end - right.end)
  const merged: Array<{ start: number; end: number }> = []
  for (const range of expanded) {
    const prior = merged.at(-1)
    if (prior && range.start <= prior.end + 1) prior.end = Math.max(prior.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

function truncateLines(lines: readonly string[], start: number, end: number, maxBytes: number): { content: string; end: number } {
  const selected: string[] = []
  let bytes = 0
  let actualEnd = start
  for (let line = start; line <= end; line += 1) {
    const value = lines[line - 1] ?? ''
    const addition = Buffer.byteLength(`${selected.length ? '\n' : ''}${value}`)
    if (bytes + addition > maxBytes) break
    selected.push(value)
    bytes += addition
    actualEnd = line
  }
  return { content: selected.join('\n'), end: actualEnd }
}

function candidateMap(snapshot: RepositoryIntelligenceSnapshot, capsule: ChangeCapsule): Candidate[] {
  const queries = new RepositoryIntelligenceQueries(snapshot)
  const changedRanges = changedLineRanges(capsule.patch)
  const candidates = new Map<string, Candidate>()
  const add = (path: string, reason: SectionReason, priority: number, ranges?: Candidate['ranges']) => {
    const prior = candidates.get(path)
    if (!prior) {
      candidates.set(path, { path, reason, priority, ...(ranges?.length ? { ranges: [...ranges] } : {}) })
      return
    }
    const nextReason = priority > prior.priority ? reason : prior.reason
    const nextPriority = Math.max(priority, prior.priority)
    // Preserve every distinct call site / changed hunk on the same file instead
    // of letting a higher-priority or earlier entry drop additional ranges.
    // Whole-file inclusions (`test` / `changed_file`) keep full-file coverage.
    const wholeFile = (prior.reason === 'test' || prior.reason === 'changed_file') && !prior.ranges?.length
      || (reason === 'test' || reason === 'changed_file') && !ranges?.length
    const mergedRanges = wholeFile
      ? undefined
      : prior.ranges?.length || ranges?.length
        ? [...(prior.ranges ?? []), ...(ranges ?? [])]
        : undefined
    candidates.set(path, {
      path,
      reason: nextReason,
      priority: nextPriority,
      ...(mergedRanges?.length ? { ranges: mergedRanges } : {}),
    })
  }
  for (const path of capsule.changed_paths) {
    const ranges = changedRanges.get(path)
    add(path, ranges?.length ? 'changed_region' : 'changed_file', 1_000, ranges)
    const indexed = snapshot.files.find((file) => file.path === path)
    if (!indexed) continue
    const neighborhood = queries.dependencyNeighborhood(path, 1)
    for (const dependent of neighborhood.dependents) add(dependent, 'dependent', 700)
    for (const dependency of neighborhood.dependencies) add(dependency, 'dependency', 600)
  }
  for (const symbol of queries.changedPublicSymbols(capsule.changed_paths)) {
    for (const test of queries.testsForSymbol(symbol)) add(test, 'test', 900)
    for (const caller of queries.callers(symbol)) add(caller.path, 'caller', 800, [{ start: caller.start_line, end: caller.end_line }])
    for (const callee of queries.callees(symbol)) add(callee.path, 'callee', 650, [{ start: callee.start_line, end: callee.end_line }])
  }
  return [...candidates.values()].sort((left, right) => right.priority - left.priority || left.path.localeCompare(right.path))
}

type SourceRead = { ok: true; content: string } | { ok: false; reason: string }
type ContextPackBase = {
  candidates: Candidate[]
  descriptors: Map<string, RepositorySourceDescriptor>
  indexed: Map<string, RepositoryIntelligenceSnapshot['files'][number]>
  reads: Map<string, Promise<SourceRead>>
}

export type ContextPackCompilerStats = {
  /** Base inventories (candidate graph walk + source list) actually compiled. */
  base_compilations: number
  /** compile() calls served from a memoized base inventory. */
  base_memo_hits: number
  /** Source reads issued to the source adapter. */
  source_reads: number
}

/**
 * Deterministic source-addressable Context Pack compiler. Selection uses the
 * persistent graph and diff hunks; retained bytes cross egress. The result is
 * context only and deliberately has no Evidence fields or strength.
 */
export class ContextPackCompiler {
  readonly #source: RepositorySourceAdapter
  readonly #egress: EgressController
  readonly #now: () => Date
  readonly #maxBytes: number
  readonly #maxSectionBytes: number
  readonly #contextLines: number
  readonly #memoLimit: number
  readonly #semanticRetrievalEnabled: boolean
  readonly #retrievalProviders?: SemanticProviders | null
  readonly #scipEnabled: boolean
  readonly #scipIndex?: ScipCodeGraph | null
  readonly #scipIndexProvider?: (input: { repository_root: string; repository_state_digest: string; capsule: ChangeCapsule }) => Promise<ScipCodeGraph | null>
  readonly #memo = new Map<string, Promise<ContextPackBase>>()
  readonly #stats: ContextPackCompilerStats = { base_compilations: 0, base_memo_hits: 0, source_reads: 0 }
  readonly #decisionScheduler?: Pick<DecisionScheduler, 'decide'>

  constructor(options: {
    source: RepositorySourceAdapter
    egress: EgressController
    max_bytes?: number
    max_section_bytes?: number
    context_lines?: number
    now?: () => Date
    /**
     * Number of `(state, role, intelligence, capsule)` base inventories kept
     * so N specialist lanes over one repository state share a single
     * candidate walk, source listing, and read per file. Default 8; 0 disables.
     */
    memo_entries?: number
    /**
     * Optional bounded decision scheduler. Never reorders or drops mandatory
     * changed files/regions; only ranks optional callers, tests, and neighbors.
     */
    decision_scheduler?: Pick<DecisionScheduler, 'decide'>
    /**
     * Opt-in SCIP exact candidates ({ scip?: boolean } pattern; default
     * false). When true, a pre-parsed `scipIndex` or a `scipIndexProvider`
     * (runner+cache live at the call site) contributes caller/callee/test
     * candidates marked source 'scip' above heuristic ranks. Heuristics
     * remain the fallback when no graph is available.
     * Wiring point for entitlements: pass resolvePaidReviewFeatures().scipContext here.
     */
    scip?: boolean
    scipIndex?: ScipCodeGraph | null
    /**
     * Opt-in hybrid retrieval ({ semanticRetrieval?: boolean }; default
     * false). BM25 runs locally; the embedding/reranker channel runs only
     * when `retrievalProviders` carries an explicitly configured provider
     * (see semanticProviderFromEnv) — otherwise BM25 + SCIP only.
     * Wiring point for entitlements: pass resolvePaidReviewFeatures().semanticRetrieval here.
     */
    semanticRetrieval?: boolean
    retrievalProviders?: SemanticProviders | null
    scipIndexProvider?: (input: { repository_root: string; repository_state_digest: string; capsule: ChangeCapsule }) => Promise<ScipCodeGraph | null>
  }) {
    this.#semanticRetrievalEnabled = options.semanticRetrieval === true
    this.#retrievalProviders = options.retrievalProviders
    this.#scipEnabled = options.scip === true
    this.#scipIndex = options.scipIndex
    this.#scipIndexProvider = options.scipIndexProvider
    this.#memoLimit = Math.max(0, Math.min(options.memo_entries ?? 8, 64))
    this.#source = options.source
    this.#egress = options.egress
    this.#maxBytes = Math.max(8 * 1_024, Math.min(options.max_bytes ?? 512 * 1_024, 8 * 1_024 * 1_024))
    this.#maxSectionBytes = Math.max(1_024, Math.min(options.max_section_bytes ?? 64 * 1_024, 2 * 1_024 * 1_024, this.#maxBytes))
    this.#contextLines = Math.max(0, Math.min(options.context_lines ?? 40, 500))
    this.#now = options.now ?? (() => new Date())
    this.#decisionScheduler = options.decision_scheduler
  }

  async compile(input: {
    repository_root: string
    repository_state_digest: `sha256:${string}`
    intelligence: RepositoryIntelligenceSnapshot
    capsule: ChangeCapsule
    role: ContextPack['role']
    lens?: ReviewLens
    decision_context?: ContextPackDecisionContext
  }): Promise<ContextPack> {
    const intelligence = repositoryIntelligenceSnapshotSchema.parse(input.intelligence)
    if (intelligence.state_digest !== input.repository_state_digest || input.capsule.digest !== input.repository_state_digest) {
      throw new Error('Context Pack inputs do not describe one repository state.')
    }
    let base: ContextPackBase
    try {
      base = await this.#base(input, intelligence)
    } catch (error) {
      const candidates = candidateMap(intelligence, input.capsule)
      const reason = (error instanceof Error ? error.message : 'Repository source inventory failed.').slice(0, 1_000)
      return this.#emptyPack({
        input,
        intelligence,
        omitted: candidates.slice(0, 1_000).map((candidate) => ({
          path: candidate.path,
          reason: `Repository source inventory failed: ${reason}`.slice(0, 1_000),
        })),
        limitations: [
          `Repository source inventory failed: ${reason}`.slice(0, 2_000),
          'No source section could be retained; agents must use bounded source/intelligence tools instead.',
        ],
      })
    }
    const { descriptors } = base
    let candidates = base.candidates
    if (this.#decisionScheduler && candidates.length > 0) {
      const keyed = candidates.map((candidate) => ({
        id: `cand_${createHash('sha256').update(candidate.path).digest('hex').slice(0, 16)}`,
        candidate,
      }))
      const requiredIds = keyed
        .filter(({ candidate }) => candidate.reason === 'changed_region' || candidate.reason === 'changed_file')
        .map(({ id }) => id)
      const optionalEntries = keyed.filter(
        ({ candidate }) => candidate.reason !== 'changed_region' && candidate.reason !== 'changed_file',
      )
      if (optionalEntries.length > 0) {
        const baselineOrder = keyed.map(({ id }) => id)
        const statePayload = canonicalCritiqueJson({
          role: input.role,
          lens: input.lens ?? null,
          changed_paths: input.capsule.changed_paths,
          candidates: keyed.map(({ id, candidate }) => ({
            id,
            path: candidate.path,
            reason: candidate.reason,
            priority: candidate.priority,
          })),
        })
        try {
          const decision = await this.#decisionScheduler.decide({
            parent_run_id: input.decision_context?.parent_run_id ?? `review_${input.repository_state_digest.slice(7, 23)}`,
            step_id: input.decision_context?.step_id ?? `context_pack_${input.role}_${input.lens ?? 'default'}`,
            stage: 'review_investigation',
            task_revision: input.decision_context?.task_revision ?? input.repository_state_digest,
            task_family: `context_pack_${input.role}`,
            tree_digest: input.repository_state_digest,
            state: statePayload,
            packet_digest: digest(statePayload),
            question_version: 'context-pack.v1',
            eligible_ids: baselineOrder,
            required_ids: requiredIds,
            baseline_order: baselineOrder,
            candidates: optionalEntries.map(({ id, candidate }) => ({
              candidate_id: id,
              question_prompt: `Does inspecting ${candidate.path} (${candidate.reason}) help verify or disconfirm a regression in the changed code?`,
              features: candidateDecisionFeatures(candidate),
            })),
            is_private_repo: input.decision_context?.is_private_repo ?? true,
            ...(input.decision_context?.data_boundary ? { data_boundary: input.decision_context.data_boundary } : {}),
          })
          const byId = new Map(keyed.map(({ id, candidate }) => [id, candidate]))
          candidates = decision.executed_order
            .map((id) => byId.get(id))
            .filter((candidate): candidate is Candidate => candidate !== undefined)
        } catch {
          // Decision scheduling is strictly advisory; fall back to deterministic order.
        }
      }
    }
    const sections: ContextPackSection[] = []
    const omitted: ContextPack['omitted'] = []
    const limitations = [...intelligence.build.limitations]
    let used = 0
    for (const candidate of candidates) {
      const descriptor = descriptors.get(candidate.path)
      if (!descriptor) { omitted.push({ path: candidate.path, reason: 'Source descriptor is unavailable or exceeds inventory limits.' }); continue }
      const indexed = base.indexed.get(candidate.path)
      if (indexed && indexed.content_digest !== descriptor.content_digest) {
        throw new Error(`Context Pack source ${candidate.path} is stale relative to Repository Intelligence.`)
      }
      const read = await this.#read(base, input.repository_root, descriptor)
      if (!read.ok) { omitted.push({ path: candidate.path, reason: read.reason }); continue }
      const content = read.content
      const lines = content.split(/\r?\n/)
      const ranges = candidate.ranges?.length
        ? mergeRanges(candidate.ranges, lines.length, this.#contextLines)
        : [{ start: 1, end: lines.length }]
      for (const range of ranges) {
        const available = Math.min(this.#maxSectionBytes, this.#maxBytes - used)
        if (available < 1) { omitted.push({ path: candidate.path, reason: 'Context Pack byte budget was exhausted.' }); break }
        const excerpt = truncateLines(lines, range.start, range.end, available)
        if (!excerpt.content && range.start <= range.end) { omitted.push({ path: candidate.path, reason: 'Source range cannot fit the remaining byte budget.' }); continue }
        const release = await this.#egress.release({ kind: 'source_context', path: candidate.path, content: excerpt.content })
        if (release.content === undefined) { omitted.push({ path: candidate.path, reason: `Source egress was ${release.decision.outcome}.` }); continue }
        const bytes = Buffer.byteLength(release.content)
        const identity = { state: input.repository_state_digest, path: candidate.path, start: range.start, end: excerpt.end, reason: candidate.reason, source_digest: descriptor.content_digest }
        sections.push(contextPackSectionSchema.parse({
          section_id: stableId('ctxs', identity), path: candidate.path, start_line: range.start, end_line: excerpt.end,
          reason: candidate.reason, ...(candidate.source ? { source: candidate.source } : {}), priority: candidate.priority, source_digest: descriptor.content_digest,
          content: release.content, content_digest: digest(release.content), content_bytes: bytes,
          redacted: release.decision.outcome === 'redacted', egress_decision_id: release.decision.decision_id,
        }))
        used += bytes
        if (excerpt.end < range.end) omitted.push({ path: candidate.path, reason: `Source range was truncated at line ${excerpt.end} by section or total byte limits.` })
      }
    }
    if (sections.length === 0) limitations.push('No source section could be retained; agents must use bounded source/intelligence tools instead.')
    const identity = {
      repository_state_digest: input.repository_state_digest,
      intelligence_snapshot_digest: intelligence.snapshot_digest,
      role: input.role, lens: input.lens ?? null,
      sections: sections.map((item) => ({ section_id: item.section_id, content_digest: item.content_digest })),
    }
    return contextPackSchema.parse({
      schema_version: 'critique.context-pack.v1', context_pack_id: stableId('ctx', identity),
      repository_state_digest: input.repository_state_digest,
      intelligence_snapshot_digest: intelligence.snapshot_digest,
      role: input.role, ...(input.lens ? { lens: input.lens } : {}),
      budget: { limit_bytes: this.#maxBytes, used_bytes: used, remaining_bytes: this.#maxBytes - used },
      sections, omitted: omitted.slice(0, 1_000), limitations: [...new Set(limitations)].slice(0, 100),
      compiled_at: this.#now().toISOString(),
    })
  }

  get stats(): ContextPackCompilerStats { return { ...this.#stats } }

  /**
   * Lens-independent base: candidate selection from the graph, the source
   * descriptor inventory, and per-file reads. It depends only on the
   * repository state, role, intelligence snapshot and capsule, so concurrent
   * lanes single-flight one walk. Failed inventories are never memoized.
   */
  #base(
    input: { repository_root: string; repository_state_digest: string; capsule: ChangeCapsule; role: ContextPack['role'] },
    intelligence: RepositoryIntelligenceSnapshot,
  ): Promise<ContextPackBase> {
    const key = canonicalCritiqueJson({
      state: input.repository_state_digest, role: input.role,
      snapshot: intelligence.snapshot_digest, capsule: input.capsule.digest, patch: digest(input.capsule.patch),
      changed: input.capsule.changed_paths,
    })
    const cached = this.#memoLimit > 0 ? this.#memo.get(key) : undefined
    if (cached) {
      this.#stats.base_memo_hits += 1
      return cached
    }
    this.#stats.base_compilations += 1
    const pending = (async (): Promise<ContextPackBase> => {
      let candidates = candidateMap(intelligence, input.capsule)
      let scipRankedPaths: string[] = []
      if (this.#scipEnabled) {
        const graph = this.#scipIndex ?? (this.#scipIndexProvider
          ? await this.#scipIndexProvider({ repository_root: input.repository_root, repository_state_digest: input.repository_state_digest, capsule: input.capsule }).catch(() => null)
          : null)
        if (graph) {
          const extras = graph.candidatesForChanged({
            changedPaths: input.capsule.changed_paths,
            changedRanges: changedLineRanges(input.capsule.patch),
          })
          if (extras.length > 0) {
            scipRankedPaths = extras.map((extra) => extra.path)
            candidates = applyExtraCandidates(candidates, extras)
          }
        }
      }
      if (this.#semanticRetrievalEnabled) {
        const queryText = `${input.capsule.changed_paths.join('\n')}\n${input.capsule.patch.slice(0, 8_000)}`
        const extras = await hybridRetrievalCandidates({
          snapshot: intelligence,
          queryText,
          changedPaths: input.capsule.changed_paths,
          scipRankedPaths,
          providers: this.#retrievalProviders ?? null,
        }).catch(() => [])
        if (extras.length > 0) candidates = applyExtraCandidates(candidates, extras)
      }
      const described = this.#source.describe
        ? await this.#source.describe(input.repository_root, candidates.map((candidate) => candidate.path))
        : await this.#source.list(input.repository_root)
      const descriptors = new Map(described.map((item) => [item.path, item]))
      const indexed = new Map(intelligence.files.map((file) => [file.path, file]))
      return { candidates, descriptors, indexed, reads: new Map() }
    })()
    if (this.#memoLimit > 0) {
      this.#memo.set(key, pending)
      while (this.#memo.size > this.#memoLimit) this.#memo.delete(this.#memo.keys().next().value!)
      pending.catch(() => { if (this.#memo.get(key) === pending) this.#memo.delete(key) })
    }
    return pending
  }

  #read(base: ContextPackBase, root: string, descriptor: RepositorySourceDescriptor): Promise<SourceRead> {
    const existing = base.reads.get(descriptor.path)
    if (existing) return existing
    this.#stats.source_reads += 1
    const pending = this.#source.read(root, descriptor).then(
      (content): SourceRead => ({ ok: true, content }),
      (error: unknown): SourceRead => ({ ok: false, reason: error instanceof Error ? error.message.slice(0, 1_000) : 'Source read failed.' }),
    )
    base.reads.set(descriptor.path, pending)
    return pending
  }

  #emptyPack(input: {
    input: {
      repository_state_digest: `sha256:${string}`
      role: ContextPack['role']
      lens?: ReviewLens
    }
    intelligence: RepositoryIntelligenceSnapshot
    omitted: ContextPack['omitted']
    limitations: readonly string[]
  }): ContextPack {
    const identity = {
      repository_state_digest: input.input.repository_state_digest,
      intelligence_snapshot_digest: input.intelligence.snapshot_digest,
      role: input.input.role,
      lens: input.input.lens ?? null,
      sections: [] as const,
    }
    return contextPackSchema.parse({
      schema_version: 'critique.context-pack.v1',
      context_pack_id: stableId('ctx', identity),
      repository_state_digest: input.input.repository_state_digest,
      intelligence_snapshot_digest: input.intelligence.snapshot_digest,
      role: input.input.role,
      ...(input.input.lens ? { lens: input.input.lens } : {}),
      budget: { limit_bytes: this.#maxBytes, used_bytes: 0, remaining_bytes: this.#maxBytes },
      sections: [],
      omitted: input.omitted.slice(0, 1_000),
      limitations: [...new Set([...input.intelligence.build.limitations, ...input.limitations])].slice(0, 100),
      compiled_at: this.#now().toISOString(),
    })
  }
}

export type ContextPackSourceDescriptor = RepositorySourceDescriptor
