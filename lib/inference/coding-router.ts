/**
 * Critique coding auto-router.
 *
 * Session selector over Critique-resold Inference models. Efficient rung
 * first, sticky while healthy, one escalate onto the frontier rung if the
 * tool loop is stuck. OpenRouter only does provider sort behind the picked id.
 */

import {
  CODING_AUTO_PUBLIC_IDS,
  mixNeeds,
  type CodingAutoPublicId,
  type CodingNeedVector,
  type CodingRouteDecision,
  type CodingRouterBrainStatus,
  type CodingRouterObjective,
  type CodingRouterTask,
} from './coding-router-types.ts'
import {
  CODING_MODEL_PORTFOLIO,
  getCodingModelCard,
  getCodingModelRung,
  listCodingPortfolioForRung,
  scoreCodingModelCard,
} from './coding-model-portfolio.ts'
import { observationNeeds, observeCodingRouterRequest } from './coding-router-observation.ts'
import { semanticNeedsFromText } from './coding-router-semantic.ts'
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

export { CODING_AUTO_PUBLIC_IDS }
export type { CodingAutoPublicId, CodingRouteDecision, CodingRouterObjective, CodingRouterTask }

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

function taskFromNeeds(needs: CodingNeedVector, intentTask: CodingRouterTask | null): CodingRouterTask {
  if (intentTask) return intentTask
  if (needs.vision >= 0.55 || needs.video >= 0.45) return 'multimodal'
  if (needs.toolCalling >= 0.62 || needs.agentHorizon >= 0.7) return 'agent'
  if (needs.deepReason >= 0.58 && needs.deepReason >= needs.codeEdit) return 'reason'
  if (needs.fimComplete >= 0.5 && needs.fimComplete > needs.codeEdit + 0.08) return 'complete'
  return 'edit'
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

function startingRung(objective: CodingRouterObjective): CodingModelRung {
  return objective === 'best' ? 'frontier' : 'efficient'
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
  const existing = store.get(args.sessionId) ?? null
  const sessionId = existing?.id ?? store.mintId()
  const observed = observationNeeds(observation)
  const semantic = semanticNeedsFromText(`${observation.lastUserText}\n${observation.transcript.slice(-3_000)}`)

  const struggling = observation.struggling
  const skipBrain = Boolean(existing?.primary) && !struggling
  let intent: CodingRouterBrainIntent | null = null
  let brain: CodingRouterBrainStatus = 'skipped'
  if (args.brain !== false && !skipBrain) {
    const started = Date.now()
    intent = await runCodingRouterBrain(observation, args.brain === undefined ? {} : args.brain)
    brain = intent ? 'live' : Date.now() - started >= CODING_ROUTER_BRAIN_TIMEOUT_MS - 20 ? 'timeout' : 'error'
  }

  const parts = [
    { weight: 0.28, needs: observed },
    { weight: 0.32, needs: semantic },
  ]
  const brainEnergy = intent ? Object.values(intent.needs).reduce((sum, value) => sum + value, 0) : 0
  if (intent && brainEnergy > 0.15) parts.push({ weight: 0.4, needs: intent.needs })
  let needs = mixNeeds(parts)

  if (observation.hasVision) needs = { ...needs, vision: 1 }
  if (observation.hasVideo) needs = { ...needs, video: 1 }
  if (observation.hasTools) {
    needs = {
      ...needs,
      toolCalling: Math.max(needs.toolCalling, 0.88),
      agentHorizon: Math.max(needs.agentHorizon, 0.72),
    }
  }
  if (struggling || intent?.escalate) {
    needs = {
      ...needs,
      deepReason: Math.max(needs.deepReason, 0.7),
      economy: Math.min(needs.economy, 0.2),
      speed: Math.min(needs.speed, 0.25),
    }
  }

  const shouldEscalate = Boolean((struggling || intent?.escalate) && existing && !existing.escalated && existing.rung === 'efficient')
  const rung: CodingModelRung = shouldEscalate
    ? 'frontier'
    : existing && !shouldEscalate
      ? existing.rung
      : startingRung(objective)

  const stickyId = args.stickyModel || existing?.primary || null
  const stickyCard = stickyId ? getCodingModelCard(stickyId) : null
  const stickyOk =
    Boolean(stickyCard) &&
    !shouldEscalate &&
    !(struggling || intent?.escalate) &&
    (!observation.hasVision || stickyCard!.vision) &&
    getCodingModelRung(stickyCard!.id) === rung

  const ranked = rankCodingPortfolio({
    needs,
    objective,
    promptTokens: observation.approxPromptTokens,
    preferredModels: intent?.preferredModels,
    rung,
  })
  const primary = stickyOk && stickyCard ? stickyCard.id : ranked[0]?.modelId ?? 'bytedance-seed/seed-2.0-code'
  const sameRungFallbacks = ranked.map((row) => row.modelId).filter((id) => id !== primary)
  const otherRung = listCodingPortfolioForRung(rung === 'efficient' ? 'frontier' : 'efficient')
    .map((card) => card.id)
    .filter((id) => id !== primary)
  const fallbacks = [...sameRungFallbacks, ...otherRung].slice(0, 2)

  const nextSession: CodingRouterSession = {
    id: sessionId,
    userId: args.userId,
    primary,
    rung,
    escalated: Boolean(existing?.escalated || shouldEscalate),
    turnCount: (existing?.turnCount ?? 0) + 1,
    updatedAt: Date.now(),
  }
  store.put(nextSession)

  const task = taskFromNeeds(needs, intent?.task ?? null)
  const top = ranked[0]?.score ?? 0
  const second = ranked[1]?.score ?? 0
  const confidence = intent?.confidence
    ? Math.min(1, intent.confidence * 0.7 + Math.max(0, top - second) * 0.8)
    : Math.min(1, 0.45 + Math.max(0, top - second))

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
    escalated: nextSession.escalated,
    struggling,
    reasons: [
      `objective:${objective}`,
      `task:${task}`,
      `rung:${rung}`,
      `brain:${brain}`,
      `session:${sessionId}`,
      stickyOk ? `sticky:${primary}` : `scored:${primary}`,
      shouldEscalate ? 'escalated' : null,
      struggling ? 'obs:struggle' : null,
      observation.hasTools ? 'obs:tools' : 'obs:no_tools',
      observation.hasVision ? 'obs:vision' : null,
      intent?.notes ? `brain:${intent.notes}` : null,
    ].filter((value): value is string => Boolean(value)),
  }
}

export function toOpenRouterRoutedModelId(decision: CodingRouteDecision): string {
  const toolHeavy = decision.needs.toolCalling >= 0.55 || decision.task === 'agent' || decision.task === 'reason'
  if (decision.objective === 'fast' && !toolHeavy) {
    return `${decision.primary}:nitro`
  }
  return decision.primary
}

export function applyCodingRouteToChatPayload(
  body: Record<string, unknown>,
  decision: CodingRouteDecision,
): Record<string, unknown> {
  return {
    ...body,
    model: toOpenRouterRoutedModelId(decision),
    models: decision.fallbacks,
  }
}

export function codingRouterResponseHeaders(decision: CodingRouteDecision): Record<string, string> {
  return {
    'X-Critique-Router': 'coding-auto',
    'X-Critique-Router-Task': decision.task,
    'X-Critique-Router-Objective': decision.objective,
    'X-Critique-Routed-Model': decision.primary,
    'X-Critique-Router-Confidence': decision.confidence.toFixed(2),
    'X-Critique-Router-Brain': decision.brain,
    'X-Critique-Router-Session': decision.sessionId,
    'X-Critique-Router-Rung': decision.rung,
    'X-Critique-Router-Escalated': decision.escalated ? 'true' : 'false',
  }
}
