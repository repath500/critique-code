import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import type { CritiqueCodeFinding, CritiqueCodeReviewOutcome } from '@critique/protocol'

import type { CritiqueCodeLocalReviewResult } from './critique-code-local-session.ts'
import { findingFingerprint, findingMatchesSeverity } from './critique-code-session-ops.ts'
import { structuralFindingFingerprint } from './review-dismissals.ts'

const CHECKPOINT_FILE = 'review-checkpoint.json'
const HUMAN_CALLOUT_CLASSES = new Set(['migration', 'dependency', 'documentation'])

export type CritiqueCodeReviewCheckpoint = {
  schema_version: 'critique.code-review-checkpoint.v1' | 'critique.code-review-checkpoint.v2'
  review_run_id: string
  capsule_digest: `sha256:${string}`
  /** Optional stable comparison key covering depth, focus, intent, and models so switching depth/models never skips review. */
  comparison_key?: `sha256:${string}`
  /** Optional git branch name for branch-aware incremental review checkpoints. */
  branch?: string
  /** Optional per-file sha256 digests captured at checkpoint time so `/review since` can scope incremental re-reviews. */
  relevant_file_digests?: Record<string, `sha256:${string}`>
  changed_paths: string[]
  conclusion?: string
  created_at: string
}

export type CheckpointDelta = {
  unchanged: boolean
  incremental_paths: string[]
  unchanged_paths: string[]
  reason: 'exact_match' | 'comparison_key_changed' | 'branch_changed' | 'files_changed' | 'no_file_digests'
}

export type AuthorReviewMode = 'since' | 'all'

function isDigest(value: unknown): value is `sha256:${string}` {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value)
}

function isDigestMap(value: unknown): value is Record<string, `sha256:${string}`> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  for (const [path, digest] of Object.entries(value as Record<string, unknown>)) {
    if (!path || !isDigest(digest)) return false
  }
  return true
}

function isCheckpoint(value: unknown): value is CritiqueCodeReviewCheckpoint {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return (row.schema_version === 'critique.code-review-checkpoint.v1' || row.schema_version === 'critique.code-review-checkpoint.v2')
    && typeof row.review_run_id === 'string'
    && /^review_[A-Za-z0-9_-]{1,128}$/.test(row.review_run_id)
    && isDigest(row.capsule_digest)
    && Array.isArray(row.changed_paths)
    && row.changed_paths.every((path) => typeof path === 'string')
    && typeof row.created_at === 'string'
    && (row.comparison_key === undefined || isDigest(row.comparison_key))
    && (row.branch === undefined || (typeof row.branch === 'string' && row.branch.length <= 256))
    && (row.relevant_file_digests === undefined || isDigestMap(row.relevant_file_digests))
    && (row.conclusion === undefined || typeof row.conclusion === 'string')
}

export function computeCheckpointDelta(
  checkpoint: CritiqueCodeReviewCheckpoint,
  current: {
    capsule_digest: `sha256:${string}`
    comparison_key?: `sha256:${string}`
    branch?: string
    changed_paths: readonly string[]
    relevant_file_digests?: Readonly<Record<string, `sha256:${string}`>>
  },
): CheckpointDelta {
  const uniquePaths = [...new Set(current.changed_paths)].filter(Boolean).sort()
  if (current.comparison_key && checkpoint.comparison_key && checkpoint.comparison_key !== current.comparison_key) {
    return {
      unchanged: false,
      incremental_paths: uniquePaths,
      unchanged_paths: [],
      reason: 'comparison_key_changed',
    }
  }
  if (current.branch && checkpoint.branch && checkpoint.branch !== current.branch) {
    return {
      unchanged: false,
      incremental_paths: uniquePaths,
      unchanged_paths: [],
      reason: 'branch_changed',
    }
  }
  if (checkpoint.capsule_digest === current.capsule_digest) {
    if (current.comparison_key && checkpoint.comparison_key !== current.comparison_key) {
      return {
        unchanged: false,
        incremental_paths: uniquePaths,
        unchanged_paths: [],
        reason: 'comparison_key_changed',
      }
    }
    return {
      unchanged: true,
      incremental_paths: [],
      unchanged_paths: uniquePaths,
      reason: 'exact_match',
    }
  }
  if (!checkpoint.relevant_file_digests || !current.relevant_file_digests) {
    return {
      unchanged: false,
      incremental_paths: uniquePaths,
      unchanged_paths: [],
      reason: 'no_file_digests',
    }
  }
  const incremental: string[] = []
  const unchanged: string[] = []
  for (const path of uniquePaths) {
    const prior = checkpoint.relevant_file_digests[path]
    const now = current.relevant_file_digests[path]
    if (prior && now && prior === now) unchanged.push(path)
    else incremental.push(path)
  }
  return {
    unchanged: incremental.length === 0 && Object.keys(checkpoint.relevant_file_digests).length === Object.keys(current.relevant_file_digests).length,
    incremental_paths: incremental,
    unchanged_paths: unchanged,
    reason: 'files_changed',
  }
}

async function ensureStoreGitignore(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  try {
    await writeFile(join(directory, '.gitignore'), '*\n', { mode: 0o600, flag: 'wx' })
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code !== 'EEXIST') throw error
  }
}

/** Latest working-tree review checkpoint. Overwrites; this is a cursor, not Evidence. */
export class FileReviewCheckpointStore {
  readonly #path: string
  readonly #root: string

  constructor(storeRoot: string) {
    this.#root = storeRoot
    this.#path = join(storeRoot, CHECKPOINT_FILE)
  }

