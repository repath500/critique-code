import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const CRITIQUE_CODE_SITE_ONLINE_MS = 25_000
export const CRITIQUE_CODE_SITE_OFFER_TTL_MS = 10 * 60_000
export const CRITIQUE_CODE_SITE_EVENT_CAP = 400
export const CRITIQUE_CODE_SITE_COMMAND_CAP = 40
export const CRITIQUE_CODE_SITE_COMMAND_TTL_MS = 10 * 60_000
export const CRITIQUE_CODE_SITE_APPROVAL_TTL_MS = 5 * 60_000
export const CRITIQUE_CODE_SITE_RECEIPT_CAP = 200
export const CRITIQUE_CODE_SITE_EVENT_ID_CAP = 600
export const CRITIQUE_CODE_SITE_LEGACY_PROTOCOL_VERSION = 1 as const
export const CRITIQUE_CODE_SITE_PROTOCOL_VERSION = 2 as const
export const CRITIQUE_CODE_AGENT_TOKEN_PREFIX = 'cca_'

const OFFER_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'

export type CritiqueCodeSiteAgentStatus = 'offering' | 'online' | 'offline'

export const CRITIQUE_CODE_SITE_COMMAND_KINDS = [
  'prompt',
  'steer',
  'exec',
  'interrupt',
  'review',
  'repair',
  'diff',
  'model',
  'thinking',
  'new_session',
] as const

export type CritiqueCodeSiteCommandKind = (typeof CRITIQUE_CODE_SITE_COMMAND_KINDS)[number]

const COMMAND_KIND_SET = new Set<string>(CRITIQUE_CODE_SITE_COMMAND_KINDS)

export const CRITIQUE_CODE_SITE_COMMAND_STATES = [
  'queued',
  'accepted',
  'started',
  'completed',
  'rejected',
  'expired',
  'uncertain',
] as const

export type CritiqueCodeSiteCommandState = (typeof CRITIQUE_CODE_SITE_COMMAND_STATES)[number]
export type CritiqueCodeSiteCommandAckState = Exclude<CritiqueCodeSiteCommandState, 'queued'>

const COMMAND_ACK_STATE_SET = new Set<string>(
  CRITIQUE_CODE_SITE_COMMAND_STATES.filter((state) => state !== 'queued'),
)
const COMMAND_STATE_SET = new Set<string>(CRITIQUE_CODE_SITE_COMMAND_STATES)

export type CritiqueCodeSiteCommand = {
  id: string
  kind: CritiqueCodeSiteCommandKind
  payload: Record<string, unknown>
  createdAt: string
  payloadDigest?: string
  idempotencyKey?: string
  actor?: string
  sessionEpoch?: number
  expiresAt?: string
  state?: CritiqueCodeSiteCommandState
}

export type CritiqueCodeSiteCommandAck = {
  id: string
  status: CritiqueCodeSiteCommandAckState
  payloadDigest?: string
  reason?: string
  result?: Record<string, unknown>
  at?: string
}

export type CritiqueCodeSiteCommandReceipt = {
  id: string
  status: CritiqueCodeSiteCommandAckState
  payloadDigest?: string
  reason?: string
  result?: Record<string, unknown>
  updatedAt: string
}

export type CritiqueCodeSiteEvent = {
  seq: number
  type: string
  payload: Record<string, unknown>
  createdAt: string
  eventId?: string
}

export type CritiqueCodeAgentMailbox = {
  nextSeq: number
  commands: CritiqueCodeSiteCommand[]
  events: CritiqueCodeSiteEvent[]
  sessionEpoch?: number
  droppedEvents?: number
  seenEventIds?: string[]
  commandReceipts?: Record<string, CritiqueCodeSiteCommandReceipt>
  idempotencyIndex?: Record<string, { commandId: string; payloadDigest: string }>
}

export type CritiqueCodeAgentRecord = {
  id: string
  userId: string
  hostname: string
  repository: string
  cwd: string
  offerCodeHash: string | null
  offerExpiresAt: Date | null
  agentTokenHash: string | null
  status: string
  snapshot: unknown
  mailbox: CritiqueCodeAgentMailbox
  lastSeenAt: Date
  createdAt: Date
  updatedAt: Date
}

export type CritiqueCodeAgentSummaryRecord = Omit<CritiqueCodeAgentRecord, 'mailbox'>

export type CritiqueCodeSiteStoreTransactionResult<T> = {
  result: T
  patch?: Partial<CritiqueCodeAgentRecord>
}

export type CritiqueCodeSiteStore = {
  insert(row: CritiqueCodeAgentRecord): Promise<void>
  update(id: string, patch: Partial<CritiqueCodeAgentRecord>): Promise<CritiqueCodeAgentRecord | null>
  findById(id: string): Promise<CritiqueCodeAgentRecord | null>
  findByOfferHash(hash: string): Promise<CritiqueCodeAgentRecord | null>
  findByTokenHash(hash: string): Promise<CritiqueCodeAgentRecord | null>
  findByUserHostCwd(userId: string, hostname: string, cwd: string): Promise<CritiqueCodeAgentRecord | null>
  listByUser(userId: string): Promise<CritiqueCodeAgentRecord[]>
  listSummariesByUser?(userId: string): Promise<CritiqueCodeAgentSummaryRecord[]>
  deleteUnclaimedOffersByUser?(userId: string): Promise<void>
  delete(id: string, userId: string): Promise<boolean>
  transact?<T>(
    id: string,
    fn: (row: CritiqueCodeAgentRecord | null) => Promise<CritiqueCodeSiteStoreTransactionResult<T>>,
  ): Promise<T>
}

export type CritiqueCodeSiteAgentView = {
  id: string
  hostname: string
  repository: string
  cwd: string
  status: CritiqueCodeSiteAgentStatus
  lastSeenAt: string
  snapshot: Record<string, unknown> | null
}

export function hashCritiqueCodeSiteSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item))
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      const next = record[key]
      if (next !== undefined) out[key] = canonicalizeValue(next)
    }
    return out
  }
  return undefined
}

export function hashCritiqueCodeCommandPayload(
  kind: CritiqueCodeSiteCommandKind,
  payload: Record<string, unknown>,
): string {
  const canonical = JSON.stringify({ kind, payload: canonicalizeValue(payload) })
  return createHash('sha256').update(canonical).digest('hex')
}

export function normalizeCritiqueCodeOfferCode(value: string): string {
  return value.toUpperCase().replace(/[^2-9A-HJ-NP-TV-Z]/g, '')
}

export function formatCritiqueCodeOfferCode(normalized: string): string {
  const compact = normalizeCritiqueCodeOfferCode(normalized)
  if (compact.length !== 8) return compact
  return `${compact.slice(0, 4)}-${compact.slice(4)}`
}

