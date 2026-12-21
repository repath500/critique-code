export const CODING_NEED_AXES = [
  'toolCalling',
  'codeEdit',
  'fimComplete',
  'deepReason',
  'longContext',
  'vision',
  'video',
  'agentHorizon',
  'speed',
  'economy',
] as const

export type CodingNeedAxis = (typeof CODING_NEED_AXES)[number]
export type CodingNeedVector = Record<CodingNeedAxis, number>

export const CODING_AUTO_PUBLIC_IDS = [
  'critique/auto',
  'critique/auto-fast',
  'critique/auto-best',
] as const

export type CodingAutoPublicId = (typeof CODING_AUTO_PUBLIC_IDS)[number]
export type CodingRouterObjective = 'fast' | 'balanced' | 'best'
export type CodingRouterTask = 'complete' | 'edit' | 'agent' | 'reason' | 'multimodal'
export type CodingRouterBrainStatus = 'live' | 'timeout' | 'error' | 'skipped'
export type CodingModelRung = 'efficient' | 'frontier'

export type CodingRouterCacheStatus = 'hit' | 'miss'

export type CodingRouteDecision = {
  publicId: CodingAutoPublicId
  objective: CodingRouterObjective
  task: CodingRouterTask
  primary: string
  fallbacks: string[]
  reasons: string[]
  confidence: number
  needs: CodingNeedVector
  brain: CodingRouterBrainStatus
  scores: Array<{ modelId: string; score: number }>
  rung: CodingModelRung
  sessionId: string
  escalated: boolean
  struggling: boolean
  cache: CodingRouterCacheStatus
  provider: string | null
}

export function zeroNeeds(): CodingNeedVector {
  return {
    toolCalling: 0,
    codeEdit: 0,
    fimComplete: 0,
    deepReason: 0,
    longContext: 0,
    vision: 0,
    video: 0,
    agentHorizon: 0,
    speed: 0,
    economy: 0,
  }
}

export function clamp01(value: number) {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

export function mixNeeds(parts: Array<{ weight: number; needs: CodingNeedVector }>): CodingNeedVector {
  const mixed = zeroNeeds()
  let weightSum = 0
  for (const part of parts) {
    if (part.weight <= 0) continue
    weightSum += part.weight
    for (const axis of CODING_NEED_AXES) {
      mixed[axis] += part.weight * part.needs[axis]
    }
  }
  if (weightSum <= 0) return mixed
  for (const axis of CODING_NEED_AXES) {
    mixed[axis] = clamp01(mixed[axis] / weightSum)
  }
  return mixed
}
