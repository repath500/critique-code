// Cross-session persistence for Repository Intelligence parse results.
//
// Only per-file graph records cross the process boundary. Every build still
// runs the current inventory and re-verifies every selected file's content
// digest; a persisted record is reused only for the same path, digest and
// parser ID. Prompts, literal hits, rankings, retained buffers and free-form
// build limitations are never written.

import { randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  repositoryIntelligenceSnapshotSchema,
  type RepositoryIntelligenceSnapshot,
} from '@critique/protocol'
import {
  directoryBytes,
  ensurePrivateDirectory,
  lockHeldByLiveProcess,
  removeStaleLockStaging,
  tryAcquireLock,
} from './critique-code-local-cache.ts'
import { repositoryIntelligenceSnapshotDigest } from './repository-intelligence-builder.ts'
import type { RepositoryIntelligenceStore } from './repository-intelligence-store.ts'

const MiB = 1024 * 1024
const DAY_MS = 24 * 60 * 60_000

export type IntelligenceCacheMissReason =
  | 'absent' | 'oversized' | 'malformed' | 'wrong_key' | 'digest_mismatch' | 'unreadable' | 'unsafe_storage'

export type IntelligenceCacheStats = {
  disk_loads: number
  disk_hits: number
  disk_misses: Partial<Record<IntelligenceCacheMissReason, number>>
  disk_load_ms: number
  publishes: number
  publish_skips: Partial<Record<'unchanged' | 'contended' | 'oversized' | 'failed', number>>
  publish_ms: number
}

export type IntelligenceDiskCacheOptions = {
  /** Namespace root, e.g. ~/.critique/code/cache/v1/author-v1. */
  root: string
  /** Directory the root must live under; components below it are made owner-only. */
  base: string
  /** Paths the cache root must never sit inside (the checkout itself). */
  forbid_within?: readonly string[]
  max_snapshot_bytes?: number
  max_total_bytes?: number
  idle_expiry_ms?: number
  now?: () => number
}

type LoadResult = { snapshot: RepositoryIntelligenceSnapshot } | { miss: IntelligenceCacheMissReason }

function digestFileName(digest: string): string {
  return `${digest.slice(7)}.json`
}

/** Strict structural and integrity checks for a snapshot read from disk. */
export function verifyPersistedSnapshot(raw: unknown, expected: { repository_key: string; pointer_digest: string }): LoadResult {
  const parsed = repositoryIntelligenceSnapshotSchema.safeParse(raw)
  if (!parsed.success) return { miss: 'malformed' }
  const snapshot = parsed.data
  if (snapshot.repository_key !== expected.repository_key) return { miss: 'wrong_key' }
  const paths = new Set<string>()
  for (const file of snapshot.files) {
    if (paths.has(file.path)) return { miss: 'malformed' }
    paths.add(file.path)
  }
  if (snapshot.snapshot_digest !== expected.pointer_digest) return { miss: 'digest_mismatch' }
  if (repositoryIntelligenceSnapshotDigest(snapshot) !== snapshot.snapshot_digest) return { miss: 'digest_mismatch' }
  return { snapshot }
}

/**
 * One directory per checkout identity, holding `latest.json` and exactly one
 * published snapshot. Writers serialize per checkout through a cross-process
 * lock and skip on contention; readers never wait.
 */
export class IntelligenceDiskCache {
  readonly root: string
  readonly #base: string
  readonly #forbidWithin: readonly string[]
  readonly #maxSnapshotBytes: number
  readonly #maxTotalBytes: number
  readonly #idleExpiryMs: number
  readonly #now: () => number
  #ready?: Promise<void>

  constructor(options: IntelligenceDiskCacheOptions) {
    this.root = options.root
    this.#base = options.base
    this.#forbidWithin = options.forbid_within ?? []
    this.#maxSnapshotBytes = options.max_snapshot_bytes ?? 32 * MiB
    this.#maxTotalBytes = options.max_total_bytes ?? 256 * MiB
    this.#idleExpiryMs = options.idle_expiry_ms ?? 14 * DAY_MS
    this.#now = options.now ?? Date.now
  }

