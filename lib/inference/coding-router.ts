/**
 * Critique coding auto-router.
 *
 * Thin orchestrator: observe → (sticky hit | classify/rank) → persist.
 * Policy, needs mixing, and OpenRouter payload live in sibling modules so
 * a healthy session does not re-score or hop providers.
 */

import {
  CODING_AUTO_PUBLIC_IDS,
  type CodingAutoPublicId,
  type CodingNeedVector,
  type CodingRouteDecision,
  type CodingRouterBrainStatus,
  type CodingRouterObjective,
  type CodingRouterTask,
} from './coding-router-types.ts'
import {
  CODING_MODEL_PORTFOLIO,
  getCodingModelRung,
  listCodingPortfolioForRung,
  scoreCodingModelCard,
} from './coding-model-portfolio.ts'
import { observeCodingRouterRequest } from './coding-router-observation.ts'
import {
  CODING_ROUTER_BRAIN_TIMEOUT_MS,
  runCodingRouterBrain,
  type CodingRouterBrainDeps,
  type CodingRouterBrainIntent,
} from './coding-router-brain.ts'
import {
  codingRouterSessions,
  createCodingRouterSessionStore,
  type CodingRouterSession,
} from './coding-router-session.ts'
import type { CodingModelRung } from './coding-router-types.ts'
import {
  codingRouterFingerprint,
  resolveStickyCard,
  shouldEscalateCodingSession,
  startingRung,
} from './coding-router-policy.ts'
import { assembleCodingRouterNeeds, scoreCodingRequest, taskFromNeeds, taskFromObservation } from './coding-router-needs.ts'
import {
  applyCodingRouteToChatPayload,
  codingRouterResponseHeaders,
  toOpenRouterRoutedModelId,
} from './coding-router-payload.ts'

export { CODING_AUTO_PUBLIC_IDS }
export type { CodingAutoPublicId, CodingRouteDecision, CodingRouterObjective, CodingRouterTask }
export { applyCodingRouteToChatPayload, codingRouterResponseHeaders, toOpenRouterRoutedModelId }

export const CODING_AUTO_OFFERS = [
  { publicId: 'critique/auto', displayName: 'Critique Auto (coding)' },
  { publicId: 'critique/auto-fast', displayName: 'Critique Auto Fast' },
  { publicId: 'critique/auto-best', displayName: 'Critique Auto Best' },
] as const

export function isCodingAutoModelId(modelId: string | null | undefined): boolean {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === 'auto' ||
    normalized === 'auto-fast' ||
    normalized === 'auto-best' ||
    normalized === 'critique/auto' ||
    normalized === 'critique/auto-fast' ||
    normalized === 'critique/auto-best'
  )
}

export function resolveCodingAutoPublicId(modelId: string | null | undefined): CodingAutoPublicId {
  const normalized = modelId?.trim().toLowerCase() ?? ''
  if (normalized === 'critique/auto-fast' || normalized === 'auto-fast') return 'critique/auto-fast'
  if (normalized === 'critique/auto-best' || normalized === 'auto-best') return 'critique/auto-best'
  return 'critique/auto'
}

export function resolveCodingRouterObjective(
  modelId: string | null | undefined,
  header?: string | null,
): CodingRouterObjective {
  const fromHeader = header?.trim().toLowerCase()
  if (fromHeader === 'fast' || fromHeader === 'balanced' || fromHeader === 'best') return fromHeader
  const publicId = resolveCodingAutoPublicId(modelId)
  if (publicId === 'critique/auto-fast') return 'fast'
  if (publicId === 'critique/auto-best') return 'best'
  return 'balanced'
}

function eligibleCards(args: {
  needs: CodingNeedVector
  promptTokens: number
  rung: CodingModelRung
}) {
  const pool = listCodingPortfolioForRung(args.rung)
  const eligible = pool.filter((card) => {
    if (args.needs.vision >= 0.55 && !card.vision) return false
    if (args.needs.video >= 0.45 && !card.video) return false
    if (args.promptTokens > card.contextTokens * 0.92) return false
    if (args.needs.toolCalling >= 0.7 && card.axes.toolCalling < 0.45) return false
    return true
  })
  if (eligible.length > 0) return eligible
  if (args.rung === 'efficient') {
    return eligibleCards({ ...args, rung: 'frontier' })
  }
  return CODING_MODEL_PORTFOLIO
}

