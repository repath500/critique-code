import { getOpenRouterRequestConfig, buildOpenRouterFetchHeaders } from '../ai/openrouter.ts'
import { CODING_NEED_AXES, clamp01, zeroNeeds, type CodingNeedVector, type CodingRouterTask } from './coding-router-types.ts'
import type { CodingRouterObservation } from './coding-router-observation.ts'
import { CODING_MODEL_PORTFOLIO } from './coding-model-portfolio.ts'

export const CODING_ROUTER_BRAIN_MODEL = 'deepseek/deepseek-v4-flash-0731'
export const CODING_ROUTER_BRAIN_TIMEOUT_MS = 650

export type CodingRouterBrainIntent = {
  needs: CodingNeedVector
  task: CodingRouterTask | null
  preferredModels: string[]
  confidence: number
  escalate: boolean
  notes: string
}

const PORTFOLIO_IDS = new Set(CODING_MODEL_PORTFOLIO.map((card) => card.id))

function parseTask(value: unknown): CodingRouterTask | null {
  return value === 'complete' || value === 'edit' || value === 'agent' || value === 'reason' || value === 'multimodal'
    ? value
    : null
}

function parseNeeds(raw: unknown): CodingNeedVector {
  const needs = zeroNeeds()
  if (!raw || typeof raw !== 'object') return needs
  const record = raw as Record<string, unknown>
  for (const axis of CODING_NEED_AXES) {
    const value = record[axis]
    if (typeof value === 'number') needs[axis] = clamp01(value)
  }
  return needs
}

export function parseCodingRouterBrainIntent(payload: unknown): CodingRouterBrainIntent | null {
  const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
  if (!record) return null
  const preferred = Array.isArray(record.preferredModels)
    ? record.preferredModels.filter((id): id is string => typeof id === 'string' && PORTFOLIO_IDS.has(id))
    : []
  return {
    needs: parseNeeds(record.needs),
    task: parseTask(record.task),
    preferredModels: preferred,
    confidence: typeof record.confidence === 'number' ? clamp01(record.confidence) : 0.5,
    escalate: record.escalate === true,
    notes: typeof record.notes === 'string' ? record.notes.slice(0, 280) : '',
  }
}

function extractJsonObject(text: string) {
  const trimmed = text.trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(trimmed.slice(start, end + 1)) as unknown
  } catch {
    return null
  }
}

function brainPrompt(observation: CodingRouterObservation) {
  const catalog = CODING_MODEL_PORTFOLIO.map(
    (card) =>
      `${card.id} :: ctx=${card.contextTokens} vision=${card.vision} speed=${card.speed.toFixed(2)} cost=${card.cost.toFixed(2)} tools=${card.axes.toolCalling.toFixed(2)} reason=${card.axes.deepReason.toFixed(2)}`,
  ).join('\n')

  return [
    'You are Critique Auto, a coding-model router. Score what this request needs, then pick specialists from the portfolio.',
    'Return JSON only with keys: needs (0-1 on toolCalling,codeEdit,fimComplete,deepReason,longContext,vision,video,agentHorizon,speed,economy), task (complete|edit|agent|reason|multimodal), preferredModels (1-3 portfolio ids), confidence (0-1), escalate (boolean), notes (short).',
    'Prefer SWE specialists over general chat models. Do not invent ids.',
    `Observation: tools=${observation.hasTools} inFlight=${observation.toolLoopInFlight} vision=${observation.hasVision} video=${observation.hasVideo} tokens~${observation.approxPromptTokens} turns=${observation.turnCount} toolErrors=${observation.toolErrorCount} toolNames=${observation.toolNames.join(',') || 'none'}`,
    `Portfolio:\n${catalog}`,
    `Latest user:\n${observation.lastUserText || observation.transcript.slice(-2_000)}`,
  ].join('\n\n')
}

export type CodingRouterBrainDeps = {
  complete?: (prompt: string, signal: AbortSignal) => Promise<string>
}

async function defaultComplete(prompt: string, signal: AbortSignal) {
  const config = getOpenRouterRequestConfig()
  const response = await fetch(`${config.baseURL}/chat/completions`, {
    method: 'POST',
    headers: buildOpenRouterFetchHeaders({ apiKey: config.apiKey }),
    signal,
    body: JSON.stringify({
      model: CODING_ROUTER_BRAIN_MODEL,
      temperature: 0,
      max_tokens: 280,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Return compact JSON for a coding model router. No markdown.' },
        { role: 'user', content: prompt },
      ],
    }),
  })
  if (!response.ok) {
    throw new Error(`coding router brain failed: ${response.status}`)
  }
  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>
  }
  const content = payload.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('')
  }
  throw new Error('coding router brain returned no content')
}

export async function runCodingRouterBrain(
  observation: CodingRouterObservation,
  deps: CodingRouterBrainDeps = {},
): Promise<CodingRouterBrainIntent | null> {
  const complete = deps.complete ?? defaultComplete
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CODING_ROUTER_BRAIN_TIMEOUT_MS)
  try {
    const text = await complete(brainPrompt(observation), controller.signal)
    return parseCodingRouterBrainIntent(extractJsonObject(text))
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