export function createCritiqueCodeOfferCode(random: () => number = Math.random): { code: string; hash: string } {
  let compact = ''
  for (let i = 0; i < 8; i += 1) {
    compact += OFFER_ALPHABET[Math.floor(random() * OFFER_ALPHABET.length)]!
  }
  return {
    code: formatCritiqueCodeOfferCode(compact),
    hash: hashCritiqueCodeSiteSecret(compact),
  }
}

export function createCritiqueCodeAgentToken(): { token: string; hash: string } {
  const token = `${CRITIQUE_CODE_AGENT_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`
  return { token, hash: hashCritiqueCodeSiteSecret(token) }
}

const normalizedMailboxes = new WeakSet<CritiqueCodeAgentMailbox>()
const monotonicEventArrays = new WeakSet<CritiqueCodeSiteEvent[]>()

function isMonotonicEvents(events: readonly CritiqueCodeSiteEvent[]): boolean {
  for (let i = 1; i < events.length; i += 1) {
    if (events[i]!.seq < events[i - 1]!.seq) return false
  }
  return true
}

function markNormalizedMailbox(mailbox: CritiqueCodeAgentMailbox, monotonic = isMonotonicEvents(mailbox.events)): CritiqueCodeAgentMailbox {
  normalizedMailboxes.add(mailbox)
  if (monotonic) monotonicEventArrays.add(mailbox.events)
  return mailbox
}

export function emptyCritiqueCodeMailbox(): CritiqueCodeAgentMailbox {
  return markNormalizedMailbox({
    nextSeq: 1,
    commands: [],
    events: [],
    sessionEpoch: 1,
    droppedEvents: 0,
    seenEventIds: [],
    commandReceipts: {},
    idempotencyIndex: {},
  }, true)
}

function parseSessionEpoch(value: unknown): number {
  const num = Number(value)
  return Number.isInteger(num) && num >= 1 ? num : 1
}

function parseDroppedEvents(value: unknown): number {
  const num = Number(value)
  return Number.isInteger(num) && num >= 0 ? num : 0
}

function parseReceipts(value: unknown): Record<string, CritiqueCodeSiteCommandReceipt> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, CritiqueCodeSiteCommandReceipt> = {}
  const entries = Object.entries(value as Record<string, unknown>)
  for (const [id, raw] of entries.slice(-CRITIQUE_CODE_SITE_RECEIPT_CAP)) {
    if (!id || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const rec = raw as Record<string, unknown>
    if (typeof rec.status !== 'string' || !COMMAND_ACK_STATE_SET.has(rec.status)) continue
    out[id] = {
      id,
      status: rec.status as CritiqueCodeSiteCommandAckState,
      ...(typeof rec.payloadDigest === 'string' && rec.payloadDigest ? { payloadDigest: rec.payloadDigest } : {}),
      ...(typeof rec.reason === 'string' && rec.reason ? { reason: rec.reason.slice(0, 300) } : {}),
      ...(rec.result && typeof rec.result === 'object' && !Array.isArray(rec.result)
        ? { result: rec.result as Record<string, unknown> }
        : {}),
      updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date(0).toISOString(),
    }
  }
  return out
}

function parseIdempotencyIndex(value: unknown): Record<string, { commandId: string; payloadDigest: string }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, { commandId: string; payloadDigest: string }> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(-CRITIQUE_CODE_SITE_RECEIPT_CAP)) {
    if (!key || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const rec = raw as Record<string, unknown>
    if (typeof rec.commandId !== 'string' || !rec.commandId) continue
    if (typeof rec.payloadDigest !== 'string' || !rec.payloadDigest) continue
    out[key] = { commandId: rec.commandId, payloadDigest: rec.payloadDigest }
  }
  return out
}

export function parseCritiqueCodeMailbox(value: unknown): CritiqueCodeAgentMailbox {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyCritiqueCodeMailbox()
  const raw = value as Record<string, unknown>
  const nextSeq = Number(raw.nextSeq)
  const commands = Array.isArray(raw.commands) ? raw.commands.flatMap(parseCommand) : []
  const events = Array.isArray(raw.events) ? raw.events.flatMap(parseEvent) : []
  const cappedEvents = events.slice(-CRITIQUE_CODE_SITE_EVENT_CAP)
  const computedNextSeq = Number.isInteger(nextSeq) && nextSeq > 0
    ? nextSeq
    : events.reduce((max, event) => Math.max(max, event.seq + 1), 1)
  const seenEventIds = Array.isArray(raw.seenEventIds)
    ? raw.seenEventIds.filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 128).slice(-CRITIQUE_CODE_SITE_EVENT_ID_CAP)
    : []
  return markNormalizedMailbox({
    nextSeq: computedNextSeq,
    commands: commands.slice(-CRITIQUE_CODE_SITE_COMMAND_CAP),
    events: cappedEvents,
    sessionEpoch: parseSessionEpoch(raw.sessionEpoch),
    droppedEvents: parseDroppedEvents(raw.droppedEvents),
    seenEventIds,
    commandReceipts: parseReceipts(raw.commandReceipts),
    idempotencyIndex: parseIdempotencyIndex(raw.idempotencyIndex),
  })
}

function ensureCritiqueCodeMailbox(value: unknown, cloneForMutation: boolean): CritiqueCodeAgentMailbox {
  if (value && typeof value === 'object' && !Array.isArray(value) && normalizedMailboxes.has(value as CritiqueCodeAgentMailbox)) {
    const existing = value as CritiqueCodeAgentMailbox
    if (!cloneForMutation) return existing
    const events = existing.events.slice()
    return markNormalizedMailbox({
      nextSeq: existing.nextSeq,
      commands: existing.commands.slice(),
      events,
      sessionEpoch: existing.sessionEpoch ?? 1,
      droppedEvents: existing.droppedEvents ?? 0,
      seenEventIds: existing.seenEventIds ? existing.seenEventIds.slice() : [],
      commandReceipts: existing.commandReceipts ? { ...existing.commandReceipts } : {},
      idempotencyIndex: existing.idempotencyIndex ? { ...existing.idempotencyIndex } : {},
    }, monotonicEventArrays.has(existing.events))
  }
  return parseCritiqueCodeMailbox(value)
}

function eventsAfterSeq(events: CritiqueCodeSiteEvent[], after: number): CritiqueCodeSiteEvent[] {
  const len = events.length
  if (len === 0) return []
  if (monotonicEventArrays.has(events)) {
    if (events[len - 1]!.seq <= after) return []
    if (events[0]!.seq > after) return events.slice()
    let lo = 0
    let hi = len - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (events[mid]!.seq <= after) lo = mid + 1
      else hi = mid
    }
    return events.slice(lo)
  }
  return events.filter((event) => event.seq > after)
}

