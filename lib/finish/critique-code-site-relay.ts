import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { hostname as osHostname } from 'node:os'
import { basename, join } from 'node:path'

import { critiqueSiteOrigin } from './critique-code-device-login.ts'
import {
  CRITIQUE_CODE_SITE_PROTOCOL_VERSION,
  coalesceIncomingSiteEvents,
  type CritiqueCodeSiteCommand,
  type CritiqueCodeSiteCommandAck,
  type CritiqueCodeSiteCommandAckState,
} from './critique-code-site-link.ts'

export type CritiqueCodeSiteRelayHost = {
  push(line: string): boolean
  steer?(line: string): Promise<boolean> | boolean
  approve(id: string, decision: 'approve' | 'deny' | 'always'): boolean
  interrupt?(): void
  pendingExecDigest?: () => string | undefined
  pendingExecId?: () => string | undefined
  requestDiff?(path?: string): Promise<void> | void
  startReview?(options?: { depth?: string; focus?: string[]; base_ref?: string }): Promise<void> | void
  startRepair?(): Promise<void> | void
  setModel?(model: string): Promise<void> | void
  setThinking?(level: string): Promise<void> | void
  newSession?(): Promise<void> | void
}

export type CritiqueCodeSiteRelayJournalEntry = {
  id: string
  status: CritiqueCodeSiteCommandAckState
  payloadDigest?: string
  reason?: string
  updatedAt: string
}

export type CritiqueCodeSiteRelay = {
  agentId: string
  origin: string
  url: string
  readonly protocolVersion: number
  readonly sessionEpoch: number
  readonly droppedEvents: number
  close(): Promise<void>
}

export type CritiqueCodeSiteRelayInput = {
  origin?: string
  apiKey: string
  offerCode?: string
  hostname?: string
  repository?: string
  cwd: string
  host: CritiqueCodeSiteRelayHost
  takeEvents: () => readonly Record<string, unknown>[]
  takeDroppedEvents?: () => number
  snapshot?: () => unknown
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => Date
  random?: () => number
  intervalMs?: number
  maxIntervalMs?: number
  requestTimeoutMs?: number
  allowRemoteAlwaysApproval?: boolean
  journalDirectory?: string
  loadCommandJournal?: () => Promise<CritiqueCodeSiteRelayJournalEntry[]> | CritiqueCodeSiteRelayJournalEntry[]
  saveCommandJournal?: (entries: readonly CritiqueCodeSiteRelayJournalEntry[]) => Promise<void> | void
  env?: NodeJS.ProcessEnv
  note?: (message: string) => void
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })
const MAX_PENDING_EVENTS = 240
const MAX_BATCH_EVENTS = 80
const MAX_COMMAND_JOURNAL = 200
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

// Slash commands can expand into chains, aliases or /repeat on the host.
// Send commands through their typed relay methods only.
const PRIVILEGED_SLASH_COMMAND = /^\/|^(?:quit|exit)$/i

