import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import {
  critiqueHandoffSchema,
  evidenceSchema,
  claimSchema,
  stateRefSchema,
  type Claim,
  type CritiqueHandoff,
  type Evidence,
  type FinishCommand,
  type StateRef,
} from '@critique/protocol'
import type { ChangeCapsule } from '../change-capsule/index.ts'
import { redactCapsuleText } from '../change-capsule/index.ts'

const MAX_HANDOFF_BYTES = 2 * 1024 * 1024

function sha256(value: string | Buffer): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

/** Stable JSON is the integrity interface for handoffs and state-derived identifiers. */
export function canonicalCritiqueJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalCritiqueJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, nested]) => nested !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalCritiqueJson(nested)}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

export function critiqueHandoffPayloadDigest(
  handoff: Omit<CritiqueHandoff, 'integrity'> | CritiqueHandoff,
): `sha256:${string}` {
  const { integrity: _integrity, ...payload } = handoff as CritiqueHandoff
  return sha256(canonicalCritiqueJson(payload))
}

export function attachCritiqueHandoffIntegrity(
  handoff: Omit<CritiqueHandoff, 'integrity'>,
): CritiqueHandoff {
  return critiqueHandoffSchema.parse({
    ...handoff,
    integrity: { payload_digest: sha256(canonicalCritiqueJson(handoff)) },
  })
}

export function verifyCritiqueHandoffIntegrity(handoff: CritiqueHandoff): CritiqueHandoff {
  const parsed = critiqueHandoffSchema.parse(handoff)
  const expected = critiqueHandoffPayloadDigest(parsed)
  if (parsed.integrity.payload_digest !== expected) {
    throw new Error('Critique handoff integrity check failed.')
  }
  return parsed
}

function redactFreeText(value: unknown): unknown {
  if (typeof value === 'string') return redactCapsuleText(value).text
  if (Array.isArray(value)) return value.map(redactFreeText)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, nested]) => [key, redactFreeText(nested)]))
  }
  return value
}

/**
 * Verify before redaction so the caller can distinguish tampering from sanitation.
 * The returned packet receives a new digest covering only the redacted payload.
 */
export function parseCritiqueHandoff(value: unknown): CritiqueHandoff {
  const verified = verifyCritiqueHandoffIntegrity(critiqueHandoffSchema.parse(value))
  const { integrity: _integrity, ...payload } = verified
  const redacted = redactFreeText(payload) as Omit<CritiqueHandoff, 'integrity'>
  return attachCritiqueHandoffIntegrity(redacted)
}

export async function readCritiqueHandoff(path: string): Promise<CritiqueHandoff> {
  const metadata = await lstat(path)
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('Critique handoff must be a regular file.')
  if (metadata.size > MAX_HANDOFF_BYTES) throw new Error('Critique handoff exceeds the 2 MiB limit.')
  const raw = await readFile(path, 'utf8')
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('Critique handoff is not valid JSON.')
  }
  return parseCritiqueHandoff(value)
}

function changedFileRole(path: string): CritiqueHandoff['changed_files'][number]['role'] {
  if (/(^|\/)(migrations?|prisma)(\/|$)|\.sql$/i.test(path)) return 'migration'
  if (/(^|\/)(__tests__|tests?|specs?)(\/|$)|\.(?:test|spec)\.[^.]+$/i.test(path)) return 'test'
  if (/(^|\/)(docs?|content\/docs)(\/|$)|\.(?:md|mdx)$/i.test(path)) return 'docs'
  if (/(^|\/)(?:config|\.github)(\/|$)|(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|vercel\.json)$/i.test(path)) return 'config'
  if (/(^|\/)(?:generated|dist|build)(\/|$)/i.test(path)) return 'generated'
  return 'source'
}

export function synthesizeCritiqueHandoff(options: {
  command: FinishCommand
  capsule: ChangeCapsule
  agent?: CritiqueHandoff['agent']
}): CritiqueHandoff {
  const handoff: Omit<CritiqueHandoff, 'integrity'> = {
    schema_version: 'critique.handoff.v1',
    agent: options.agent ?? { harness: 'other' },
    task: {
      user_request: options.command.intent,
      acceptance_criteria: options.command.acceptance_criteria,
      constraints: options.command.constraints,
    },
    changed_files: options.capsule.changed_paths.map((path) => ({ path, role: changedFileRole(path) })),
    worklog: [],
    claims: [],
    failed_approaches: [],
    assumptions: [],
    unresolved_concerns: [],
    diff: options.capsule.patch,
    untracked_files: options.capsule.untracked_files.map((file) => ({ path: file.path, content_digest: file.digest })),
    base_ref: options.capsule.base_ref,
    tree_digest: options.capsule.digest,
    env_digest: null,
  }
  return attachCritiqueHandoffIntegrity(handoff)
}

