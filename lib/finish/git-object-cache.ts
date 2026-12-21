// Persistent, read-only Git object store shared by review and repair pools.
//
// A generation starts as a local copy of the source's object store (refs and
// remote stripped) and is then extended with small fetches of new commits.
// The cache sits upstream of the worktree pool. Each pool still creates its
// own temporary bare repository and borrows cached objects through Git
// alternates, so refs, hooks, config, excludes, candidate commits and
// environment files never reach persistent storage. The cache only ever
// receives committed history fetched from the local source checkout.
//
// Lifetimes: a generation (one bare object repository) is pinned by every
// pool borrowing from it. Pins are cross-process lock directories released
// when the owning process exits or dies. Maintenance reclaims a generation
// only after taking its metadata lock and confirming no live pin remains.

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import {
  acquireLock,
  checkoutIdentity,
  directoryBytes,
  ensurePrivateDirectory,
  lockHeldByLiveProcess,
  LocalCacheUnavailable,
  removeStaleLockStaging,
  tryAcquireLock,
  type HeldLock,
} from './critique-code-local-cache.ts'

const execFileAsync = promisify(execFile)
const GiB = 1024 * 1024 * 1024
const DAY_MS = 24 * 60 * 60_000
const GIT_TIMEOUT_MS = 10 * 60_000

export type GitRunner = (args: string[], options?: { cwd?: string }) => Promise<string>

// Local-only Git: no prompts, no lazy fetch from promisor remotes, no
// automatic maintenance, and nothing from a global helper that could reach the
// network.
const LOCAL_GIT_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: '',
  SSH_ASKPASS: '',
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
}
const LOCAL_GIT_CONFIG = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'fetch.writeCommitGraph=false', '-c', 'core.hooksPath=/dev/null']

export const defaultGitRunner: GitRunner = async (args, options) => {
  const { stdout } = await execFileAsync('git', [...LOCAL_GIT_CONFIG, ...args], {
    ...(options?.cwd ? { cwd: options.cwd } : {}),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS,
    env: { ...process.env, ...LOCAL_GIT_ENV },
  })
  return stdout
}

export type GitObjectBorrow = {
  /** Absolute path of the pinned generation's objects directory. */
  objects_dir: string
  object_format: string
  /** Full commit ID resolved from the source checkout. */
  commit: string
  /** How the borrow was satisfied, for local diagnostics only. */
  outcome: 'hit' | 'extended' | 'filled'
  release(): Promise<void>
}

/** Port the worktree pool uses; implemented by the persistent cache and by test doubles. */
export interface GitObjectBorrower {
  borrow(input: { source: string; commit: string }): Promise<GitObjectBorrow>
  /** Bounded reclamation; must be cheap to call often and must never throw. */
  maintain?(): Promise<unknown>
}

export type GitObjectCacheStats = {
  borrows: number
  hits: number
  extended: number
  filled: number
  bypasses: Partial<Record<string, number>>
  lock_wait_ms: number
  acquire_ms: number
}

type CurrentPointer = { generation: string; object_format: string; created_at: number }

export type PersistentGitObjectCacheOptions = {
  /** Namespace root, e.g. ~/.critique/code/cache/v1/git-v1. */
  root: string
  /** Directory the root must live under; components below it are made owner-only. */
  base: string
  max_total_bytes?: number
  idle_expiry_ms?: number
  /** A generation older than this is not extended; the next miss starts a new one. */
  rotate_after_ms?: number
  lock_timeout_ms?: number
  /** Minimum interval between maintenance passes. */
  maintain_interval_ms?: number
  now?: () => number
  git?: GitRunner
}

export class PersistentGitObjectCache implements GitObjectBorrower {
  readonly root: string
  readonly #base: string
  readonly #maxTotalBytes: number
  readonly #idleExpiryMs: number
  readonly #rotateAfterMs: number
  readonly #lockTimeoutMs: number
  readonly #maintainIntervalMs: number
  readonly #now: () => number
  readonly #git: GitRunner
  readonly stats: GitObjectCacheStats = { borrows: 0, hits: 0, extended: 0, filled: 0, bypasses: {}, lock_wait_ms: 0, acquire_ms: 0 }