function recordReceipt(
  mailbox: CritiqueCodeAgentMailbox,
  receipt: CritiqueCodeSiteCommandReceipt,
): void {
  const receipts = mailbox.commandReceipts ?? (mailbox.commandReceipts = {})
  delete receipts[receipt.id]
  receipts[receipt.id] = receipt
  const keys = Object.keys(receipts)
  if (keys.length > CRITIQUE_CODE_SITE_RECEIPT_CAP) {
    for (const staleKey of keys.slice(0, keys.length - CRITIQUE_CODE_SITE_RECEIPT_CAP)) {
      delete receipts[staleKey]
    }
  }
}

function recordIdempotencyKey(
  mailbox: CritiqueCodeAgentMailbox,
  key: string,
  entry: { commandId: string; payloadDigest: string },
): void {
  const index = mailbox.idempotencyIndex ?? (mailbox.idempotencyIndex = {})
  delete index[key]
  index[key] = entry
  const keys = Object.keys(index)
  if (keys.length > CRITIQUE_CODE_SITE_RECEIPT_CAP) {
    for (const staleKey of keys.slice(0, keys.length - CRITIQUE_CODE_SITE_RECEIPT_CAP)) {
      delete index[staleKey]
    }
  }
}

function pruneExpiredCommands(mailbox: CritiqueCodeAgentMailbox, now: Date): number {
  const nowMs = now.getTime()
  const nowIso = now.toISOString()
  let expired = 0
  const kept: CritiqueCodeSiteCommand[] = []
  for (const command of mailbox.commands) {
    const expiresMs = command.expiresAt ? Date.parse(command.expiresAt) : NaN
    if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
      expired += 1
      recordReceipt(mailbox, {
        id: command.id,
        status: 'expired',
        ...(command.payloadDigest ? { payloadDigest: command.payloadDigest } : {}),
        reason: 'Command expired before host acceptance.',
        updatedAt: nowIso,
      })
      continue
    }
    kept.push(command)
  }
  if (expired > 0) mailbox.commands = kept
  return expired
}

function expirePendingApprovalsForEpochChange(
  mailbox: CritiqueCodeAgentMailbox,
  now: Date,
  reason: string,
): void {
  const nowIso = now.toISOString()
  const kept: CritiqueCodeSiteCommand[] = []
  for (const command of mailbox.commands) {
    if (command.kind === 'exec') {
      recordReceipt(mailbox, {
        id: command.id,
        status: 'expired',
        ...(command.payloadDigest ? { payloadDigest: command.payloadDigest } : {}),
        reason,
        updatedAt: nowIso,
      })
      continue
    }
    kept.push(command)
  }
  mailbox.commands = kept
}

async function withStoreTransaction<T>(
  store: CritiqueCodeSiteStore,
  id: string,
  fn: (row: CritiqueCodeAgentRecord | null) => Promise<CritiqueCodeSiteStoreTransactionResult<T>>,
): Promise<T> {
  if (store.transact) {
    return store.transact(id, fn)
  }
  const current = await store.findById(id)
  const { result, patch } = await fn(current)
  if (current && patch) {
    await store.update(id, patch)
  }
  return result
}

export function critiqueCodeSiteAgentStatus(row: CritiqueCodeAgentSummaryRecord, now: Date = new Date()): CritiqueCodeSiteAgentStatus {
  if (row.offerCodeHash && (!row.hostname || row.status === 'offering')) {
    if (row.offerExpiresAt && row.offerExpiresAt.getTime() <= now.getTime()) return 'offline'
    return 'offering'
  }
  if (row.status === 'offline') return 'offline'
  if (now.getTime() - row.lastSeenAt.getTime() <= CRITIQUE_CODE_SITE_ONLINE_MS) return 'online'
  return 'offline'
}

export function viewCritiqueCodeSiteAgent(row: CritiqueCodeAgentSummaryRecord, now: Date = new Date()): CritiqueCodeSiteAgentView {
  const snapshot = row.snapshot && typeof row.snapshot === 'object' && !Array.isArray(row.snapshot)
    ? row.snapshot as Record<string, unknown>
    : null
  return {
    id: row.id,
    hostname: row.hostname,
    repository: row.repository,
    cwd: row.cwd,
    status: critiqueCodeSiteAgentStatus(row, now),
    lastSeenAt: row.lastSeenAt.toISOString(),
    snapshot,
  }
}

export function createMemoryCritiqueCodeSiteStore(): CritiqueCodeSiteStore {
  const rows = new Map<string, CritiqueCodeAgentRecord>()
  const locks = new Map<string, Promise<void>>()

  const cloneSummary = (row: CritiqueCodeAgentRecord): CritiqueCodeAgentSummaryRecord => ({
    id: row.id,
    userId: row.userId,
    hostname: row.hostname,
    repository: row.repository,
    cwd: row.cwd,
    offerCodeHash: row.offerCodeHash,
    offerExpiresAt: row.offerExpiresAt ? new Date(row.offerExpiresAt) : null,
    agentTokenHash: row.agentTokenHash,
    status: row.status,
    snapshot: row.snapshot,
    lastSeenAt: new Date(row.lastSeenAt),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  })
  const cloneMailbox = (source: CritiqueCodeAgentMailbox): CritiqueCodeAgentMailbox => {
    const events = source.events.map((item) => ({ ...item, payload: { ...item.payload } }))
    const receipts: Record<string, CritiqueCodeSiteCommandReceipt> = {}
    if (source.commandReceipts) {
      for (const [k, v] of Object.entries(source.commandReceipts)) {
        receipts[k] = { ...v, ...(v.result ? { result: { ...v.result } } : {}) }
      }
    }
    const idempotencyIndex: Record<string, { commandId: string; payloadDigest: string }> = {}
    if (source.idempotencyIndex) {
      for (const [k, v] of Object.entries(source.idempotencyIndex)) {
        idempotencyIndex[k] = { ...v }
      }
    }
    const mailbox: CritiqueCodeAgentMailbox = {
      nextSeq: source.nextSeq,
      commands: source.commands.map((item) => ({ ...item, payload: { ...item.payload } })),
      events,
      sessionEpoch: source.sessionEpoch ?? 1,
      droppedEvents: source.droppedEvents ?? 0,
      seenEventIds: source.seenEventIds ? source.seenEventIds.slice() : [],
      commandReceipts: receipts,
      idempotencyIndex,
    }
    if (normalizedMailboxes.has(source)) {
      markNormalizedMailbox(mailbox, monotonicEventArrays.has(source.events))
    }
    return mailbox
  }
  const clone = (row: CritiqueCodeAgentRecord): CritiqueCodeAgentRecord => ({
    ...cloneSummary(row),
    mailbox: cloneMailbox(row.mailbox),
  })

  const runExclusive = async <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const previous = locks.get(id) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    const chained = previous.then(() => current)
    locks.set(id, chained)
    await previous
    try {
      return await work()
    } finally {
      release()
      if (locks.get(id) === chained) {
        locks.delete(id)
      }
    }
  }

  return {
    async insert(row) {
      rows.set(row.id, clone(row))
    },
    async update(id, patch) {
      return runExclusive(id, async () => {
        const current = rows.get(id)
        if (!current) return null
        const next = clone({ ...current, ...patch, id: current.id, userId: patch.userId ?? current.userId, updatedAt: new Date() })
        rows.set(id, next)
        return clone(next)
      })
    },
    async transact(id, fn) {
      return runExclusive(id, async () => {
        const current = rows.get(id)
        const { result, patch } = await fn(current ? clone(current) : null)
        if (current && patch) {
          const next = clone({ ...current, ...patch, id: current.id, userId: patch.userId ?? current.userId, updatedAt: new Date() })
          rows.set(id, next)
        }
        return result
      })
    },
    async findById(id) {
      const row = rows.get(id)
      return row ? clone(row) : null
    },
    async findByOfferHash(hash) {
      for (const row of rows.values()) {
        if (row.offerCodeHash === hash) return clone(row)
      }
      return null
    },
    async findByTokenHash(hash) {
      for (const row of rows.values()) {
        if (row.agentTokenHash === hash) return clone(row)
      }
      return null
    },
    async findByUserHostCwd(userId, hostname, cwd) {
      for (const row of rows.values()) {
        if (row.userId === userId && row.hostname === hostname && row.cwd === cwd && !row.offerCodeHash) {
          return clone(row)
        }
      }
      return null
    },
    async listByUser(userId) {
      return [...rows.values()].filter((row) => row.userId === userId).map(clone)
        .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
    },
    async listSummariesByUser(userId) {
      return [...rows.values()].filter((row) => row.userId === userId).map(cloneSummary)
        .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
    },
    async deleteUnclaimedOffersByUser(userId) {
      for (const [id, row] of rows.entries()) {
        if (row.userId === userId && row.offerCodeHash && !row.hostname) {
          rows.delete(id)
        }
      }
    },
    async delete(id, userId) {
      const row = rows.get(id)
      if (!row || row.userId !== userId) return false
      rows.delete(id)
      return true
    },
  }
}

