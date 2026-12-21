import { randomUUID } from 'node:crypto'
import type { CodingModelRung, CodingNeedVector, CodingRouterTask } from './coding-router-types.ts'

export type CodingRouterSession = {
  id: string
  userId?: string
  primary: string
  rung: CodingModelRung
  escalated: boolean
  turnCount: number
  updatedAt: number
  fingerprint?: string
  provider?: string | null
  task?: CodingRouterTask
  needs?: CodingNeedVector
  confidence?: number
}

const SESSION_TTL_MS = 2 * 60 * 60 * 1000
const SESSION_CAP = 8_000
const PRUNE_INTERVAL_OPS = 128
const PRUNE_INTERVAL_MS = 30_000

export type CodingRouterSessionStoreOptions = {
  ttlMs?: number
  cap?: number
  now?: () => number
}

export function createCodingRouterSessionStore(options: CodingRouterSessionStoreOptions = {}) {
  const ttlMs = options.ttlMs ?? SESSION_TTL_MS
  const cap = options.cap ?? SESSION_CAP
  const now = options.now ?? (() => Date.now())
  const sessions = new Map<string, CodingRouterSession>()
  const fingerprints = new Map<string, string>()
  let opsSincePrune = 0
  let lastPrunedAt = 0

  function forget(id: string) {
    const session = sessions.get(id)
    sessions.delete(id)
    if (session?.fingerprint && fingerprints.get(session.fingerprint) === id) {
      fingerprints.delete(session.fingerprint)
    }
  }

  function evictOverflow() {
    while (sessions.size > cap) {
      const oldest = sessions.keys().next().value
      if (!oldest) break
      forget(oldest)
    }
  }

  function maybePrune(currentMs = now()) {
    opsSincePrune += 1
    if (
      sessions.size <= cap &&
      opsSincePrune < PRUNE_INTERVAL_OPS &&
      currentMs - lastPrunedAt < PRUNE_INTERVAL_MS
    ) {
      return
    }
    opsSincePrune = 0
    lastPrunedAt = currentMs
    for (const [id, session] of sessions) {
      if (currentMs - session.updatedAt > ttlMs) {
        forget(id)
      } else {
        // Map preserves insertion/access order (LRU): once we hit a fresh entry,
        // all subsequent entries are newer, so we can stop scanning early.
        break
      }
    }
    evictOverflow()
  }

  function get(id: string | null | undefined) {
    if (!id) return null
    const currentMs = now()
    maybePrune(currentMs)
    const session = sessions.get(id)
    if (!session) return null
    if (currentMs - session.updatedAt > ttlMs) {
      forget(id)
      return null
    }
    sessions.delete(id)
    sessions.set(id, session)
    return session
  }

  function put(session: CodingRouterSession) {
    const currentMs = now()
    maybePrune(currentMs)
    const previous = sessions.get(session.id)
    if (
      previous?.fingerprint &&
      previous.fingerprint !== session.fingerprint &&
      fingerprints.get(previous.fingerprint) === session.id
    ) {
      fingerprints.delete(previous.fingerprint)
    }
    const next = { ...session, updatedAt: currentMs }
    sessions.delete(session.id)
    sessions.set(session.id, next)
    if (next.fingerprint) fingerprints.set(next.fingerprint, session.id)
    if (sessions.size > cap) evictOverflow()
    return next
  }

  return {
    get,
    getByFingerprint(fingerprint: string | null | undefined) {
      if (!fingerprint) return null
      return get(fingerprints.get(fingerprint) ?? null)
    },
    put,
    rememberProvider(id: string | null | undefined, provider: string | null | undefined) {
      const trimmed = provider?.trim()
      if (!id || !trimmed) return null
      const session = get(id)
      if (!session) return null
      return put({ ...session, provider: trimmed.slice(0, 80) })
    },
    mintId() {
      return `crs_${randomUUID().replace(/-/g, '').slice(0, 24)}`
    },
    size() {
      return sessions.size
    },
  }
}

export const codingRouterSessions = createCodingRouterSessionStore()

export function rememberCodingRouterProvider(sessionId: string | null | undefined, provider: string | null | undefined) {
  return codingRouterSessions.rememberProvider(sessionId, provider)
}
