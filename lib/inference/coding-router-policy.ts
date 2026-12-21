import { createHash } from 'node:crypto'
import { getCodingModelCard, getCodingModelRung, type CodingModelCard } from './coding-model-portfolio.ts'
import type { CodingRouterObservation } from './coding-router-observation.ts'
import type { CodingRouterSession } from './coding-router-session.ts'
import type { CodingModelRung, CodingRouterObjective } from './coding-router-types.ts'

export type StickyVeto = 'missing' | 'escalate' | 'vision' | 'video' | 'context' | 'tools' | 'rung'

export function startingRung(objective: CodingRouterObjective): CodingModelRung {
  return objective === 'best' ? 'frontier' : 'efficient'
}

export function codingRouterFingerprint(args: {
  userId?: string
  objective: CodingRouterObjective
  firstUserText: string
  toolNames: string[]
}): string {
  const tools = [...args.toolNames]
    .map((name) => name.trim())
    .filter(Boolean)
    .toSorted()
    .join(',')
  const raw = `${args.userId ?? ''}|${args.objective}|${args.firstUserText.slice(0, 1_600)}|${tools}`
  return createHash('sha256').update(raw).digest('hex').slice(0, 32)
}

export function shouldEscalateCodingSession(args: {
  existing: CodingRouterSession | null
  struggling: boolean
  brainEscalate?: boolean
}): boolean {
  if (!args.existing) return false
  if (args.existing.escalated) return false
  if (args.existing.rung !== 'efficient') return false
  return args.struggling || args.brainEscalate === true
}

export function stickyVeto(args: {
  card: CodingModelCard | null
  observation: CodingRouterObservation
  rung: CodingModelRung
  shouldEscalate: boolean
}): StickyVeto | null {
  if (!args.card) return 'missing'
  if (args.shouldEscalate) return 'escalate'
  if (args.observation.hasVision && !args.card.vision) return 'vision'
  if (args.observation.hasVideo && !args.card.video) return 'video'
  if (args.observation.approxPromptTokens > args.card.contextTokens * 0.92) return 'context'
  if (args.observation.hasTools && args.card.axes.toolCalling < 0.45) return 'tools'
  if (getCodingModelRung(args.card.id) !== args.rung) return 'rung'
  return null
}

export function resolveStickyCard(args: {
  existing: CodingRouterSession | null
  observation: CodingRouterObservation
  rung: CodingModelRung
  shouldEscalate: boolean
}): { card: CodingModelCard; veto: null } | { card: null; veto: StickyVeto } {
  const card = args.existing?.primary ? getCodingModelCard(args.existing.primary) : null
  const veto = stickyVeto({
    card,
    observation: args.observation,
    rung: args.rung,
    shouldEscalate: args.shouldEscalate,
  })
  if (veto || !card) return { card: null, veto: veto ?? 'missing' }
  return { card, veto: null }
}