export async function createCritiqueCodeSiteOffer(input: {
  store: CritiqueCodeSiteStore
  userId: string
  now?: Date
  random?: () => number
  id?: string
}): Promise<{ code: string; command: string; agent: CritiqueCodeSiteAgentView; expiresAt: string }> {
  const now = input.now ?? new Date()
  if (input.store.deleteUnclaimedOffersByUser) {
    await input.store.deleteUnclaimedOffersByUser(input.userId)
  } else {
    const existing = input.store.listSummariesByUser
      ? await input.store.listSummariesByUser(input.userId)
      : await input.store.listByUser(input.userId)
    for (const row of existing) {
      if (row.offerCodeHash && !row.hostname) {
        await input.store.delete(row.id, input.userId)
      }
    }
  }
  const offer = createCritiqueCodeOfferCode(input.random)
  const id = input.id ?? `cag_${randomBytes(9).toString('hex')}`
  const row: CritiqueCodeAgentRecord = {
    id,
    userId: input.userId,
    hostname: '',
    repository: '',
    cwd: '',
    offerCodeHash: offer.hash,
    offerExpiresAt: new Date(now.getTime() + CRITIQUE_CODE_SITE_OFFER_TTL_MS),
    agentTokenHash: null,
    status: 'offering',
    snapshot: null,
    mailbox: emptyCritiqueCodeMailbox(),
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  }
  await input.store.insert(row)
  return {
    code: offer.code,
    command: `critique-code connect ${offer.code}`,
    agent: viewCritiqueCodeSiteAgent(row, now),
    expiresAt: row.offerExpiresAt!.toISOString(),
  }
}

export async function claimCritiqueCodeSiteOffer(input: {
  store: CritiqueCodeSiteStore
  userId: string
  code: string
  hostname: string
  repository: string
  cwd: string
  now?: Date
}): Promise<{ agentId: string; agentToken: string; sessionEpoch: number; protocolVersion: number } | { error: string; status: number }> {
  const compact = normalizeCritiqueCodeOfferCode(input.code)
  if (compact.length !== 8) return { error: 'That connect code is not valid.', status: 400 }
  const now = input.now ?? new Date()
  const row = await input.store.findByOfferHash(hashCritiqueCodeSiteSecret(compact))
  if (!row || (row.offerExpiresAt && row.offerExpiresAt.getTime() <= now.getTime())) {
    return { error: 'That connect code expired or was already used.', status: 404 }
  }
  if (row.userId !== input.userId) {
    return { error: 'That connect code belongs to a different Critique account.', status: 403 }
  }
  const token = createCritiqueCodeAgentToken()
  return withStoreTransaction<
    { agentId: string; agentToken: string; sessionEpoch: number; protocolVersion: number } | { error: string; status: number }
  >(input.store, row.id, async (current) => {
    if (!current || current.userId !== input.userId || !current.offerCodeHash) {
      return { result: { error: 'That connect code expired or was already used.', status: 404 } }
    }
    if (current.offerCodeHash !== hashCritiqueCodeSiteSecret(compact)) {
      return { result: { error: 'That connect code expired or was already used.', status: 404 } }
    }
    if (current.offerExpiresAt && current.offerExpiresAt.getTime() <= now.getTime()) {
      return { result: { error: 'That connect code expired or was already used.', status: 404 } }
    }
    const mailbox = ensureCritiqueCodeMailbox(current.mailbox, true)
    const sessionEpoch = (mailbox.sessionEpoch ?? 1) + 1
    mailbox.sessionEpoch = sessionEpoch
    expirePendingApprovalsForEpochChange(mailbox, now, 'Host paired; prior approval expired.')
    return {
      patch: {
        hostname: input.hostname.trim() || 'pc',
        repository: input.repository.trim(),
        cwd: input.cwd.trim(),
        offerCodeHash: null,
        offerExpiresAt: null,
        agentTokenHash: token.hash,
        status: 'online',
        mailbox,
        lastSeenAt: now,
      },
      result: {
        agentId: current.id,
        agentToken: token.token,
        sessionEpoch,
        protocolVersion: CRITIQUE_CODE_SITE_PROTOCOL_VERSION,
      },
    }
  })
}

