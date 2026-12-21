import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { chmod, lstat, readdir, readFile, readlink, rm, symlink, writeFile, mkdir } from 'node:fs/promises'
import { isAbsolute, relative, resolve, dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const GIT_MAX_BUFFER = 32 * 1024 * 1024
const FALLBACK_MAX_FILES = 2_000
const COMMITTED_BATCH_LIMIT = 25
const COMMITTED_PAYLOAD_LIMIT = 10
const FALLBACK_SKIP_DIRS = new Set([
  '.git', 'node_modules', '.critique', 'dist', '.next', 'build', 'coverage',
  'target', '.turbo', '.venv', 'vendor', '.cache', 'out', '.nuxt',
])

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

type WorkspaceBaseline = {
  is_git: boolean
  head: string | null
  before: Map<string, CheckpointPathState | null>
  includes: Set<string>
}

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

function sameState(left: CheckpointPathState | null, right: CheckpointPathState | null): boolean {
  if (!left || !right) return left === right
  return left.kind === right.kind && left.digest === right.digest && left.mode === right.mode
}

function entryFromStates(path: string, before: CheckpointPathState | null, after: CheckpointPathState | null): AuthorCheckpointEntry {
  return {
    path,
    before_kind: before?.kind ?? 'missing',
    before_digest: before?.digest ?? null,
    ...(before?.kind === 'file' ? { before_bytes_base64: before.bytes.toString('base64') } : {}),
    ...(before?.kind === 'symlink' ? { before_link_target: before.link_target } : {}),
    ...(before ? { before_mode: before.mode } : {}),
    after_kind: after?.kind ?? 'missing',
    after_digest: after?.digest ?? null,
    ...(after?.kind === 'file' ? { after_bytes_base64: after.bytes.toString('base64') } : {}),
    ...(after?.kind === 'symlink' ? { after_link_target: after.link_target } : {}),
    ...(after ? { after_mode: after.mode } : {}),
  }
}

async function gitOutput(root: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER })
  return String(stdout)
}

async function gitBytes(root: string, args: string[]): Promise<Buffer> {
  const { stdout } = await execFileAsync('git', args, { cwd: root, maxBuffer: GIT_MAX_BUFFER, encoding: 'buffer' }) as unknown as { stdout: Buffer }
  return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout as unknown as string)
}

async function gitWorkspaceState(root: string): Promise<{ is_git: boolean; head: string | null }> {
  try {
    const inside = (await gitOutput(root, ['rev-parse', '--is-inside-work-tree'])).trim()
    if (inside !== 'true') return { is_git: false, head: null }
  } catch {
    return { is_git: false, head: null }
  }
  let head: string | null = null
  try {
    head = (await gitOutput(root, ['rev-parse', '--verify', 'HEAD'])).trim() || null
  } catch {
    head = null
  }
  return { is_git: true, head }
}

/** Paths that are already dirty, staged, or untracked before a command runs. */
async function gitDirtyPaths(root: string): Promise<string[]> {
  let stdout: string
  try {
    stdout = await gitOutput(root, ['status', '--porcelain=v1', '-z', '-uall'])
  } catch {
    return []
  }
  const tokens = stdout.split('\0')
  const paths = new Set<string>()
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (!token) continue
    const status = token.slice(0, 2)
    const path = token.slice(3)
    if (!path) continue
    if (status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C') {
      const source = tokens[index + 1] ?? ''
      if (source) {
        paths.add(source)
        index += 1
      }
    }
    paths.add(path)
  }
  return [...paths]
    .filter((path) => path !== '.git' && !path.startsWith('.git/'))
    .sort()
}

/** Lazily read before-state blobs for the small set of paths a command touched. */
async function headBlobStates(
  root: string,
  head: string,
  paths: readonly string[],
): Promise<Map<string, CheckpointPathState | null>> {
  const states = new Map<string, CheckpointPathState | null>()
  for (const path of paths) states.set(path, null)
  if (paths.length === 0) return states
  let stdout: string
  try {
    stdout = await gitOutput(root, ['ls-tree', '-z', head, '--', ...paths.map((path) => `:(literal)${path}`)])
  } catch {
    return states
  }
  for (const record of stdout.split('\0')) {
    if (!record) continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const meta = record.slice(0, tab).split(' ')
    const mode = Number.parseInt(meta[0] ?? '', 8)
    const type = meta[1]
    const object = meta[2]
    const path = record.slice(tab + 1)
    if (!object || type !== 'blob' || !states.has(path)) continue
    let bytes: Buffer
    try {
      bytes = await gitBytes(root, ['cat-file', 'blob', object])
    } catch {
      continue
    }
    if ((mode & 0o170000) === 0o120000) {
      const linkTarget = bytes.toString('utf8')
      states.set(path, { kind: 'symlink', link_target: linkTarget, digest: digest(`symlink\0${linkTarget}`), mode: mode & 0o777 })
    } else {
      states.set(path, { kind: 'file', bytes, digest: digest(bytes), mode: mode & 0o777 })
    }
  }
  return states
}