export function rankCodingPortfolio(args: {
  needs: CodingNeedVector
  objective: CodingRouterObjective
  promptTokens: number
  preferredModels?: string[]
  rung: CodingModelRung
}) {
  const pool = eligibleCards({
    needs: args.needs,
    promptTokens: args.promptTokens,
    rung: args.rung,
  })
  const preferred = (args.preferredModels ?? []).filter((id) => getCodingModelRung(id) === args.rung)
  const ranked = pool
    .map((card) => {
      const preferenceIndex = preferred.indexOf(card.id)
      const preferenceBoost = preferenceIndex === 0 ? 0.22 : preferenceIndex > 0 ? 0.1 : 0
      return {
        modelId: card.id,
        score: scoreCodingModelCard({ card, needs: args.needs, objective: args.objective }) + preferenceBoost,
      }
    })
    .toSorted((left, right) => right.score - left.score)
  return ranked
}

export const CODING_ROUTER_BRAIN_SKIP_CONFIDENCE = 0.84

export function shouldRunCodingRouterBrain(
  observation: ReturnType<typeof observeCodingRouterRequest>,
  classified: { confidence: number; task: CodingRouterTask | null },
  explicitBrainDeps?: false | CodingRouterBrainDeps,
): boolean {
  if (explicitBrainDeps === false) return false
  // Always honor an explicitly injected brain implementation (e.g. tests or custom overrides).
  if (explicitBrainDeps && typeof explicitBrainDeps.complete === 'function') return true
  if (observation.struggling) return true
  if (observation.looksLikeFim && !observation.hasTools) return false
  if (classified.task && classified.confidence >= CODING_ROUTER_BRAIN_SKIP_CONFIDENCE) return false
  return true
}

function persistSession(
  store: ReturnType<typeof createCodingRouterSessionStore>,
  session: Omit<CodingRouterSession, 'updatedAt'> & { updatedAt?: number },
) {
  return store.put({ ...session, updatedAt: Date.now() })
}