function diskJournal(directory: string, origin: string, agentId: string) {
  const name = createHash('sha256').update(JSON.stringify([origin, agentId])).digest('hex')
  const path = join(directory, 'relay-' + name + '.json')
  return {
    async load(): Promise<CritiqueCodeSiteRelayJournalEntry[]> {
      try {
        const entries = JSON.parse(await readFile(path, 'utf8'))
        if (!Array.isArray(entries)) throw new Error('Invalid relay journal')
        return entries
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
    },
    async save(entries: readonly CritiqueCodeSiteRelayJournalEntry[]) {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const tmp = path + '.' + randomBytes(8).toString('hex')
      // No prompts, return values, error strings or credentials in the journal.
      const rows = entries.map(({ id, status, payloadDigest, updatedAt }) => ({ id, status, payloadDigest, updatedAt }))
      try {
        await writeFile(tmp, JSON.stringify(rows), { flag: 'wx', mode: 0o600, flush: true })
        await rename(tmp, path)
      } finally { await rm(tmp, { force: true }) }
    },
  }
}

type PendingEvent = Record<string, unknown> & { eventId: string }

function createEventId(epoch: number, counter: number): string {
  return `ev_${epoch}_${counter}_${randomBytes(4).toString('hex')}`
}

function jitterDelay(base: number, random: () => number): number {
  const factor = 0.8 + Math.max(0, Math.min(1, random())) * 0.4
  return Math.max(1, Math.round(base * factor))
}

function isPermanentRevocation(status: number | undefined, body: Record<string, unknown> | undefined, error: string): boolean {
  if (status === 403) return true
  if (status !== 401) return false
  const code = typeof body?.code === 'string' ? body.code.toLowerCase() : ''
  if (code === 'revoked' || code === 'account_revoked' || code === 'device_revoked' || code === 'agent_deleted') {
    return true
  }
  return /revoked|deleted|banned|disabled/i.test(error)
}

function isWriterFenced(status: number | undefined, body: Record<string, unknown> | undefined, error: string): boolean {
  if (status !== 409) return false
  const code = typeof body?.code === 'string' ? body.code.toLowerCase() : ''
  return code === 'writer_fenced' || /writer fenced|session epoch/i.test(error)
}

export async function startCritiqueCodeSiteRelay(
  input: CritiqueCodeSiteRelayInput,
): Promise<CritiqueCodeSiteRelay | { limitation: string }> {
  const origin = (input.origin ?? critiqueSiteOrigin(input.env)).replace(/\/+$/, '')
  const fetchImpl = input.fetch ?? fetch
  const timeoutMs = input.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const nowFn = input.now ?? (() => new Date())
  const randomFn = input.random ?? Math.random
  const authHeaders = {
    authorization: `Bearer ${input.apiKey}`,
    'content-type': 'application/json',
  }
  const machine = {
    hostname: input.hostname?.trim() || osHostname() || 'pc',
    repository: input.repository?.trim() || basename(input.cwd),
    cwd: input.cwd,
  }
  const claimed = await postJson(fetchImpl, `${origin}/api/new/v1/code/relay/sessions`, authHeaders, {
    ...machine,
    protocolVersion: CRITIQUE_CODE_SITE_PROTOCOL_VERSION,
    ...(input.offerCode ? { code: input.offerCode } : {}),
  }, timeoutMs)
  if (!claimed.ok) {
    return { limitation: claimed.error || 'critique.sh did not accept this PC.' }
  }
  let agentId = String(claimed.body.id ?? claimed.body.agentId ?? '')
  let agentToken = String(claimed.body.agentToken ?? '')
  let sessionEpoch = Number.isInteger(Number(claimed.body.sessionEpoch)) && Number(claimed.body.sessionEpoch) >= 1
    ? Number(claimed.body.sessionEpoch)
    : 1
  let negotiatedProtocol = Number(claimed.body.protocolVersion) >= CRITIQUE_CODE_SITE_PROTOCOL_VERSION
    ? CRITIQUE_CODE_SITE_PROTOCOL_VERSION
    : 1
  const browserUrl = String(claimed.body.browser_url ?? `${origin}/connect`)
  if (!agentId || !agentToken) {
    return { limitation: 'critique.sh did not return a machine token.' }
  }
  input.note?.(`Connected to Critique Remote. Open ${browserUrl} · ${machine.hostname} · ${machine.repository}. Kernel stays on this laptop.`)
  const abort = new AbortController()
  const baseInterval = input.intervalMs ?? 800
  const activeInterval = Math.min(baseInterval, 250)
  const maxInterval = input.maxIntervalMs ?? 30_000
  let pendingEvents: PendingEvent[] = []
  let unsentDroppedEvents = 0
  let totalDroppedEvents = 0
  let eventCounter = 1
  let consecutiveFailures = 0
  let permanentlyRevoked = false

  const commandJournal = new Map<string, CritiqueCodeSiteRelayJournalEntry>()
  const pendingAcks = new Map<string, CritiqueCodeSiteCommandAck>()

  const disk = input.journalDirectory ? diskJournal(input.journalDirectory, origin, agentId) : undefined
  const load = input.loadCommandJournal ?? disk?.load
  const save = input.saveCommandJournal ?? disk?.save
  if (load) {
    try {
      const loaded = await load()
      for (const entry of loaded.slice(-MAX_COMMAND_JOURNAL)) {
        if (!entry?.id || !entry.status) throw new Error('Invalid relay journal entry')
        // The process may have crashed anywhere after admission. Only return
        // a result on redelivery, never blindly re-run or upload old receipts.
        commandJournal.set(entry.id, entry.status === 'started' || entry.status === 'accepted'
          ? { ...entry, status: 'uncertain', reason: 'Host restarted. Inspect workspace before retrying.' }
          : entry)
      }
    } catch {
      return { limitation: 'Cannot read the remote command journal. Inspect local session storage before reconnecting.' }
    }
  }

  let writes = Promise.resolve()
  const persistJournal = () => {
    if (!save) return Promise.resolve(true)
    const snapshot = [...commandJournal.values()].slice(-MAX_COMMAND_JOURNAL)
    const saved = writes.then(() => save(snapshot))
    writes = saved.catch(() => { input.note?.('Remote journal write failed. Check local session storage.') })
    return saved.then(() => true, () => false)
  }

  const recordCommandState = (
    command: Pick<CritiqueCodeSiteCommand, 'id' | 'payloadDigest'>,
    status: CritiqueCodeSiteCommandAckState,
    reason?: string,
  ) => {
    const at = nowFn().toISOString()
    const entry: CritiqueCodeSiteRelayJournalEntry = {
      id: command.id,
      status,
      ...(command.payloadDigest ? { payloadDigest: command.payloadDigest } : {}),
      ...(reason ? { reason: reason.slice(0, 300) } : {}),
      updatedAt: at,
    }
    commandJournal.delete(command.id)
    commandJournal.set(command.id, entry)
    if (commandJournal.size > MAX_COMMAND_JOURNAL) {
      const oldestKey = commandJournal.keys().next().value
      if (oldestKey) commandJournal.delete(oldestKey)
    }
    pendingAcks.set(command.id, {
      id: command.id,
      status,
      ...(command.payloadDigest ? { payloadDigest: command.payloadDigest } : {}),
      ...(reason ? { reason: reason.slice(0, 300) } : {}),
      at,
    })
    return persistJournal()
  }

  const enqueueFreshEvents = (rawFresh: readonly Record<string, unknown>[]) => {
    if (rawFresh.length === 0) return
    const coalesced = coalesceIncomingSiteEvents(rawFresh)
    for (const event of coalesced) {
      const existingId = typeof event.eventId === 'string' && event.eventId.trim()
        ? event.eventId.trim()
        : undefined
      const eventId = existingId ?? createEventId(sessionEpoch, eventCounter++)
      pendingEvents.push({ ...event, eventId })
    }
    if (pendingEvents.length > MAX_PENDING_EVENTS) {
      const overflow = pendingEvents.length - MAX_PENDING_EVENTS
      pendingEvents = pendingEvents.slice(-MAX_PENDING_EVENTS)
      unsentDroppedEvents += overflow
      totalDroppedEvents += overflow
      input.note?.(`Critique Remote buffer overflow: dropped ${overflow} oldest event${overflow === 1 ? '' : 's'} while disconnected.`)
    }
  }

  const reRegister = async (): Promise<boolean> => {
    const recovered = await postJson(
      fetchImpl,
      `${origin}/api/new/v1/code/relay/sessions`,
      authHeaders,
      {
        ...machine,
        protocolVersion: CRITIQUE_CODE_SITE_PROTOCOL_VERSION,
        snapshot: input.snapshot?.() ?? null,
      },
      timeoutMs,
      abort.signal,
    )
    if (!recovered.ok) {
      if (isPermanentRevocation(recovered.status, recovered.body, recovered.error)) {
        permanentlyRevoked = true
        input.note?.(`Critique Remote disconnected: credential revoked (${recovered.error}). Run critique-code remote to re-link.`)
        abort.abort()
      }
      return false
    }
    const nextId = String(recovered.body.id ?? recovered.body.agentId ?? '')
    const nextToken = String(recovered.body.agentToken ?? '')
    if (!nextId || !nextToken || nextId !== agentId) return false
    agentId = nextId
    agentToken = nextToken
    if (Number.isInteger(Number(recovered.body.sessionEpoch)) && Number(recovered.body.sessionEpoch) >= 1) {
      sessionEpoch = Number(recovered.body.sessionEpoch)
    }
    if (Number(recovered.body.protocolVersion) >= CRITIQUE_CODE_SITE_PROTOCOL_VERSION) {
      negotiatedProtocol = CRITIQUE_CODE_SITE_PROTOCOL_VERSION
    }
    input.note?.(`Reconnected to Critique Remote (${machine.hostname} · ${machine.repository}).`)
    return true
  }

  const processCommand = async (command: CritiqueCodeSiteCommand) => {
    if (!command || typeof command.id !== 'string' || !command.id) return

    // Never re-execute a command that already has a journaled outcome; just re-send its ack.
    const existing = commandJournal.get(command.id)
    if (existing) {
      if (existing.payloadDigest && command.payloadDigest !== existing.payloadDigest) {
        pendingAcks.set(command.id, { id: command.id, status: 'rejected', reason: 'command_id_conflict', payloadDigest: command.payloadDigest })
        return
      }
      pendingAcks.set(command.id, {
        id: command.id,
        status: existing.status,
        ...(existing.payloadDigest ? { payloadDigest: existing.payloadDigest } : {}),
        ...(existing.reason ? { reason: existing.reason } : {}),
        at: existing.updatedAt,
      })
      return
    }

    // Check command expiration before dispatching.
    if (command.expiresAt) {
      const expiresMs = Date.parse(command.expiresAt)
      if (Number.isFinite(expiresMs) && expiresMs <= nowFn().getTime()) {
        recordCommandState(command, 'expired', 'Command expired before execution.')
        return
      }
    }

    // Fence commands emitted for a previous session epoch.
    if (command.sessionEpoch !== undefined && command.sessionEpoch !== sessionEpoch) {
      recordCommandState(command, 'rejected', 'stale_epoch')
      return
    }

    if (save && !await recordCommandState(command, 'started')) {
      recordCommandState(command, 'rejected', 'journal_unavailable')
      return
    }
    if (abort.signal.aborted) return
    const result = applySiteCommand(input.host, command, {
      allowRemoteAlwaysApproval: input.allowRemoteAlwaysApproval === true,
      onAsyncError(error) {
        const message = error instanceof Error ? error.message : String(error)
        recordCommandState(command, 'uncertain', `outcome_unknown: ${message}`)
      },
      onAsyncSuccess() {
        recordCommandState(command, 'completed')
      },
    })
    recordCommandState(command, result.status, result.reason)
  }

  const loop = (async () => {
    const sleep = input.sleep ?? defaultSleep
    let delay = baseInterval
    while (!abort.signal.aborted && !permanentlyRevoked) {
      const fresh = input.takeEvents()
      if (fresh.length > 0) {
        enqueueFreshEvents(fresh)
      }
      if (input.takeDroppedEvents) {
        const hostDropped = input.takeDroppedEvents()
        if (hostDropped > 0) {
          unsentDroppedEvents += hostDropped
          totalDroppedEvents += hostDropped
        }
      }
      const batch = pendingEvents.slice(0, MAX_BATCH_EVENTS)
      const acksToSend = [...pendingAcks.values()].slice(0, 80)
      const droppedToSend = unsentDroppedEvents
      const snapshot = input.snapshot?.() ?? null
      const synced = await postJson(
        fetchImpl,
        `${origin}/api/new/v1/code/relay/agent/${agentId}`,
        {
          authorization: `Bearer ${agentToken}`,
          'content-type': 'application/json',
        },
        {
          protocolVersion: CRITIQUE_CODE_SITE_PROTOCOL_VERSION,
          sessionEpoch,
          events: batch,
          snapshot,
          ...(acksToSend.length > 0 ? { commandAcks: acksToSend } : {}),
          ...(droppedToSend > 0 ? { droppedEvents: droppedToSend } : {}),
        },
        timeoutMs,
        abort.signal,
      )
      if (abort.signal.aborted) break
      if (synced.ok && Array.isArray(synced.body.commands)) {
        const serverProtocol = Number(synced.body.protocolVersion)
        if (Number.isInteger(serverProtocol) && serverProtocol >= CRITIQUE_CODE_SITE_PROTOCOL_VERSION) {
          negotiatedProtocol = CRITIQUE_CODE_SITE_PROTOCOL_VERSION
        }
        if (Number.isInteger(Number(synced.body.sessionEpoch)) && Number(synced.body.sessionEpoch) >= 1) {
          sessionEpoch = Number(synced.body.sessionEpoch)
        }

        // Only remove events confirmed persisted by the server when speaking v2.
        if (Array.isArray(synced.body.ackedEventIds)) {
          const ackedSet = new Set(synced.body.ackedEventIds.filter((id): id is string => typeof id === 'string'))
          if (ackedSet.size > 0) {
            pendingEvents = pendingEvents.filter((event) => !ackedSet.has(event.eventId))
          }
        } else if (serverProtocol < CRITIQUE_CODE_SITE_PROTOCOL_VERSION || !Number.isFinite(serverProtocol)) {
          // Legacy v1 server fallback.
          if (batch.length > 0) pendingEvents.splice(0, batch.length)
        }

        // Only clear acks confirmed by the server when speaking v2.
        if (Array.isArray(synced.body.ackedCommandIds)) {
          for (const ackId of synced.body.ackedCommandIds) {
            if (typeof ackId === 'string') {
              const sent = acksToSend.find((entry) => entry.id === ackId)
              const current = pendingAcks.get(ackId)
              if (sent && current && current.status === sent.status && current.at === sent.at) {
                pendingAcks.delete(ackId)
              }
            }
          }
        } else if (serverProtocol < CRITIQUE_CODE_SITE_PROTOCOL_VERSION || !Number.isFinite(serverProtocol)) {
          for (const sent of acksToSend) {
            const current = pendingAcks.get(sent.id)
            if (current && current.status === sent.status && current.at === sent.at) {
              pendingAcks.delete(sent.id)
            }
          }
        }

        if (droppedToSend > 0) {
          unsentDroppedEvents = Math.max(0, unsentDroppedEvents - droppedToSend)
        }

        consecutiveFailures = 0
        const commands = synced.body.commands as CritiqueCodeSiteCommand[]
        for (const command of commands) {
          await processCommand(command)
        }
        const isBusy = Boolean(snapshot && typeof snapshot === 'object' && (snapshot as { busy?: unknown }).busy)
        const hasMorePending = pendingEvents.length > 0 || pendingAcks.size > 0
        delay = (isBusy || batch.length > 0 || commands.length > 0 || hasMorePending) ? activeInterval : baseInterval
      } else if (!abort.signal.aborted && !synced.ok && isPermanentRevocation(synced.status, synced.body, synced.error)) {
        permanentlyRevoked = true
        input.note?.(`Critique Remote access revoked (${synced.error}). Run critique-code remote to re-link.`)
        abort.abort()
        break
      } else if (!abort.signal.aborted && !synced.ok && (isWriterFenced(synced.status, synced.body, synced.error)
        || (negotiatedProtocol >= 2 && synced.status === 401))) {
        // A newer process or a device removal invalidates this lease. An old
        // writer must never use its account key to take control back.
        input.note?.('Remote session was replaced or revoked. Reconnect explicitly from this machine.')
        abort.abort()
        break
      } else if (!abort.signal.aborted && !synced.ok && synced.status === 401) {
        const recovered = await reRegister()
        delay = recovered ? activeInterval : jitterDelay(Math.min(delay * 2, maxInterval), randomFn)
      } else {
        consecutiveFailures += 1
        if (consecutiveFailures === 3) {
          input.note?.(`Critique Remote sync paused (${synced.ok ? 'unexpected response' : synced.error}). Retrying automatically…`)
        }
        delay = jitterDelay(Math.min(delay * 2, maxInterval), randomFn)
      }
      if (!abort.signal.aborted) {
        await sleep(delay)
      }
    }
  })()
  void loop.catch(() => undefined)
  return {
    get agentId() { return agentId },
    get protocolVersion() { return negotiatedProtocol },
    get sessionEpoch() { return sessionEpoch },
    get droppedEvents() { return totalDroppedEvents },
    origin,
    url: browserUrl,
    async close() {
      if (abort.signal.aborted) return
      abort.abort()
      await writes
      const finalAcks = [...pendingAcks.values()].slice(0, 80)
      await postJson(
        fetchImpl,
        `${origin}/api/new/v1/code/relay/agent/${agentId}`,
        {
          authorization: `Bearer ${agentToken}`,
          'content-type': 'application/json',
        },
        {
          protocolVersion: CRITIQUE_CODE_SITE_PROTOCOL_VERSION,
          sessionEpoch,
          events: [],
          ...(finalAcks.length > 0 ? { commandAcks: finalAcks } : {}),
          disconnect: true,
        },
        1_500,
      ).catch(() => undefined)
    },
  }
}

function applySiteCommand(
  host: CritiqueCodeSiteRelayHost,
  command: CritiqueCodeSiteCommand,
  options: {
    allowRemoteAlwaysApproval: boolean
    onAsyncError: (error: unknown) => void
    onAsyncSuccess: () => void
  },
): { status: CritiqueCodeSiteCommandAckState; reason?: string } {
  const kind = command.kind as string
  const payload = command.payload ?? {}

  if (kind === 'steer') {
    const text = typeof payload.text === 'string' ? payload.text.trim() : ''
    if (!text) return { status: 'rejected', reason: 'empty_text' }
    if (PRIVILEGED_SLASH_COMMAND.test(text)) {
      return { status: 'rejected', reason: 'privileged_slash_command_disallowed' }
    }
    try {
      if (typeof host.steer === 'function') {
        const res = host.steer(text)
        if (res && typeof (res as Promise<boolean>).then === 'function') {
          void (res as Promise<boolean>)
            .then((ok) => {
              if (!ok) host.push(text)
              options.onAsyncSuccess()
            })
            .catch((error) => {
              options.onAsyncError(error)
            })
          return { status: 'started' }
        }
        if (!res) host.push(text)
        return { status: 'completed' }
      }
      const pushed = host.push(text)
      return pushed ? { status: 'completed' } : { status: 'rejected', reason: 'host_declined' }
    } catch (error) {
      return { status: 'uncertain', reason: error instanceof Error ? error.message : String(error) }
    }
  }

  if (kind === 'prompt') {
    const text = typeof payload.text === 'string' ? payload.text.trim() : ''
    if (!text) return { status: 'rejected', reason: 'empty_text' }
    if (PRIVILEGED_SLASH_COMMAND.test(text)) {
      return { status: 'rejected', reason: 'privileged_slash_command_disallowed' }
    }
    try {
      const pushed = host.push(text)
      return pushed ? { status: 'accepted' } : { status: 'rejected', reason: 'host_declined' }
    } catch (error) {
      return { status: 'uncertain', reason: error instanceof Error ? error.message : String(error) }
    }
  }

  if (kind === 'exec') {
    // Never fall back to whichever exec happens to be pending; require exact ID match.
    const id = typeof payload.id === 'string' ? payload.id.trim() : ''
    const decision = payload.decision
    if (!id) {
      return { status: 'rejected', reason: 'missing_approval_id' }
    }
    if (decision !== 'approve' && decision !== 'deny' && decision !== 'always') {
      return { status: 'rejected', reason: 'invalid_decision' }
    }
    if (decision === 'always' && !options.allowRemoteAlwaysApproval) {
      return { status: 'rejected', reason: 'local_confirmation_required' }
    }
    if (typeof host.pendingExecId === 'function') {
      const currentPending = host.pendingExecId()
      if (!currentPending || currentPending !== id) {
        return { status: 'rejected', reason: 'stale_approval' }
      }
    }
    if (host.pendingExecDigest && (!payload.args_digest || payload.args_digest !== host.pendingExecDigest())) {
      return { status: 'rejected', reason: 'approval_digest_mismatch' }
    }
    try {
      const applied = host.approve(id, decision)
      return applied ? { status: 'completed' } : { status: 'rejected', reason: 'approval_not_pending' }
    } catch (error) {
      return { status: 'uncertain', reason: error instanceof Error ? error.message : String(error) }
    }
  }

  if (kind === 'interrupt') {
    if (!host.interrupt) return { status: 'rejected', reason: 'unsupported' }
    try {
      host.interrupt()
      return { status: 'completed' }
    } catch (error) {
      return { status: 'uncertain', reason: error instanceof Error ? error.message : String(error) }
    }
  }

  if (kind === 'diff') {
    const path = typeof payload.path === 'string' ? payload.path.trim() : undefined
    return runAsyncOrPush(
      host.requestDiff ? () => host.requestDiff!(path || undefined) : undefined,
      () => host.push(path ? `/diff ${path}` : '/diff'),
      options,
    )
  }

  if (kind === 'review') {
    const depth = typeof payload.depth === 'string' ? payload.depth.trim() : undefined
    const focus = Array.isArray(payload.focus)
      ? payload.focus.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : undefined
    const base_ref = typeof payload.base_ref === 'string' ? payload.base_ref.trim() : undefined
    return runAsyncOrPush(
      host.startReview
        ? () => host.startReview!({ ...(depth ? { depth } : {}), ...(focus ? { focus } : {}), ...(base_ref ? { base_ref } : {}) })
        : undefined,
      () => host.push(depth ? `/review ${depth}` : '/review'),
      options,
    )
  }

  if (kind === 'repair') {
    return runAsyncOrPush(
      host.startRepair ? () => host.startRepair!() : undefined,
      () => host.push('/repair'),
      options,
    )
  }

  if (kind === 'model') {
    const model = typeof payload.model === 'string' ? payload.model.trim() : ''
    if (!model) return { status: 'rejected', reason: 'missing_model' }
    return runAsyncOrPush(
      host.setModel ? () => host.setModel!(model) : undefined,
      () => host.push(`/model ${model}`),
      options,
    )
  }

  if (kind === 'thinking') {
    const level = typeof payload.level === 'string' ? payload.level.trim() : ''
    if (!level) return { status: 'rejected', reason: 'missing_level' }
    return runAsyncOrPush(
      host.setThinking ? () => host.setThinking!(level) : undefined,
      () => host.push(`/thinking ${level}`),
      options,
    )
  }

  if (kind === 'new_session') {
    return runAsyncOrPush(
      host.newSession ? () => host.newSession!() : undefined,
      () => host.push('/new'),
      options,
    )
  }

  return { status: 'rejected', reason: 'unknown_command_kind' }
}

function runAsyncOrPush(
  handler: (() => Promise<void> | void) | undefined,
  fallbackPush: () => boolean,
  options: {
    onAsyncError: (error: unknown) => void
    onAsyncSuccess: () => void
  },
): { status: CritiqueCodeSiteCommandAckState; reason?: string } {
  try {
    if (handler) {
      const result = handler()
      if (result && typeof (result as Promise<void>).then === 'function') {
        void (result as Promise<void>)
          .then(() => options.onAsyncSuccess())
          .catch((error) => options.onAsyncError(error))
        return { status: 'started' }
      }
      return { status: 'completed' }
    }
    const ok = fallbackPush()
    return ok ? { status: 'accepted' } : { status: 'rejected', reason: 'host_declined' }
  } catch (error) {
    return { status: 'uncertain', reason: error instanceof Error ? error.message : String(error) }
  }
}

async function postJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  parentSignal?: AbortSignal,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; error: string; status?: number; body?: Record<string, unknown> }> {
  const controller = new AbortController()
  const onParentAbort = () => controller.abort()
  if (parentSignal) {
    if (parentSignal.aborted) return { ok: false, error: 'Aborted' }
    parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const json = await response.json().catch(() => ({})) as Record<string, unknown>
    if (!response.ok) {
      return { ok: false, error: String(json.error ?? `HTTP ${response.status}`), status: response.status, body: json }
    }
    return { ok: true, body: json }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', onParentAbort)
  }
}
