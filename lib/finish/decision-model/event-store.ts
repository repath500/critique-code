import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  decisionEventSchema,
  decisionOutcomeSchema,
  type DecisionEvent,
  type DecisionOutcome,
} from '@critique/protocol'

import { redactCapsuleText } from '../../change-capsule/index.ts'
import { canonicalDecisionJson, sha256Digest, type DecisionEventStore, type DecisionResponse } from './types.ts'

export const DECISION_EVENTS_FILE = 'events.jsonl'
export const DECISION_OUTCOMES_FILE = 'outcomes.jsonl'

function redactStrings(value: unknown): unknown {
  if (typeof value === 'string') return redactCapsuleText(value).text
  if (Array.isArray(value)) return value.map(redactStrings)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, nested]) => [redactCapsuleText(key).text, redactStrings(nested)]))
  }
  return value
}

/**
 * Append-only JSONL log of decision events and, separately, their outcomes.
 *
 * Records are validated against the strict protocol schemas first, so source text,
 * prompts, hidden reasoning and gold labels have nowhere to go; every remaining
 * string is secret-redacted before it touches disk. Nothing is ever rewritten.
 */
export class FileDecisionEventStore implements DecisionEventStore {
  readonly directory: string
  private queue: Promise<unknown> = Promise.resolve()
  private eventIds: Set<string> | null = null
  private outcomeIds: Set<string> | null = null

  constructor(directory: string) {
    this.directory = directory
  }

  get eventsPath(): string { return join(this.directory, DECISION_EVENTS_FILE) }
  get outcomesPath(): string { return join(this.directory, DECISION_OUTCOMES_FILE) }

  async appendEvent(event: DecisionEvent): Promise<void> {
    const parsed = decisionEventSchema.parse(event)
    const safe = decisionEventSchema.parse(redactStrings(parsed))
    await this.serialized(async () => {
      const ids = (this.eventIds ??= new Set((await this.readEvents()).map((item) => item.decision_id)))
      if (ids.has(safe.decision_id)) throw new Error(`Decision event ${safe.decision_id} is already recorded; the log is append-only.`)
      await this.append(this.eventsPath, safe)
      ids.add(safe.decision_id)
    })
  }

  async appendOutcome(outcome: DecisionOutcome): Promise<void> {
    const parsed = decisionOutcomeSchema.parse(outcome)
    const safe = decisionOutcomeSchema.parse(redactStrings(parsed))
    await this.serialized(async () => {
      const ids = (this.outcomeIds ??= new Set((await this.readOutcomes()).map((item) => item.decision_id)))
      if (ids.has(safe.decision_id)) throw new Error(`Decision outcome ${safe.decision_id} is already recorded; the log is append-only.`)
      await this.append(this.outcomesPath, safe)
      ids.add(safe.decision_id)
    })
  }

  async readEvents(): Promise<DecisionEvent[]> {
    return (await this.readLines(this.eventsPath)).map((line) => decisionEventSchema.parse(JSON.parse(line)))
  }

  async readOutcomes(): Promise<DecisionOutcome[]> {
    return (await this.readLines(this.outcomesPath)).map((line) => decisionOutcomeSchema.parse(JSON.parse(line)))
  }

  private serialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async append(path: string, record: unknown): Promise<void> {
    await mkdir(this.directory, { recursive: true })
    await appendFile(path, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
  }

  private async readLines(path: string): Promise<string[]> {
    try {
      return (await readFile(path, 'utf8')).split('\n').filter((line) => line.trim().length > 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}

/** In-memory store with the same validation, for tests and ephemeral runs. */
export class MemoryDecisionEventStore implements DecisionEventStore {
  readonly events: DecisionEvent[] = []
  readonly outcomes: DecisionOutcome[] = []

  async appendEvent(event: DecisionEvent): Promise<void> {
    const parsed = decisionEventSchema.parse(event)
    if (this.events.some((item) => item.decision_id === parsed.decision_id)) throw new Error(`Decision event ${parsed.decision_id} is already recorded.`)
    this.events.push(parsed)
  }

  async appendOutcome(outcome: DecisionOutcome): Promise<void> {
    const parsed = decisionOutcomeSchema.parse(outcome)
    if (this.outcomes.some((item) => item.decision_id === parsed.decision_id)) throw new Error(`Decision outcome ${parsed.decision_id} is already recorded.`)
    this.outcomes.push(parsed)
  }
}

// ---------------------------------------------------------------------------
// Boundary-scoped decision cache
// ---------------------------------------------------------------------------

export type DecisionCacheKeyParts = {
  /** Trust boundary the answer was computed in, e.g. `public` or `repo:<id>`. */
  data_boundary: string
  state_digest: string
  packet_digest: string
  question_version: string
  provider: string
  model_revision: string
  option_mapping_digest: string
  normalization_version: string
  policy_version: string
}

export function optionMappingDigest(mapping: Record<string, Record<string, string>>): string {
  return sha256Digest(canonicalDecisionJson(mapping))
}

export function decisionCacheKey(parts: DecisionCacheKeyParts): string {
  return sha256Digest(canonicalDecisionJson([
    parts.data_boundary,
    parts.state_digest,
    parts.packet_digest,
    parts.question_version,
    parts.provider,
    parts.model_revision,
    parts.option_mapping_digest,
    parts.normalization_version,
    parts.policy_version,
  ]))
}

export type DecisionCacheOptions = { max_entries_per_boundary?: number; ttl_ms?: number; now?: () => number }

/**
 * Answers are stored per data boundary and looked up with that boundary AND every
 * state, question, model, option, normalization and policy version in the key.
 * A request from another boundary can never see the entry, even on a hash collision.
 */
export class DecisionCache {
  private readonly boundaries = new Map<string, Map<string, { response: DecisionResponse; stored_at: number }>>()
  private readonly maxEntries: number
  private readonly ttlMs: number | undefined
  private readonly now: () => number

  constructor(options: DecisionCacheOptions = {}) {
    this.maxEntries = options.max_entries_per_boundary ?? 256
    this.ttlMs = options.ttl_ms
    this.now = options.now ?? Date.now
  }

  get(parts: DecisionCacheKeyParts): DecisionResponse | undefined {
    const entries = this.boundaries.get(parts.data_boundary)
    const key = decisionCacheKey(parts)
    const entry = entries?.get(key)
    if (!entries || !entry) return undefined
    if (this.ttlMs !== undefined && this.now() - entry.stored_at > this.ttlMs) {
      entries.delete(key)
      return undefined
    }
    entries.delete(key)
    entries.set(key, entry)
    return structuredClone(entry.response)
  }

  set(parts: DecisionCacheKeyParts, response: DecisionResponse): void {
    let entries = this.boundaries.get(parts.data_boundary)
    if (!entries) {
      entries = new Map()
      this.boundaries.set(parts.data_boundary, entries)
    }
    const key = decisionCacheKey(parts)
    entries.delete(key)
    entries.set(key, { response: structuredClone(response), stored_at: this.now() })
    while (entries.size > this.maxEntries) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  size(dataBoundary?: string): number {
    if (dataBoundary !== undefined) return this.boundaries.get(dataBoundary)?.size ?? 0
    let total = 0
    for (const entries of this.boundaries.values()) total += entries.size
    return total
  }

  clear(): void {
    this.boundaries.clear()
  }
}
