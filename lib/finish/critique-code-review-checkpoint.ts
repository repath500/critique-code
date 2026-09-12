import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import type { CritiqueCodeFinding, CritiqueCodeReviewOutcome } from '@critique/protocol'

import type { CritiqueCodeLocalReviewResult } from './critique-code-local-session.ts'
import { findingFingerprint, findingMatchesSeverity } from './critique-code-session-ops.ts'

const CHECKPOINT_FILE = 'review-checkpoint.json'
const HUMAN_CALLOUT_CLASSES = new Set(['migration', 'dependency', 'documentation'])

export type CritiqueCodeReviewCheckpoint = {
  schema_version: 'critique.code-review-checkpoint.v1'
  review_run_id: string
  capsule_digest: `sha256:${string}`
  changed_paths: string[]
  conclusion?: string
  created_at: string
}

export type AuthorReviewMode = 'since' | 'all'

function isDigest(value: unknown): value is `sha256:${string}` {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value)
}

function isCheckpoint(value: unknown): value is CritiqueCodeReviewCheckpoint {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return row.schema_version === 'critique.code-review-checkpoint.v1'
    && typeof row.review_run_id === 'string'
    && /^review_[A-Za-z0-9_-]{1,128}$/.test(row.review_run_id)
    && isDigest(row.capsule_digest)
    && Array.isArray(row.changed_paths)
    && row.changed_paths.every((path) => typeof path === 'string')
    && typeof row.created_at === 'string'
    && (row.conclusion === undefined || typeof row.conclusion === 'string')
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

  async matches(capsuleDigest: `sha256:${string}`): Promise<CritiqueCodeReviewCheckpoint | null> {
    const current = await this.load()
    return current?.capsule_digest === capsuleDigest ? current : null
  }
}

export function checkpointFromOutcome(input: {
  outcome: CritiqueCodeReviewOutcome
  capsule_digest: `sha256:${string}`
  changed_paths: readonly string[]
  created_at: string
}): CritiqueCodeReviewCheckpoint {
  return {
    schema_version: 'critique.code-review-checkpoint.v1',
    review_run_id: input.outcome.route.review_run_id,
    capsule_digest: input.capsule_digest,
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
