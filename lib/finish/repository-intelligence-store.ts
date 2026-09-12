import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  repositoryIntelligenceSnapshotSchema,
  type RepositoryIntelligenceSnapshot,
} from '@critique/protocol'

export interface RepositoryIntelligenceStore {
  loadLatest(repositoryKey: string): Promise<RepositoryIntelligenceSnapshot | undefined>
  save(snapshot: RepositoryIntelligenceSnapshot): Promise<void>
}

function safeRepositoryKey(value: string): string {
  if (!/^repo_[a-f0-9]{24}$/.test(value)) throw new Error('Invalid repository intelligence key.')
  return value
}

/** Atomic filesystem Adapter suitable for local caches and mounted cloud volumes. */
export class FileRepositoryIntelligenceStore implements RepositoryIntelligenceStore {
  readonly root: string
  constructor(root: string) { this.root = root }

  async loadLatest(repositoryKey: string): Promise<RepositoryIntelligenceSnapshot | undefined> {
    const directory = join(this.root, safeRepositoryKey(repositoryKey))
    try {
      const pointer = JSON.parse(await readFile(join(directory, 'latest.json'), 'utf8')) as { snapshot_digest?: unknown }
      if (typeof pointer.snapshot_digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(pointer.snapshot_digest)) {
        throw new Error('Repository intelligence latest pointer is malformed.')
      }
      return repositoryIntelligenceSnapshotSchema.parse(JSON.parse(
        await readFile(join(directory, `${pointer.snapshot_digest.slice(7)}.json`), 'utf8'),
      ))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  async save(input: RepositoryIntelligenceSnapshot): Promise<void> {
    const snapshot = repositoryIntelligenceSnapshotSchema.parse(input)
    const directory = join(this.root, safeRepositoryKey(snapshot.repository_key))
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const identity = snapshot.snapshot_digest.slice(7)
    const snapshotPath = join(directory, `${identity}.json`)
    const snapshotTemporary = join(directory, `.${identity}.${process.pid}.tmp`)
    const pointerTemporary = join(directory, `.latest.${process.pid}.tmp`)
    await writeFile(snapshotTemporary, `${JSON.stringify(snapshot)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(snapshotTemporary, snapshotPath)
    await writeFile(pointerTemporary, `${JSON.stringify({ snapshot_digest: snapshot.snapshot_digest })}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(pointerTemporary, join(directory, 'latest.json'))
  }
}

export class MemoryRepositoryIntelligenceStore implements RepositoryIntelligenceStore {
  readonly #latest = new Map<string, RepositoryIntelligenceSnapshot>()
  async loadLatest(repositoryKey: string): Promise<RepositoryIntelligenceSnapshot | undefined> {
    const snapshot = this.#latest.get(repositoryKey)
    return snapshot ? structuredClone(snapshot) : undefined
  }
  async save(input: RepositoryIntelligenceSnapshot): Promise<void> {
    const snapshot = repositoryIntelligenceSnapshotSchema.parse(input)
    this.#latest.set(snapshot.repository_key, structuredClone(snapshot))
  }
}