  constructor(options: PersistentGitObjectCacheOptions) {
    this.root = resolve(options.root)
    this.#base = resolve(options.base)
    this.#maxTotalBytes = options.max_total_bytes ?? 2 * GiB
    this.#idleExpiryMs = options.idle_expiry_ms ?? 14 * DAY_MS
    this.#rotateAfterMs = options.rotate_after_ms ?? 7 * DAY_MS
    this.#lockTimeoutMs = options.lock_timeout_ms ?? 120_000
    this.#maintainIntervalMs = options.maintain_interval_ms ?? 60 * 60_000
    this.#now = options.now ?? Date.now
    this.#git = options.git ?? defaultGitRunner
  }

  #bypass(reason: string, message?: string): never {
    this.stats.bypasses[reason] = (this.stats.bypasses[reason] ?? 0) + 1
    throw new LocalCacheUnavailable(reason, message)
  }

  /** Validates the source and resolves `commit` to a full ID there. */
  async #inspectSource(source: string, commit: string): Promise<{ key: string; source: string; commit: string; object_format: string; estimate_bytes: number }> {
    const identity = await checkoutIdentity(source)
    if (!identity) this.#bypass('ambiguous_source')
    const run = (args: string[]) => this.#git(args, { cwd: identity.root }).then((value) => value.trim())
    if (!/^[0-9a-f]{7,64}$/i.test(commit)) this.#bypass('inexact_base')
    let full: string
    try {
      full = await run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${commit}^{commit}`])
    } catch {
      this.#bypass('base_unavailable')
    }
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(full)) this.#bypass('base_unavailable')
    if (await run(['rev-parse', '--is-shallow-repository']) !== 'false') this.#bypass('shallow_source')
    const partial = await run(['config', '--get', 'extensions.partialclone']).catch(() => '')
    if (partial) this.#bypass('partial_source')
    const alternates = await stat(join(identity.common_dir, 'objects', 'info', 'alternates')).then(() => true, () => false)
    if (alternates) this.#bypass('alternate_source')
    const objectFormat = await run(['rev-parse', '--show-object-format']).catch(() => 'sha1')
    const counts = await run(['count-objects', '-v']).catch(() => '')
    const kib = (name: string) => Number(counts.match(new RegExp(`^${name}: (\\d+)$`, 'm'))?.[1] ?? 0)
    // Keyed by the common Git directory (not the worktree), so linked
    // worktrees of one repository share committed history, which is identical
    // for all of them. A re-created repository has a new inode and a new key.
    const commonMeta = await stat(identity.common_dir)
    const key = `src_${createHash('sha256').update([identity.common_dir, commonMeta.dev, commonMeta.ino].join('\0')).digest('hex').slice(0, 32)}`
    return { key, source: identity.root, commit: full, object_format: objectFormat, estimate_bytes: (kib('size') + kib('size-pack')) * 1024 }
  }

  async borrow(input: { source: string; commit: string }): Promise<GitObjectBorrow> {
    const started = performance.now()
    this.stats.borrows += 1
    const inspected = await this.#inspectSource(input.source, input.commit)
    let sourceRoot: string
    try {
      sourceRoot = await ensurePrivateDirectory(this.#base, join(this.root, inspected.key), { forbidWithin: [inspected.source] })
      await ensurePrivateDirectory(this.#base, join(sourceRoot, 'generations'))
      await ensurePrivateDirectory(this.#base, join(sourceRoot, 'pins'))
      await ensurePrivateDirectory(this.#base, join(sourceRoot, 'staging'))
    } catch (error) {
      this.#bypass(error instanceof LocalCacheUnavailable ? error.reason : 'unsafe_storage')
    }
    const waitStarted = performance.now()
    const meta = await acquireLock(join(sourceRoot, 'meta.lock'), { timeout_ms: this.#lockTimeoutMs }).catch(() => this.#bypass('lock_timeout'))
    this.stats.lock_wait_ms += performance.now() - waitStarted
    let pin: HeldLock | undefined
    try {
      const { generation, outcome } = await this.#ensureGeneration(sourceRoot, inspected)
      // Pin before the metadata lock is released so maintenance can never
      // reclaim the generation between acquisition and first use.
      await mkdir(join(sourceRoot, 'pins', generation), { recursive: true, mode: 0o700 })
      pin = await tryAcquireLock(join(sourceRoot, 'pins', generation, `pin-${randomUUID()}`))
      if (!pin) this.#bypass('pin_failed')
      const touched = new Date(this.#now())
      await utimes(join(sourceRoot, 'current.json'), touched, touched).catch(() => {})
      this.stats[outcome] += 1
      const held = pin
      return {
        objects_dir: join(sourceRoot, 'generations', generation, 'objects'),
        object_format: inspected.object_format,
        commit: inspected.commit,
        outcome: outcome === 'hits' ? 'hit' : outcome,
        release: () => held.release(),
      }
    } catch (error) {
      await pin?.release().catch(() => {})
      if (error instanceof LocalCacheUnavailable) throw error
      this.#bypass('acquire_failed', error instanceof Error ? error.message : String(error))
    } finally {
      await meta.release().catch(() => {})
      this.stats.acquire_ms += performance.now() - started
    }
  }

  async #readCurrent(sourceRoot: string): Promise<CurrentPointer | undefined> {
    try {
      const parsed = JSON.parse(await readFile(join(sourceRoot, 'current.json'), 'utf8')) as Partial<CurrentPointer>
      if (typeof parsed.generation !== 'string' || !/^gen_[a-f0-9]{32}$/.test(parsed.generation)) return undefined
      if (typeof parsed.object_format !== 'string' || typeof parsed.created_at !== 'number') return undefined
      const exists = await stat(join(sourceRoot, 'generations', parsed.generation, 'objects')).then((value) => value.isDirectory(), () => false)
      return exists ? parsed as CurrentPointer : undefined
    } catch {
      return undefined
    }
  }

  async #holds(gitDir: string, commit: string): Promise<boolean> {
    try {
      await this.#git(['--git-dir', gitDir, 'cat-file', '-e', `${commit}^{commit}`])
      await this.#git(['--git-dir', gitDir, 'cat-file', '-e', `${commit}^{tree}`])
      return true
    } catch {
      return false
    }
  }

  async #fetchInto(gitDir: string, source: string, commit: string): Promise<void> {
    // Only the requested commit and its history, into a private ref. No tags,
    // no branch mirroring, no FETCH_HEAD, nothing remembered about the source.
    await this.#git(['--git-dir', gitDir, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', source, `+${commit}:refs/critique/tips/${commit}`])
  }

  async #ensureGeneration(
    sourceRoot: string,
    inspected: { source: string; commit: string; object_format: string; estimate_bytes: number },
  ): Promise<{ generation: string; outcome: 'hits' | 'extended' | 'filled' }> {
    const current = await this.#readCurrent(sourceRoot)
    if (current && current.object_format === inspected.object_format) {
      const gitDir = join(sourceRoot, 'generations', current.generation)
      if (await this.#holds(gitDir, inspected.commit)) return { generation: current.generation, outcome: 'hits' }
      if (this.#now() - current.created_at < this.#rotateAfterMs) {
        try {
          await this.#fetchInto(gitDir, inspected.source, inspected.commit)
        } catch {
          // A failed additive fetch says nothing certain about the generation;
          // stop handing it to new borrowers and let maintenance reclaim it.
          await rm(join(sourceRoot, 'current.json'), { force: true })
          this.#bypass('fetch_failed')
        }
        if (await this.#holds(gitDir, inspected.commit)) return { generation: current.generation, outcome: 'extended' }
        await rm(join(sourceRoot, 'current.json'), { force: true })
        this.#bypass('corrupt_generation')
      }
    }
    // New generation. Reserve capacity first: reclaim idle data, then refuse
    // the fill if pinned data still leaves no room.
    const usage = await this.#reclaim({ need_bytes: inspected.estimate_bytes, holding: sourceRoot })
    if (usage + inspected.estimate_bytes > this.#maxTotalBytes) this.#bypass('budget')
    const generation = `gen_${randomUUID().replaceAll('-', '')}`
    const staging = join(sourceRoot, 'staging', generation)
    try {
      // A local object copy: Git copies the source's pack files instead of
      // re-packing and re-indexing them through the fetch protocol, which is
      // several times slower on large histories. Refs and the remote are
      // then stripped so only the private tip ref remains.
      await this.#git(['clone', '--quiet', '--bare', '--local', '--no-hardlinks', '--no-tags', inspected.source, staging])
      await this.#git(['--git-dir', staging, 'config', '--remove-section', 'remote.origin']).catch(() => '')
      await rm(join(staging, 'packed-refs'), { force: true })
      await rm(join(staging, 'refs'), { recursive: true, force: true })
      for (const directory of ['heads', 'tags']) await mkdir(join(staging, 'refs', directory), { recursive: true, mode: 0o700 })
      for (const [name, value] of [['gc.auto', '0'], ['maintenance.auto', 'false'], ['core.logAllRefUpdates', 'false'], ['receive.denyAll', 'true']] as const) {
        await this.#git(['--git-dir', staging, 'config', name, value])
      }
      const format = (await this.#git(['--git-dir', staging, 'rev-parse', '--show-object-format']).catch(() => '')).trim()
      if (format !== inspected.object_format) this.#bypass('object_format_mismatch')
      if (!await this.#holds(staging, inspected.commit)) this.#bypass('corrupt_generation')
      await this.#git(['--git-dir', staging, 'update-ref', `refs/critique/tips/${inspected.commit}`, inspected.commit])
      await rename(staging, join(sourceRoot, 'generations', generation))
      const pointer: CurrentPointer = { generation, object_format: inspected.object_format, created_at: this.#now() }
      const temporary = join(sourceRoot, `.current.${randomUUID()}.tmp`)
      await writeFile(temporary, JSON.stringify(pointer), { mode: 0o600, flag: 'wx' })
      await rename(temporary, join(sourceRoot, 'current.json'))
    } catch (error) {
      await rm(staging, { recursive: true, force: true })
      throw error
    }
    const actual = await directoryBytes(join(sourceRoot, 'generations', generation))
    if (usage + actual > this.#maxTotalBytes) {
      // The estimate was low. Keep this generation for the pool that needed
      // it (the budget is soft during an in-flight fill) but do not advertise
      // it to new borrowers; maintenance reclaims it once it is unpinned.
      await rm(join(sourceRoot, 'current.json'), { force: true })
    }
    return { generation, outcome: 'filled' }
  }

  /**
   * Reclaims unpinned generations: superseded ones always, current ones when
   * idle past the expiry or when over budget (least recently used first).
   * Returns the bytes still in use afterwards.
   */
  async #reclaim(options: { need_bytes?: number; holding?: string; expire_all?: boolean } = {}): Promise<number> {
    const sources = (await readdir(this.root).catch(() => [] as string[])).filter((name) => /^src_[a-f0-9]{32}$/.test(name))
    type Entry = { sourceRoot: string; generation: string; bytes: number; last_used: number; current: boolean; pinned: boolean }
    const entries: Entry[] = []
    const locks: HeldLock[] = []
    try {
      for (const name of sources) {
        const sourceRoot = join(this.root, name)
        if (sourceRoot !== options.holding) {
          const lock = await tryAcquireLock(join(sourceRoot, 'meta.lock')).catch(() => undefined)
          if (!lock) {
            // Busy elsewhere: count its bytes, touch nothing.
            entries.push({ sourceRoot, generation: '', bytes: await directoryBytes(join(sourceRoot, 'generations')), last_used: Infinity, current: true, pinned: true })
            continue
          }
          locks.push(lock)
          // No fill can be running here while we hold its metadata lock.
          await rm(join(sourceRoot, 'staging'), { recursive: true, force: true })
          await mkdir(join(sourceRoot, 'staging'), { mode: 0o700 }).catch(() => {})
        }
        const current = await this.#readCurrent(sourceRoot)
        const pointerMeta = await stat(join(sourceRoot, 'current.json')).catch(() => undefined)
        for (const generation of (await readdir(join(sourceRoot, 'generations')).catch(() => [] as string[])).filter((value) => /^gen_[a-f0-9]{32}$/.test(value))) {
          const pinned = await this.#livePins(join(sourceRoot, 'pins', generation))
          entries.push({
            sourceRoot,
            generation,
            bytes: await directoryBytes(join(sourceRoot, 'generations', generation)),
            last_used: current?.generation === generation ? (pointerMeta?.mtimeMs ?? 0) : 0,
            current: current?.generation === generation,
            pinned,
          })
        }
        await removeStaleLockStaging(sourceRoot)
      }
      let total = entries.reduce((sum, entry) => sum + entry.bytes, 0)
      const now = this.#now()
      const need = options.need_bytes ?? 0
      for (const entry of entries.filter((value) => value.generation && !value.pinned).sort((left, right) => left.last_used - right.last_used)) {
        const reclaim = options.expire_all || !entry.current || now - entry.last_used > this.#idleExpiryMs || total + need > this.#maxTotalBytes
        if (!reclaim) continue
        if (entry.current) await rm(join(entry.sourceRoot, 'current.json'), { force: true })
        const aside = join(entry.sourceRoot, 'staging', `reclaim-${entry.generation}`)
        await rename(join(entry.sourceRoot, 'generations', entry.generation), aside).catch(() => {})
        await rm(aside, { recursive: true, force: true })
        await rm(join(entry.sourceRoot, 'pins', entry.generation), { recursive: true, force: true })
        total -= entry.bytes
      }
      return total
    } finally {
      await Promise.all(locks.map((lock) => lock.release().catch(() => {})))
    }
  }

  /** True when any pin under `directory` is held by a live process. Dead pins are broken. */
  async #livePins(directory: string): Promise<boolean> {
    const pins = (await readdir(directory).catch(() => [] as string[])).filter((name) => name.startsWith('pin-') && !name.includes('.'))
    let live = false
    for (const pin of pins) {
      if (await lockHeldByLiveProcess(join(directory, pin))) {
        live = true
        continue
      }
      // Its owner died: take the pin's own lock path out of service.
      const aside = join(directory, `${pin}.${randomUUID()}.stale`)
      await rename(join(directory, pin), aside).catch(() => {})
      await rm(aside, { recursive: true, force: true })
    }
    await removeStaleLockStaging(directory)
    return live
  }

  /** Bounded, rate-limited reclamation. Never throws. */
  async maintain(): Promise<{ ran: boolean; total_bytes?: number }> {
    try {
      const exists = await stat(this.root).then(() => true, () => false)
      if (!exists) return { ran: false }
      const stamp = join(this.root, '.maintained')
      const last = await stat(stamp).then((value) => value.mtimeMs, () => 0)
      if (this.#now() - last < this.#maintainIntervalMs) return { ran: false }
      const lock = await tryAcquireLock(join(this.root, '.maintain.lock'))
      if (!lock) return { ran: false }
      try {
        const total = await this.#reclaim()
        await writeFile(stamp, '', { mode: 0o600 })
        const touched = new Date(this.#now())
        await utimes(stamp, touched, touched).catch(() => {})
        return { ran: true, total_bytes: total }
      } finally {
        await lock.release()
      }
    } catch {
      return { ran: false }
    }
  }

  async status(): Promise<{ sources: number; generations: number; pinned_generations: number; total_bytes: number }> {
    const sources = (await readdir(this.root).catch(() => [] as string[])).filter((name) => /^src_[a-f0-9]{32}$/.test(name))
    let generations = 0
    let pinned = 0
    let total = 0
    for (const name of sources) {
      for (const generation of (await readdir(join(this.root, name, 'generations')).catch(() => [] as string[])).filter((value) => value.startsWith('gen_'))) {
        generations += 1
        total += await directoryBytes(join(this.root, name, 'generations', generation))
        const pins = await readdir(join(this.root, name, 'pins', generation)).catch(() => [] as string[])
        for (const pin of pins.filter((value) => value.startsWith('pin-') && !value.includes('.'))) {
          if (await lockHeldByLiveProcess(join(this.root, name, 'pins', generation, pin))) {
            pinned += 1
            break
          }
        }
      }
    }
    return { sources: sources.length, generations, pinned_generations: pinned, total_bytes: total }
  }

  /** Removes every unpinned generation. Pinned ones are reported and kept. */
  async clear(): Promise<{ removed: number; skipped_active: number }> {
    const exists = await stat(this.root).then(() => true, () => false)
    if (!exists) return { removed: 0, skipped_active: 0 }
    const before = await this.status()
    await this.#reclaim({ expire_all: true })
    const after = await this.status()
    return { removed: before.generations - after.generations, skipped_active: after.generations }
  }
}
