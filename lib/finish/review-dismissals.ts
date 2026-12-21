import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { CritiqueCodeFinding } from '@critique/protocol'

const DISMISSALS_FILE = 'dismissed.json'
const DISMISSALS_SCHEMA = 'critique.review-dismissals.v1' as const
const MAX_DISMISSALS = 500

export type ReviewDismissalRecord = {
  fingerprint: string
  /** Optional structural fingerprint (defect_class + paths + normalized claim) that survives hypothesis_id changes across runs. */
  structural_fingerprint?: string
  reason: string
  created_at: string
  hypothesis_id?: string
  defect_class?: string
  affected_paths: string[]
  /** Relevant file digests at dismissal time. When a bound file changes, the dismissal expires automatically. */
  file_digests: Record<string, `sha256:${string}`>
}

type DismissalsFile = {
  schema_version: typeof DISMISSALS_SCHEMA
  dismissals: ReviewDismissalRecord[]
}

function isDigest(value: unknown): value is `sha256:${string}` {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value)
}

function isDismissalRecord(value: unknown): value is ReviewDismissalRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  if (typeof row.fingerprint !== 'string' || row.fingerprint.trim().length === 0 || row.fingerprint.length > 300) return false
  if (typeof row.reason !== 'string' || row.reason.trim().length === 0 || row.reason.length > 2_000) return false
  if (typeof row.created_at !== 'string') return false
  if (row.structural_fingerprint !== undefined && (typeof row.structural_fingerprint !== 'string' || row.structural_fingerprint.length > 128)) return false
  if (row.hypothesis_id !== undefined && typeof row.hypothesis_id !== 'string') return false
  if (row.defect_class !== undefined && typeof row.defect_class !== 'string') return false
  if (!Array.isArray(row.affected_paths) || !row.affected_paths.every((path) => typeof path === 'string')) return false
  if (!row.file_digests || typeof row.file_digests !== 'object' || Array.isArray(row.file_digests)) return false
  for (const [path, digest] of Object.entries(row.file_digests as Record<string, unknown>)) {
    if (!path || !isDigest(digest)) return false
  }
  return true
}

async function ensureStoreGitignore(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  try {
    await writeFile(join(directory, '.gitignore'), '*\n', { mode: 0o600, flag: 'wx' })
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code !== 'EEXIST') throw error
  }
}

export function structuralFindingFingerprint(finding: Pick<CritiqueCodeFinding, 'claim' | 'defect_class' | 'affected_code'>): string {
  const paths = [...new Set(finding.affected_code.map((hit) => hit.path).filter(Boolean))].sort()
  const normalizedClaim = finding.claim
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9_./:-]+/g, ' ')
    .trim()
    .slice(0, 240)
  const digest = createHash('sha256')
    .update(JSON.stringify({ defect_class: finding.defect_class, paths, claim: normalizedClaim }))
    .digest('hex')
    .slice(0, 24)
  return `fp_${digest}`
}

export function dismissalAppliesToState(
  record: ReviewDismissalRecord,
  currentDigests?: Readonly<Record<string, string>>,
): boolean {
  const boundEntries = Object.entries(record.file_digests)
  if (boundEntries.length === 0 || !currentDigests) return true
  return boundEntries.every(([path, digest]) => currentDigests[path] === digest)
}

export function findingMatchesDismissal(
  finding: Pick<CritiqueCodeFinding, 'hypothesis_id' | 'claim' | 'defect_class' | 'affected_code'>,
  dismissals: readonly ReviewDismissalRecord[],
  currentDigests?: Readonly<Record<string, string>>,
): ReviewDismissalRecord | undefined {
  const structural = structuralFindingFingerprint(finding)
  for (const record of dismissals) {
    if (!dismissalAppliesToState(record, currentDigests)) continue
    if (
      record.fingerprint === finding.hypothesis_id
      || record.hypothesis_id === finding.hypothesis_id
      || record.fingerprint === structural
      || record.structural_fingerprint === structural
    ) {
      return record
    }
  }
  return undefined
}

export function formatDismissalConstraints(
  dismissals: readonly ReviewDismissalRecord[],
  maxItems = 25,
): string[] {
  const active = dismissals.slice(0, Math.max(0, maxItems))
  if (active.length === 0) return []
  const items = active.map((entry) => {
    const scope = entry.affected_paths.length > 0 ? ` [${entry.affected_paths.slice(0, 3).join(', ')}]` : ''
    return `${entry.fingerprint}${scope} (${entry.reason})`
  })
  return [`Do not re-promote these previously dismissed findings unless the bound code changed: ${items.join('; ')}`]
}