export async function registerCritiqueCodeSitePresence(input: {
  store: CritiqueCodeSiteStore
  userId: string
  hostname: string
  repository: string
  cwd: string
  snapshot?: unknown
  now?: Date
}): Promise<{ agentId: string; agentToken: string; sessionEpoch: number; protocolVersion: number }> {
  const now = input.now ?? new Date()
  const hostname = input.hostname.trim() || 'pc'
  const cwd = input.cwd.trim()
  const existing = await input.store.findByUserHostCwd(input.userId, hostname, cwd)
  const token = createCritiqueCodeAgentToken()
  if (existing) {
    const updated = await withStoreTransaction(input.store, existing.id, async (current) => {
      if (!current) {
        return { result: null }
      }
      const mailbox = ensureCritiqueCodeMailbox(current.mailbox, true)
      const sessionEpoch = (mailbox.sessionEpoch ?? 1) + 1
      mailbox.sessionEpoch = sessionEpoch
      expirePendingApprovalsForEpochChange(mailbox, now, 'Host reconnected with a new session epoch.')
      return {
        patch: {
          repository: input.repository.trim(),
          agentTokenHash: token.hash,
          status: 'online',
          snapshot: input.snapshot !== undefined ? input.snapshot : current.snapshot,
          mailbox,
          lastSeenAt: now,
        },
        result: {
          agentId: current.id,
          agentToken: token.token,
          sessionEpoch,
          protocolVersion: CRITIQUE_CODE_SITE_PROTOCOL_VERSION,
        },
      }
    })
    if (updated) return updated
  }
  const id = `cag_${randomBytes(9).toString('hex')}`
  const mailbox = emptyCritiqueCodeMailbox()
  await input.store.insert({
    id,
    userId: input.userId,
    hostname,
    repository: input.repository.trim(),
    cwd,
    offerCodeHash: null,
    offerExpiresAt: null,
    agentTokenHash: token.hash,
    status: 'online',
    snapshot: input.snapshot ?? null,
    mailbox,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  })
  return {
    agentId: id,
    agentToken: token.token,
    sessionEpoch: mailbox.sessionEpoch ?? 1,
    protocolVersion: CRITIQUE_CODE_SITE_PROTOCOL_VERSION,
  }
}

export async function listCritiqueCodeSiteAgents(input: {
  store: CritiqueCodeSiteStore
  userId: string
  now?: Date
}): Promise<CritiqueCodeSiteAgentView[]> {
  const now = input.now ?? new Date()
  const rows = input.store.listSummariesByUser
    ? await input.store.listSummariesByUser(input.userId)
    : await input.store.listByUser(input.userId)
  return rows
    .filter((row) => {
      if (row.offerCodeHash && row.offerExpiresAt && row.offerExpiresAt.getTime() <= now.getTime() && !row.hostname) {
        return false
      }
      return true
    })
    .map((row) => viewCritiqueCodeSiteAgent(row, now))
}

export async function enqueueCritiqueCodeSiteCommand(input: {
  store: CritiqueCodeSiteStore
  userId: string
  agentId: string
  kind: CritiqueCodeSiteCommandKind
  payload: Record<string, unknown>
  id?: string
  idempotencyKey?: string
  payloadDigest?: string
  sessionEpoch?: number
  expiresAt?: string
  ttlMs?: number
  protocolVersion?: number
  now?: Date
}): Promise<CritiqueCodeSiteCommand | { error: string; status: number }> {
  const now = input.now ?? new Date()
  const protocolVersion = input.protocolVersion ?? CRITIQUE_CODE_SITE_LEGACY_PROTOCOL_VERSION
  const computedDigest = hashCritiqueCodeCommandPayload(input.kind, input.payload)
  if (input.payloadDigest && input.payloadDigest !== computedDigest) {
    return { error: 'Command payload digest does not match payload.', status: 400 }
  }

  return withStoreTransaction<CritiqueCodeSiteCommand | { error: string; status: number }>(
    input.store,
    input.agentId,
    async (row) => {
    if (!row || row.userId !== input.userId) {
      return { result: { error: 'Agent not found.', status: 404 } }
    }
    if (critiqueCodeSiteAgentStatus(row, now) === 'offering') {
      return { result: { error: 'That PC has not connected yet.', status: 409 } }
    }
    const mailbox = ensureCritiqueCodeMailbox(row.mailbox, true)
    const prunedCount = pruneExpiredCommands(mailbox, now)
    const currentEpoch = mailbox.sessionEpoch ?? 1

    if (input.sessionEpoch !== undefined && input.sessionEpoch !== currentEpoch) {
      return {
        ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
        result: { error: 'Session epoch changed; reconnect and retry.', status: 409 },
      }
    }

    const dedupKey = input.idempotencyKey?.trim() || undefined
    const explicitId = input.id?.trim() || undefined
    if ((explicitId && explicitId.length > 120) || [explicitId, dedupKey].some(key => key && Object.hasOwn(Object.prototype, key))) {
      return { result: { error: 'Invalid command identifier.', status: 400 } }
    }
    if ((input.kind === 'prompt' || input.kind === 'steer') && /^\s*\//.test(String(input.payload.text ?? ''))) {
      return { result: { error: 'Use the remote action buttons for commands.', status: 403 } }
    }

    // Deduplicate against active queued commands and persisted idempotency index.
    if (dedupKey) {
      const indexed = mailbox.idempotencyIndex?.[dedupKey]
      if (indexed) {
        if (indexed.payloadDigest !== computedDigest) {
          return {
            ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
            result: { error: 'Duplicate idempotency key with a different command payload.', status: 409 },
          }
        }
        const active = mailbox.commands.find((cmd) => cmd.id === indexed.commandId)
        if (active) {
          return {
            ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
            result: active,
          }
        }
        const receipt = mailbox.commandReceipts?.[indexed.commandId]
        return {
          ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
          result: {
            id: indexed.commandId,
            kind: input.kind,
            payload: input.payload,
            createdAt: receipt?.updatedAt ?? now.toISOString(),
            payloadDigest: computedDigest,
            idempotencyKey: dedupKey,
            actor: input.userId,
            sessionEpoch: currentEpoch,
            state: receipt?.status ?? 'accepted',
          },
        }
      }
    }

    if (explicitId) {
      const existingActive = mailbox.commands.find((cmd) => cmd.id === explicitId)
      if (existingActive) {
        const existingDigest = existingActive.payloadDigest ?? hashCritiqueCodeCommandPayload(existingActive.kind, existingActive.payload)
        if (existingDigest !== computedDigest) {
          return {
            ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
            result: { error: 'Duplicate command ID with a different command payload.', status: 409 },
          }
        }
        return {
          ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
          result: existingActive,
        }
      }
      const existingReceipt = mailbox.commandReceipts?.[explicitId]
      if (existingReceipt) {
        if (existingReceipt.payloadDigest && existingReceipt.payloadDigest !== computedDigest) {
          return {
            ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
            result: { error: 'Duplicate command ID with a different command payload.', status: 409 },
          }
        }
        return {
          ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
          result: {
            id: explicitId,
            kind: input.kind,
            payload: input.payload,
            createdAt: existingReceipt.updatedAt,
            payloadDigest: computedDigest,
            actor: input.userId,
            sessionEpoch: currentEpoch,
            state: existingReceipt.status,
          },
        }
      }
    }

    // Strict approval binding checks for `exec` commands.
    if (input.kind === 'exec') {
      const approvalId = typeof input.payload.id === 'string' ? input.payload.id.trim() : ''
      const decision = input.payload.decision
      if (!approvalId || (decision !== 'approve' && decision !== 'deny' && decision !== 'always')) {
        return {
          ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
          result: { error: 'Approval must specify an exact pending request ID and decision.', status: 400 },
        }
      }
      if (protocolVersion < CRITIQUE_CODE_SITE_PROTOCOL_VERSION || decision === 'always') {
        return {
          ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
          result: { error: 'Durable permission changes require local confirmation on the host machine.', status: 403 },
        }
      }
      const snapshot = row.snapshot && typeof row.snapshot === 'object' && !Array.isArray(row.snapshot)
        ? row.snapshot as Record<string, unknown>
        : null
      if (!snapshot || !('pending_exec' in snapshot)) {
        return { result: { error: 'Host has no pending approval snapshot.', status: 409 } }
      }
      {
        const pendingExec = snapshot.pending_exec && typeof snapshot.pending_exec === 'object' && !Array.isArray(snapshot.pending_exec)
          ? snapshot.pending_exec as Record<string, unknown>
          : null
        if (!pendingExec || typeof pendingExec.id !== 'string' || !pendingExec.id) {
          return {
            ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
            result: { error: 'No pending approval request on this host.', status: 409 },
          }
        }
        if (pendingExec.id !== approvalId) {
          return {
            ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
            result: { error: 'Approval does not match the current pending request.', status: 409 },
          }
        }
        if (typeof pendingExec.args_digest !== 'string' || !pendingExec.args_digest || input.payload.args_digest !== pendingExec.args_digest) {
          return {
            ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
            result: { error: 'Approval arguments changed since the request was issued.', status: 409 },
          }
        }
        const pendingExpiresMs = typeof pendingExec.expires_at === 'string' ? Date.parse(pendingExec.expires_at) : NaN
        if (Number.isFinite(pendingExpiresMs) && pendingExpiresMs <= now.getTime()) {
          return {
            ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
            result: { error: 'That approval request has expired.', status: 409 },
          }
        }
      }
    }

    // Refuse silent eviction when queue is full.
    if (mailbox.commands.length >= CRITIQUE_CODE_SITE_COMMAND_CAP) {
      return {
        ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
        result: { error: 'Command queue is full. Wait for the host to acknowledge pending commands.', status: 429 },
      }
    }

    const defaultTtl = input.kind === 'exec' ? CRITIQUE_CODE_SITE_APPROVAL_TTL_MS : CRITIQUE_CODE_SITE_COMMAND_TTL_MS
    let expiresAt: string
    if (typeof input.expiresAt === 'string' && Number.isFinite(Date.parse(input.expiresAt))) {
      expiresAt = new Date(Math.min(Date.parse(input.expiresAt), now.getTime() + defaultTtl)).toISOString()
      if (Date.parse(expiresAt) <= now.getTime()) {
        return {
          ...(prunedCount > 0 ? { patch: { mailbox } } : {}),
          result: { error: 'Command expiration is in the past.', status: 400 },
        }
      }
    } else {
      const ttlMs = typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
        ? Math.min(input.ttlMs, defaultTtl)
        : defaultTtl
      expiresAt = new Date(now.getTime() + ttlMs).toISOString()
    }

    const commandId = explicitId || `cmd_${randomBytes(8).toString('hex')}`
    const command: CritiqueCodeSiteCommand = {
      id: commandId,
      kind: input.kind,
      payload: input.payload,
      createdAt: now.toISOString(),
      payloadDigest: computedDigest,
      ...(dedupKey ? { idempotencyKey: dedupKey } : {}),
      actor: input.userId,
      sessionEpoch: currentEpoch,
      expiresAt,
      state: 'queued',
    }

    mailbox.commands.push(command)
    if (dedupKey) {
      recordIdempotencyKey(mailbox, dedupKey, { commandId, payloadDigest: computedDigest })
    }
    return {
      patch: { mailbox },
      result: command,
    }
  })
}

