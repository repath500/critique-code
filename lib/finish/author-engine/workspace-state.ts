import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { ChangeCapsule } from '../../change-capsule/index.ts'
import { buildWorkingTreeCapsule } from '../../change-capsule/index.ts'

/**
 * The author boundary treats the repository as an observed resource.  Pi can
 * request an operation, but the controller records the state before and after
 * that operation and never trusts a tool's claimed mutation list.
 */
export type AuthorWorkspaceState = {
  digest: `sha256:${string}`
  changed_paths: string[]
  candidate_sha: string
  captured_at: string
  /** Digests of paths dirty relative to the repository base at capture time.
   * This lets the boundary distinguish a pre-existing dirty file that stayed
   * unchanged from a file actually touched by an author operation. */
  path_digests?: Record<string, `sha256:${string}` | null>
}

export type AuthorMutationSource =
  | 'author_write'
  | 'author_exec'
  | 'repair_apply'
  | 'undo'
  | 'rollback'
  | 'external'
  | 'candidate_apply'
  | 'sidecar_apply'

export type AuthorWorkspaceObservation = {
  source: AuthorMutationSource
  before: AuthorWorkspaceState
  after: AuthorWorkspaceState
  changed: boolean
  changed_paths: string[]
}

export function workspaceStateFromCapsule(capsule: ChangeCapsule, capturedAt = new Date().toISOString()): AuthorWorkspaceState {
  const pathDigests: Record<string, `sha256:${string}` | null> = {}
  for (const file of capsule.untracked_files) pathDigests[file.path] = file.digest
  return {
    digest: capsule.digest,
    changed_paths: [...new Set(capsule.changed_paths)].sort(),
    candidate_sha: capsule.candidate_sha,
    captured_at: capturedAt,
    ...(Object.keys(pathDigests).length > 0 ? { path_digests: pathDigests } : {}),
  }
}

export function workspaceStateChanged(before: AuthorWorkspaceState, after: AuthorWorkspaceState): boolean {
  return before.digest !== after.digest
}

export function workspacePathDelta(before: AuthorWorkspaceState, after: AuthorWorkspaceState): string[] {
  const beforeDigests = before.path_digests
  const afterDigests = after.path_digests
  if (!beforeDigests && !afterDigests) {
    // Backwards-compatible fallback for persisted/test fixtures that predate
    // per-path digests. It is deliberately conservative: unknown paths are
    // treated as changed rather than silently losing a mutation.
    return [...new Set([...before.changed_paths, ...after.changed_paths])].sort()
  }
  const paths = new Set([...before.changed_paths, ...after.changed_paths, ...Object.keys(beforeDigests ?? {}), ...Object.keys(afterDigests ?? {})])
  return [...paths].filter((path) => {
    const beforeKnown = beforeDigests ? Object.prototype.hasOwnProperty.call(beforeDigests, path) : false
    const afterKnown = afterDigests ? Object.prototype.hasOwnProperty.call(afterDigests, path) : false
    if (beforeKnown && afterKnown) return beforeDigests![path] !== afterDigests![path]
    if (beforeKnown !== afterKnown) return true
    return before.changed_paths.includes(path) || after.changed_paths.includes(path)
  }).sort()
}

export async function captureAuthorWorkspaceSnapshot(repositoryRoot: string, now = () => new Date()): Promise<{ state: AuthorWorkspaceState; capsule: ChangeCapsule }> {
  const capsule = await buildWorkingTreeCapsule({ repositoryRoot })
  const state = workspaceStateFromCapsule(capsule, now().toISOString())
  const pathDigests: Record<string, `sha256:${string}` | null> = { ...(state.path_digests ?? {}) }
  for (const path of capsule.changed_paths) {
    if (Object.prototype.hasOwnProperty.call(pathDigests, path)) continue
    const target = resolve(repositoryRoot, path)
    try {
      const metadata = await lstat(target)
      if (!metadata.isFile() || metadata.isSymbolicLink()) {
        pathDigests[path] = null
        continue
      }
      const content = await readFile(target)
      pathDigests[path] = `sha256:${createHash('sha256').update(content).digest('hex')}`
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') pathDigests[path] = null
      else throw error
    }
  }
  return { state: { ...state, path_digests: pathDigests }, capsule }
}

export async function captureAuthorWorkspaceState(repositoryRoot: string, now = () => new Date()): Promise<AuthorWorkspaceState> {
  return (await captureAuthorWorkspaceSnapshot(repositoryRoot, now)).state
}

export type AuthorWorkspaceBoundaryOptions = {
  repository_root: string
  now?: () => Date
  on_observation?: (observation: AuthorWorkspaceObservation) => void | Promise<void>
}

/** Single live workspace/mutation boundary used by the author controller. */
export class AuthorWorkspaceBoundary {
  readonly #repositoryRoot: string
  readonly #now: () => Date
  readonly #onObservation?: AuthorWorkspaceBoundaryOptions['on_observation']
  #state: AuthorWorkspaceState | undefined
  #initial: AuthorWorkspaceState | undefined
  #capsule: ChangeCapsule | undefined
  #initialCapsule: ChangeCapsule | undefined
  #sequence = 0
  #tail: Promise<void> = Promise.resolve()
  readonly #mutationPaths = new Set<string>()
  #pendingObservation: AuthorWorkspaceObservation | undefined

