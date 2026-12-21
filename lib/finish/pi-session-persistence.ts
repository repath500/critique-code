import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'

import type { PiKernelRole } from './pi-check-tool.ts'

/** Narrow structural view of Pi 1.10.0 `SessionManager` statics. */
export interface PiSessionManagerApi {
  inMemory(cwd?: string, options?: { id?: string; parentSession?: string }, entries?: unknown[]): unknown
  create?(cwd: string, sessionDir?: string, options?: { id?: string; parentSession?: string }): unknown
  open?(path: string, sessionDir?: string, cwdOverride?: string): unknown
  forkFrom?(sourcePath: string, targetCwd: string, sessionDir?: string, options?: { id?: string; parentSession?: string }): unknown
}

const INDEX_FILE = 'thread-index.json'
const MAX_SEGMENT = 80

export function piAuthorSessionDir(storeRoot: string): string {
  return join(storeRoot, 'pi-sessions')
}

export function sanitizeThreadId(threadId: string): string {
  const cleaned = String(threadId).replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^\.+/, '').slice(0, MAX_SEGMENT)
  return cleaned.length > 0 ? cleaned : '_'
}

function indexPath(storeRoot: string): string {
  return join(piAuthorSessionDir(storeRoot), INDEX_FILE)
}

function isContained(dir: string, file: string): boolean {
  const root = resolve(dir)
  const target = resolve(file)
  return target.startsWith(root + sep) && target !== root
}

function readIndexSync(storeRoot: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(indexPath(storeRoot), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

async function readIndex(storeRoot: string): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(indexPath(storeRoot), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => {})
}

async function writeIndex(storeRoot: string, index: Record<string, string>): Promise<void> {
  const dir = piAuthorSessionDir(storeRoot)
  await ensureDir(dir)
  const tmp = join(dir, `.${INDEX_FILE}.${process.pid}.${randomUUID()}.tmp`)
  await writeFile(tmp, JSON.stringify(index, null, 2), { mode: 0o600 })
  await rename(tmp, indexPath(storeRoot))
}

// Serialize index read-modify-write within this process.
let indexQueue: Promise<unknown> = Promise.resolve()
function withIndexLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = indexQueue.then(fn, fn)
  indexQueue = next.catch(() => {})
  return next
}

export function resolvePiSessionFile(storeRoot: string, threadId: string): string | undefined {
  const rel = readIndexSync(storeRoot)[sanitizeThreadId(threadId)]
  if (!rel || rel !== basename(rel) || rel === INDEX_FILE) return undefined
  const dir = piAuthorSessionDir(storeRoot)
  const file = join(dir, rel)
  if (!isContained(dir, file) || !existsSync(file)) return undefined
  return file
}

export async function recordPiSessionFile(storeRoot: string, threadId: string, sessionFile: string): Promise<void> {
  const name = basename(sessionFile)
  if (!name || name === INDEX_FILE || !name.endsWith('.jsonl')) {
    throw new Error('pi session file must be a .jsonl file')
  }
  await withIndexLock(async () => {
    const index = await readIndex(storeRoot)
    index[sanitizeThreadId(threadId)] = name
    await writeIndex(storeRoot, index)
  })
}

/** Copy a persisted session to a new thread with a fresh header id and `parentSession` link. */
export async function forkPiSessionFile(storeRoot: string, fromThreadId: string, toThreadId: string): Promise<string | undefined> {
  const source = resolvePiSessionFile(storeRoot, fromThreadId)
  if (!source) return undefined
  const lines = (await readFile(source, 'utf8')).split('\n')
  const headerIdx = lines.findIndex((l) => l.trim().length > 0)
  if (headerIdx < 0) return undefined
  let header: Record<string, unknown>
  try {
    header = JSON.parse(lines[headerIdx]!) as Record<string, unknown>
  } catch {
    return undefined
  }
  if (header.type !== 'session') return undefined
  const newId = randomUUID()
  const now = new Date()
  header.id = newId
  header.timestamp = now.toISOString()
  header.parentSession = source
  lines[headerIdx] = JSON.stringify(header)
  const dir = piAuthorSessionDir(storeRoot)
  const name = `${now.toISOString().replace(/[:.]/g, '-')}_${newId}.jsonl`
  const target = join(dir, name)
  await ensureDir(dir)
  await writeFile(target, lines.join('\n'), { mode: 0o600 })
  await recordPiSessionFile(storeRoot, toThreadId, target)
  return target
}

export async function createPiSessionManagerForRole(input: {
  sdkSessionManager: PiSessionManagerApi
  role: PiKernelRole
  workspace_root: string
  session_id: string
  persistence?: { store_root: string; thread_id: string; resume?: boolean }
}): Promise<{ sessionManager: unknown; sessionFile?: string; resumed: boolean }> {
  const { sdkSessionManager: sdk, role, workspace_root, session_id, persistence } = input
  const inMemory = () => ({
    sessionManager: sdk.inMemory(workspace_root, { id: session_id }),
    sessionFile: undefined,
    resumed: false,
  })
  // Security invariant: review roles never touch persisted author transcripts.
  if (role !== 'author' || !persistence) return inMemory()
  if (typeof sdk.create !== 'function' || typeof sdk.open !== 'function') return inMemory()

  const sessionDir = piAuthorSessionDir(persistence.store_root)
  await ensureDir(sessionDir)

  if (persistence.resume !== false) {
    const existing = resolvePiSessionFile(persistence.store_root, persistence.thread_id)
    if (existing) {
      const sessionManager = sdk.open(existing, sessionDir)
      return { sessionManager, sessionFile: existing, resumed: true }
    }
  }

  const sessionManager = sdk.create(workspace_root, sessionDir, { id: session_id })
  const file = (sessionManager as { getSessionFile?: () => string | undefined } | undefined)?.getSessionFile?.()
  if (typeof file === 'string' && file.length > 0 && isContained(sessionDir, file)) {
    await recordPiSessionFile(persistence.store_root, persistence.thread_id, file)
    return { sessionManager, sessionFile: file, resumed: false }
  }
  return { sessionManager, sessionFile: undefined, resumed: false }
}