function safeRepositoryPath(repositoryRoot: string, path: string): string {
  if (!path || isAbsolute(path)) throw new Error(`Unsafe handoff path: ${path}`)
  const absolute = resolve(repositoryRoot, path)
  const withinRoot = relative(repositoryRoot, absolute)
  if (!withinRoot || withinRoot === '..' || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot)) {
    throw new Error(`Unsafe handoff path: ${path}`)
  }
  return absolute
}

async function fileStateDigest(repositoryRoot: string, path: string): Promise<`sha256:${string}`> {
  const absolute = safeRepositoryPath(repositoryRoot, path)
  try {
    const metadata = await lstat(absolute)
    if (metadata.isSymbolicLink()) return sha256(`critique:symlink:${path}`)
    if (!metadata.isFile()) return sha256(`critique:not-file:${path}`)
    return sha256(await readFile(absolute))
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code === 'ENOENT') return sha256(`critique:absent:${path}`)
    throw error
  }
}

export async function createCapsuleStateRef(options: {
  capsule: ChangeCapsule
  repositoryRoot?: string
  envDigest?: `sha256:${string}` | null
  observedAt?: Date
}): Promise<StateRef> {
  const relevantFileDigests: Record<string, `sha256:${string}`> = {}
  if (options.repositoryRoot) {
    await Promise.all(options.capsule.changed_paths.map(async (path) => {
      relevantFileDigests[path] = await fileStateDigest(options.repositoryRoot!, path)
    }))
  } else {
    for (const file of options.capsule.untracked_files) relevantFileDigests[file.path] = file.digest
  }
  return stateRefSchema.parse({
    tree_digest: options.capsule.digest,
    base_sha: options.capsule.base_sha,
    candidate_sha: options.capsule.candidate_sha,
    relevant_file_digests: Object.fromEntries(Object.entries(relevantFileDigests).sort(([left], [right]) => left.localeCompare(right))),
    env_digest: options.envDigest ?? null,
    observed_at: (options.observedAt ?? new Date()).toISOString(),
  })
}

function deterministicId(prefix: 'ev' | 'cl', value: unknown): string {
  return `${prefix}_${createHash('sha256').update(canonicalCritiqueJson(value)).digest('hex').slice(0, 24)}`
}

export function importHandoffClaims(
  handoff: CritiqueHandoff,
  fallbackState: StateRef,
): { claims: Claim[]; evidence: Evidence[] } {
  const claims: Claim[] = []
  const evidence: Evidence[] = []
  for (const authorClaim of handoff.claims) {
    const state = authorClaim.evidence_state_ref ?? fallbackState
    const evidenceId = deterministicId('ev', { handoff: handoff.integrity.payload_digest, claim: authorClaim })
    evidence.push(evidenceSchema.parse({
      id: evidenceId,
      type: 'author_assertion',
      trust_domain: 'author_supplied',
      claim: authorClaim.what,
      output_summary: authorClaim.result,
      state,
      relevant_paths: [],
      dependency_paths: [],
      reproduced_by: [],
      created_by: 'author',
      model_id: handoff.agent.model,
      created_at: state.observed_at,
    }))
    claims.push(claimSchema.parse({
      id: authorClaim.id,
      text: authorClaim.what,
      importance: 'medium',
      source: 'author',
      status: 'unverified',
      evidence_ids: [evidenceId],
      blocked_by_decision_ids: [],
    }))
  }
  for (const assumption of handoff.assumptions) {
    claims.push(claimSchema.parse({
      id: deterministicId('cl', { handoff: handoff.integrity.payload_digest, assumption }),
      text: assumption.text,
      importance: assumption.importance,
      source: 'author',
      status: 'unverified',
      evidence_ids: [],
      blocked_by_decision_ids: [],
    }))
  }
  return { claims, evidence }
}

export function evidenceCacheKey(options: {
  claim: string
  command?: string
  state: StateRef
  relevantFileDigests?: Record<string, string>
  toolVersion?: string
}): `sha256:${string}` {
  return sha256(canonicalCritiqueJson({
    claim: options.claim,
    command: options.command ?? null,
    tree_digest: options.state.tree_digest,
    relevant_file_digests: options.relevantFileDigests ?? options.state.relevant_file_digests,
    env_digest: options.state.env_digest,
    tool_version: options.toolVersion ?? null,
  }))
}

export function evidenceValidity(evidence: Evidence, current: StateRef): 'VALID' | 'STALE' | 'NOT_RUN' {
  if (evidence.trust_domain === 'author_supplied' && evidence.type !== 'author_assertion') return 'NOT_RUN'
  if (evidence.state.env_digest !== current.env_digest) return 'STALE'
  if (evidence.state.tree_digest === current.tree_digest) return 'VALID'
  const relevantPaths = evidence.relevant_paths.length
    ? evidence.relevant_paths
    : Object.keys(evidence.state.relevant_file_digests)
  if (relevantPaths.length === 0) return 'STALE'
  return relevantPaths.every((path) => (
    evidence.state.relevant_file_digests[path]
    && evidence.state.relevant_file_digests[path] === current.relevant_file_digests[path]
  )) ? 'VALID' : 'STALE'
}
