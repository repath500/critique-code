import { classifyCodingRequest, type CodingRouterClassification } from './coding-router-classify.ts'
import type { CodingRouterBrainIntent } from './coding-router-brain.ts'
import { observationNeeds, type CodingRouterObservation } from './coding-router-observation.ts'
import { semanticNeedsFromText } from './coding-router-semantic.ts'
import { mixNeeds, type CodingNeedVector, type CodingRouterTask } from './coding-router-types.ts'

export function taskFromNeeds(needs: CodingNeedVector, classifiedTask: CodingRouterTask | null): CodingRouterTask {
  if (classifiedTask) return classifiedTask
  if (needs.vision >= 0.55 || needs.video >= 0.45) return 'multimodal'
  if (needs.toolCalling >= 0.62 || needs.agentHorizon >= 0.7) return 'agent'
  if (needs.deepReason >= 0.58 && needs.deepReason >= needs.codeEdit + 0.04) return 'reason'
  if (needs.fimComplete >= 0.5 && needs.fimComplete >= needs.codeEdit) return 'complete'
  return 'edit'
}

export function taskFromObservation(observation: CodingRouterObservation): CodingRouterTask {
  if (observation.hasVision || observation.hasVideo) return 'multimodal'
  if (observation.hasTools || observation.toolLoopInFlight) return 'agent'
  if (observation.looksLikeFim) return 'complete'
  return 'edit'
}

export function assembleCodingRouterNeeds(args: {
  observation: CodingRouterObservation
  classified: CodingRouterClassification
  semantic: CodingNeedVector
  intent: CodingRouterBrainIntent | null
}): CodingNeedVector {
  const parts = [
    { weight: 0.22, needs: observationNeeds(args.observation) },
    { weight: 0.16, needs: args.semantic },
    { weight: 0.36, needs: args.classified.needs },
  ]
  const brainEnergy = args.intent ? Object.values(args.intent.needs).reduce((sum, value) => sum + value, 0) : 0
  if (args.intent && brainEnergy > 0.15) parts.push({ weight: 0.4, needs: args.intent.needs })
  let needs = mixNeeds(parts)

  if (args.observation.hasVision) needs = { ...needs, vision: 1 }
  if (args.observation.hasVideo) needs = { ...needs, video: 1 }
  if (args.observation.hasTools) {
    needs = {
      ...needs,
      toolCalling: Math.max(needs.toolCalling, 0.88),
      agentHorizon: Math.max(needs.agentHorizon, 0.72),
    }
  }
  if (args.observation.struggling || args.intent?.escalate) {
    needs = {
      ...needs,
      deepReason: Math.max(needs.deepReason, 0.7),
      economy: Math.min(needs.economy, 0.2),
      speed: Math.min(needs.speed, 0.25),
    }
  }
  return needs
}

export function scoreCodingRequest(observation: CodingRouterObservation) {
  const classified = classifyCodingRequest(observation)
  const semantic = semanticNeedsFromText(`${observation.lastUserText}\n${observation.transcript.slice(-3_000)}`)
  return { classified, semantic }
}
