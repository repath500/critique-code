import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import { GitRepositoryFileInventory, type RepositoryFileInventory } from './repository-capability-scanner.ts'

export type RepositorySourceDescriptor = {
  path: string
  content_digest: `sha256:${string}`
  bytes: number
}

export interface RepositorySourceAdapter {
  list(repositoryRoot: string, options?: { intent?: string }): Promise<RepositorySourceDescriptor[]>
  read(repositoryRoot: string, descriptor: RepositorySourceDescriptor): Promise<string>
}

export type LocalRepositorySourceOptions = {
  inventory?: RepositoryFileInventory
  max_files?: number
  max_file_bytes?: number
  max_total_bytes?: number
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

  constructor(options: LocalRepositorySourceOptions = {}) {
    this.#inventory = options.inventory ?? new GitRepositoryFileInventory()
    this.#maxFiles = Math.max(1, Math.min(options.max_files ?? 100_000, 500_000))
    this.#maxFileBytes = Math.max(1_024, Math.min(options.max_file_bytes ?? 2_000_000, 20_000_000))
    this.#maxTotalBytes = Math.max(this.#maxFileBytes, Math.min(options.max_total_bytes ?? 500_000_000, 5_000_000_000))
  }

  async list(repositoryRoot: string, options?: { intent?: string }): Promise<RepositorySourceDescriptor[]> {
    const root = await realpath(repositoryRoot)
    const paths = [...new Set((await this.#inventory.list(root, options)).map(safePath))].sort()
    if (paths.length > this.#maxFiles) throw new Error(`Repository source inventory exceeds ${this.#maxFiles} files.`)
    const descriptors: RepositorySourceDescriptor[] = []
    let totalBytes = 0
    for (const path of paths) {
      const target = await realpath(resolve(root, path))
      if (!within(root, target)) throw new Error(`Repository source path ${path} escapes through a symlink.`)
      const metadata = await stat(target)
      if (!metadata.isFile()) continue
      if (metadata.size > this.#maxFileBytes) continue
      totalBytes += metadata.size
      if (totalBytes > this.#maxTotalBytes) throw new Error(`Repository source inventory exceeds ${this.#maxTotalBytes} bytes.`)
      const content = await readFile(target)
      descriptors.push({ path, content_digest: digest(content), bytes: content.byteLength })
    }
    return descriptors
  }

  async read(repositoryRoot: string, descriptor: RepositorySourceDescriptor): Promise<string> {
    const root = await realpath(repositoryRoot)
    const target = await realpath(resolve(root, safePath(descriptor.path)))
    if (!within(root, target)) throw new Error(`Repository source path ${descriptor.path} escapes through a symlink.`)
    const content = await readFile(target)
    if (content.byteLength !== descriptor.bytes || digest(content) !== descriptor.content_digest) {
      throw new Error(`Repository source ${descriptor.path} changed during intelligence indexing.`)
    }
    return content.toString('utf8')
  }
}
