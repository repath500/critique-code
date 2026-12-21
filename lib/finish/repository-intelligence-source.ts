import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import { mapBounded } from './check-dag-runner.ts'
import { GitRepositoryFileInventory, type RepositoryFileInventory } from './repository-capability-scanner.ts'

export type RepositorySourceDescriptor = {
  path: string
  content_digest: `sha256:${string}`
  bytes: number
}

export interface RepositorySourceAdapter {
  list(repositoryRoot: string, options?: { intent?: string }): Promise<RepositorySourceDescriptor[]>
  /** Optional targeted stat+digest for explicit candidate paths so Context Pack compilation never hashes the whole repo. */
  describe?(repositoryRoot: string, paths: readonly string[]): Promise<RepositorySourceDescriptor[]>
  read(repositoryRoot: string, descriptor: RepositorySourceDescriptor): Promise<string>
}

export type LocalRepositorySourceOptions = {
  inventory?: RepositoryFileInventory
  max_files?: number
  max_file_bytes?: number
  max_total_bytes?: number
  /** Bounded parallelism for stat/read/hash during `list()`. Default 16. */
  io_concurrency?: number
  /** Stat-signature digest cache shared across adapters. Defaults to a process-wide cache. */
  digest_cache?: RepositoryFileDigestCache
  /** Byte budget for retaining listed content so `read()` can skip a second disk read. Default 64 MiB; 0 disables. */
  content_cache_bytes?: number
}

export type RepositorySourceStats = {
  /** Full-content disk reads performed by this adapter. */
  file_reads: number
  /** Files whose digest came from the stat-signature cache without a read. */
  digest_cache_hits: number
  /** `read()` calls answered from content retained by `list()`. */
  content_cache_hits: number
}

type StatSignature = { size: number; mtimeMs: number; ctimeMs: number; ino: number; dev: number }
type DigestCacheEntry = StatSignature & { content_digest: `sha256:${string}`; observed_at: number }

/**
 * Stat-signature digest cache: `(realpath, size, mtime, ctime, inode)` →
 * sha256. Mirrors git's racy-index rule: an entry is only trusted when the
 * file's mtime is safely older than the moment its content was hashed, so a
 * same-size rewrite within one timestamp tick is never served stale.
 */
export class RepositoryFileDigestCache {
  readonly #entries = new Map<string, DigestCacheEntry>()
  readonly #maxEntries: number
  readonly #racyWindowMs: number

  constructor(options: { max_entries?: number; racy_window_ms?: number } = {}) {
    this.#maxEntries = Math.max(1, options.max_entries ?? 250_000)
    // A negative window disables the racy guard (deterministic tests only).
    this.#racyWindowMs = options.racy_window_ms ?? 2_000
  }

