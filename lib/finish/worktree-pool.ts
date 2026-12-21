import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import { LocalCacheUnavailable } from './critique-code-local-cache.ts'
import type { GitObjectBorrow, GitObjectBorrower } from './git-object-cache.ts'
import type {
  WorkspaceAllocation,
  WorkspaceLease,
  WorkspaceProvider,
} from './runtime-providers.ts'

const execFileAsync = promisify(execFile)

// A wedged git (credential prompt, stuck filesystem) must not hang a review
// forever: never prompt, and kill anything that outlives a generous ceiling.
const GIT_TIMEOUT_MS = 10 * 60_000
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' }

async function git(cwd: string | undefined, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    ...(cwd ? { cwd } : {}), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS, env: gitEnv,
  })
  return stdout
}

function sourceKey(source: string): string {
  return createHash('sha256').update(resolve(source)).digest('hex').slice(0, 32)
}

async function applyPatch(root: string, patch: string, name: string): Promise<void> {
  if (!patch.trim()) return
  const patchPath = join(root, `.critique-${name}-${randomUUID()}.patch`)
  await writeFile(patchPath, patch, { mode: 0o600 })
  try {
    try {
      await git(root, ['-c', 'core.autocrlf=false', 'apply', '--binary', '--whitespace=nowarn', patchPath])
    } catch (strictError) {
      // Repositories with `.gitattributes` (`* text=auto` or `*.bat text eol=crlf`)
      // can check out renormalized line endings in fresh worktrees, causing strict
      // `git apply` on a commit-range diff to fail. Fall back to 3-way apply
      // (using blob OIDs) and then whitespace-tolerant text apply.
      try {
        await git(root, ['-c', 'core.autocrlf=false', 'apply', '--binary', '--whitespace=nowarn', '--3way', patchPath])
      } catch {
        try {
          await git(root, ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '--ignore-space-change', '--ignore-whitespace', patchPath])
        } catch {
          throw strictError
        }
      }
    }
  } finally {
    await rm(patchPath, { force: true })
  }
}

function safeWorkspacePath(root: string, relativePath: string): string {
  const absolute = resolve(root, relativePath)
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) throw new Error(`Workspace path escapes root: ${relativePath}`)
  return absolute
}