/**
 * Persistent repo-local dismissals store (`.critique/dismissed.json` under the
 * private storeRoot, never inside tracked source files). Dismissals bound to
 * file digests automatically expire when any bound file is edited.
 */
export class FileReviewDismissalsStore {
  readonly #root: string
  readonly #path: string

  constructor(storeRoot: string) {
    this.#root = storeRoot
    this.#path = join(storeRoot, DISMISSALS_FILE)
  }

  path(): string {
    return this.#path
  }

  async load(): Promise<ReviewDismissalRecord[]> {
    try {
      const parsed = JSON.parse(await readFile(this.#path, 'utf8')) as unknown
      if (!parsed || typeof parsed !== 'object') return []
      const row = parsed as Partial<DismissalsFile>
      if (row.schema_version !== DISMISSALS_SCHEMA || !Array.isArray(row.dismissals)) return []
      return row.dismissals.filter(isDismissalRecord).map((entry) => structuredClone(entry))
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code === 'ENOENT') return []
      throw error
    }
  }

  async #write(dismissals: readonly ReviewDismissalRecord[]): Promise<void> {
    await ensureStoreGitignore(this.#root)
    const temporary = join(this.#root, `.dismissed-${randomUUID()}.tmp`)
    const payload: DismissalsFile = {
      schema_version: DISMISSALS_SCHEMA,
      dismissals: dismissals.slice(0, MAX_DISMISSALS),
    }
    await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, this.#path)
  }

  async dismiss(input: {
    fingerprint: string
    reason: string
    created_at: string
    finding?: Pick<CritiqueCodeFinding, 'hypothesis_id' | 'claim' | 'defect_class' | 'affected_code'>
    affected_paths?: readonly string[]
    file_digests?: Readonly<Record<string, `sha256:${string}`>>
  }): Promise<ReviewDismissalRecord> {
    const affectedPaths = [...new Set([
      ...(input.affected_paths ?? []),
      ...(input.finding?.affected_code.map((hit) => hit.path) ?? []),
    ])].filter(Boolean).sort()
    const fileDigests: Record<string, `sha256:${string}`> = {}
    if (input.file_digests) {
      for (const path of affectedPaths) {
        const digest = input.file_digests[path]
        if (digest && isDigest(digest)) fileDigests[path] = digest
      }
      if (affectedPaths.length === 0) {
        for (const [path, digest] of Object.entries(input.file_digests)) {
          if (path && isDigest(digest)) fileDigests[path] = digest
        }
      }
    }
    const record: ReviewDismissalRecord = {
      fingerprint: input.fingerprint.trim(),
      ...(input.finding ? {
        structural_fingerprint: structuralFindingFingerprint(input.finding),
        hypothesis_id: input.finding.hypothesis_id,
        defect_class: input.finding.defect_class,
      } : {}),
      reason: input.reason.trim(),
      created_at: input.created_at,
      affected_paths: affectedPaths,
      file_digests: fileDigests,
    }
    if (!isDismissalRecord(record)) {
      throw new Error('Invalid review dismissal record.')
    }
    const existing = await this.load()
    const filtered = existing.filter((entry) =>
      entry.fingerprint !== record.fingerprint
      && (!record.structural_fingerprint || entry.structural_fingerprint !== record.structural_fingerprint),
    )
    const next = [record, ...filtered].slice(0, MAX_DISMISSALS)
    await this.#write(next)
    return structuredClone(record)
  }

  async undismiss(fingerprint: string): Promise<boolean> {
    const existing = await this.load()
    const next = existing.filter((entry) =>
      entry.fingerprint !== fingerprint
      && entry.hypothesis_id !== fingerprint
      && entry.structural_fingerprint !== fingerprint,
    )
    if (next.length === existing.length) return false
    await this.#write(next)
    return true
  }

  async activeForState(currentDigests?: Readonly<Record<string, string>>): Promise<ReviewDismissalRecord[]> {
    const all = await this.load()
    return all.filter((record) => dismissalAppliesToState(record, currentDigests))
  }

  async dismissedFingerprints(currentDigests?: Readonly<Record<string, string>>): Promise<Set<string>> {
    const active = await this.activeForState(currentDigests)
    const out = new Set<string>()
    for (const record of active) {
      out.add(record.fingerprint)
      if (record.hypothesis_id) out.add(record.hypothesis_id)
      if (record.structural_fingerprint) out.add(record.structural_fingerprint)
    }
    return out
  }
}
