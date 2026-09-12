import { randomUUID } from 'node:crypto'
import { appendFile, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { critiqueEventSchema, type CritiqueEvent } from '@critique/protocol'
import {
  parseEvidenceRegistrySnapshot,
  type EvidenceRegistrySnapshot,
  type EvidenceRegistryStore,
} from './evidence-registry.ts'
import type { CritiqueEventSink } from './events.ts'

function assertSessionId(sessionId: string): string {
  if (!/^ses_[A-Za-z0-9_-]+$/.test(sessionId)) throw new Error('Invalid Critique session ID.')
  return sessionId
}

async function readOptional(path: string): Promise<string | null> {
  try {
    const metadata = await lstat(path)
    if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('Critique session data must be a regular file.')
    return await readFile(path, 'utf8')
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code === 'ENOENT') return null
    throw error
  }
}

/** Durable local Adapter for the registry and append-only content event stream. */
export class FileCritiqueSessionStore implements EvidenceRegistryStore, CritiqueEventSink {
  private readonly directory: string
  private readonly registryPath: string
  private readonly eventsPath: string
  private readonly operationsDirectory: string

  constructor(options: { rootDirectory: string; sessionId: string }) {
    const sessionId = assertSessionId(options.sessionId)
    this.directory = join(options.rootDirectory, sessionId)
    this.registryPath = join(this.directory, 'registry.json')
    this.eventsPath = join(this.directory, 'events.ndjson')
    this.operationsDirectory = join(this.directory, 'operations')
  }

  async load(sessionId: string): Promise<EvidenceRegistrySnapshot | null> {
    assertSessionId(sessionId)
    const raw = await readOptional(this.registryPath)
    if (raw === null) return null
    return parseEvidenceRegistrySnapshot(JSON.parse(raw) as unknown)
  }

  async save(snapshot: EvidenceRegistrySnapshot): Promise<void> {
    const parsed = parseEvidenceRegistrySnapshot(snapshot)
    const prior = await this.load(parsed.session_id)
    if (prior && parsed.revision < prior.revision) throw new Error('Cannot overwrite a newer evidence registry revision.')
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const temporary = join(this.directory, `.registry-${randomUUID()}.tmp`)
    await writeFile(temporary, `${JSON.stringify(parsed, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, this.registryPath)
  }

  async publish(eventInput: CritiqueEvent): Promise<void> {
    const event = critiqueEventSchema.parse(eventInput)
    const existing = await this.events()
    const prior = existing.find((item) => item.event_id === event.event_id)
    if (prior) {
      if (JSON.stringify(prior) !== JSON.stringify(event)) throw new Error(`Event ${event.event_id} was replayed with different data.`)
      return
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await appendFile(this.eventsPath, `${JSON.stringify(event)}\n`, { mode: 0o600 })
  }

  async events(options: { afterSequence?: number; runId?: string } = {}): Promise<CritiqueEvent[]> {
    const raw = await readOptional(this.eventsPath)
    if (raw === null) return []
    return raw.split(/\r?\n/)
      .filter(Boolean)
      .map((line) => critiqueEventSchema.parse(JSON.parse(line) as unknown))
      .filter((event) => !options.runId || event.run_id === options.runId)
      .filter((event) => options.afterSequence === undefined || event.sequence > options.afterSequence)
  }

  async loadOperationResult(requestId: string): Promise<unknown | null> {
    if (!/^req_[A-Za-z0-9_-]+$/.test(requestId)) throw new Error('Invalid Critique request ID.')
    const raw = await readOptional(join(this.operationsDirectory, `${requestId}.json`))
    return raw === null ? null : JSON.parse(raw) as unknown
  }

  async saveOperationResult(requestId: string, value: unknown): Promise<void> {
    if (!/^req_[A-Za-z0-9_-]+$/.test(requestId)) throw new Error('Invalid Critique request ID.')
    const serialized = `${JSON.stringify(value, null, 2)}\n`
    const path = join(this.operationsDirectory, `${requestId}.json`)
    const prior = await readOptional(path)
    if (prior !== null) {
      if (prior !== serialized) throw new Error(`Request ${requestId} already has a different terminal result.`)
      return
    }
    await mkdir(this.operationsDirectory, { recursive: true, mode: 0o700 })
    const temporary = join(this.operationsDirectory, `.${requestId}-${randomUUID()}.tmp`)
    await writeFile(temporary, serialized, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
  }
}