export type CritiqueCodeSiteHarkDispatch = (input: {
  userId: string
  agentId: string
  hostname: string
  repository: string
  events: Array<{ seq: number; type: string; payload: Record<string, unknown> }>
}) => void | Promise<void>

export type CritiqueCodeSiteSyncResponse = {
  agentId: string
  commands: CritiqueCodeSiteCommand[]
  protocolVersion?: number
  sessionEpoch?: number
  nextSeq?: number
  ackedSeq?: number
  ackedEventIds?: string[]
  duplicateEventIds?: string[]
  ackedCommandIds?: string[]
  rejectedAcks?: Array<{ id: string; reason: string }>
  droppedEvents?: number
}

export async function syncCritiqueCodeSiteAgent(input: {
  store: CritiqueCodeSiteStore
  agentToken: string
  events?: readonly Record<string, unknown>[]
  snapshot?: unknown
  disconnect?: boolean
  protocolVersion?: number
  sessionEpoch?: number
  commandAcks?: readonly CritiqueCodeSiteCommandAck[]
  droppedEvents?: number
  now?: Date
  dispatchHark?: CritiqueCodeSiteHarkDispatch
}): Promise<CritiqueCodeSiteSyncResponse | { error: string; status: number; code?: string }> {
  if (!input.agentToken.startsWith(CRITIQUE_CODE_AGENT_TOKEN_PREFIX)) {
    return { error: 'Unauthorized.', status: 401, code: 'unauthorized' }
  }
  const tokenHash = hashCritiqueCodeSiteSecret(input.agentToken)
  const initialRow = await input.store.findByTokenHash(tokenHash)
  if (!initialRow || !initialRow.agentTokenHash) {
    return { error: 'Unauthorized.', status: 401, code: 'unauthorized' }
  }
  const now = input.now ?? new Date()
  const nowIso = now.toISOString()
  const negotiatedVersion = (input.protocolVersion ?? CRITIQUE_CODE_SITE_LEGACY_PROTOCOL_VERSION) >= CRITIQUE_CODE_SITE_PROTOCOL_VERSION
    ? CRITIQUE_CODE_SITE_PROTOCOL_VERSION
    : CRITIQUE_CODE_SITE_LEGACY_PROTOCOL_VERSION

  type SyncTransactionOutcome =
    | { error: string; status: number; code?: string }
    | {
        response: CritiqueCodeSiteSyncResponse
        harkPayload: Parameters<CritiqueCodeSiteHarkDispatch>[0] | null
      }
  const outcome = await withStoreTransaction<SyncTransactionOutcome>(input.store, initialRow.id, async (row) => {
    if (!row || !row.agentTokenHash || !timingSafeHashEqual(row.agentTokenHash, tokenHash)) {
      return {
        result: { error: 'Unauthorized.', status: 401, code: 'unauthorized' } as const,
      }
    }

    const mailbox = ensureCritiqueCodeMailbox(row.mailbox, true)
    const currentEpoch = mailbox.sessionEpoch ?? 1

    if (input.sessionEpoch !== undefined && input.sessionEpoch !== currentEpoch) {
      return {
        result: {
          error: 'Writer fenced: session epoch mismatch.',
          status: 409,
          code: 'writer_fenced',
        } as const,
      }
    }

    // 1. Apply durable command acknowledgements from the host.
    const ackedCommandIds: string[] = []
    const rejectedAcks: Array<{ id: string; reason: string }> = []
    if (Array.isArray(input.commandAcks) && input.commandAcks.length > 0) {
      const commandMap = new Map(mailbox.commands.map((cmd) => [cmd.id, cmd]))
      for (const rawAck of input.commandAcks.slice(0, CRITIQUE_CODE_SITE_COMMAND_CAP * 2)) {
        const ackId = typeof rawAck?.id === 'string' ? rawAck.id.trim() : ''
        const status = rawAck?.status
        if (!ackId || typeof status !== 'string' || !COMMAND_ACK_STATE_SET.has(status)) {
          if (ackId) rejectedAcks.push({ id: ackId, reason: 'Invalid acknowledgement status.' })
          continue
        }
        const existingCmd = commandMap.get(ackId)
        const existingReceipt = mailbox.commandReceipts?.[ackId]
        const expectedDigest = existingCmd?.payloadDigest ?? existingReceipt?.payloadDigest
        if (!existingCmd && !existingReceipt) {
          rejectedAcks.push({ id: ackId, reason: 'Unknown command.' })
          continue
        }
        if (expectedDigest && rawAck.payloadDigest !== expectedDigest) {
          rejectedAcks.push({ id: ackId, reason: 'Payload digest mismatch.' })
          continue
        }
        recordReceipt(mailbox, {
          id: ackId,
          status: status as CritiqueCodeSiteCommandAckState,
          ...(expectedDigest ? { payloadDigest: expectedDigest } : rawAck.payloadDigest ? { payloadDigest: rawAck.payloadDigest } : {}),
          ...(typeof rawAck.reason === 'string' && rawAck.reason ? { reason: rawAck.reason.slice(0, 300) } : {}),
          ...(rawAck.result && typeof rawAck.result === 'object' && !Array.isArray(rawAck.result)
            ? { result: rawAck.result }
            : {}),
          updatedAt: typeof rawAck.at === 'string' && Number.isFinite(Date.parse(rawAck.at)) ? rawAck.at : nowIso,
        })
        ackedCommandIds.push(ackId)
        commandMap.delete(ackId)
      }
      if (ackedCommandIds.length > 0) {
        const ackSet = new Set(ackedCommandIds)
        mailbox.commands = mailbox.commands.filter((cmd) => !ackSet.has(cmd.id))
      }
    }

    // 2. Expire stale queued commands into receipts.
    pruneExpiredCommands(mailbox, now)

    // 3. Track visible host queue overflow.
    if (typeof input.droppedEvents === 'number' && Number.isInteger(input.droppedEvents) && input.droppedEvents > 0) {
      mailbox.droppedEvents = (mailbox.droppedEvents ?? 0) + input.droppedEvents
    }

    // 4. Deduplicate incoming events by stable host eventId before assigning server seq.
    const rawIncoming = Array.isArray(input.events) ? input.events.slice(0, 80) : []
    const incoming = coalesceIncomingSiteEvents(rawIncoming)
    const seenList = mailbox.seenEventIds ?? (mailbox.seenEventIds = [])
    const seenSet = new Set(seenList)
    const ackedEventIds: string[] = []
    const duplicateEventIds: string[] = []

    const lastExistingSeq = mailbox.events.length > 0 ? mailbox.events[mailbox.events.length - 1]!.seq : 0
    const staysMonotonic = monotonicEventArrays.has(mailbox.events)
      && (incoming.length === 0 || mailbox.nextSeq >= lastExistingSeq)
    if (!staysMonotonic) monotonicEventArrays.delete(mailbox.events)

    const harkEvents: Array<{ seq: number; type: string; payload: Record<string, unknown> }> = []
    for (const event of incoming) {
      const eventId = extractEventId(event)
      if (eventId) {
        if (seenSet.has(eventId)) {
          duplicateEventIds.push(eventId)
          ackedEventIds.push(eventId)
          continue
        }
        seenSet.add(eventId)
        seenList.push(eventId)
        ackedEventIds.push(eventId)
      }
      const type = typeof event.type === 'string' ? event.type.slice(0, 40) : 'note'
      const payload = sanitizeEventPayload(event, type)
      const seq = mailbox.nextSeq
      mailbox.events.push({
        seq,
        type,
        payload,
        createdAt: nowIso,
        ...(eventId ? { eventId } : {}),
      })
      if (shouldRelayCritiqueCodeHarkEvent(type, payload)) {
        harkEvents.push({ seq, type, payload })
      }
      mailbox.nextSeq += 1
    }
    if (seenList.length > CRITIQUE_CODE_SITE_EVENT_ID_CAP) {
      mailbox.seenEventIds = seenList.slice(-CRITIQUE_CODE_SITE_EVENT_ID_CAP)
    }
    if (mailbox.events.length > CRITIQUE_CODE_SITE_EVENT_CAP) {
      mailbox.events = mailbox.events.slice(-CRITIQUE_CODE_SITE_EVENT_CAP)
      if (staysMonotonic) monotonicEventArrays.add(mailbox.events)
    }

    // 5. Deliver commands: v2 retains until acked; v1 drains immediately for backward compat.
    const commands = input.disconnect ? [] : mailbox.commands.slice()
    if (!input.disconnect && negotiatedVersion < CRITIQUE_CODE_SITE_PROTOCOL_VERSION) {
      mailbox.commands = []
    }

    const response: CritiqueCodeSiteSyncResponse = {
      agentId: row.id,
      commands,
      protocolVersion: negotiatedVersion,
      sessionEpoch: currentEpoch,
      nextSeq: mailbox.nextSeq,
      ackedSeq: Math.max(0, mailbox.nextSeq - 1),
      ...(ackedEventIds.length > 0 ? { ackedEventIds } : {}),
      ...(duplicateEventIds.length > 0 ? { duplicateEventIds } : {}),
      ...(ackedCommandIds.length > 0 ? { ackedCommandIds } : {}),
      ...(rejectedAcks.length > 0 ? { rejectedAcks } : {}),
      ...((mailbox.droppedEvents ?? 0) > 0 ? { droppedEvents: mailbox.droppedEvents } : {}),
    }

    return {
      patch: {
        mailbox,
        snapshot: input.snapshot !== undefined ? input.snapshot : row.snapshot,
        status: input.disconnect ? 'offline' : 'online',
        lastSeenAt: now,
      },
      result: {
        response,
        harkPayload: harkEvents.length > 0
          ? {
              userId: row.userId,
              agentId: row.id,
              hostname: row.hostname,
              repository: row.repository,
              events: harkEvents,
            }
          : null,
      },
    }
  })

  if ('error' in outcome) return outcome
  if (input.dispatchHark && outcome.harkPayload) {
    void input.dispatchHark(outcome.harkPayload)
  }
  return outcome.response
}