  constructor(options: AuthorWorkspaceBoundaryOptions) {
    this.#repositoryRoot = options.repository_root
    this.#now = options.now ?? (() => new Date())
    this.#onObservation = options.on_observation
  }

  state(): AuthorWorkspaceState | undefined {
    return this.#state ? structuredClone(this.#state) : undefined
  }

  initialState(): AuthorWorkspaceState | undefined {
    return this.#initial ? structuredClone(this.#initial) : undefined
  }

  /** Capsule metadata captured in the same epoch as `initialState()`. It is
   * exposed read-only so repository intelligence, differential checks, and
   * artifacts never need a second baseline capture. */
  initialCapsule(): ChangeCapsule | undefined {
    return this.#initialCapsule ? structuredClone(this.#initialCapsule) : undefined
  }

  capsule(): ChangeCapsule | undefined {
    return this.#capsule ? structuredClone(this.#capsule) : undefined
  }

  initialChangedPaths(): string[] {
    return [...(this.#initial?.changed_paths ?? [])].sort()
  }

  mutationPaths(): string[] { return [...this.#mutationPaths].sort() }
  sequence(): number { return this.#sequence }

  /** Downstream ledgers are acknowledged separately from the filesystem
   * capture. If one consumer fails, retain the immutable observation and retry
   * it before accepting another operation; this prevents the boundary and a
   * partially-updated coordinator from drifting onto different epochs. */
  private async acknowledge(observation: AuthorWorkspaceObservation): Promise<void> {
    if (!observation.changed) return
    try {
      await this.#onObservation?.(structuredClone(observation))
      if (this.#pendingObservation?.after.digest === observation.after.digest) this.#pendingObservation = undefined
    } catch (error) {
      this.#pendingObservation = structuredClone(observation)
      throw error
    }
  }

  private async flushPending(): Promise<void> {
    if (!this.#pendingObservation) return
    await this.acknowledge(this.#pendingObservation)
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const prior = this.#tail
    let release!: () => void
    this.#tail = new Promise<void>((resolve) => { release = resolve })
    await prior
    try {
      return await operation()
    } finally {
      release()
    }
  }

  async initialize(): Promise<AuthorWorkspaceState> {
    return this.exclusive(async () => {
      if (this.#state) return structuredClone(this.#state)
      const captured = await captureAuthorWorkspaceSnapshot(this.#repositoryRoot, this.#now)
      this.#state = captured.state
      this.#capsule = captured.capsule
      this.#initial = structuredClone(this.#state)
      this.#initialCapsule = structuredClone(captured.capsule)
      return structuredClone(this.#state)
    })
  }

  async reconcile(source: AuthorMutationSource = 'external'): Promise<AuthorWorkspaceObservation | undefined> {
    return this.exclusive(async () => {
      await this.flushPending()
      const captured = await captureAuthorWorkspaceSnapshot(this.#repositoryRoot, this.#now)
      const after = captured.state
      this.#capsule = captured.capsule
      const before = this.#state ?? after
      const observation: AuthorWorkspaceObservation = {
        source,
        before: structuredClone(before),
        after: structuredClone(after),
        changed: workspaceStateChanged(before, after),
        changed_paths: workspacePathDelta(before, after),
      }
      this.#state = after
      if (observation.changed) {
        this.#sequence += 1
        if (source !== 'external') for (const path of observation.changed_paths) this.#mutationPaths.add(path)
        await this.acknowledge(observation)
      }
      return observation
    })
  }

  async observe<T>(source: AuthorMutationSource, operation: () => Promise<T>): Promise<{ result: T; observation: AuthorWorkspaceObservation }> {
    return this.exclusive(async () => {
      await this.flushPending()
      const initialCapture = this.#state ? undefined : await captureAuthorWorkspaceSnapshot(this.#repositoryRoot, this.#now)
      const before = this.#state ?? initialCapture!.state
      if (!this.#state) {
        this.#state = before
        this.#capsule = initialCapture!.capsule
        this.#initial = structuredClone(before)
        this.#initialCapsule = structuredClone(initialCapture!.capsule)
      }
      // Capture in a finally block: approved commands and CAS writes can throw
      // after changing the filesystem. A rejected operation must still
      // invalidate proofs and attribute the real delta to the mutation source.
      let result!: T
      let operationError: unknown
      let operationFailed = false
      try {
        result = await operation()
      } catch (error) {
        operationError = error
        operationFailed = true
      }
      const captured = await captureAuthorWorkspaceSnapshot(this.#repositoryRoot, this.#now)
      const after = captured.state
      this.#capsule = captured.capsule
      const observation: AuthorWorkspaceObservation = {
        source,
        before: structuredClone(before),
        after: structuredClone(after),
        changed: workspaceStateChanged(before, after),
        changed_paths: workspacePathDelta(before, after),
      }
      this.#state = after
      if (observation.changed) {
        this.#sequence += 1
        if (source !== 'external') for (const path of observation.changed_paths) this.#mutationPaths.add(path)
        await this.acknowledge(observation)
      }
      if (operationFailed) throw operationError
      return { result, observation }
    })
  }
}
