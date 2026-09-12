import { randomUUID } from 'node:crypto'
import type { CodingModelRung } from './coding-router-types.ts'

export type CodingRouterSession = {
  id: string
  userId?: string
  primary: string
  rung: CodingModelRung
  escalated: boolean
  turnCount: number
  updatedAt: number
}

const SESSION_TTL_MS = 2 * 60 * 60 * 1000
const SESSION_CAP = 8_000

export function createCodingRouterSessionStore() {
  const sessions = new Map<string, CodingRouterSession>()

  function prune(now = Date.now()) {
    for (const [id, session] of sessions) {
      if (now - session.updatedAt > SESSION_TTL_MS) sessions.delete(id)
    }
    while (sessions.size > SESSION_CAP) {
      const oldest = sessions.keys().next().value
      if (!oldest) break
      sessions.delete(oldest)
    }
  }

  return {
    get(id: string | null | undefined) {
      if (!id) return null
      prune()
      const session = sessions.get(id)
      if (!session) return null
      if (Date.now() - session.updatedAt > SESSION_TTL_MS) {
        sessions.delete(id)
        return null
      }
      return session
    },
    put(session: CodingRouterSession) {
      prune()
      sessions.set(session.id, { ...session, updatedAt: Date.now() })
      return session
    },
    mintId() {
      return `crs_${randomUUID().replace(/-/g, '').slice(0, 24)}`
    },
  }
}

export const codingRouterSessions = createCodingRouterSessionStore()
