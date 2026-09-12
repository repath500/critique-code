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
import type { EgressController } from './egress-controller.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import { RepositoryIntelligenceQueries } from './repository-intelligence-query.ts'
import type { RepositorySourceAdapter, RepositorySourceDescriptor } from './repository-intelligence-source.ts'

type SectionReason = ContextPackSection['reason']
type Candidate = { path: string; reason: SectionReason; priority: number; ranges?: Array<{ start: number; end: number }> }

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
    if (!prior || priority > prior.priority) candidates.set(path, { path, reason, priority, ranges })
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

  constructor(options: {
    source: RepositorySourceAdapter
    egress: EgressController
    max_bytes?: number
    max_section_bytes?: number
    context_lines?: number
    now?: () => Date
  }) {
    this.#source = options.source
    this.#egress = options.egress
    this.#maxBytes = Math.max(8 * 1_024, Math.min(options.max_bytes ?? 512 * 1_024, 8 * 1_024 * 1_024))
    this.#maxSectionBytes = Math.max(1_024, Math.min(options.max_section_bytes ?? 64 * 1_024, 2 * 1_024 * 1_024, this.#maxBytes))
    this.#contextLines = Math.max(0, Math.min(options.context_lines ?? 40, 500))
    this.#now = options.now ?? (() => new Date())
  }

  async compile(input: {
    repository_root: string
    repository_state_digest: `sha256:${string}`
    intelligence: RepositoryIntelligenceSnapshot
    capsule: ChangeCapsule
    role: ContextPack['role']
    lens?: ReviewLens
  }): Promise<ContextPack> {
    const intelligence = repositoryIntelligenceSnapshotSchema.parse(input.intelligence)
    if (intelligence.state_digest !== input.repository_state_digest || input.capsule.digest !== input.repository_state_digest) {
      throw new Error('Context Pack inputs do not describe one repository state.')
    }
    const candidates = candidateMap(intelligence, input.capsule)
    let descriptors: Map<string, RepositorySourceDescriptor>
    try {
      descriptors = new Map((await this.#source.list(input.repository_root)).map((item) => [item.path, item]))
    } catch (error) {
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
    const sections: ContextPackSection[] = []
    const omitted: ContextPack['omitted'] = []
    const limitations = [...intelligence.build.limitations]
    let used = 0
    for (const candidate of candidates) {
      const descriptor = descriptors.get(candidate.path)
      if (!descriptor) { omitted.push({ path: candidate.path, reason: 'Source descriptor is unavailable or exceeds inventory limits.' }); continue }
      const indexed = intelligence.files.find((file) => file.path === candidate.path)
      if (indexed && indexed.content_digest !== descriptor.content_digest) {
        throw new Error(`Context Pack source ${candidate.path} is stale relative to Repository Intelligence.`)
      }
      let content: string
      try { content = await this.#source.read(input.repository_root, descriptor) }
      catch (error) { omitted.push({ path: candidate.path, reason: error instanceof Error ? error.message.slice(0, 1_000) : 'Source read failed.' }); continue }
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
          reason: candidate.reason, priority: candidate.priority, source_digest: descriptor.content_digest,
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