  lookup(path: string, signature: StatSignature): `sha256:${string}` | undefined {
    const entry = this.#entries.get(path)
    if (!entry) return undefined
    if (entry.size !== signature.size || entry.mtimeMs !== signature.mtimeMs || entry.ctimeMs !== signature.ctimeMs
      || entry.ino !== signature.ino || entry.dev !== signature.dev) return undefined
    if (this.#racyWindowMs >= 0 && entry.observed_at - Math.max(entry.mtimeMs, entry.ctimeMs) <= this.#racyWindowMs) return undefined
    return entry.content_digest
  }

  remember(path: string, signature: StatSignature, contentDigest: `sha256:${string}`, observedAt: number): void {
    this.#entries.delete(path)
    this.#entries.set(path, { ...signature, content_digest: contentDigest, observed_at: observedAt })
    while (this.#entries.size > this.#maxEntries) this.#entries.delete(this.#entries.keys().next().value!)
  }

  clear(): void { this.#entries.clear() }

  get size(): number { return this.#entries.size }
}

const sharedDigestCache = new RepositoryFileDigestCache()

function signatureOf(metadata: { size: number; mtimeMs: number; ctimeMs: number; ino: number; dev: number }): StatSignature {
  return { size: metadata.size, mtimeMs: metadata.mtimeMs, ctimeMs: metadata.ctimeMs, ino: metadata.ino, dev: metadata.dev }
}

function safePath(path: string): string {
  const normalized = path.replaceAll('\\', '/').replace(/^\.\//, '')
  if (!normalized || normalized.includes('\0') || normalized.includes('\r') || normalized.includes('\n')
    || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized) || normalized.split('/').includes('..')) {
    throw new Error(`Repository source inventory returned an unsafe path: ${path}`)
  }
  return normalized
}

function within(root: string, candidate: string): boolean {
  const nested = relative(root, candidate)
  return nested === '' || (nested !== '..' && !nested.startsWith(`..${sep}`) && !isAbsolute(nested))
}

function digest(content: Buffer): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`
}

/** Local-workspace Adapter with containment, cardinality, and byte limits. */
export class LocalRepositorySourceAdapter implements RepositorySourceAdapter {
  readonly #inventory: RepositoryFileInventory
  readonly #maxFiles: number
  readonly #maxFileBytes: number
  readonly #maxTotalBytes: number
  readonly #ioConcurrency: number
  readonly #digests: RepositoryFileDigestCache
  readonly #contentBudget: number
  readonly #contents = new Map<string, { digest: `sha256:${string}`; signature: StatSignature; content: Buffer }>()
  #contentBytes = 0
  readonly #stats: RepositorySourceStats = { file_reads: 0, digest_cache_hits: 0, content_cache_hits: 0 }

  constructor(options: LocalRepositorySourceOptions = {}) {
    this.#ioConcurrency = Math.max(1, Math.min(options.io_concurrency ?? 16, 256))
    this.#digests = options.digest_cache ?? sharedDigestCache
    this.#contentBudget = Math.max(0, options.content_cache_bytes ?? 64 * 1_024 * 1_024)
    this.#inventory = options.inventory ?? new GitRepositoryFileInventory()
    this.#maxFiles = Math.max(1, Math.min(options.max_files ?? 100_000, 500_000))
    this.#maxFileBytes = Math.max(1_024, Math.min(options.max_file_bytes ?? 2_000_000, 20_000_000))
    this.#maxTotalBytes = Math.max(this.#maxFileBytes, Math.min(options.max_total_bytes ?? 500_000_000, 5_000_000_000))
  }

  get stats(): RepositorySourceStats { return { ...this.#stats } }

  async list(repositoryRoot: string, options?: { intent?: string }): Promise<RepositorySourceDescriptor[]> {
    const root = await realpath(repositoryRoot)
    const paths = [...new Set((await this.#inventory.list(root, options)).map(safePath))].sort()
    return await this.#describeResolved(root, paths)
  }

  /** Targeted descriptor resolution for explicit candidate paths with identical containment, limits, and digest caching. */
  async describe(repositoryRoot: string, rawPaths: readonly string[]): Promise<RepositorySourceDescriptor[]> {
    const root = await realpath(repositoryRoot)
    const paths = [...new Set(rawPaths.map(safePath))].sort()
    return await this.#describeResolved(root, paths)
  }

  async #describeResolved(root: string, paths: readonly string[]): Promise<RepositorySourceDescriptor[]> {
    if (paths.length > this.#maxFiles) throw new Error(`Repository source inventory exceeds ${this.#maxFiles} files.`)
    // Pass 1 (bounded parallel): resolve + contain + stat. Byte limits are
    // then applied in deterministic path order, exactly as before.
    const resolved = await mapBounded(paths, this.#ioConcurrency, async (path) => {
      let target: string
      try {
        target = await realpath(resolve(root, path))
      } catch (error) {
        // Tracked but deleted in the working tree: not part of the current
        // state, so it is simply absent from the graph.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
      if (!within(root, target)) throw new Error(`Repository source path ${path} escapes through a symlink.`)
      return { path, target, metadata: await stat(target) }
    })
    const stats = resolved.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
    const selected: typeof stats = []
    let totalBytes = 0
    for (const entry of stats) {
      if (!entry.metadata.isFile()) continue
      if (entry.metadata.size > this.#maxFileBytes) continue
      totalBytes += entry.metadata.size
      if (totalBytes > this.#maxTotalBytes) throw new Error(`Repository source inventory exceeds ${this.#maxTotalBytes} bytes.`)
      selected.push(entry)
    }
    // Pass 2 (bounded parallel): digest only files whose stat signature is
    // not already proven by the digest cache.
    return await mapBounded(selected, this.#ioConcurrency, async ({ path, target, metadata }) => {
      const signature = signatureOf(metadata)
      const cached = this.#digests.lookup(target, signature)
      if (cached) {
        this.#stats.digest_cache_hits += 1
        return { path, content_digest: cached, bytes: metadata.size }
      }
      const observedAt = Date.now()
      const content = await readFile(target)
      this.#stats.file_reads += 1
      const contentDigest = digest(content)
      if (content.byteLength === metadata.size) {
        this.#digests.remember(target, signature, contentDigest, observedAt)
        // Only retain content whose stat signature is trustworthy (outside the
        // racy window), so read() can never serve a same-tick rewrite.
        if (this.#digests.lookup(target, signature) === contentDigest) this.#retain(target, signature, contentDigest, content)
      }
      return { path, content_digest: contentDigest, bytes: content.byteLength }
    })
  }

  #retain(target: string, signature: StatSignature, contentDigest: `sha256:${string}`, content: Buffer): void {
    if (content.byteLength > this.#contentBudget) return
    const prior = this.#contents.get(target)
    if (prior) {
      this.#contentBytes -= prior.content.byteLength
      this.#contents.delete(target)
    }
    this.#contents.set(target, { digest: contentDigest, signature, content })
    this.#contentBytes += content.byteLength
    while (this.#contentBytes > this.#contentBudget) {
      const [oldest, entry] = this.#contents.entries().next().value!
      this.#contents.delete(oldest)
      this.#contentBytes -= entry.content.byteLength
    }
  }

  async read(repositoryRoot: string, descriptor: RepositorySourceDescriptor): Promise<string> {
    const root = await realpath(repositoryRoot)
    const target = await realpath(resolve(root, safePath(descriptor.path)))
    if (!within(root, target)) throw new Error(`Repository source path ${descriptor.path} escapes through a symlink.`)
    const retained = this.#contents.get(target)
    if (retained && retained.digest === descriptor.content_digest && retained.content.byteLength === descriptor.bytes) {
      // Content retained by list(); confirm the file has not been touched since.
      const current = signatureOf(await stat(target))
      const same = current.size === retained.signature.size && current.mtimeMs === retained.signature.mtimeMs
        && current.ctimeMs === retained.signature.ctimeMs && current.ino === retained.signature.ino && current.dev === retained.signature.dev
      if (same) {
        this.#stats.content_cache_hits += 1
        return retained.content.toString('utf8')
      }
    }
    const content = await readFile(target)
    this.#stats.file_reads += 1
    if (content.byteLength !== descriptor.bytes || digest(content) !== descriptor.content_digest) {
      throw new Error(`Repository source ${descriptor.path} changed during intelligence indexing.`)
    }
    return content.toString('utf8')
  }
}
