import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { chmod, lstat, readFile, readlink, rm, symlink, writeFile, mkdir } from 'node:fs/promises'
import { isAbsolute, relative, resolve, dirname } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type AuthorCheckpointEntry = {
  path: string
  before_kind: 'missing' | 'file' | 'symlink'
  before_digest: `sha256:${string}` | null
  before_bytes_base64?: string
  before_link_target?: string
  before_mode?: number
  after_kind: 'missing' | 'file' | 'symlink'
  after_digest: `sha256:${string}` | null
  after_bytes_base64?: string
  after_link_target?: string
  after_mode?: number
}

export type AuthorCheckpointBatch = {
  batch_id: `batch_${string}`
  created_at: string
  entries: AuthorCheckpointEntry[]
  status: 'open' | 'committed' | 'rolled_back' | 'conflicted'
}

function digest(content: string | Buffer): `sha256:${string}` { return `sha256:${createHash('sha256').update(content).digest('hex')}` }
function safe(root: string, path: string): string {
  if (!path || isAbsolute(path) || path.split(/[\\/]/).includes('..')) throw new Error(`Unsafe checkpoint path: ${path}`)
  const target = resolve(root, path)
  const nested = relative(root, target)
  if (nested === '..' || nested.startsWith('../') || isAbsolute(nested)) throw new Error(`Checkpoint path escapes workspace: ${path}`)
  return target
}

type CheckpointPathState =
  | { kind: 'file'; bytes: Buffer; digest: `sha256:${string}`; mode: number }
  | { kind: 'symlink'; link_target: string; digest: `sha256:${string}`; mode: number }

