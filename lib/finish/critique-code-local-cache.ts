// Shared foundations for CritiqueCode's local caches: switches, the
// private cache root, checkout identity, owner-only directories, and a
// cross-process lock that releases itself when its owning process dies.
//
// Every caller must treat a thrown error or an `undefined` result as "run
// without the cache". Nothing in here is allowed to change review, author or
// repair results; it only decides whether earlier work may be reused.

import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { hostname } from 'node:os'
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

import { critiqueCodeHome } from './critique-code-runtime-config.ts'

const execFileAsync = promisify(execFile)

export type LocalCacheNamespace = 'author' | 'git'

/** Each namespace is versioned on its own so either can be cleared or bumped alone. */
export const LOCAL_CACHE_NAMESPACE_VERSION: Record<LocalCacheNamespace, string> = {
  author: 'author-v1',
  git: 'git-v1',
}

export type LocalCacheSwitches = { index: boolean; git: boolean }

function switchValue(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase()
  return !(value === 'off' || value === '0' || value === 'false' || value === 'no')
}

/**
 * CRITIQUE_CODE_INDEX_CACHE and CRITIQUE_CODE_GIT_CACHE: on by default so a
 * cold launch reuses cached repository intelligence and Git objects. Set the
 * variable to `off`, `0`, `false`, or `no` to opt out. Off means no reads,
 * writes or cleanup for that namespace.
 */
export function localCacheSwitches(env: NodeJS.ProcessEnv = process.env): LocalCacheSwitches {
  return {
    index: switchValue(env.CRITIQUE_CODE_INDEX_CACHE),
    git: switchValue(env.CRITIQUE_CODE_GIT_CACHE),
  }
}

export function localCacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(critiqueCodeHome(env), 'cache', 'v1')
}

export function localCacheNamespaceRoot(namespace: LocalCacheNamespace, env: NodeJS.ProcessEnv = process.env): string {
  return join(localCacheRoot(env), LOCAL_CACHE_NAMESPACE_VERSION[namespace])
}

export class LocalCacheUnavailable extends Error {
  readonly reason: string
  constructor(reason: string, message?: string) {
    super(message ?? `Local cache unavailable: ${reason}.`)
    this.name = 'LocalCacheUnavailable'
    this.reason = reason
  }
}

/** Owner-only checks rely on POSIX uid and mode bits. Elsewhere the caches stay off. */
export function ownerOnlyChecksSupported(): boolean {
  return process.platform !== 'win32' && typeof process.getuid === 'function'
}

function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Creates (or verifies) `target` and every component below `base` as a private
 * directory: not a symlink, owned by this user, no group or other access.
 * `base` itself must already exist or be creatable; it is only required to be
 * a real directory. Refuses a cache root that sits inside any `forbidWithin`
 * path (a working tree must never hold its own cache).
 */
export async function ensurePrivateDirectory(base: string, target: string, options: { forbidWithin?: readonly string[] } = {}): Promise<string> {
  if (!ownerOnlyChecksSupported()) throw new LocalCacheUnavailable('unsupported_platform')
  const absoluteBase = resolve(base)
  const absoluteTarget = resolve(target)
  if (!isWithin(absoluteBase, absoluteTarget)) throw new LocalCacheUnavailable('unsafe_path')
  await mkdir(absoluteBase, { recursive: true, mode: 0o700 })
  const baseMeta = await lstat(absoluteBase)
  if (!baseMeta.isDirectory() || baseMeta.isSymbolicLink()) throw new LocalCacheUnavailable('unsafe_path')
  const realBase = await realpath(absoluteBase)
  for (const forbidden of options.forbidWithin ?? []) {
    const realForbidden = await realpath(forbidden).catch(() => resolve(forbidden))
    if (isWithin(realForbidden, realBase) || isWithin(realForbidden, join(realBase, relative(absoluteBase, absoluteTarget)))) {
      throw new LocalCacheUnavailable('inside_working_tree')
    }
  }
  const uid = process.getuid!()
  let current = absoluteBase
  for (const part of relative(absoluteBase, absoluteTarget).split(sep).filter(Boolean)) {
    current = join(current, part)
    try {
      await mkdir(current, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const meta = await lstat(current)
    if (meta.isSymbolicLink() || !meta.isDirectory()) throw new LocalCacheUnavailable('unsafe_path')
    if (meta.uid !== uid) throw new LocalCacheUnavailable('foreign_owner')
    if ((meta.mode & 0o077) !== 0) throw new LocalCacheUnavailable('unsafe_permissions')
  }
  return absoluteTarget
}

async function gitOutput(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd, encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  })
  return stdout.trim()
}

export type CheckoutIdentity = {
  /** Opaque directory key. Never derived from a user-supplied repository name. */
  key: string
  root: string
  git_dir: string
  common_dir: string
}

/**
 * Identity of one checkout: canonical root, canonical Git directory and the
 * filesystem identity of both. Linked worktrees get separate keys, and a
 * repository re-created at the same path gets a new key. Returns undefined
 * when any part is ambiguous so callers bypass persistence.
 */