async function materialize(root: string, capsule: ChangeCapsule, additionalPatch?: string, commitCandidate = false): Promise<void> {
  await applyPatch(root, capsule.patch, 'candidate')
  for (const file of capsule.untracked_files) {
    const absolute = safeWorkspacePath(root, file.path)
    await mkdir(dirname(absolute), { recursive: true })
    await writeFile(absolute, file.content, { mode: 0o600, flag: 'wx' })
  }
  if (additionalPatch || commitCandidate) {
    await git(root, ['add', '--all'])
    await git(root, ['-c', 'user.name=Critique', '-c', 'user.email=agent@critique.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'Critique candidate snapshot'])
    if (additionalPatch) await applyPatch(root, additionalPatch, 'repair')
  }
}

async function hydrateEnvironment(root: string, input: WorkspaceAllocation): Promise<void> {
  const snapshot = input.local_environment
  if (!snapshot) return
  if (snapshot.files.length) {
    const excludePath = (await git(root, ['rev-parse', '--git-path', 'info/exclude'])).trim()
    await appendFile(resolve(root, excludePath), `\n# Critique ephemeral local environment\n${snapshot.files.map((file) => file.path).join('\n')}\n`, { mode: 0o600 })
  }
  for (const file of snapshot.files) {
    const absolute = safeWorkspacePath(root, file.path)
    await mkdir(dirname(absolute), { recursive: true })
    await writeFile(absolute, file.content, { mode: 0o600, flag: 'wx' })
  }
}

type PoolRecord = { id: string; root: string; mirror: string; released: boolean; allocated_at: number }
type PersistedLease = {
  schema_version: 'critique.workspace-lease.v1'
  id: string
  root: string
  mirror: string
  allocated_at: number
}

/**
 * Shares only a read-only Git object store. Every allocation gets a disposable
 * detached worktree and its own candidate materialization. This improves setup
 * cost without sharing reviewer scratch state or verifier mutations.
 *
 * This is filesystem isolation, not compute isolation. Callers must still use
 * a real sandbox before executing untrusted repository code.
 */
export class GitWorktreePoolProvider implements WorkspaceProvider {
  readonly kind = 'worktree_pool' as const
  private readonly poolRoot: string
  private readonly maxLeases: number
  private readonly leaseTtlMs: number
  private readonly leases = new Map<string, PoolRecord>()
  private readonly mirrorLocks = new Map<string, Promise<void>>()
  private readonly gcIntervalMs: number
  private readonly clock: () => number
  private readonly runGit: (cwd: string | undefined, args: string[]) => Promise<string>
  private lastGcAt = Number.NEGATIVE_INFINITY
  private gcInFlight?: Promise<{ released: number; retained: number }>
  private readonly objects?: GitObjectBorrower
  private readonly borrows: GitObjectBorrow[] = []
  private readonly pendingReaps = new Set<Promise<void>>()
  private objectsDisabled = false
  private disposed = false
  /** Local diagnostics: how each source's history reached this pool. */
  readonly objectStats = { borrowed: 0, ephemeral: 0, fallbacks: 0, fallback_reasons: {} as Record<string, number> }

  constructor(options: {
    poolRoot: string
    maxLeases?: number
    leaseTtlMs?: number
    /**
     * Minimum interval between the lease sweep + mirror prune that `allocate()`
     * runs. Default 60s. A sweep is still forced when the lease quota would
     * otherwise reject the allocation. 0 restores a sweep on every allocate.
     */
    gcIntervalMs?: number
    now?: () => number
    /** Git runner (injectable for tests). */
    git?: (cwd: string | undefined, args: string[]) => Promise<string>
    /**
     * Optional persistent object source. Each source then gets a private
     * temporary bare repository that borrows committed objects through Git
     * alternates instead of a full mirror clone. Any cache problem falls back
     * to the ephemeral mirror before a worker starts.
     */
    objects?: GitObjectBorrower
  }) {
    this.poolRoot = resolve(options.poolRoot)
    this.maxLeases = options.maxLeases ?? 16
    this.leaseTtlMs = options.leaseTtlMs ?? 30 * 60_000
    this.gcIntervalMs = Math.max(0, options.gcIntervalMs ?? 60_000)
    this.clock = options.now ?? Date.now
    this.runGit = options.git ?? git
    if (options.objects) this.objects = options.objects
  }

  /**
   * Makes `commit` available in the pool's private repository for `source`
   * by borrowing cached objects. Throws LocalCacheUnavailable for anything
   * the ephemeral path should handle instead.
   */
  private async borrowInto(source: string, mirror: string, commit: string): Promise<void> {
    const existed = await stat(mirror).then(() => true, () => false)
    const borrow = await this.objects!.borrow({ source, commit })
    try {
      if (!existed) {
        const staging = `${mirror}.${randomUUID()}.init`
        await this.runGit(undefined, ['init', '--quiet', '--bare', `--object-format=${borrow.object_format}`, staging])
        for (const [name, value] of [['gc.auto', '0'], ['maintenance.auto', 'false'], ['core.logAllRefUpdates', 'false']] as const) {
          await this.runGit(undefined, ['--git-dir', staging, 'config', name, value])
        }
        await rename(staging, mirror)
      } else {
        const format = (await this.runGit(undefined, ['--git-dir', mirror, 'rev-parse', '--show-object-format']).catch(() => 'sha1')).trim()
        if (format !== borrow.object_format) throw new LocalCacheUnavailable('object_format_mismatch')
      }
      const alternatesPath = join(mirror, 'objects', 'info', 'alternates')
      const alternates = (await readFile(alternatesPath, 'utf8').catch(() => '')).split('\n').filter(Boolean)
      if (!alternates.includes(borrow.objects_dir)) {
        await mkdir(dirname(alternatesPath), { recursive: true })
        await writeFile(alternatesPath, `${[...alternates, borrow.objects_dir].join('\n')}\n`, { mode: 0o600 })
      }
      // A private ref keeps the base reachable inside this pool only.
      await this.runGit(undefined, ['--git-dir', mirror, 'update-ref', `refs/critique/base/${borrow.commit}`, borrow.commit])
      await this.runGit(undefined, ['--git-dir', mirror, 'cat-file', '-e', `${borrow.commit}^{commit}`])
      this.borrows.push(borrow)
      this.objectStats.borrowed += 1
    } catch (error) {
      await borrow.release().catch(() => {})
      if (!existed) await rm(mirror, { recursive: true, force: true })
      if (error instanceof LocalCacheUnavailable) throw error
      throw new LocalCacheUnavailable('pool_setup_failed', error instanceof Error ? error.message : String(error))
    }
  }

  private async lazyCollectGarbage(force = false): Promise<void> {
    if (this.gcInFlight) {
      await this.gcInFlight
      return
    }
    if (!force && this.clock() - this.lastGcAt < this.gcIntervalMs) return
    await this.collectGarbage()
  }

  private async withMirrorLock<T>(key: string, action: () => Promise<T>): Promise<T> {
    const prior = this.mirrorLocks.get(key) ?? Promise.resolve()
    let unlock!: () => void
    const current = new Promise<void>((resolveLock) => { unlock = resolveLock })
    const queued = prior.then(() => current)
    this.mirrorLocks.set(key, queued)
    await prior
    try {
      return await action()
    } finally {
      unlock()
      if (this.mirrorLocks.get(key) === queued) this.mirrorLocks.delete(key)
    }
  }

  private async ensureMirror(source: string, requiredCommit?: string): Promise<string> {
    const key = sourceKey(source)
    const mirror = join(this.poolRoot, 'mirrors', `${key}.git`)
    return this.withMirrorLock(key, async () => {
      await mkdir(dirname(mirror), { recursive: true })
      const exactCommit = requiredCommit && /^[0-9a-f]{7,64}$/i.test(requiredCommit) ? requiredCommit : undefined
      const holdsCommit = () => exactCommit
        ? this.runGit(undefined, ['--git-dir', mirror, 'cat-file', '-e', `${exactCommit}^{commit}`]).then(() => true, () => false)
        : Promise.resolve(true)
      if (this.objects && !this.objectsDisabled && exactCommit) {
        if (await stat(mirror).then(() => true, () => false) && await holdsCommit()) return mirror
        try {
          await this.borrowInto(source, mirror, exactCommit)
          return mirror
        } catch (error) {
          if (!(error instanceof LocalCacheUnavailable)) throw error
          // One fallback per pool: the rest of this pool runs ephemerally.
          this.objectsDisabled = true
          this.objectStats.fallbacks += 1
          this.objectStats.fallback_reasons[error.reason] = (this.objectStats.fallback_reasons[error.reason] ?? 0) + 1
        }
      }
      this.objectStats.ephemeral += 1
      try {
        const metadata = await stat(mirror)
        if (!metadata.isDirectory()) throw new Error('Mirror path is not a directory.')
        // Worktrees are detached at an exact commit, so a mirror that already
        // holds that commit needs no network/disk fetch at all.
        if (exactCommit && await holdsCommit()) return mirror
        await this.runGit(undefined, ['--git-dir', mirror, 'fetch', '--quiet', '--prune', resolve(source), '+refs/heads/*:refs/heads/*'])
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
        if (code !== 'ENOENT') throw error
        // Fast cold path: a bare `--shared` clone borrows committed objects via
        // Git alternates (~40 ms vs ~3 s for `--mirror --no-hardlinks`), while
        // any pool-local commits (e.g., repair snapshots) stay strictly in the
        // pool's own object store. Fall back to a full mirror clone on failure.
        let clonedShared = false
        if (exactCommit) {
          try {
            await this.runGit(undefined, ['clone', '--quiet', '--bare', '--shared', '--no-checkout', resolve(source), mirror])
            await this.runGit(undefined, ['--git-dir', mirror, 'cat-file', '-e', `${exactCommit}^{commit}`])
            await this.runGit(undefined, ['--git-dir', mirror, 'update-ref', `refs/critique/base/${exactCommit}`, exactCommit])
            clonedShared = true
          } catch {
            await rm(mirror, { recursive: true, force: true }).catch(() => {})
          }
        }
        if (!clonedShared) {
          await this.runGit(undefined, ['clone', '--quiet', '--mirror', '--no-hardlinks', resolve(source), mirror])
        }
      }
      // A base commit on no branch head (detached HEAD, a stash, a PR ref) is
      // fetched by id, still under the mirror lock so fetches never interleave.
      if (exactCommit && !await holdsCommit()) {
        await this.runGit(undefined, ['--git-dir', mirror, 'fetch', '--quiet', resolve(source), exactCommit])
      }
      return mirror
    })
  }

  async allocate(input: WorkspaceAllocation): Promise<WorkspaceLease> {
    await this.lazyCollectGarbage()
    const countLeases = async () => (await readdir(join(this.poolRoot, 'leases'), { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory()).length
    if (await countLeases() >= this.maxLeases) {
      // Only pay for a forced sweep when the quota would otherwise reject.
      await this.lazyCollectGarbage(true)
      if (await countLeases() >= this.maxLeases) {
        throw new Error(`Critique workspace pool reached its ${this.maxLeases}-lease quota.`)
      }
    }
    const mirror = await this.ensureMirror(input.source_repository, input.capsule.base_sha)
    const allocationRoot = await mkdtemp(join(this.poolRoot, 'leases', 'lease-')).catch(async (error) => {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code !== 'ENOENT') throw error
      await mkdir(join(this.poolRoot, 'leases'), { recursive: true })
      return mkdtemp(join(this.poolRoot, 'leases', 'lease-'))
    })
    const root = join(allocationRoot, 'repo')
    const id = `wsp_${randomUUID().replaceAll('-', '')}`
    try {
      await git(undefined, [
        '-c', 'core.fsync=none',
        '-c', 'checkout.workers=0',
        '-c', 'checkout.thresholdForParallelism=100',
        '--git-dir', mirror, 'worktree', 'add', '--quiet', '--detach', root, input.capsule.base_sha,
      ])
      const head = (await git(root, ['rev-parse', 'HEAD'])).trim().toLowerCase()
      if (/^[0-9a-f]{7,64}$/i.test(input.capsule.base_sha) && !head.startsWith(input.capsule.base_sha.toLowerCase())) {
        throw new Error(`Workspace checkout is at ${head}, not the requested base ${input.capsule.base_sha}.`)
      }
      await materialize(root, input.capsule, input.additional_patch, input.purpose === 'repair')
      await hydrateEnvironment(root, input)
      const persisted: PersistedLease = {
        schema_version: 'critique.workspace-lease.v1', id, root, mirror, allocated_at: Date.now(),
      }
      await writeFile(join(allocationRoot, 'lease.json'), `${JSON.stringify(persisted)}\n`, { mode: 0o600, flag: 'wx' })
    } catch (error) {
      await git(undefined, ['--git-dir', mirror, 'worktree', 'remove', '--force', root]).catch(() => '')
      await rm(allocationRoot, { recursive: true, force: true })
      throw error
    }
    const record: PoolRecord = { id, root, mirror, released: false, allocated_at: Date.now() }
    this.leases.set(id, record)
    const release = async () => {
      if (record.released) return
      record.released = true
      this.leases.delete(id)
      // O(1) rename moves the worktree out of `leases/` and makes its path
      // immediately unreachable off the critical path; recursive removal runs
      // asynchronously and is tracked for clean pool disposal.
      const trashRoot = join(this.poolRoot, 'trash')
      const trashed = join(trashRoot, `reap-${randomUUID()}`)
      let movedToTrash = false
      try {
        await mkdir(trashRoot, { recursive: true })
        await rename(allocationRoot, trashed)
        movedToTrash = true
      } catch {
        movedToTrash = false
      }
      const reap = (async () => {
        if (!movedToTrash) {
          await git(undefined, ['--git-dir', mirror, 'worktree', 'remove', '--force', root]).catch(() => '')
          await rm(allocationRoot, { recursive: true, force: true }).catch(() => {})
          return
        }
        await rm(trashed, { recursive: true, force: true }).catch(() => {})
      })()
      this.pendingReaps.add(reap)
      void reap.finally(() => { this.pendingReaps.delete(reap) })
    }
    return {
      id, root, purpose: input.purpose, isolation: 'copy_on_write_worktree',
      async captureDiff() {
        // Intent-to-add makes new files visible to `git diff --binary` without
        // staging their content or changing the candidate snapshot commit.
        await git(root, ['add', '--intent-to-add', '--all'])
        const [patch, names] = await Promise.all([
          git(root, ['diff', '--binary', '--no-ext-diff', 'HEAD', '--']),
          git(root, ['diff', '--name-only', '-z', 'HEAD', '--']),
        ])
        return { patch, changed_paths: names.split('\0').filter(Boolean).sort() }
      },
      async reset() {
        await git(root, ['reset', '--hard', '--quiet', 'HEAD'])
        await git(root, ['clean', '-ffd', '--quiet'])
        await materialize(root, input.capsule, input.additional_patch, input.purpose === 'repair')
        await hydrateEnvironment(root, input)
      },
      release,
    }
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      await mkdir(this.poolRoot, { recursive: true })
      await git(undefined, ['--version'])
      return { ok: true, detail: `${this.leases.size} active workspace lease(s).` }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }

  async collectGarbage(): Promise<{ released: number; retained: number }> {
    if (this.gcInFlight) return this.gcInFlight
    const run = this.sweep().finally(() => {
      this.lastGcAt = this.clock()
      if (this.gcInFlight === run) this.gcInFlight = undefined
    })
    this.gcInFlight = run
    return run
  }

  private async sweep(): Promise<{ released: number; retained: number }> {
    let released = 0
    const now = Date.now()
    for (const record of [...this.leases.values()]) {
      if (record.released || now - record.allocated_at < this.leaseTtlMs) continue
      await this.runGit(undefined, ['--git-dir', record.mirror, 'worktree', 'remove', '--force', record.root]).catch(() => '')
      await rm(dirname(record.root), { recursive: true, force: true })
      record.released = true
      this.leases.delete(record.id)
      released += 1
    }
    const leasesRoot = join(this.poolRoot, 'leases')
    const leaseDirectories = await readdir(leasesRoot, { withFileTypes: true }).catch(() => [])
    let retained = 0
    for (const entry of leaseDirectories) {
      if (!entry.isDirectory()) continue
      const allocationRoot = join(leasesRoot, entry.name)
      const root = join(allocationRoot, 'repo')
      if ([...this.leases.values()].some((record) => record.root === root && !record.released)) {
        retained += 1
        continue
      }
      let persisted: PersistedLease | null = null
      try {
        const parsed = JSON.parse(await readFile(join(allocationRoot, 'lease.json'), 'utf8')) as PersistedLease
        const mirrorRoot = join(this.poolRoot, 'mirrors')
        if (parsed.schema_version === 'critique.workspace-lease.v1'
          && parsed.root === root
          && resolve(parsed.mirror).startsWith(`${mirrorRoot}${sep}`)
          && Number.isFinite(parsed.allocated_at)) persisted = parsed
      } catch {}
      const age = persisted
        ? now - persisted.allocated_at
        : now - (await stat(allocationRoot).catch(() => ({ mtimeMs: 0 }))).mtimeMs
      if (age < this.leaseTtlMs) {
        retained += 1
        continue
      }
      if (persisted) {
        await this.runGit(undefined, ['--git-dir', persisted.mirror, 'worktree', 'remove', '--force', root]).catch(() => '')
      }
      await rm(allocationRoot, { recursive: true, force: true })
      released += 1
    }
    const trashEntries = await readdir(join(this.poolRoot, 'trash'), { withFileTypes: true }).catch(() => [])
    await Promise.all(trashEntries.map((entry) =>
      rm(join(this.poolRoot, 'trash', entry.name), { recursive: true, force: true }).catch(() => {})))
    const mirrors = await readdir(join(this.poolRoot, 'mirrors'), { withFileTypes: true }).catch(() => [])
    await Promise.all(mirrors.filter((entry) => entry.isDirectory() && entry.name.endsWith('.git')).map((entry) => (
      this.runGit(undefined, ['--git-dir', join(this.poolRoot, 'mirrors', entry.name), 'worktree', 'prune', '--expire', 'now']).catch(() => '')
    )))
    return { released, retained }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await Promise.all([...this.leases.values()].map(async (record) => {
      if (record.released) return
      record.released = true
      await this.runGit(undefined, ['--git-dir', record.mirror, 'worktree', 'remove', '--force', record.root]).catch(() => '')
    }))
    this.leases.clear()
    await Promise.allSettled([...this.pendingReaps])
    // Worktrees and private repositories go first; only then may the cached
    // objects they borrowed be unpinned.
    await rm(this.poolRoot, { recursive: true, force: true })
    const borrows = this.borrows.splice(0)
    await Promise.all(borrows.map((borrow) => borrow.release().catch(() => {})))
    if (borrows.length > 0) await this.objects?.maintain?.().catch(() => {})
  }
}

export async function createEphemeralWorktreePool(): Promise<GitWorktreePoolProvider> {
  return new GitWorktreePoolProvider({ poolRoot: await mkdtemp(join(tmpdir(), 'critique-worktree-pool-')) })
}

/**
 * The pool review and repair use when no provider is injected. With
 * CRITIQUE_CODE_GIT_CACHE=on (and owner-only storage available) committed
 * history is borrowed from the persistent object cache; the pool itself, its
 * worktrees and private repositories stay temporary either way.
 */
export async function createLocalWorktreePool(options: { env?: NodeJS.ProcessEnv } = {}): Promise<GitWorktreePoolProvider> {
  const env = options.env ?? process.env
  const poolRoot = await mkdtemp(join(tmpdir(), 'critique-worktree-pool-'))
  const { localCacheSwitches, localCacheNamespaceRoot, ownerOnlyChecksSupported } = await import('./critique-code-local-cache.ts')
  if (!localCacheSwitches(env).git || !ownerOnlyChecksSupported()) return new GitWorktreePoolProvider({ poolRoot })
  try {
    const [{ PersistentGitObjectCache }, { critiqueCodeHome }] = await Promise.all([
      import('./git-object-cache.ts'),
      import('./critique-code-runtime-config.ts'),
    ])
    const objects = new PersistentGitObjectCache({ root: localCacheNamespaceRoot('git', env), base: critiqueCodeHome(env) })
    return new GitWorktreePoolProvider({ poolRoot, objects })
  } catch {
    return new GitWorktreePoolProvider({ poolRoot })
  }
}