async function walkBounded(root: string, maxFiles: number): Promise<string[]> {
  const paths: string[] = []
  const queue: Array<{ abs: string; rel: string }> = [{ abs: root, rel: '' }]
  while (queue.length > 0 && paths.length < maxFiles) {
    const current = queue.shift()!
    let entries
    try {
      entries = await readdir(current.abs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (paths.length >= maxFiles) break
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name
      const abs = join(current.abs, entry.name)
      if (entry.isDirectory()) {
        if (FALLBACK_SKIP_DIRS.has(entry.name)) continue
        queue.push({ abs, rel })
      } else if (entry.isFile()) {
        paths.push(rel)
      }
    }
  }
  return paths.sort()
}

/**
 * Reversible controller-owned batch journal. Rollback is CAS guarded: a file
 * is restored only when it still equals the exact after digest recorded for
 * this batch. It never invokes `git reset --hard` or cleans the user's tree.
 *
 * Workspace batches are O(dirty + modified) rather than O(entire repository):
 * open captures only paths that are already dirty/staged/untracked, and
 * recordAfter lazily reconstructs before-state from `HEAD` blobs for the few
 * clean files a command actually touched.
 */
export class AuthorCheckpointController {
  readonly #root: string
  readonly #now: () => Date
  readonly #batches = new Map<string, AuthorCheckpointBatch>()
  readonly #workspaces = new Map<string, WorkspaceBaseline>()
  readonly #commitOrder: string[] = []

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

  /** Open a command-sized journal over only the paths that are already dirty,
   * staged, or untracked. Arbitrary approved commands do not declare their
   * write set, so recordAfter reconciles the small delta afterwards; clean
   * tracked files are never read or base64-encoded here. */
  async openWorkspace(batchId: `batch_${string}`): Promise<AuthorCheckpointBatch> {
    if (this.#batches.has(batchId)) throw new Error(`Checkpoint batch already exists: ${batchId}`)
    const git = await gitWorkspaceState(this.#root)
    const dirty = git.is_git ? await gitDirtyPaths(this.#root) : await walkBounded(this.#root, FALLBACK_MAX_FILES)
    const before = new Map<string, CheckpointPathState | null>()
    for (const path of dirty) before.set(path, await readFileState(this.#root, path))
    const entries: AuthorCheckpointEntry[] = []
    for (const path of [...before.keys()].sort()) {
      const state = before.get(path) ?? null
      entries.push(entryFromStates(path, state, state))
    }
    const batch: AuthorCheckpointBatch = { batch_id: batchId, created_at: this.#now().toISOString(), entries, status: 'open' }
    this.#batches.set(batchId, batch)
    this.#workspaces.set(batchId, { is_git: git.is_git, head: git.head, before, includes: new Set() })
    return structuredClone(batch)
  }

  batch(batchId: string): AuthorCheckpointBatch | undefined {
    return this.#batches.get(batchId)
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
      if (entry.before_kind === 'file' && entry.before_bytes_base64 === undefined) {
        throw new Error(`Checkpoint batch ${batch.batch_id} no longer retains before content for ${entry.path}.`)
      }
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
    this.#workspaces.delete(batch.batch_id)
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
    const workspace = this.#workspaces.get(batchId)
    if (workspace) {
      const affected = new Set<string>([...workspace.before.keys(), ...workspace.includes])
      if (workspace.is_git) {
        for (const path of await gitDirtyPaths(this.#root)) affected.add(path)
      } else {
        for (const path of await walkBounded(this.#root, FALLBACK_MAX_FILES)) affected.add(path)
      }
      const missing = [...affected].filter((path) => !workspace.before.has(path))
      const fromHead = workspace.is_git && workspace.head
        ? await headBlobStates(this.#root, workspace.head, missing)
        : new Map<string, CheckpointPathState | null>()
      const entries: AuthorCheckpointEntry[] = []
      for (const path of [...affected].sort()) {
        const before = workspace.before.has(path)
          ? workspace.before.get(path) ?? null
          : fromHead.get(path) ?? null
        const after = await readFileState(this.#root, path)
        if (sameState(before, after)) continue
        entries.push(entryFromStates(path, before, after))
      }
      batch.entries = entries
      return structuredClone(batch)
    }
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

  /** Add paths created or changed during a command. The pre-command state is
   * resolved during recordAfter from the existing dirty snapshot or HEAD. */
  async includeCreatedPaths(batchId: string, paths: readonly string[]): Promise<AuthorCheckpointBatch> {
    const batch = this.#batches.get(batchId)
    if (!batch) throw new Error(`Unknown controller checkpoint batch: ${batchId}`)
    if (batch.status !== 'open') throw new Error(`Checkpoint batch ${batchId} is already ${batch.status}.`)
    const workspace = this.#workspaces.get(batchId)
    if (workspace) {
      for (const path of paths) {
        try {
          safe(this.#root, path)
        } catch {
          continue
        }
        workspace.includes.add(path)
      }
      return structuredClone(batch)
    }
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
    this.#workspaces.delete(batchId)
    this.#commitOrder.push(batchId)
    this.#evictCommitted()
    return structuredClone(batch)
  }

  #evictCommitted(): void {
    while (this.#commitOrder.length > COMMITTED_BATCH_LIMIT) {
      const evicted = this.#commitOrder.shift()!
      this.#batches.delete(evicted)
      this.#workspaces.delete(evicted)
    }
    const keepPayloads = new Set(this.#commitOrder.slice(-COMMITTED_PAYLOAD_LIMIT))
    for (const id of this.#commitOrder) {
      if (keepPayloads.has(id)) continue
      const batch = this.#batches.get(id)
      if (!batch) continue
      for (const entry of batch.entries) {
        delete entry.before_bytes_base64
        delete entry.after_bytes_base64
      }
    }
  }
}