export async function routeCodingInferenceRequest(args: {
  requestedModel: string
  body: Record<string, unknown>
  objectiveHeader?: string | null
  stickyModel?: string | null
  sessionId?: string | null
  userId?: string
  brain?: false | CodingRouterBrainDeps
  sessions?: ReturnType<typeof createCodingRouterSessionStore>
}): Promise<CodingRouteDecision> {
  const publicId = resolveCodingAutoPublicId(args.requestedModel)
  const objective = resolveCodingRouterObjective(args.requestedModel, args.objectiveHeader)
  const observation = observeCodingRouterRequest(args.body)
  const store = args.sessions ?? codingRouterSessions
  const fingerprint = codingRouterFingerprint({
    userId: args.userId,
    objective,
    firstUserText: observation.firstUserText,
    toolNames: observation.toolNames,
  })
  const existing =
    store.get(args.sessionId) ?? (args.userId ? store.getByFingerprint(fingerprint) : null)
  const sessionId = existing?.id ?? store.mintId()

  const escalateFromStruggle = shouldEscalateCodingSession({
    existing,
    struggling: observation.struggling,
  })
  const stickyRung: CodingModelRung = escalateFromStruggle
    ? 'frontier'
    : (existing?.rung ?? startingRung(objective))
  const sticky = resolveStickyCard({
    existing,
    observation,
    rung: stickyRung,
    shouldEscalate: escalateFromStruggle,
  })

  if (existing && sticky.card && !escalateFromStruggle) {
    const nextSession = persistSession(store, {
      ...existing,
      id: sessionId,
      userId: args.userId ?? existing.userId,
      fingerprint,
      turnCount: existing.turnCount + 1,
      task: existing.task ?? taskFromObservation(observation),
      needs: existing.needs,
      confidence: existing.confidence,
    })
    const task = nextSession.task ?? taskFromObservation(observation)
    const needs = nextSession.needs ?? observationNeedsStub(observation)
    return {
      publicId,
      objective,
      task,
      primary: sticky.card.id,
      fallbacks: [],
      confidence: nextSession.confidence ?? 0.86,
      needs,
      brain: 'skipped',
      scores: [{ modelId: sticky.card.id, score: 1 }],
      rung: nextSession.rung,
      sessionId,
      escalated: nextSession.escalated,
      struggling: observation.struggling,
      cache: 'hit',
      provider: nextSession.provider ?? null,
      reasons: [
        `objective:${objective}`,
        `task:${task}`,
        `rung:${nextSession.rung}`,
        'brain:skipped',
        `session:${sessionId}`,
        `sticky:${sticky.card.id}`,
        'cache:hit',
        observation.hasTools ? 'obs:tools' : 'obs:no_tools',
        observation.hasVision ? 'obs:vision' : null,
        observation.struggling ? 'obs:struggle' : null,
      ].filter((value): value is string => Boolean(value)),
    }
  }

  const { classified, semantic } = scoreCodingRequest(observation)
  let intent: CodingRouterBrainIntent | null = null
  let brain: CodingRouterBrainStatus = 'skipped'
  if (shouldRunCodingRouterBrain(observation, classified, args.brain)) {
    const brainDeps = args.brain === undefined || args.brain === false ? {} : args.brain
    const timeoutBudget = brainDeps.timeoutMs ?? CODING_ROUTER_BRAIN_TIMEOUT_MS
    const started = Date.now()
    intent = await runCodingRouterBrain(observation, brainDeps)
    brain = intent ? 'live' : Date.now() - started >= timeoutBudget - 20 ? 'timeout' : 'error'
  }

  const shouldEscalate = shouldEscalateCodingSession({
    existing,
    struggling: observation.struggling,
    brainEscalate: intent?.escalate,
  })
  const rung: CodingModelRung = shouldEscalate ? 'frontier' : (existing?.rung ?? startingRung(objective))
  const needs = assembleCodingRouterNeeds({ observation, classified, semantic, intent })
  const preferredModels = [args.stickyModel, ...(intent?.preferredModels ?? [])].filter(
    (id): id is string => Boolean(id),
  )
  const ranked = rankCodingPortfolio({
    needs,
    objective,
    promptTokens: observation.approxPromptTokens,
    preferredModels,
    rung,
  })
  const primary = ranked[0]?.modelId ?? 'bytedance-seed/seed-2-1-turbo'
  const fallbacks = ranked
    .map((row) => row.modelId)
    .filter((id) => id !== primary && getCodingModelRung(id) === rung)
    .slice(0, 2)

  const task = taskFromNeeds(needs, intent?.task ?? classified.task)
  const top = ranked[0]?.score ?? 0
  const second = ranked[1]?.score ?? 0
  const confidence = intent?.confidence
    ? Math.min(1, intent.confidence * 0.7 + Math.max(0, top - second) * 0.8)
    : Math.min(1, 0.45 + Math.max(0, top - second))
  const provider = shouldEscalate ? null : (existing?.provider ?? null)

  persistSession(store, {
    id: sessionId,
    userId: args.userId ?? existing?.userId,
    primary,
    rung,
    escalated: Boolean(existing?.escalated || shouldEscalate),
    turnCount: (existing?.turnCount ?? 0) + 1,
    fingerprint,
    provider,
    task,
    needs,
    confidence,
  })

  return {
    publicId,
    objective,
    task,
    primary,
    fallbacks,
    confidence,
    needs,
    brain,
    scores: ranked.slice(0, 5),
    rung,
    sessionId,
    escalated: Boolean(existing?.escalated || shouldEscalate),
    struggling: observation.struggling,
    cache: 'miss',
    provider,
    reasons: [
      `objective:${objective}`,
      `task:${task}`,
      `rung:${rung}`,
      `brain:${brain}`,
      `session:${sessionId}`,
      `scored:${primary}`,
      'cache:miss',
      classified.task ? `class:${classified.task}` : null,
      shouldEscalate ? 'escalated' : null,
      sticky.veto && sticky.veto !== 'missing' ? `veto:${sticky.veto}` : null,
      observation.struggling ? 'obs:struggle' : null,
      observation.hasTools ? 'obs:tools' : 'obs:no_tools',
      observation.hasVision ? 'obs:vision' : null,
      intent?.notes ? `brain:${intent.notes}` : null,
    ].filter((value): value is string => Boolean(value)),
  }
}

function observationNeedsStub(observation: ReturnType<typeof observeCodingRouterRequest>): CodingNeedVector {
  return {
    toolCalling: observation.hasTools ? 0.9 : 0,
    codeEdit: observation.codeSurface,
    fimComplete: observation.looksLikeFim ? 0.7 : 0,
    deepReason: 0,
    longContext: 0,
    vision: observation.hasVision ? 1 : 0,
    video: observation.hasVideo ? 1 : 0,
    agentHorizon: observation.hasTools ? 0.72 : 0,
    speed: 0,
    economy: 0,
  }
}