export async function eventsAfterCritiqueCodeSiteAgent(input: {
  store: CritiqueCodeSiteStore
  userId: string
  agentId: string
  after?: number
}): Promise<{
  events: CritiqueCodeSiteEvent[]
  agent: CritiqueCodeSiteAgentView
  protocolVersion: number
  sessionEpoch: number
  nextSeq: number
  oldestSeq: number | null
  gap: boolean
  droppedEvents: number
  pendingCommands: number
  commandStatuses: Record<string, CritiqueCodeSiteCommandReceipt>
} | { error: string; status: number }> {
  const row = await input.store.findById(input.agentId)
  if (!row || row.userId !== input.userId) return { error: 'Agent not found.', status: 404 }
  const after = Number.isInteger(input.after) && Number(input.after) > 0 ? Number(input.after) : 0
  const mailbox = ensureCritiqueCodeMailbox(row.mailbox, false)
  const oldestSeq = mailbox.events.length > 0 ? mailbox.events[0]!.seq : null
  const gap = after > 0 && oldestSeq !== null && oldestSeq > after + 1
  return {
    agent: viewCritiqueCodeSiteAgent(row),
    events: eventsAfterSeq(mailbox.events, after),
    protocolVersion: CRITIQUE_CODE_SITE_PROTOCOL_VERSION,
    sessionEpoch: mailbox.sessionEpoch ?? 1,
    nextSeq: mailbox.nextSeq,
    oldestSeq,
    gap,
    droppedEvents: mailbox.droppedEvents ?? 0,
    pendingCommands: mailbox.commands.length,
    commandStatuses: mailbox.commandReceipts ? { ...mailbox.commandReceipts } : {},
  }
}