async function readFileState(root: string, path: string): Promise<CheckpointPathState | null> {
  const target = safe(root, path)
  try {
    const metadata = await lstat(target)
    if (metadata.isSymbolicLink()) {
      const linkTarget = await readlink(target)
      return { kind: 'symlink', link_target: linkTarget, digest: digest(`symlink\0${linkTarget}`), mode: metadata.mode & 0o777 }
    }
    if (!metadata.isFile()) throw new Error(`Checkpoint target is neither a regular file nor a symlink: ${path}`)
    const bytes = await readFile(target)
    return { kind: 'file', bytes, digest: digest(bytes), mode: metadata.mode & 0o777 }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function workspacePaths(root: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return [...new Set(stdout.split('\0').filter(Boolean))]
    .filter((path) => !path.includes('\0') && path !== '.git' && !path.startsWith('.git/'))
    .sort()
}

/**
 * Reversible controller-owned batch journal. Rollback is CAS guarded: a file
 * is restored only when it still equals the exact after digest recorded for
 * this batch. It never invokes `git reset --hard` or cleans the user's tree.
 */
export class AuthorCheckpointController {
  readonly #root: string
  readonly #now: () => Date
  readonly #batches = new Map<string, AuthorCheckpointBatch>()

  constructor(options: { workspace_root: string; now?: () => Date }) {
    this.#root = resolve(options.workspace_root)
    this.#now = options.now ?? (() => new Date())
  }

  async open(batchId: `batch_${string}`, paths: readonly string[], after?: ReadonlyMap<string, string | null>): Promise<AuthorCheckpointBatch> {
    if (this.#batches.has(batchId)) throw new Error(`Checkpoint batch already exists: ${batchId}`)
    const entries: AuthorCheckpointEntry[] = []
    for (const path of [...new Set(paths)].sort()) {
      const before = await readFileState(this.#root, path)
      const afterContent = after?.get(path)
      entries.push({
        path,
        before_kind: before?.kind ?? 'missing',
        before_digest: before?.digest ?? null,
        ...(before?.kind === 'file' ? { before_bytes_base64: before.bytes.toString('base64') } : {}),
        ...(before?.kind === 'symlink' ? { before_link_target: before.link_target } : {}),
        ...(before ? { before_mode: before.mode } : {}),
        after_kind: afterContent === undefined ? before?.kind ?? 'missing' : afterContent === null ? 'missing' : 'file',
        after_digest: afterContent === undefined ? before?.digest ?? null : afterContent === null ? null : digest(afterContent),
        ...(afterContent === undefined ? {} : afterContent === null ? {} : { after_bytes_base64: Buffer.from(afterContent).toString('base64') }),
        ...(afterContent === undefined && before ? { after_mode: before.mode } : {}),
      })
    }
    const batch: AuthorCheckpointBatch = { batch_id: batchId, created_at: this.#now().toISOString(), entries, status: 'open' }
    this.#batches.set(batchId, batch)
    return structuredClone(batch)
  }

  /** Open a command-sized journal over every tracked and standard untracked
   * file.  Arbitrary approved commands do not declare their write set, so the
   * controller snapshots the complete visible inventory before execution and
   * can subsequently reject/rollback newly-created paths as well. */
  async openWorkspace(batchId: `batch_${string}`): Promise<AuthorCheckpointBatch> {
    return this.open(batchId, await workspacePaths(this.#root))
  }

  batch(batchId: string): AuthorCheckpointBatch | undefined {
    const batch = this.#batches.get(batchId)
    return batch ? structuredClone(batch) : undefined
  }

  async rollback(batchId: string): Promise<AuthorCheckpointBatch> {
    const batch = this.#batches.get(batchId)
    if (!batch) throw new Error(`Unknown controller checkpoint batch: ${batchId}`)
    if (batch.status !== 'open') throw new Error(`Checkpoint batch ${batchId} is already ${batch.status}.`)
    return this.rollbackOpenBatch(batch)
  }

  async rollbackOpenBatch(batch: AuthorCheckpointBatch): Promise<AuthorCheckpointBatch> {
    if (batch.status !== 'open') throw new Error(`Checkpoint batch ${batch.batch_id} is already ${batch.status}.`)
    for (const entry of batch.entries) {
      const current = await readFileState(this.#root, entry.path)
      const currentDigest = current?.digest ?? null
      const currentKind = current?.kind ?? 'missing'
      const modeConflict = current !== null
        && entry.after_mode !== undefined
        && current.mode !== entry.after_mode
      if (currentKind !== entry.after_kind || currentDigest !== entry.after_digest || modeConflict) {
        batch.status = 'conflicted'
        throw new Error(`Checkpoint rollback conflict at ${entry.path}; the workspace changed after the controller batch.`)
      }
    }
    for (const entry of batch.entries) {
      const target = safe(this.#root, entry.path)
      if (entry.before_kind === 'missing') await rm(target, { force: true })
      else if (entry.before_kind === 'symlink') {
        await rm(target, { force: true })
        await mkdir(dirname(target), { recursive: true })
        await symlink(entry.before_link_target!, target)
      } else {
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, Buffer.from(entry.before_bytes_base64!, 'base64'), { mode: entry.before_mode ?? 0o600 })
        if (entry.before_mode !== undefined) await chmod(target, entry.before_mode)
      }
    }
    batch.status = 'rolled_back'
    return structuredClone(batch)
  }

  /**
   * Rejection may happen after a successful write was sealed. The same
   * digest-guarded inverse is still safe to use for a controller-owned
   * committed batch; user edits turn it into a conflict instead of being
   * overwritten. This is deliberately not exposed as a user snapshot API.
   */
  async rollbackCommitted(batchId: string): Promise<AuthorCheckpointBatch> {
    const batch = this.#batches.get(batchId)
    if (!batch) throw new Error(`Unknown controller checkpoint batch: ${batchId}`)
    if (batch.status !== 'committed') throw new Error(`Checkpoint batch ${batchId} is not a committed controller batch.`)
    // Temporarily treat the immutable success journal as an owned open batch;
    // rollbackOpenBatch contains the one CAS-guarded implementation.
    batch.status = 'open'
    try {
      return await this.rollbackOpenBatch(batch)
    } catch (error) {
      // rollbackOpenBatch marks conflicts itself. Restore the committed status
      // only when the operation failed before a conflict was observed.
      if (batch.status === 'open') batch.status = 'committed'
      throw error
    }
  }

  /** Seal the after-state once a controller-owned write operation returns. */
  async recordAfter(batchId: string): Promise<AuthorCheckpointBatch> {
    const batch = this.#batches.get(batchId)
    if (!batch) throw new Error(`Unknown controller checkpoint batch: ${batchId}`)
    if (batch.status !== 'open') throw new Error(`Checkpoint batch ${batchId} is already ${batch.status}.`)
    for (const entry of batch.entries) {
      const after = await readFileState(this.#root, entry.path)
      entry.after_kind = after?.kind ?? 'missing'
      entry.after_digest = after?.digest ?? null
      if (after?.kind === 'file') entry.after_bytes_base64 = after.bytes.toString('base64')
      else delete entry.after_bytes_base64
      if (after?.kind === 'symlink') entry.after_link_target = after.link_target
      else delete entry.after_link_target
      if (after) entry.after_mode = after.mode
      else delete entry.after_mode
    }
    return structuredClone(batch)
  }

  /** Add paths created during a command that were absent from the pre-command
   * inventory. These entries are safe to remove on rollback because they did
   * not exist when the controller opened the journal. */
  async includeCreatedPaths(batchId: string, paths: readonly string[]): Promise<AuthorCheckpointBatch> {
    const batch = this.#batches.get(batchId)
    if (!batch) throw new Error(`Unknown controller checkpoint batch: ${batchId}`)
    if (batch.status !== 'open') throw new Error(`Checkpoint batch ${batchId} is already ${batch.status}.`)
    const known = new Set(batch.entries.map((entry) => entry.path))
    for (const path of [...new Set(paths)].sort()) {
      if (known.has(path)) continue
      const after = await readFileState(this.#root, path)
      batch.entries.push({
        path,
        before_kind: 'missing',
        before_digest: null,
        after_kind: after?.kind ?? 'missing',
        after_digest: after?.digest ?? null,
        ...(after?.kind === 'file' ? { after_bytes_base64: after.bytes.toString('base64') } : {}),
        ...(after?.kind === 'symlink' ? { after_link_target: after.link_target } : {}),
        ...(after ? { after_mode: after.mode } : {}),
      })
      known.add(path)
    }
    return structuredClone(batch)
  }

  /** Mark a successful mutation batch immutable in the journal. */
  commit(batchId: string): AuthorCheckpointBatch {
    const batch = this.#batches.get(batchId)
    if (!batch) throw new Error(`Unknown controller checkpoint batch: ${batchId}`)
    if (batch.status !== 'open') throw new Error(`Checkpoint batch ${batchId} is already ${batch.status}.`)
    batch.status = 'committed'
    return structuredClone(batch)
  }
}