  #ensureRoot(): Promise<void> {
    this.#ready ??= ensurePrivateDirectory(this.#base, this.root, { forbidWithin: this.#forbidWithin }).then(() => undefined)
    return this.#ready
  }

  async #entryDirectory(checkoutKey: string): Promise<string> {
    if (!/^ck_[a-f0-9]{32}$/.test(checkoutKey)) throw new Error('Invalid checkout cache key.')
    await this.#ensureRoot()
    return ensurePrivateDirectory(this.#base, join(this.root, checkoutKey), { forbidWithin: this.#forbidWithin })
  }

  async load(checkoutKey: string, repositoryKey: string): Promise<LoadResult> {
    let directory: string
    try {
      directory = await this.#entryDirectory(checkoutKey)
    } catch {
      return { miss: 'unsafe_storage' }
    }
    let pointerDigest: string
    try {
      const pointerRaw = await readFile(join(directory, 'latest.json'), 'utf8')
      if (pointerRaw.length > 4096) return { miss: 'malformed' }
      const pointer = JSON.parse(pointerRaw) as { snapshot_digest?: unknown }
      if (typeof pointer.snapshot_digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(pointer.snapshot_digest)) return { miss: 'malformed' }
      pointerDigest = pointer.snapshot_digest
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return { miss: 'absent' }
      return { miss: error instanceof SyntaxError ? 'malformed' : 'unreadable' }
    }
    const snapshotPath = join(directory, digestFileName(pointerDigest))
    try {
      // Bound bytes before reading or parsing anything large.
      const meta = await lstat(snapshotPath)
      if (!meta.isFile()) return { miss: 'unreadable' }
      if (meta.size > this.#maxSnapshotBytes) return { miss: 'oversized' }
      const raw = JSON.parse(await readFile(snapshotPath, 'utf8')) as unknown
      const result = verifyPersistedSnapshot(raw, { repository_key: repositoryKey, pointer_digest: pointerDigest })
      if ('snapshot' in result) {
        const touched = new Date(this.#now())
        await utimes(join(directory, 'latest.json'), touched, touched).catch(() => {})
      }
      return result
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // A reader racing a cleanup that removed the old snapshot gets a miss.
      if (code === 'ENOENT') return { miss: 'absent' }
      return { miss: error instanceof SyntaxError ? 'malformed' : 'unreadable' }
    }
  }

  /** Publishes `snapshot` as the only snapshot for this checkout. Never throws. */
  async publish(checkoutKey: string, input: RepositoryIntelligenceSnapshot): Promise<'published' | 'contended' | 'oversized' | 'failed'> {
    let directory: string
    try {
      directory = await this.#entryDirectory(checkoutKey)
    } catch {
      return 'failed'
    }
    let lock: Awaited<ReturnType<typeof tryAcquireLock>>
    try {
      lock = await tryAcquireLock(join(directory, '.write.lock'))
    } catch {
      return 'failed'
    }
    if (!lock) return 'contended'
    try {
      // Build limitations are free-form text that may name paths or quote
      // errors; they are recomputed on every build, so they are not stored.
      const snapshot = { ...input, build: { ...input.build, limitations: [] } }
      const body = `${JSON.stringify(snapshot)}\n`
      if (Buffer.byteLength(body) > this.#maxSnapshotBytes) return 'oversized'
      const name = digestFileName(snapshot.snapshot_digest)
      const suffix = randomUUID()
      const snapshotTemporary = join(directory, `.${name}.${suffix}.tmp`)
      const pointerTemporary = join(directory, `.latest.${suffix}.tmp`)
      await writeFile(snapshotTemporary, body, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await rename(snapshotTemporary, join(directory, name))
      await writeFile(pointerTemporary, `${JSON.stringify({ snapshot_digest: snapshot.snapshot_digest })}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await rename(pointerTemporary, join(directory, 'latest.json'))
      // We hold the writer lock, so every other snapshot or temporary file in
      // this directory belongs to a superseded or crashed writer.
      const entries = await readdir(directory)
      await Promise.all(entries
        .filter((entry) => entry !== name && entry !== 'latest.json' && (entry.endsWith('.json') || entry.endsWith('.tmp')))
        .map((entry) => rm(join(directory, entry), { force: true })))
      await removeStaleLockStaging(directory)
      return 'published'
    } catch {
      return 'failed'
    } finally {
      await lock.release().catch(() => {})
    }
  }

  /** Evicts idle checkouts past the expiry, then least recently used ones over budget. */
  async maintain(options: { keep?: string } = {}): Promise<{ evicted: number; total_bytes: number }> {
    await this.#ensureRoot()
    const budgetLock = await tryAcquireLock(join(this.root, '.maintain.lock')).catch(() => undefined)
    if (!budgetLock) return { evicted: 0, total_bytes: -1 }
    try {
      const entries = await this.#entries()
      let total = entries.reduce((sum, entry) => sum + entry.bytes, 0)
      let evicted = 0
      const now = this.#now()
      const candidates = entries
        .filter((entry) => entry.key !== options.keep)
        .sort((left, right) => left.last_used - right.last_used)
      for (const entry of candidates) {
        const expired = now - entry.last_used > this.#idleExpiryMs
        if (!expired && total <= this.#maxTotalBytes) continue
        if (await lockHeldByLiveProcess(join(entry.directory, '.write.lock'))) continue
        const aside = join(this.root, `.${entry.key}.${randomUUID()}.evicting`)
        await rename(entry.directory, aside).catch(() => {})
        await rm(aside, { recursive: true, force: true })
        total -= entry.bytes
        evicted += 1
      }
      await removeStaleLockStaging(this.root)
      return { evicted, total_bytes: total }
    } finally {
      await budgetLock.release().catch(() => {})
    }
  }

  async #entries(): Promise<Array<{ key: string; directory: string; bytes: number; last_used: number }>> {
    const names = await readdir(this.root).catch(() => [] as string[])
    const result = []
    for (const key of names.filter((name) => /^ck_[a-f0-9]{32}$/.test(name))) {
      const directory = join(this.root, key)
      const pointer = await stat(join(directory, 'latest.json')).catch(() => undefined)
      const meta = pointer ?? await stat(directory).catch(() => undefined)
      result.push({ key, directory, bytes: await directoryBytes(directory), last_used: meta?.mtimeMs ?? 0 })
    }
    return result
  }

  async status(): Promise<{ entries: number; total_bytes: number }> {
    const exists = await stat(this.root).then(() => true, () => false)
    if (!exists) return { entries: 0, total_bytes: 0 }
    const entries = await this.#entries()
    return { entries: entries.length, total_bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0) }
  }

  async clear(): Promise<{ removed: number; skipped_active: number }> {
    const exists = await stat(this.root).then(() => true, () => false)
    if (!exists) return { removed: 0, skipped_active: 0 }
    let removed = 0
    let skipped = 0
    for (const entry of await this.#entries()) {
      if (await lockHeldByLiveProcess(join(entry.directory, '.write.lock'))) {
        skipped += 1
        continue
      }
      await rm(entry.directory, { recursive: true, force: true })
      removed += 1
    }
    return { removed, skipped_active: skipped }
  }
}

/**
 * Session store for one checkout: memory first, backed by the disk cache.
 * Disk is read at most once per repository key per session, on first demand.
 * The first successful build is published immediately (awaited and timed);
 * later builds only update memory and are published by `flush()` at close.
 * Disk failures never escape: they only cost reuse.
 */
export class SessionRepositoryIntelligenceStore implements RepositoryIntelligenceStore {
  readonly #memory = new Map<string, RepositoryIntelligenceSnapshot>()
  readonly #diskTried = new Set<string>()
  readonly #published = new Map<string, string>()
  readonly #pending = new Map<string, RepositoryIntelligenceSnapshot>()
  readonly #built = new Set<string>()
  readonly #disk: IntelligenceDiskCache
  readonly #checkoutKey: string
  readonly stats: IntelligenceCacheStats = {
    disk_loads: 0, disk_hits: 0, disk_misses: {}, disk_load_ms: 0, publishes: 0, publish_skips: {}, publish_ms: 0,
  }

  constructor(options: { disk: IntelligenceDiskCache; checkout_key: string }) {
    this.#disk = options.disk
    this.#checkoutKey = options.checkout_key
  }

  async loadLatest(repositoryKey: string): Promise<RepositoryIntelligenceSnapshot | undefined> {
    const inMemory = this.#memory.get(repositoryKey)
    if (inMemory) return structuredClone(inMemory)
    if (this.#diskTried.has(repositoryKey)) return undefined
    this.#diskTried.add(repositoryKey)
    const started = performance.now()
    this.stats.disk_loads += 1
    try {
      const result = await this.#disk.load(this.#checkoutKey, repositoryKey)
      if ('snapshot' in result) {
        this.stats.disk_hits += 1
        this.#published.set(repositoryKey, result.snapshot.snapshot_digest)
        this.#memory.set(repositoryKey, result.snapshot)
        return structuredClone(result.snapshot)
      }
      this.stats.disk_misses[result.miss] = (this.stats.disk_misses[result.miss] ?? 0) + 1
      return undefined
    } catch {
      this.stats.disk_misses.unreadable = (this.stats.disk_misses.unreadable ?? 0) + 1
      return undefined
    } finally {
      this.stats.disk_load_ms += performance.now() - started
    }
  }

  async save(input: RepositoryIntelligenceSnapshot): Promise<void> {
    const snapshot = structuredClone(input)
    const key = snapshot.repository_key
    this.#memory.set(key, snapshot)
    // A later build in this session reads memory; never re-read disk for it.
    this.#diskTried.add(key)
    const firstBuild = !this.#built.has(key)
    this.#built.add(key)
    if (this.#published.get(key) === snapshot.snapshot_digest) {
      this.#pending.delete(key)
      this.#skip('unchanged')
      return
    }
    if (firstBuild) {
      await this.#publish(snapshot)
      return
    }
    this.#pending.set(key, snapshot)
  }

  /** Publishes the latest unpublished snapshot per key. Call at orderly close. */
  async flush(): Promise<void> {
    const pending = [...this.#pending.values()]
    this.#pending.clear()
    for (const snapshot of pending) await this.#publish(snapshot)
    await this.#disk.maintain({ keep: this.#checkoutKey }).catch(() => {})
  }

  async #publish(snapshot: RepositoryIntelligenceSnapshot): Promise<void> {
    if (this.#published.get(snapshot.repository_key) === snapshot.snapshot_digest) {
      this.#skip('unchanged')
      return
    }
    const started = performance.now()
    try {
      const outcome = await this.#disk.publish(this.#checkoutKey, snapshot)
      if (outcome === 'published') {
        this.stats.publishes += 1
        this.#published.set(snapshot.repository_key, snapshot.snapshot_digest)
      } else {
        this.#skip(outcome)
      }
    } catch {
      this.#skip('failed')
    } finally {
      this.stats.publish_ms += performance.now() - started
    }
  }

  #skip(reason: keyof IntelligenceCacheStats['publish_skips']): void {
    this.stats.publish_skips[reason] = (this.stats.publish_skips[reason] ?? 0) + 1
  }
}

/**
 * Builds the persistent session store for one local author session, or
 * returns undefined when the index cache is off, the platform cannot enforce
 * owner-only storage, or the checkout identity is ambiguous.
 */
export async function openAuthorIntelligenceStore(input: {
  repository_root: string
  env?: NodeJS.ProcessEnv
}): Promise<SessionRepositoryIntelligenceStore | undefined> {
  const env = input.env ?? process.env
  const { localCacheSwitches, localCacheNamespaceRoot, ownerOnlyChecksSupported, checkoutIdentity } = await import('./critique-code-local-cache.ts')
  const { critiqueCodeHome } = await import('./critique-code-runtime-config.ts')
  if (!localCacheSwitches(env).index || !ownerOnlyChecksSupported()) return undefined
  try {
    const identity = await checkoutIdentity(input.repository_root)
    if (!identity) return undefined
    const disk = new IntelligenceDiskCache({
      root: localCacheNamespaceRoot('author', env),
      base: critiqueCodeHome(env),
      forbid_within: [identity.root],
    })
    return new SessionRepositoryIntelligenceStore({ disk, checkout_key: identity.key })
  } catch {
    return undefined
  }
}
