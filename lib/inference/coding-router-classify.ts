import {
  CODING_NEED_AXES,
  clamp01,
  zeroNeeds,
  type CodingNeedAxis,
  type CodingNeedVector,
  type CodingRouterTask,
} from './coding-router-types.ts'
import type { CodingRouterObservation } from './coding-router-observation.ts'

export type CodingRouterClassification = {
  needs: CodingNeedVector
  task: CodingRouterTask | null
  confidence: number
}

const TASK_PATTERNS: Record<Exclude<CodingRouterTask, 'multimodal'>, RegExp[]> = {
  complete: [
    /\bfill[- ]in[- ]the[- ]middle\b/i,
    /\b(?:fim|ghost text|inline autocomplete|tab complete)\b/i,
    /\bcomplete (?:this|the|my) (?:function|snippet|line|code|method)\b/i,
    /\bunfinished (?:function|snippet|method)\b/i,
    /\bprefix\b.{0,40}\bsuffix\b/i,
    /\bnext few tokens\b/i,
    /\bcursor (?:position|tab)\b/i,
  ],
  reason: [
    /\bthreat[- ]model\b/i,
    /\btenancy\b/i,
    /\bisolation invariant\b/i,
    /\bprove (?:the|an|correctness|isolation)\b/i,
    /\barchitecture(?:al)? (?:review|design|decision|tradeoff)/i,
    /\brace conditions?\b/i,
    /\bdeadlocks?\b/i,
    /\broot[- ]cause\b/i,
    /\bformal invariants?\b/i,
    /\bprotocol design\b/i,
    /\bsecurity review of auth\b/i,
    /\bcompare(?:ing)? tradeoffs\b/i,
    /\bdesign review\b/i,
  ],
  edit: [
    /\bimplement\b/i,
    /\brefactor\b/i,
    /\bpatch\b/i,
    /\badd (?:a |the )?(?:unit )?tests?\b/i,
    /\bfix (?:the |a |this )?(?:bug|failing|typecheck|test|issue)\b/i,
    /\bship\b/i,
    /\b(?:src|lib|app|packages)\/[\w./-]+\.\w{1,8}\b/,
    /\bwrite a focused diff\b/i,
    /\bedit (?:the )?(?:file|module|function)\b/i,
  ],
  agent: [
    /\bkeep going\b/i,
    /\bswe-bench\b/i,
    /\bagentic\b/i,
    /\btool loop\b/i,
    /\bexplore the repo\b/i,
    /\bissue to (?:pull request|pr)\b/i,
    /\bimplement then test\b/i,
    /\bwithout (?:the )?user steering\b/i,
    /\bmulti-file (?:change|refactor|implementation)\b/i,
  ],
}

const AXIS_PATTERNS: Partial<Record<CodingNeedAxis, RegExp[]>> = {
  longContext: [
    /\b(?:80k|100k|200k|1m)[- ]token\b/i,
    /\bwhole (?:repository|repo|codebase)\b/i,
    /\bmulti-file dumps?\b/i,
    /\blong stack traces?\b/i,
    /\bneedle in a haystack\b/i,
  ],
  speed: [/\b(?:snappy|low[- ]latency|interactive ide|quickly|asap)\b/i, /\buser waiting\b/i],
  economy: [/\b(?:cheap|budget|cost[- ]sensitive|avoid expensive)\b/i],
  vision: [/\b(?:screenshot|mockup|image_url|ui image|diagram of the|photo of an error)\b/i],
  video: [/\b(?:screen recording|input_video|watch the recording|video clip)\b/i],
}

function hitCount(text: string, patterns: RegExp[]) {
  let hits = 0
  for (const pattern of patterns) {
    if (pattern.test(text)) hits += 1
  }
  return hits
}

function strongestTask(text: string): { task: CodingRouterTask | null; score: number; second: number } {
  const scores: Array<{ task: Exclude<CodingRouterTask, 'multimodal'>; score: number }> = (
    Object.entries(TASK_PATTERNS) as Array<[Exclude<CodingRouterTask, 'multimodal'>, RegExp[]]>
  ).map(([task, patterns]) => ({ task, score: hitCount(text, patterns) }))
  scores.sort((left, right) => right.score - left.score)
  const top = scores[0]
  const second = scores[1]
  if (!top || top.score <= 0) return { task: null, score: 0, second: 0 }
  return { task: top.task, score: top.score, second: second?.score ?? 0 }
}

export function classifyCodingRequest(observation: CodingRouterObservation): CodingRouterClassification {
  const text = `${observation.lastUserText}\n${observation.transcript.slice(-2_000)}`
  const needs = zeroNeeds()
  const lexical = strongestTask(text)

  if (lexical.task === 'complete') {
    needs.fimComplete = clamp01(0.62 + lexical.score * 0.12)
    needs.speed = Math.max(needs.speed, 0.55)
    needs.economy = Math.max(needs.economy, 0.48)
    needs.codeEdit = Math.max(needs.codeEdit, 0.22)
  }
  if (lexical.task === 'edit') {
    needs.codeEdit = clamp01(0.7 + lexical.score * 0.08)
    needs.toolCalling = Math.max(needs.toolCalling, 0.45)
    needs.fimComplete = Math.min(needs.fimComplete, 0.22)
  }
  if (lexical.task === 'agent') {
    needs.toolCalling = clamp01(0.82 + lexical.score * 0.05)
    needs.agentHorizon = clamp01(0.78 + lexical.score * 0.06)
    needs.codeEdit = Math.max(needs.codeEdit, 0.72)
  }
  if (lexical.task === 'reason') {
    needs.deepReason = clamp01(0.78 + lexical.score * 0.08)
    needs.fimComplete = Math.min(needs.fimComplete, 0.12)
    needs.economy = Math.min(needs.economy, 0.28)
    needs.speed = Math.min(needs.speed, 0.3)
  }

  for (const axis of CODING_NEED_AXES) {
    const patterns = AXIS_PATTERNS[axis]
    if (!patterns) continue
    const hits = hitCount(text, patterns)
    if (hits > 0) needs[axis] = Math.max(needs[axis], clamp01(0.55 + hits * 0.15))
  }

  let task = lexical.task
  if (observation.hasVision || observation.hasVideo) {
    task = 'multimodal'
    needs.vision = Math.max(needs.vision, observation.hasVision ? 1 : 0.7)
    needs.video = Math.max(needs.video, observation.hasVideo ? 1 : 0)
  } else if (observation.hasTools || observation.toolLoopInFlight) {
    if (task !== 'reason') task = 'agent'
    needs.toolCalling = Math.max(needs.toolCalling, observation.toolLoopInFlight ? 0.96 : 0.88)
    needs.agentHorizon = Math.max(needs.agentHorizon, observation.turnCount > 6 ? 0.88 : 0.74)
    needs.codeEdit = Math.max(needs.codeEdit, 0.68)
  }

  if (observation.looksLikeFim && !observation.hasTools && task !== 'reason' && task !== 'multimodal') {
    task = 'complete'
    needs.fimComplete = Math.max(needs.fimComplete, 0.72)
    needs.speed = Math.max(needs.speed, 0.58)
  }

  const confidence = task
    ? clamp01(0.42 + lexical.score * 0.14 + (lexical.score > lexical.second ? 0.18 : 0))
    : 0.2

  return { needs, task, confidence }
}
