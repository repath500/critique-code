import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { stateRefSchema } from '@critique/protocol'
import { redactCapsuleText } from '../change-capsule/index.ts'
import type { ReviewMemoryEntry, ReviewMemoryProvider } from './runtime-providers.ts'
import type { EvidenceRegistrySnapshot } from './evidence-registry.ts'

type MemoryFile = { schema_version: 'critique.review-memory.v1'; entries: ReviewMemoryEntry[] }

function repositoryPath(root: string, repositoryKey: string): string {
  const digest = createHash('sha256').update(repositoryKey).digest('hex')
  return join(root, `${digest}.json`)
}

function parseEntry(value: unknown): ReviewMemoryEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid review-memory entry.')
  const item = value as ReviewMemoryEntry
  if (!/^mem_[A-Za-z0-9_-]+$/.test(item.id) || item.version !== 1 || !item.repository_key || !item.summary) throw new Error('Invalid review-memory entry.')
  if (!['verified_invariant', 'dangerous_module', 'test_mapping', 'confirmed_finding', 'refuted_finding'].includes(item.kind)) throw new Error('Invalid review-memory kind.')
  if (!Array.isArray(item.evidence_ids) || item.evidence_ids.length === 0 || item.evidence_ids.some((id) => !/^ev_[A-Za-z0-9_-]+$/.test(id))) {
    throw new Error('Review memory requires evidence references.')
  }
  return { ...structuredClone(item), state: stateRefSchema.parse(item.state) }
}

function survivesStateChange(entry: ReviewMemoryEntry, current: ReviewMemoryEntry['state']): boolean {
  if (entry.state.tree_digest === current.tree_digest && entry.state.env_digest === current.env_digest) return true
  const bound = Object.keys(entry.state.relevant_file_digests)
  return entry.state.env_digest === current.env_digest && bound.length > 0
    && bound.every((path) => current.relevant_file_digests[path] === entry.state.relevant_file_digests[path])
}

/** Bounded, expiring, inspectable memory. It is context only and never Evidence. */
export class FileReviewMemoryProvider implements ReviewMemoryProvider {
  private readonly root: string
  private readonly maximumEntries: number

  constructor(options: { root: string; maximumEntries?: number }) {
    this.root = resolve(options.root)
    this.maximumEntries = Math.min(200, Math.max(1, options.maximumEntries ?? 50))
  }

  private async read(repositoryKey: string): Promise<ReviewMemoryEntry[]> {
    try {
      const parsed = JSON.parse(await readFile(repositoryPath(this.root, repositoryKey), 'utf8')) as MemoryFile
      if (parsed.schema_version !== 'critique.review-memory.v1' || !Array.isArray(parsed.entries)) throw new Error('Unsupported review-memory file.')
      return parsed.entries.map(parseEntry).filter((entry) => entry.repository_key === repositoryKey)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code === 'ENOENT') return []
      throw error
    }
  }

  private async write(repositoryKey: string, entries: ReviewMemoryEntry[]): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const path = repositoryPath(this.root, repositoryKey)
    const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`
    await writeFile(temporary, `${JSON.stringify({ schema_version: 'critique.review-memory.v1', entries }, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, path)
  }

  async recall(input: { repository_key: string; state: ReviewMemoryEntry['state']; limit: number }): Promise<ReviewMemoryEntry[]> {
    const now = Date.now()
    return (await this.read(input.repository_key))
      .filter((entry) => Date.parse(entry.expires_at) > now && survivesStateChange(entry, input.state))
      .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
      .slice(0, Math.min(this.maximumEntries, Math.max(0, input.limit)))
      .map((entry) => structuredClone(entry))
  }

  async remember(entries: ReviewMemoryEntry[]): Promise<void> {
    const byRepository = new Map<string, ReviewMemoryEntry[]>()
    for (const input of entries) {
      const entry = parseEntry(input)
      if (Date.parse(entry.expires_at) <= Date.parse(entry.created_at)) throw new Error('Review memory must expire after it is created.')
      entry.summary = redactCapsuleText(entry.summary).text.slice(0, 2_000)
      byRepository.set(entry.repository_key, [...(byRepository.get(entry.repository_key) ?? []), entry])
    }
    for (const [repositoryKey, additions] of byRepository) {
      const current = await this.read(repositoryKey)
      const merged = new Map(current.map((entry) => [entry.id, entry]))
      for (const entry of additions) {
        const prior = merged.get(entry.id)
        if (prior && JSON.stringify(prior) !== JSON.stringify(entry)) throw new Error(`Review memory ID ${entry.id} already contains different data.`)
        merged.set(entry.id, entry)
      }
      const retained = [...merged.values()]
        .filter((entry) => Date.parse(entry.expires_at) > Date.now())
        .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
        .slice(0, this.maximumEntries)
      await this.write(repositoryKey, retained)
    }
  }

  async forget(input: { repository_key: string; ids?: string[] }): Promise<number> {
    const current = await this.read(input.repository_key)
    const targets = input.ids ? new Set(input.ids) : null
    const retained = targets ? current.filter((entry) => !targets.has(entry.id)) : []
    await this.write(input.repository_key, retained)
    return current.length - retained.length
  }
}

export function deriveReviewMemoryEntries(options: {
  repositoryKey: string
  registry: EvidenceRegistrySnapshot
  now?: Date
  ttlDays?: number
}): ReviewMemoryEntry[] {
  const now = options.now ?? new Date()
  const expiresAt = new Date(now.getTime() + Math.min(365, Math.max(1, options.ttlDays ?? 90)) * 86_400_000).toISOString()
  const candidates: Array<Omit<ReviewMemoryEntry, 'id' | 'version' | 'created_at' | 'expires_at' | 'repository_key' | 'state'>> = []
  for (const claim of options.registry.claims) {
    if (claim.status !== 'confirmed' || claim.evidence_ids.length === 0) continue
    candidates.push({ kind: 'verified_invariant', summary: claim.text, evidence_ids: claim.evidence_ids })
  }
  for (const finding of options.registry.findings) {
    if (finding.evidence_ids.length === 0) continue
    if (finding.lifecycle === 'VERIFIED_FIXED') {
      candidates.push({ kind: 'confirmed_finding', summary: `${finding.claim} — fixed and independently verified.`, evidence_ids: finding.evidence_ids })
    } else if (finding.lifecycle === 'REFUTED' || finding.lifecycle === 'DISMISSED') {
      candidates.push({ kind: 'refuted_finding', summary: `${finding.claim} — ${finding.lifecycle.toLowerCase()}.`, evidence_ids: finding.evidence_ids })
    }
  }
  return candidates.map((candidate) => ({
    ...candidate,
    id: `mem_${createHash('sha256').update(JSON.stringify({ repository: options.repositoryKey, ...candidate })).digest('hex').slice(0, 24)}`,
    repository_key: options.repositoryKey,
    state: options.registry.state,
    version: 1,
    created_at: now.toISOString(),
    expires_at: expiresAt,
  }))
}
