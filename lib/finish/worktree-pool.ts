import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import type {
  WorkspaceAllocation,
  WorkspaceLease,
  WorkspaceProvider,
} from './runtime-providers.ts'

const execFileAsync = promisify(execFile)

async function git(cwd: string | undefined, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    ...(cwd ? { cwd } : {}), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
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
    await git(root, ['apply', '--binary', '--whitespace=nowarn', patchPath])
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

  constructor(options: { poolRoot: string; maxLeases?: number; leaseTtlMs?: number }) {
    this.poolRoot = resolve(options.poolRoot)
    this.maxLeases = options.maxLeases ?? 16
    this.leaseTtlMs = options.leaseTtlMs ?? 30 * 60_000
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

  private async ensureMirror(source: string): Promise<string> {
    const key = sourceKey(source)
    const mirror = join(this.poolRoot, 'mirrors', `${key}.git`)
    return this.withMirrorLock(key, async () => {
      await mkdir(dirname(mirror), { recursive: true })
      try {
        const metadata = await stat(mirror)
        if (!metadata.isDirectory()) throw new Error('Mirror path is not a directory.')
        await git(undefined, ['--git-dir', mirror, 'fetch', '--quiet', '--prune', resolve(source), '+refs/heads/*:refs/heads/*'])
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
        if (code !== 'ENOENT') throw error
        await git(undefined, ['clone', '--quiet', '--mirror', '--no-hardlinks', resolve(source), mirror])
      }
      return mirror
    })
  }

  async allocate(input: WorkspaceAllocation): Promise<WorkspaceLease> {
    await this.collectGarbage()
    const leaseDirectories = await readdir(join(this.poolRoot, 'leases'), { withFileTypes: true }).catch(() => [])
    if (leaseDirectories.filter((entry) => entry.isDirectory()).length >= this.maxLeases) {
      throw new Error(`Critique workspace pool reached its ${this.maxLeases}-lease quota.`)
    }
    const mirror = await this.ensureMirror(input.source_repository)
    const allocationRoot = await mkdtemp(join(this.poolRoot, 'leases', 'lease-')).catch(async (error) => {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code !== 'ENOENT') throw error
      await mkdir(join(this.poolRoot, 'leases'), { recursive: true })
      return mkdtemp(join(this.poolRoot, 'leases', 'lease-'))
    })
    const root = join(allocationRoot, 'repo')
    const id = `wsp_${randomUUID().replaceAll('-', '')}`
    try {
      await git(undefined, ['--git-dir', mirror, 'cat-file', '-e', `${input.capsule.base_sha}^{commit}`]).catch(async () => {
        await git(undefined, ['--git-dir', mirror, 'fetch', '--quiet', resolve(input.source_repository), input.capsule.base_sha])
      })
      await git(undefined, ['--git-dir', mirror, 'worktree', 'add', '--quiet', '--detach', root, input.capsule.base_sha])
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
      await git(undefined, ['--git-dir', mirror, 'worktree', 'remove', '--force', root]).catch(() => '')
      await rm(allocationRoot, { recursive: true, force: true })
    }
    return {
      id, root, purpose: input.purpose, isolation: 'copy_on_write_worktree',
      async captureDiff() {
        // Intent-to-add makes new files visible to `git diff --binary` without
        // staging their content or changing the candidate snapshot commit.
        await git(root, ['add', '--intent-to-add', '--all'])
        return {
          patch: await git(root, ['diff', '--binary', '--no-ext-diff', 'HEAD', '--']),
          changed_paths: (await git(root, ['diff', '--name-only', '-z', 'HEAD', '--'])).split('\0').filter(Boolean).sort(),
        }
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
    let released = 0
    const now = Date.now()
    for (const record of [...this.leases.values()]) {
      if (record.released || now - record.allocated_at < this.leaseTtlMs) continue
      await git(undefined, ['--git-dir', record.mirror, 'worktree', 'remove', '--force', record.root]).catch(() => '')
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
        await git(undefined, ['--git-dir', persisted.mirror, 'worktree', 'remove', '--force', root]).catch(() => '')
      }
      await rm(allocationRoot, { recursive: true, force: true })
      released += 1
    }
    const mirrors = await readdir(join(this.poolRoot, 'mirrors'), { withFileTypes: true }).catch(() => [])
    await Promise.all(mirrors.filter((entry) => entry.isDirectory() && entry.name.endsWith('.git')).map((entry) => (
      git(undefined, ['--git-dir', join(this.poolRoot, 'mirrors', entry.name), 'worktree', 'prune', '--expire', 'now']).catch(() => '')
    )))
    return { released, retained }
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.leases.values()].map(async (record) => {
      if (record.released) return
      record.released = true
      await git(undefined, ['--git-dir', record.mirror, 'worktree', 'remove', '--force', record.root]).catch(() => '')
    }))
    this.leases.clear()
    await rm(this.poolRoot, { recursive: true, force: true })
  }
}

export async function createEphemeralWorktreePool(): Promise<GitWorktreePoolProvider> {
  return new GitWorktreePoolProvider({ poolRoot: await mkdtemp(join(tmpdir(), 'critique-worktree-pool-')) })
}
