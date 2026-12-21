import { createHash } from 'node:crypto'

import type { ToolObservation } from '@critique/protocol'

export type AuthorLoopState = {
  schema_version: 'critique.author-loop-state.v1'
  digests: string[]
  revisit_counts: Record<string, number>
  path_digests: Record<string, string[]>
  signatures: Array<{ sig: string; summary: string; count: number; last_digest: string }>
  seen_facts: string[]
  low_info_reads: number
  last_requirement_hash?: string
  best_checkpoint?: { digest: string; passing: number }
}

export type LoopMutationSource = 'author_write' | 'patch' | 'command' | 'rollback' | 'undo' | 'external'

export type LoopVerdict =
  | { kind: 'ok' }
  | { kind: 'infra_failure'; summary: string; steering_prompt: string }
  | { kind: 'oscillation'; digest: string; paths: string[]; cycle: string[]; count: number; steering_prompt: string }
  | { kind: 'repeat_failure'; signature: string; summary: string; count: number; steering_prompt: string }
  | { kind: 'low_information'; count: number; steering_prompt: string }

const MAX_DIGEST_RING = 12
const MAX_PATH_HISTORY = 6
const MAX_SIGNATURES = 16
const MAX_SEEN_FACTS = 128

const ANSI_PATTERN = /\u001B\[[0-9;]*[A-Za-z]/g
const INFRA_OUTPUT_PATTERN = /\b(?:ECONNREFUSED|ENOTFOUND|MODULE_NOT_FOUND|Cannot find module|command not found|fixture missing|ETIMEDOUT)\b/i

export function createAuthorLoopState(restored?: unknown): AuthorLoopState {
  if (isAuthorLoopState(restored)) return structuredClone(restored)
  return {
    schema_version: 'critique.author-loop-state.v1',
    digests: [],
    revisit_counts: {},
    path_digests: {},
    signatures: [],
    seen_facts: [],
    low_info_reads: 0,
  }
}

export function isAuthorLoopState(value: unknown): value is AuthorLoopState {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<AuthorLoopState>
  return candidate.schema_version === 'critique.author-loop-state.v1'
    && Array.isArray(candidate.digests)
    && typeof candidate.revisit_counts === 'object' && candidate.revisit_counts !== null
    && typeof candidate.path_digests === 'object' && candidate.path_digests !== null
    && Array.isArray(candidate.signatures)
    && Array.isArray(candidate.seen_facts)
    && typeof candidate.low_info_reads === 'number' && Number.isInteger(candidate.low_info_reads) && candidate.low_info_reads >= 0
}

export function normalizeFailureMessage(message: string): string {
  return message
    .replace(ANSI_PATTERN, '')
    .replace(/\/(?:Users|home|tmp|var|private)\/[^\s:'")]+/g, '<abs-path>')
    .replace(/\b[0-9a-f]{16,64}\b/gi, '<hex>')
    .replace(/:\d+:\d+\b/g, ':<line>:<col>')
    .replace(/\bline\s+\d+\b/gi, 'line <n>')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds)\b/gi, '<dur>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)
}

export function classifyCheckFailure(input: {
  capability: string
  status: string
  exit_code?: number
  observations?: readonly ToolObservation[]
  output_summary?: string
}): { is_infra: boolean; signature: string; summary: string } {
  const material = (input.observations ?? []).filter((item) => item.severity !== 'info')
  const isInfra = input.status !== 'completed'
    || input.exit_code === 127
    || (material.length === 0 && INFRA_OUTPUT_PATTERN.test(input.output_summary ?? ''))
  const parts = material.length > 0
    ? material.map((item) => item.fingerprint || `${item.kind}|${item.path ?? ''}|${normalizeFailureMessage(item.message)}`).sort()
    : [normalizeFailureMessage(input.output_summary ?? input.status)]
  const signature = createHash('sha256')
    .update(JSON.stringify([input.capability, input.status, input.exit_code ?? null, ...parts]))
    .digest('hex')
    .slice(0, 16)
  const summary = material[0]
    ? `${input.capability}: ${normalizeFailureMessage(material[0].message)}`
    : `${input.capability} (${input.status}, exit ${input.exit_code ?? 'none'})`
  return { is_infra: isInfra, signature, summary }
}

/**
 * Records a post-mutation workspace state and checks for A -> B -> A oscillation
 * at both whole-workspace and per-file granularity. Intentional `undo` and
 * `rollback` operations do not count as oscillations.
 */
export function recordLoopMutation(
  current: AuthorLoopState,
  input: {
    digest: string
    source: LoopMutationSource
    paths?: readonly string[]
    path_digests?: Record<string, string>
    passing_requirements?: number
  },
): { state: AuthorLoopState; verdict: LoopVerdict } {
  const state = structuredClone(current)
  state.low_info_reads = 0

  if (typeof input.passing_requirements === 'number'
    && (!state.best_checkpoint || input.passing_requirements >= state.best_checkpoint.passing)) {
    state.best_checkpoint = { digest: input.digest, passing: input.passing_requirements }
  }

  if (input.source === 'undo' || input.source === 'rollback') {
    state.digests = [...state.digests, input.digest].slice(-MAX_DIGEST_RING)
    return { state, verdict: { kind: 'ok' } }
  }

  // Whole-workspace A -> B -> A detection (escalate on 2nd revisit; a single revert is normal).
  const priorIndex = state.digests.lastIndexOf(input.digest)
  const hasIntermediateDifferent = priorIndex >= 0 && state.digests.slice(priorIndex + 1).some((item) => item !== input.digest)
  let workspaceCycle: string[] | undefined
  if (hasIntermediateDifferent) {
    state.revisit_counts[input.digest] = (state.revisit_counts[input.digest] ?? 0) + 1
    if (state.revisit_counts[input.digest]! >= 2) {
      workspaceCycle = [...state.digests.slice(priorIndex), input.digest]
    }
  }
  state.digests = [...state.digests, input.digest].slice(-MAX_DIGEST_RING)

  // Per-path A -> B -> A oscillation detection.
  const oscillatingPaths: string[] = []
  for (const [path, fileDigest] of Object.entries(input.path_digests ?? {})) {
    const history = state.path_digests[path] ?? []
    const lastIdx = history.lastIndexOf(fileDigest)
    if (lastIdx >= 0 && history.slice(lastIdx + 1).some((item) => item !== fileDigest)) {
      const pathKey = `path:${path}:${fileDigest}`
      state.revisit_counts[pathKey] = (state.revisit_counts[pathKey] ?? 0) + 1
      if (state.revisit_counts[pathKey]! >= 2) oscillatingPaths.push(path)
    }
    state.path_digests[path] = [...history, fileDigest].slice(-MAX_PATH_HISTORY)
  }

  if (workspaceCycle || oscillatingPaths.length > 0) {
    const count = Math.max(
      state.revisit_counts[input.digest] ?? 0,
      ...oscillatingPaths.map((path) => state.revisit_counts[`path:${path}:${input.path_digests?.[path] ?? ''}`] ?? 0),
    )
    const targetPaths = oscillatingPaths.length > 0 ? oscillatingPaths : [...(input.paths ?? [])]
    return {
      state,
      verdict: {
        kind: 'oscillation',
        digest: input.digest,
        paths: targetPaths,
        cycle: workspaceCycle ?? [input.digest],
        count,
        steering_prompt: `Edit oscillation detected (${targetPaths.join(', ') || input.digest.slice(0, 19)} revisited ${count} times). Stop toggling between prior states; inspect a caller or compare against the last working checkpoint before editing again.`,
      },
    }
  }
  return { state, verdict: { kind: 'ok' } }
}

/**
 * Records a check failure at `workspace_digest`. Flags `repeat_failure` only
 * when the same normalized signature occurs across distinct post-edit digests
 * (re-running on the same digest does not count), and separates infra failures.
 */
export function recordLoopCheckFailure(
  current: AuthorLoopState,
  input: {
    workspace_digest: string
    capability: string
    status: string
    exit_code?: number
    observations?: readonly ToolObservation[]
    output_summary?: string
  },
): { state: AuthorLoopState; verdict: LoopVerdict } {
  const state = structuredClone(current)
  const classified = classifyCheckFailure(input)
  if (classified.is_infra) {
    return {
      state,
      verdict: {
        kind: 'infra_failure',
        summary: classified.summary,
        steering_prompt: `Check infrastructure failure (${classified.summary}). Treat this separately from implementation errors; retry once if transient or diagnose setup before editing source code.`,
      },
    }
  }
  const existing = state.signatures.find((entry) => entry.sig === classified.signature)
  if (existing) {
    if (existing.last_digest !== input.workspace_digest) {
      existing.count += 1
      existing.last_digest = input.workspace_digest
      existing.summary = classified.summary
    }
    if (existing.count >= 2) {
      return {
        state,
        verdict: {
          kind: 'repeat_failure',
          signature: existing.sig,
          summary: existing.summary,
          count: existing.count,
          steering_prompt: `The same failure signature (${existing.summary}) repeated across ${existing.count} distinct workspace edits. Stop making equivalent edits to the same location; inspect an unchanged caller or compare with a passing sibling test before changing code again.`,
        },
      }
    }
  } else {
    state.signatures = [
      ...state.signatures,
      { sig: classified.signature, summary: classified.summary, count: 1, last_digest: input.workspace_digest },
    ].slice(-MAX_SIGNATURES)
  }
  return { state, verdict: { kind: 'ok' } }
}

/**
 * Tracks low-information read/search activity. Novel observations or
 * requirement status transitions reset the counter; repeated reads of already
 * observed facts increment it and prompt a strategy change at threshold.
 */
export function recordLoopReadActivity(
  current: AuthorLoopState,
  input: {
    fact_key: string
    requirement_status_hash?: string
    threshold?: number
  },
): { state: AuthorLoopState; verdict: LoopVerdict } {
  const state = structuredClone(current)
  if (input.requirement_status_hash && input.requirement_status_hash !== state.last_requirement_hash) {
    state.last_requirement_hash = input.requirement_status_hash
    state.low_info_reads = 0
  }
  const hash = createHash('sha256').update(input.fact_key).digest('hex').slice(0, 16)
  if (state.seen_facts.includes(hash)) {
    state.low_info_reads += 1
  } else {
    state.seen_facts = [...state.seen_facts, hash].slice(-MAX_SEEN_FACTS)
    state.low_info_reads = 0
  }
  const threshold = Math.max(2, input.threshold ?? 3)
  if (state.low_info_reads >= threshold) {
    return {
      state,
      verdict: {
        kind: 'low_information',
        count: state.low_info_reads,
        steering_prompt: `${state.low_info_reads} consecutive reads/searches produced no new facts. State the exact unresolved question and switch search strategy (e.g., inspect a caller or run a focused check).`,
      },
    }
  }
  return { state, verdict: { kind: 'ok' } }
}