export function agentTokenFromAuthorization(header: string | null): string | null {
  const match = header?.trim().match(/^Bearer\s+(\S+)$/i)
  const token = match?.[1]?.trim()
  if (!token?.startsWith(CRITIQUE_CODE_AGENT_TOKEN_PREFIX)) return null
  return token
}

function extractEventId(event: Record<string, unknown>): string | undefined {
  const raw = typeof event.eventId === 'string'
    ? event.eventId
    : typeof event.clientEventId === 'string'
      ? event.clientEventId
      : undefined
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 128) return undefined
  return trimmed
}

function parseCommand(value: unknown): CritiqueCodeSiteCommand[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const raw = value as Record<string, unknown>
  const kind = raw.kind
  if (typeof kind !== 'string' || !COMMAND_KIND_SET.has(kind)) return []
  const id = typeof raw.id === 'string' ? raw.id : ''
  if (!id) return []
  const payload = raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
    ? raw.payload as Record<string, unknown>
    : {}
  return [{
    id,
    kind: kind as CritiqueCodeSiteCommandKind,
    payload,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date(0).toISOString(),
    ...(typeof raw.payloadDigest === 'string' && raw.payloadDigest ? { payloadDigest: raw.payloadDigest } : {}),
    ...(typeof raw.idempotencyKey === 'string' && raw.idempotencyKey ? { idempotencyKey: raw.idempotencyKey } : {}),
    ...(typeof raw.actor === 'string' && raw.actor ? { actor: raw.actor } : {}),
    ...(Number.isInteger(Number(raw.sessionEpoch)) && Number(raw.sessionEpoch) >= 1 ? { sessionEpoch: Number(raw.sessionEpoch) } : {}),
    ...(typeof raw.expiresAt === 'string' && raw.expiresAt ? { expiresAt: raw.expiresAt } : {}),
    ...(typeof raw.state === 'string' && COMMAND_STATE_SET.has(raw.state) ? { state: raw.state as CritiqueCodeSiteCommandState } : {}),
  }]
}

function parseEvent(value: unknown): CritiqueCodeSiteEvent[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const raw = value as Record<string, unknown>
  const seq = Number(raw.seq)
  const type = typeof raw.type === 'string' ? raw.type : ''
  if (!Number.isInteger(seq) || seq < 1 || !type) return []
  return [{
    seq,
    type,
    payload: raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
      ? raw.payload as Record<string, unknown>
      : {},
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date(0).toISOString(),
    ...(typeof raw.eventId === 'string' && raw.eventId ? { eventId: raw.eventId } : {}),
  }]
}

function shouldRelayCritiqueCodeHarkEvent(type: string, payload: Record<string, unknown>): boolean {
  if (type === 'exec_request' || type === 'error' || type === 'ended' || type === 'review' || type === 'gate') {
    return true
  }
  if (type === 'busy') return payload.busy === false
  return false
}

const COALESCE_TEXT_LIMIT = 8_000

export function coalesceIncomingSiteEvents(events: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const event of events) {
    const type = typeof event.type === 'string' ? event.type : ''
    const prev = out[out.length - 1]
    const prevId = prev ? extractEventId(prev) : undefined
    const currId = extractEventId(event)
    const idsCompatible = (!prevId && !currId) || (Boolean(prevId) && prevId === currId)
    if (
      prev
      && idsCompatible
      && (type === 'assistant_delta' || type === 'thinking')
      && prev.type === type
      && typeof prev.text === 'string'
      && typeof event.text === 'string'
      && prev.text.length + event.text.length <= COALESCE_TEXT_LIMIT
    ) {
      out[out.length - 1] = { ...prev, text: `${prev.text}${event.text}` }
      continue
    }
    out.push({ ...event })
  }
  return out
}

function sanitizeValue(value: unknown, stringLimit: number, depth: number): unknown {
  if (typeof value === 'string') return value.slice(0, stringLimit)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (depth >= 2) return undefined
  if (Array.isArray(value)) {
    const items: unknown[] = []
    for (const item of value.slice(0, 40)) {
      const sanitized = sanitizeValue(item, 2_000, depth + 1)
      if (sanitized !== undefined) items.push(sanitized)
    }
    return items
  }
  if (value && typeof value === 'object') {
    const record: Record<string, unknown> = {}
    let count = 0
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (count >= 24) break
      const sanitized = sanitizeValue(v, 2_000, depth + 1)
      if (sanitized !== undefined) {
        record[k] = sanitized
        count += 1
      }
    }
    return record
  }
  return undefined
}

function sanitizeEventPayload(event: Record<string, unknown>, type: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  const stringLimit = type === 'diff' ? 24_000 : 8_000
  for (const [key, value] of Object.entries(event)) {
    if (key === 'type' || key === 'eventId' || key === 'clientEventId') continue
    const sanitized = sanitizeValue(value, stringLimit, 0)
    if (sanitized !== undefined) payload[key] = sanitized
  }
  return payload
}

export function timingSafeHashEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex')
  const b = Buffer.from(right, 'hex')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