  async load(): Promise<CritiqueCodeReviewCheckpoint | null> {
    try {
      const parsed = JSON.parse(await readFile(this.#path, 'utf8')) as unknown
      return isCheckpoint(parsed) ? parsed : null
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code === 'ENOENT') return null
      throw error
    }
  }

  async save(checkpoint: CritiqueCodeReviewCheckpoint): Promise<void> {
    if (!isCheckpoint(checkpoint)) throw new Error('Invalid CritiqueCode review checkpoint.')
    await ensureStoreGitignore(this.#root)
    const temporary = join(this.#root, `.review-checkpoint-${randomUUID()}.tmp`)
    await writeFile(temporary, `${JSON.stringify(checkpoint)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, this.#path)
  }

  async matches(
    capsuleDigest: `sha256:${string}`,
    comparisonKey?: `sha256:${string}`,
    branch?: string,
  ): Promise<CritiqueCodeReviewCheckpoint | null> {
    const current = await this.load()
    if (!current || current.capsule_digest !== capsuleDigest) return null
    if (comparisonKey && current.comparison_key !== comparisonKey) return null
    if (branch && current.branch && current.branch !== branch) return null
    return current
  }

  async deltaFor(current: {
    capsule_digest: `sha256:${string}`
    comparison_key?: `sha256:${string}`
    branch?: string
    changed_paths: readonly string[]
    relevant_file_digests?: Readonly<Record<string, `sha256:${string}`>>
  }): Promise<{ checkpoint: CritiqueCodeReviewCheckpoint; delta: CheckpointDelta } | null> {
    const checkpoint = await this.load()
    if (!checkpoint) return null
    return {
      checkpoint,
      delta: computeCheckpointDelta(checkpoint, current),
    }
  }
}

export function checkpointFromOutcome(input: {
  outcome: CritiqueCodeReviewOutcome
  capsule_digest: `sha256:${string}`
  comparison_key?: `sha256:${string}`
  branch?: string
  relevant_file_digests?: Readonly<Record<string, `sha256:${string}`>>
  changed_paths: readonly string[]
  created_at: string
}): CritiqueCodeReviewCheckpoint {
  return {
    schema_version: 'critique.code-review-checkpoint.v1',
    review_run_id: input.outcome.route.review_run_id,
    capsule_digest: input.capsule_digest,
    ...(input.comparison_key ? { comparison_key: input.comparison_key } : {}),
    ...(input.branch ? { branch: input.branch } : {}),
    ...(input.relevant_file_digests && Object.keys(input.relevant_file_digests).length > 0
      ? { relevant_file_digests: { ...input.relevant_file_digests } }
      : {}),
    changed_paths: [...input.changed_paths],
    ...(input.outcome.report?.conclusion ? { conclusion: input.outcome.report.conclusion } : {}),
    created_at: input.created_at,
  }
}

function location(finding: CritiqueCodeFinding): string {
  const first = finding.affected_code[0]
  if (!first) return ''
  return first.start_line ? `${first.path}:${first.start_line}` : first.path
}

function formatFinding(finding: CritiqueCodeFinding): string {
  const where = location(finding)
  return `- [${finding.severity}][${finding.defect_class}] ${finding.claim}${where ? ` (${where})` : ''}`
}

function splitFindings(findings: readonly CritiqueCodeFinding[]): {
  agent: CritiqueCodeFinding[]
  human: CritiqueCodeFinding[]
} {
  const agent: CritiqueCodeFinding[] = []
  const human: CritiqueCodeFinding[] = []
  for (const finding of findings) {
    if (HUMAN_CALLOUT_CLASSES.has(finding.defect_class)) human.push(finding)
    else agent.push(finding)
  }
  return { agent, human }
}

/** TTY summary after /review, modeled on pi-review's return / summarize / queue-fix split. */
export function formatAuthorReviewStatus(input: {
  result?: CritiqueCodeLocalReviewResult
  checkpoint?: CritiqueCodeReviewCheckpoint | null
  skipped?: boolean
  severity?: 'all' | 'critical' | 'warnings'
  suppressed?: ReadonlySet<string>
}): string {
  const lines: string[] = []
  if (input.skipped && input.checkpoint) {
    lines.push(`No changes since the last review checkpoint (${input.checkpoint.review_run_id}).`)
    lines.push('Since-review is empty. Use /review all to re-run the evidence harness.')
  }
  const result = input.result
  if (result?.kind === 'kernel_required') {
    lines.push(result.limitation)
  } else if (result?.kind === 'outcome') {
    const report = result.outcome.report
    const conclusion = report?.conclusion ?? result.outcome.status
    lines.push(`Verdict: ${conclusion}`)
    const findings = (report?.findings ?? []).filter((finding) => {
      if (input.suppressed?.has(findingFingerprint(finding))) return false
      if (input.suppressed?.has(structuralFindingFingerprint(finding))) return false
      return findingMatchesSeverity(finding.severity, input.severity ?? 'all')
    })
    const { agent, human } = splitFindings(findings)
    lines.push('Findings (agent /repair):')
    lines.push(agent.length > 0 ? agent.map(formatFinding).join('\n') : '- (none)')
    lines.push('Human Reviewer Callouts (Non-Blocking):')
    lines.push(human.length > 0 ? human.map(formatFinding).join('\n') : '- (none)')
    if (conclusion === 'none_promoted') {
      lines.push('none_promoted is not a correctness proof.')
    }
  }
  if (input.checkpoint && !input.skipped) {
    lines.push(`Review checkpoint saved (${input.checkpoint.review_run_id}).`)
  }
  lines.push('Next: continue implementing, /repair to queue verified fixes, or /done.')
  return `${lines.join('\n')}\n`
}
