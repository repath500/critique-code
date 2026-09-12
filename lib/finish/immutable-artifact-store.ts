import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function readImmutableArtifact(path: string, label: string): Promise<string> {
  const metadata = await lstat(path)
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error(`${label} path is not a regular file.`)
  return readFile(path, 'utf8')
}

export async function publishImmutableArtifact(input: {
  directory: string
  file_name: string
  identity: string
  serialized: string
  label: string
}): Promise<void> {
  if (!/^[A-Za-z0-9._-]+\.json$/.test(input.file_name)) throw new Error(`Invalid ${input.label} artifact filename.`)
  if (!/^[A-Za-z0-9_-]+$/.test(input.identity)) throw new Error(`Invalid ${input.label} publication identity.`)
  await mkdir(input.directory, { recursive: true, mode: 0o700 })
  const path = join(input.directory, input.file_name)
  try {
    const existing = await readImmutableArtifact(path, input.label)
    if (existing !== input.serialized) throw new Error(`${input.label} identity already has different immutable content.`)
    return
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code !== 'ENOENT') throw error
  }

  const temporary = join(input.directory, `.${input.identity}-${randomUUID()}.tmp`)
  await writeFile(temporary, input.serialized, { mode: 0o600, flag: 'wx' })
  try {
    // link(2) fails with EEXIST instead of replacing a concurrently published
    // artifact. The temporary and final paths are on the same filesystem.
    await link(temporary, path)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code !== 'EEXIST') throw error
    const existing = await readImmutableArtifact(path, input.label)
    if (existing !== input.serialized) throw new Error(`${input.label} identity was concurrently published with different content.`)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}