export async function checkoutIdentity(repositoryRoot: string): Promise<CheckoutIdentity | undefined> {
  try {
    const root = await realpath(repositoryRoot)
    const topLevel = await realpath(await gitOutput(root, ['rev-parse', '--show-toplevel']))
    if (topLevel !== root) return undefined
    const gitDir = await realpath(resolve(root, await gitOutput(root, ['rev-parse', '--absolute-git-dir'])))
    const commonDir = await realpath(resolve(root, await gitOutput(root, ['rev-parse', '--git-common-dir'])))
    const [rootMeta, gitMeta, commonMeta] = await Promise.all([stat(root), stat(gitDir), stat(commonDir)])
    const fingerprint = [root, gitDir, commonDir, rootMeta.dev, rootMeta.ino, gitMeta.dev, gitMeta.ino, commonMeta.ino].join('\0')
    return {
      key: `ck_${createHash('sha256').update(fingerprint).digest('hex').slice(0, 32)}`,
      root,
      git_dir: gitDir,
      common_dir: commonDir,
    }
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Cross-process lock
// ---------------------------------------------------------------------------

type LockOwner = { pid: number; host: string; token: string; acquired_at: number }

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function readOwner(path: string): Promise<LockOwner | undefined> {
  try {
    const parsed = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8')) as Partial<LockOwner>
    if (typeof parsed.pid === 'number' && typeof parsed.host === 'string' && typeof parsed.token === 'string') return parsed as LockOwner
  } catch {}
  return undefined
}

/**
 * True when the lock directory exists and its owner is still running. A lock
 * whose owner record cannot be read is treated as held: death is never
 * inferred from age alone.
 */
export async function lockHeldByLiveProcess(path: string): Promise<boolean> {
  const exists = await lstat(path).then(() => true, () => false)
  if (!exists) return false
  const owner = await readOwner(path)
  if (!owner) return true
  if (owner.host !== hostname()) return true
  return processAlive(owner.pid)
}

export type HeldLock = { path: string; release(): Promise<void> }

/**
 * Atomically creates `path` as a lock directory owned by this process. The
 * owner record is written into a private staging directory first and renamed
 * into place, so a lock never exists without an owner. A lock left by a
 * process that has died on this host is broken and retried.
 */
export async function tryAcquireLock(path: string): Promise<HeldLock | undefined> {
  const token = randomUUID()
  const staging = `${path}.${token}.staging`
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await mkdir(staging, { mode: 0o700 })
    try {
      const owner: LockOwner = { pid: process.pid, host: hostname(), token, acquired_at: Date.now() }
      await writeFile(join(staging, 'owner.json'), JSON.stringify(owner), { mode: 0o600 })
      try {
        await rename(staging, path)
        let released = false
        return {
          path,
          async release() {
            if (released) return
            released = true
            const current = await readOwner(path)
            if (current?.token !== token) return
            // Rename first so the lock never sits empty at its own path, where
            // another process's rename could land on it mid-delete.
            const aside = `${path}.${token}.released`
            await rename(path, aside)
            await rm(aside, { recursive: true, force: true })
          },
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EISDIR') throw error
      }
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
    if (await lockHeldByLiveProcess(path)) return undefined
    // The owner died. Move its lock aside before deleting so two breakers
    // cannot both remove a lock a third process just acquired.
    const aside = `${path}.${randomUUID()}.stale`
    await rename(path, aside).catch(() => {})
    await rm(aside, { recursive: true, force: true })
  }
  return undefined
}

export async function acquireLock(path: string, options: { timeout_ms: number; poll_ms?: number }): Promise<HeldLock> {
  const deadline = Date.now() + options.timeout_ms
  const poll = options.poll_ms ?? 50
  for (;;) {
    const held = await tryAcquireLock(path)
    if (held) return held
    if (Date.now() >= deadline) throw new LocalCacheUnavailable('lock_timeout')
    await new Promise((resolveWait) => setTimeout(resolveWait, poll))
  }
}

/** Removes staging leftovers from crashed lock acquisitions in `directory`. */
export async function removeStaleLockStaging(directory: string): Promise<void> {
  const entries = await readdir(directory).catch(() => [] as string[])
  await Promise.all(entries
    .filter((name) => name.endsWith('.staging') || name.endsWith('.stale') || name.endsWith('.released'))
    .map(async (name) => {
      const owner = await readOwner(join(directory, name))
      if (owner && owner.host === hostname() && processAlive(owner.pid)) return
      await rm(join(directory, name), { recursive: true, force: true })
    }))
}

export async function directoryBytes(path: string): Promise<number> {
  let total = 0
  const pending = [path]
  while (pending.length > 0) {
    const current = pending.pop()!
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const child = join(current, entry.name)
      if (entry.isDirectory()) pending.push(child)
      else if (entry.isFile()) total += (await lstat(child).catch(() => ({ size: 0 }))).size
    }
  }
  return total
}

export function opaqueKey(prefix: string, value: string): string {
  return `${prefix}_${createHash('sha256').update(value).digest('hex').slice(0, 32)}`
}
