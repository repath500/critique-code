import { clamp01, zeroNeeds, type CodingNeedVector } from './coding-router-types.ts'

export type CodingRouterObservation = {
  hasTools: boolean
  toolLoopInFlight: boolean
  toolNames: string[]
  hasVision: boolean
  hasVideo: boolean
  approxPromptTokens: number
  turnCount: number
  toolErrorCount: number
  codeSurface: number
  transcript: string
  lastUserText: string
  firstUserText: string
  struggling: boolean
  looksLikeFim: boolean
}

const ERROR_SIGNAL =
  /\b(traceback|exception|error:|exit code [1-9]|npm err!|typeerror|panic:|fatal:|failed to compile|assert(?:ion)?error)\b/i

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function collectText(content: unknown, into: string[]) {
  if (typeof content === 'string') {
    into.push(content)
    return
  }
  if (!Array.isArray(content)) return
  for (const part of content) {
    if (typeof part === 'string') into.push(part)
    else if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
      into.push((part as { text: string }).text)
    }
  }
}

function contentHasType(content: unknown, types: Set<string>) {
  if (!Array.isArray(content)) return false
  return content.some((part) => {
    const record = asRecord(part)
    return typeof record?.type === 'string' && types.has(record.type)
  })
}

function toolNamesFrom(body: Record<string, unknown>) {
  if (!Array.isArray(body.tools)) return []
  return body.tools.flatMap((tool) => {
    const record = asRecord(tool)
    const fn = asRecord(record?.function)
    const name = typeof fn?.name === 'string' ? fn.name : typeof record?.name === 'string' ? record.name : null
    return name ? [name] : []
  })
}

export function observeCodingRouterRequest(body: Record<string, unknown>): CodingRouterObservation {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const toolNames = toolNamesFrom(body)
  const hasDeclaredTools =
    toolNames.length > 0 ||
    (typeof body.tool_choice === 'string' && body.tool_choice !== 'none') ||
    Boolean(asRecord(body.tool_choice))

  const texts: string[] = []
  let hasVision = false
  let hasVideo = false
  let toolLoopInFlight = false
  let toolErrorCount = 0
  let firstUserText = ''
  let lastUserText = ''

  for (const raw of messages) {
    const message = asRecord(raw)
    if (!message) continue
    const role = message.role
    const chunk: string[] = []
    collectText(message.content, chunk)
    texts.push(...chunk)
    if (role === 'user' && chunk.length > 0) {
      const piece = chunk.join('\n')
      if (!firstUserText) firstUserText = piece
      lastUserText = piece
    }
    if (contentHasType(message.content, new Set(['image_url', 'image', 'input_image']))) hasVision = true
    if (contentHasType(message.content, new Set(['video_url', 'input_video']))) hasVideo = true
    if (role === 'tool' || (Array.isArray(message.tool_calls) && message.tool_calls.length > 0)) {
      toolLoopInFlight = true
    }
    if (role === 'tool') {
      const blob = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '')
      if (ERROR_SIGNAL.test(blob)) toolErrorCount += 1
    }
  }

  const transcript = texts.join('\n')
  const codeFences = (transcript.match(/```/g) ?? []).length
  const pathHits = (transcript.match(/\b(?:src|lib|app|packages)\/[\w./-]+\.\w{1,8}\b/g) ?? []).length
  const codeSurface = clamp01(codeFences * 0.12 + pathHits * 0.08 + (/\b(?:diff --git|function |const |class |import )/i.test(transcript) ? 0.2 : 0))
  const struggling =
    toolErrorCount >= 2 ||
    (toolErrorCount >= 1 && messages.length >= 8) ||
    /\b(keep failing|i am stuck|going in circles|same error again)\b/i.test(lastUserText)
  const hasPrefixSuffix = typeof body.prefix === 'string' || typeof body.suffix === 'string'
  const looksLikeFim =
    hasPrefixSuffix ||
    (!hasDeclaredTools &&
      !toolLoopInFlight &&
      lastUserText.length > 0 &&
      lastUserText.length < 1_200 &&
      /\b(?:complete (?:this|the)|fill[- ]in[- ]the[- ]middle|autocomplete|ghost text|unfinished (?:function|snippet))\b/i.test(
        lastUserText,
      ))

  return {
    hasTools: hasDeclaredTools || toolLoopInFlight,
    toolLoopInFlight,
    toolNames,
    hasVision,
    hasVideo,
    approxPromptTokens: Math.ceil(transcript.length / 4),
    turnCount: messages.length,
    toolErrorCount,
    codeSurface,
    transcript: transcript.slice(-12_000),
    lastUserText: lastUserText.slice(-4_000),
    firstUserText: firstUserText.slice(0, 1_600),
    struggling,
    looksLikeFim,
  }
}

export function observationNeeds(observation: CodingRouterObservation): CodingNeedVector {
  const needs = zeroNeeds()
  if (observation.hasTools || observation.toolLoopInFlight) {
    needs.toolCalling = observation.toolLoopInFlight ? 0.96 : 0.9
    needs.agentHorizon = observation.turnCount > 6 ? 0.88 : 0.78
    needs.codeEdit = Math.max(needs.codeEdit, 0.7)
  }
  if (observation.hasVision) needs.vision = 1
  if (observation.hasVideo) {
    needs.video = 1
    needs.vision = Math.max(needs.vision, 0.7)
  }
  if (observation.approxPromptTokens >= 48_000) needs.longContext = clamp01((observation.approxPromptTokens - 24_000) / 80_000)
  if (observation.approxPromptTokens >= 90_000) needs.deepReason = Math.max(needs.deepReason, 0.55)
  if (observation.toolErrorCount > 0) {
    needs.deepReason = Math.max(needs.deepReason, 0.72)
    needs.toolCalling = Math.max(needs.toolCalling, 0.92)
    needs.economy = 0.15
    needs.speed = 0.2
  }
  needs.codeEdit = Math.max(needs.codeEdit, observation.codeSurface)
  if (observation.looksLikeFim && !observation.hasTools) {
    needs.fimComplete = Math.max(needs.fimComplete, 0.7)
    needs.speed = Math.max(needs.speed, 0.55)
    needs.economy = Math.max(needs.economy, 0.45)
    needs.agentHorizon = Math.min(needs.agentHorizon, 0.25)
  } else if (!observation.hasTools && observation.codeSurface < 0.15 && observation.approxPromptTokens < 1_200) {
    needs.fimComplete = 0.28
    needs.speed = 0.35
    needs.economy = 0.4
  }
  return needs
}
