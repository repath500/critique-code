import { CODING_NEED_AXES, clamp01, zeroNeeds, type CodingNeedAxis, type CodingNeedVector } from './coding-router-types.ts'
import { CODING_MODEL_PORTFOLIO } from './coding-model-portfolio.ts'

const DIM = 384

const AXIS_PROTOTYPES: Record<CodingNeedAxis, string> = {
  toolCalling:
    'Agentic coding loop with tools: read_file write_file bash grep glob apply_patch function calling tool_choice tool results MCP workspace navigation issue to pull request. The model must emit reliable tool calls, recover from failed commands, and keep going across many turns.',
  codeEdit:
    'Implement a change in an existing repository. Patch a function, refactor a module, add a unit test beside src/lib/app files, fix a failing typecheck, write a focused diff, edit TypeScript Python Go Rust. The user already has a codebase and wants a concrete code change.',
  fimComplete:
    'Fill in the middle, ghost text, inline autocomplete, complete the next few tokens of an unfinished function or snippet. Low-latency code completion rather than a multi-file implementation. Cursor tab copilot continuation.',
  deepReason:
    'Threat-model the auth tenancy boundary and prove the isolation invariant. Architecture review, race conditions, deadlocks, formal invariants, root-cause analysis, protocol design, security review of auth, proving correctness, comparing tradeoffs. Hard reasoning over a design, not fill-in-the-middle and not a one-line autocomplete.',
  longContext:
    'Very large prompt: whole files concatenated, long stack traces, multi-file dumps, 80k-1M token context, repository-scale reading, needle in a haystack across a huge transcript.',
  vision:
    'Screenshot, mockup, UI image, diagram, photo of an error, image_url, visual coding from a picture of the app. The model must see pixels.',
  video:
    'Video clip, screen recording, input_video, watch the recording of the bug. Temporal visual input.',
  agentHorizon:
    'Long-horizon autonomous coding: many tool rounds, keep state, explore the repo, implement then test then repair, SWE-bench style issue resolution without the user steering every step.',
  speed:
    'Latency sensitive, interactive IDE, user waiting on the next token, prefer high tokens per second, snappy completion.',
  economy:
    'Cost sensitive, cheap tokens, budget coding, avoid expensive frontier models when a smaller specialist is enough.',
}

function fnv1a(text: string) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function addToken(vec: Float64Array, token: string, weight: number) {
  if (!token || token.length < 2) return
  const bucket = fnv1a(token) % DIM
  const sign = fnv1a(`s:${token}`) % 2 === 0 ? 1 : -1
  vec[bucket] += weight * sign
}

export function hashEmbedText(text: string) {
  const vec = new Float64Array(DIM)
  const lowered = text.toLowerCase().replace(/\s+/g, ' ').slice(0, 8_000)
  for (const token of lowered.split(/[^a-z0-9_./+-]+/g)) {
    addToken(vec, token, 1)
  }
  const limit = Math.min(lowered.length - 2, 2_400)
  for (let i = 0; i < limit; i += 1) {
    addToken(vec, lowered.slice(i, i + 3), 0.35)
  }
  let norm = 0
  for (let i = 0; i < DIM; i += 1) norm += vec[i] * vec[i]
  const scale = norm > 0 ? 1 / Math.sqrt(norm) : 1
  for (let i = 0; i < DIM; i += 1) vec[i] *= scale
  return vec
}

export function cosineSimilarity(a: Float64Array, b: Float64Array) {
  let sum = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i += 1) sum += a[i] * b[i]
  return sum
}

const AXIS_VECTORS: Record<CodingNeedAxis, Float64Array> = Object.fromEntries(
  CODING_NEED_AXES.map((axis) => [axis, hashEmbedText(AXIS_PROTOTYPES[axis])]),
) as Record<CodingNeedAxis, Float64Array>

const CARD_VECTORS = new Map(
  CODING_MODEL_PORTFOLIO.map((card) => [
    card.id,
    hashEmbedText(`${card.label}. ${card.id}. ${JSON.stringify(card.axes)} ${AXIS_PROTOTYPES.toolCalling}`),
  ]),
)

function softmaxPositive(values: number[]) {
  const shifted = values.map((value) => Math.max(0, value) * 6)
  const max = Math.max(...shifted, 0)
  const exps = shifted.map((value) => Math.exp(value - max))
  const sum = exps.reduce((total, value) => total + value, 0) || 1
  return exps.map((value) => value / sum)
}

export function semanticNeedsFromText(text: string): CodingNeedVector {
  const query = hashEmbedText(text)
  const raw = CODING_NEED_AXES.map((axis) => cosineSimilarity(query, AXIS_VECTORS[axis]))
  const weights = softmaxPositive(raw)
  const needs = zeroNeeds()
  CODING_NEED_AXES.forEach((axis, index) => {
    needs[axis] = clamp01(weights[index] ?? 0)
  })
  return needs
}

export function semanticModelAffinity(text: string) {
  const query = hashEmbedText(text)
  return CODING_MODEL_PORTFOLIO.map((card) => ({
    modelId: card.id,
    affinity: cosineSimilarity(query, CARD_VECTORS.get(card.id) ?? query),
  }))
}
