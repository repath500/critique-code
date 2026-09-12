import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'

import {
  authorReviewHandoffSchema,
  authorSessionRecordSchema,
  type AuthorReviewHandoff,
  type AuthorSessionRecord,
  type CritiqueCodeFinding,
} from '@critique/protocol'
import { isAuthorCycleState, type AuthorCycleState } from './author-engine/cycle-budget.ts'

import type { CritiqueCodeCredentialHint } from './critique-code-runtime-config.ts'

const OPS_FILE = 'session-ops.json'
const SCHEMA = 'critique.code-session-ops.v1' as const
export const AUTHOR_SESSION_SNAPSHOT_SCHEMA = 'critique.code-author-session.v1' as const

export type SessionIndexRow = {
  id: string
  title: string
  created_at: string
  last_opened_at: string
}

export type SessionSnapshotRow = {
  id: string
  label: string
  created_at: string
  git_sha: string
  thread_id: string
  withheld: string
}

export type FindingSuppression = {
  fingerprint: string
  reason: string
  created_at: string
  hypothesis_id?: string
}

export type CostEntry = {
  at: string
  source: 'author' | 'review' | 'repair'
  model: string
  input_tokens: number
  output_tokens: number
  cost_usd?: number
  call_id?: `picall_${string}`
  provider_generation_id?: string
  accounting?: 'reconciled' | 'unreconciled'
  phase?: string
}

export type SessionLayout = 'full' | 'compact'

export type AuthorSessionLifecycle =
  | 'active'
  | 'review_pending'
  | 'repair_pending'
  | 'incomplete'
  | 'stale'
  | 'complete'
  | 'blocked'

export type AuthorReviewPersistenceStatus =
  | 'deterministic_complete'
  | 'reviewed'
  | 'blocked'
  | 'kernel_required'
  | 'failed'
  | 'stale'

/** A durable, controller-owned objective. It intentionally stores no author
 * transcript or model-authored completion claim. */
export type AuthorGoalStatus = 'active' | 'paused' | 'complete' | 'blocked'

export type AuthorGoalContract = {
  objective: string
  status: AuthorGoalStatus
  created_at: string
  updated_at: string
  /** Bounded operational telemetry, not a model-authored progress claim. */
  autonomous_turns?: number
  no_progress_turns?: number
  last_compacted_at?: string
}

/** Durable author metadata. Raw author transcript is deliberately absent. */
export type AuthorSessionSnapshot = {
  schema_version: typeof AUTHOR_SESSION_SNAPSHOT_SCHEMA
  thread_id: string
  repository_root: string
  author_session: AuthorSessionRecord
  kernel_conversation_id?: string
  summary: string
  working_tree_digest: `sha256:${string}`
  handoff?: AuthorReviewHandoff
  last_review?: {
    run_id: string
    status: AuthorReviewPersistenceStatus
    capsule_digest?: `sha256:${string}`
  }
  repair_pending: boolean
  lifecycle: AuthorSessionLifecycle
  updated_at: string
  goal?: AuthorGoalContract
  cycle_state?: AuthorCycleState
}

export type SessionOpsState = {
  schema_version: typeof SCHEMA
  sessions: SessionIndexRow[]
  author_sessions: AuthorSessionSnapshot[]
  snapshots: SessionSnapshotRow[]
  suppressions: FindingSuppression[]
  aliases: Record<string, string>
  review_paths: string[]
  costs: CostEntry[]
  last_command?: string
  layout: SessionLayout
  color: boolean
}

const emptyState = (): SessionOpsState => ({
  schema_version: SCHEMA,
  sessions: [],
  author_sessions: [],
  snapshots: [],
  suppressions: [],
  aliases: {},
  review_paths: [],
  costs: [],
  layout: 'full',
  color: true,
})

function isDigest(value: unknown): value is `sha256:${string}` {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value)
}

const AUTHOR_LIFECYCLES = new Set<AuthorSessionLifecycle>([
  'active', 'review_pending', 'repair_pending', 'incomplete', 'stale', 'complete', 'blocked',
])
const AUTHOR_REVIEW_STATUSES = new Set<AuthorReviewPersistenceStatus>([
  'deterministic_complete', 'reviewed', 'blocked', 'kernel_required', 'failed', 'stale',
])
const AUTHOR_GOAL_STATUSES = new Set<AuthorGoalStatus>(['active', 'paused', 'complete', 'blocked'])

function isBoundedCounter(value: unknown): value is number {
  return value === undefined
    || (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000)
}

function isAuthorGoalContract(value: unknown): value is AuthorGoalContract {
  if (!value || typeof value !== 'object') return false
  const goal = value as Record<string, unknown>
  return typeof goal.objective === 'string'
    && goal.objective.trim().length > 0
    && goal.objective.length <= 8_192
    && typeof goal.status === 'string'
    && AUTHOR_GOAL_STATUSES.has(goal.status as AuthorGoalStatus)
    && typeof goal.created_at === 'string'
    && typeof goal.updated_at === 'string'
    && isBoundedCounter(goal.autonomous_turns)
    && isBoundedCounter(goal.no_progress_turns)
    && (goal.last_compacted_at === undefined || typeof goal.last_compacted_at === 'string')
}

function isAuthorSessionSnapshot(value: unknown): value is AuthorSessionSnapshot {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  const authorSession = authorSessionRecordSchema.safeParse(row.author_session)
  if (!authorSession.success) return false
  const handoff = row.handoff === undefined ? undefined : authorReviewHandoffSchema.safeParse(row.handoff)
  if (row.handoff !== undefined && (!handoff || !handoff.success)) return false
  const review = row.last_review
  const reviewValid = review === undefined || (
    Boolean(review)
    && typeof review === 'object'
    && typeof (review as Record<string, unknown>).run_id === 'string'
    && /^review_[A-Za-z0-9_-]{1,128}$/.test((review as Record<string, unknown>).run_id as string)
    && AUTHOR_REVIEW_STATUSES.has((review as Record<string, unknown>).status as AuthorReviewPersistenceStatus)
    && ((review as Record<string, unknown>).capsule_digest === undefined
      || isDigest((review as Record<string, unknown>).capsule_digest))
  )
  return row.schema_version === AUTHOR_SESSION_SNAPSHOT_SCHEMA
    && typeof row.thread_id === 'string'
    && /^[A-Za-z0-9_-]{1,128}$/.test(row.thread_id)
    && typeof row.repository_root === 'string'
    && isAbsolute(row.repository_root)
    && typeof row.summary === 'string'
    && row.summary.length <= 8_192
    && isDigest(row.working_tree_digest)
    && reviewValid
    && typeof row.repair_pending === 'boolean'
    && typeof row.lifecycle === 'string'
    && AUTHOR_LIFECYCLES.has(row.lifecycle as AuthorSessionLifecycle)
    && typeof row.updated_at === 'string'
    && (row.goal === undefined || isAuthorGoalContract(row.goal))
    && (row.cycle_state === undefined || isAuthorCycleState(row.cycle_state))
    && (row.kernel_conversation_id === undefined
      || (typeof row.kernel_conversation_id === 'string' && /^pi_[A-Za-z0-9_-]{1,128}$/.test(row.kernel_conversation_id)))
}

function isState(value: unknown): value is Omit<SessionOpsState, 'author_sessions'> & { author_sessions?: unknown } {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return row.schema_version === SCHEMA
    && Array.isArray(row.sessions)
    && (row.author_sessions === undefined || Array.isArray(row.author_sessions))
    && Array.isArray(row.snapshots)
    && Array.isArray(row.suppressions)
    && row.aliases != null && typeof row.aliases === 'object'
    && Array.isArray(row.review_paths)
    && Array.isArray(row.costs)
    && (row.layout === 'full' || row.layout === 'compact')
    && typeof row.color === 'boolean'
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

export function findingFingerprint(finding: {
  hypothesis_id?: string
  claim: string
  affected_code?: readonly { path: string }[]
}): string {
  if (finding.hypothesis_id) return finding.hypothesis_id
  const path = finding.affected_code?.[0]?.path ?? ''
  return `${path}\0${finding.claim}`.slice(0, 200)
}

export function findingMatchesSeverity(
  severity: string,
  filter: 'all' | 'critical' | 'warnings',
): boolean {
  if (filter === 'all') return true
  if (filter === 'critical') return severity === 'critical' || severity === 'high'
  return severity === 'medium' || severity === 'low'
}

export class FileSessionOpsStore {
  readonly #path: string
  readonly #root: string
  #state: SessionOpsState = emptyState()
  #saveTail: Promise<void> = Promise.resolve()

  constructor(storeRoot: string) {
    this.#root = storeRoot
    this.#path = join(storeRoot, OPS_FILE)
  }

  async load(): Promise<SessionOpsState> {
    try {
      const parsed = JSON.parse(await readFile(this.#path, 'utf8')) as unknown
      if (!isState(parsed)) {
        this.#state = emptyState()
      } else {
        const row = parsed as Omit<SessionOpsState, 'author_sessions'> & { author_sessions?: unknown }
        this.#state = {
          ...row,
          author_sessions: Array.isArray(row.author_sessions)
            ? row.author_sessions.filter(isAuthorSessionSnapshot)
            : [],
        }
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code !== 'ENOENT') throw error
      this.#state = emptyState()
    }
    return this.#state
  }

  state(): SessionOpsState {
    return this.#state
  }

  async save(): Promise<void> {
    const run = this.#saveTail.then(async () => {
      await ensureStoreGitignore(this.#root)
      const temporary = join(this.#root, `.session-ops-${randomUUID()}.tmp`)
      await writeFile(temporary, `${JSON.stringify(this.#state)}\n`, { mode: 0o600, flag: 'wx' })
      await rename(temporary, this.#path)
    }, async () => {
      await ensureStoreGitignore(this.#root)
      const temporary = join(this.#root, `.session-ops-${randomUUID()}.tmp`)
      await writeFile(temporary, `${JSON.stringify(this.#state)}\n`, { mode: 0o600, flag: 'wx' })
      await rename(temporary, this.#path)
    })
    this.#saveTail = run.then(() => undefined, () => undefined)
    await run
  }

  async touchSession(row: SessionIndexRow): Promise<void> {
    const next = this.#state.sessions.filter((item) => item.id !== row.id)
    next.unshift(row)
    this.#state.sessions = next.slice(0, 40)
    await this.save()
  }

  async saveAuthorSession(snapshot: AuthorSessionSnapshot): Promise<void> {
    if (!isAuthorSessionSnapshot(snapshot)) throw new Error('Invalid CritiqueCode author session snapshot.')
    const next = this.#state.author_sessions.filter((item) =>
      item.thread_id !== snapshot.thread_id
      && item.author_session.author_session_id !== snapshot.author_session.author_session_id,
    )
    this.#state.author_sessions = [structuredClone(snapshot), ...next].slice(0, 40)
    await this.touchSession({
      id: snapshot.thread_id,
      title: `Author task ${snapshot.author_session.task.task_id}`,
      created_at: snapshot.author_session.started_at,
      last_opened_at: snapshot.updated_at,
    })
  }

  authorSession(id: string): AuthorSessionSnapshot | undefined {
    const match = this.#state.author_sessions.find((item) =>
      item.thread_id === id || item.author_session.author_session_id === id,
    )
    return match ? structuredClone(match) : undefined
  }

  latestAuthorSession(repositoryRoot?: string): AuthorSessionSnapshot | undefined {
    const match = this.#state.author_sessions.find((item) =>
      (!repositoryRoot || item.repository_root === repositoryRoot)
      && item.lifecycle !== 'complete'
      && item.lifecycle !== 'blocked'
      && item.lifecycle !== 'stale',
    )
    return match ? structuredClone(match) : undefined
  }

  authorSessions(): AuthorSessionSnapshot[] {
    return structuredClone(this.#state.author_sessions)
  }

  async addSnapshot(row: SessionSnapshotRow): Promise<void> {
    this.#state.snapshots.unshift(row)
    this.#state.snapshots = this.#state.snapshots.slice(0, 40)
    await this.save()
  }

  snapshot(id: string): SessionSnapshotRow | undefined {
    return this.#state.snapshots.find((item) => item.id === id)
  }

  async suppress(row: FindingSuppression): Promise<void> {
    this.#state.suppressions = [
      row,
      ...this.#state.suppressions.filter((item) => item.fingerprint !== row.fingerprint),
    ].slice(0, 400)
    await this.save()
  }

  isSuppressed(fingerprint: string): boolean {
    return this.#state.suppressions.some((item) => item.fingerprint === fingerprint)
  }

  async setAlias(name: string, expansion: string): Promise<void> {
    const key = name.trim().replace(/^\//, '').toLowerCase()
    if (!key) throw new Error('Alias name required.')
    this.#state.aliases[key] = expansion.trim()
    await this.save()
  }

  alias(name: string): string | undefined {
    return this.#state.aliases[name.trim().replace(/^\//, '').toLowerCase()]
  }

  async setReviewPaths(paths: string[]): Promise<void> {
    this.#state.review_paths = [...new Set(paths.map((path) => path.replaceAll('\\', '/').replace(/^\.\//, '')).filter(Boolean))]
    await this.save()
  }

  async recordCost(entry: CostEntry): Promise<void> {
    // Provider generations are replayed when an author phase is resumed. Keep
    // the durable ledger idempotent by call identity so a retry cannot charge
    // or report the same generation twice. Legacy rows without call_id remain
    // append-only because they have no safe identity key.
    if (entry.call_id) {
      this.#state.costs = this.#state.costs.filter((row) => row.call_id !== entry.call_id)
    }
    if (entry.provider_generation_id) {
      // Provider generation IDs are the durable identity when a transport
      // emits multiple local call/message rows for one billable response.
      // Scope the key by model so two providers cannot accidentally collide
      // on a short upstream ID.
      this.#state.costs = this.#state.costs.filter((row) => !row.provider_generation_id
        || row.provider_generation_id !== entry.provider_generation_id
        || row.model !== entry.model)
    }
    this.#state.costs.push(structuredClone(entry))
    this.#state.costs = this.#state.costs.slice(-200)
    await this.save()
  }

  async setLastCommand(line: string): Promise<void> {
    this.#state.last_command = line
    await this.save()
  }

  async setLayout(layout: SessionLayout, color: boolean): Promise<void> {
    this.#state.layout = layout
    this.#state.color = color
    await this.save()
  }
}

export function formatExplainFinding(finding: CritiqueCodeFinding): string {
  const where = finding.affected_code
    .map((hit) => hit.start_line ? `${hit.path}:${hit.start_line}` : hit.path)
    .join(', ')
  return [
    `Finding ${finding.hypothesis_id} [${finding.severity}][${finding.defect_class}]`,
    `Claim: ${finding.claim}`,
    `Why it matters: ${finding.mechanism}`,
    `Failure scenario: ${finding.expected_bad_behavior}`,
    `Code: ${where}`,
    `Evidence: ${finding.evidence_ids.join(', ')}`,
    finding.threat_model_refs.length > 0 ? `Threat models: ${finding.threat_model_refs.join(', ')}` : undefined,
    'This is the promoted finding. Independent review stays on /review; /repair is verified repair.',
  ].filter(Boolean).join('\n')
}

export function formatSessionExport(input: {
  thread_id: string
  title?: string
  withheld: string
  branch: string
  files: readonly { path: string; added: number; deleted: number }[]
  findings?: readonly CritiqueCodeFinding[]
  conclusion?: string
}): string {
  const diffs = input.files.map((file) => `- ${file.path} (+${file.added} / -${file.deleted})`).join('\n') || '- (clean)'
  const findings = (input.findings ?? []).map((finding) =>
    `- [${finding.severity}] ${finding.claim} (${finding.hypothesis_id})`,
  ).join('\n') || '- (none)'
  return [
    `# CritiqueCode session ${input.thread_id}`,
    '',
    input.title ? `Title: ${input.title}` : undefined,
    `Branch: ${input.branch}`,
    input.conclusion ? `Review: ${input.conclusion}` : undefined,
    '',
    '## Transcript (withheld from specialists)',
    '',
    input.withheld.trim() || '_empty_',
    '',
    '## Working tree',
    '',
    diffs,
    '',
    '## Findings',
    '',
    findings,
    '',
  ].filter((line) => line !== undefined).join('\n')
}

export function compactWithheld(withheld: string, keep = 2): { text: string; dropped: number } {
  const turns = withheld.split('\n').map((line) => line.trim()).filter(Boolean)
  if (turns.length <= keep) return { text: withheld, dropped: 0 }
  const continuation = /^(?:continue(?: from the controller context and finish the implementation)?|keep going|go on|continue the active goal\..*)[.!]?$/i
  const substantive = [...new Set(turns.filter((line) => !continuation.test(line) && !/^\[compacted /.test(line)))]
  // Preserve early instructions as well as recent steering. The engineering
  // notebook carries discoveries; this buffer is only user prompt context.
  const limit = Math.max(keep, 12)
  const kept = substantive.length > limit
    ? [...substantive.slice(0, 4), ...substantive.slice(-(limit - 4))]
    : substantive
  const lineBudget = Math.min(2000, Math.floor(22_000 / Math.max(1, kept.length)))
  const bounded = kept.map((line) => line.slice(0, lineBudget))
  const dropped = turns.length - bounded.length
  return {
    text: `[compacted ${dropped} repeated or older prompt lines; retained user context]\n${bounded.join('\n')}\n`,
    dropped,
  }
}

export function formatCostLedger(entries: readonly CostEntry[]): string {
  if (entries.length === 0) return 'No token spend recorded this session.\n'
  const byModel = new Map<string, { input: number; output: number; n: number }>()
  for (const entry of entries) {
    const current = byModel.get(entry.model) ?? { input: 0, output: 0, n: 0 }
    current.input += entry.input_tokens
    current.output += entry.output_tokens
    current.n += 1
    byModel.set(entry.model, current)
  }
  const lines = ['Token spend this session (runtime-reported; missing values stay 0):']
  for (const [model, row] of byModel) {
    lines.push(`- ${model}: ${row.input} in / ${row.output} out across ${row.n} turns`)
  }
  return `${lines.join('\n')}\n`
}

export function formatDoctorReport(input: {
  repositoryRoot: string
  branch: string
  dirty: boolean
  credentials: readonly CritiqueCodeCredentialHint[]
  authorModel?: string
  reviewModels?: readonly string[]
  driverOk: boolean
  driverDetail?: string
  storeRoot: string
}): string {
  const keys = input.credentials.length > 0
    ? input.credentials.map((item) => `${item.kind} (${item.source} ${item.hint})`).join(', ')
    : 'none — run /login or /keys'
  return [
    'CritiqueCode doctor',
    `- repo: ${input.repositoryRoot}`,
    `- branch: ${input.branch}${input.dirty ? ' (dirty)' : ' (clean)'}`,
    `- author model: ${input.authorModel ?? 'unset'}`,
    `- review models: ${(input.reviewModels ?? []).join(', ') || 'unset'}`,
    `- kernel: ${input.driverOk ? 'reachable' : 'not reachable'}${input.driverDetail ? ` (${input.driverDetail})` : ''}`,
    `- keys: ${keys}`,
    `- store: ${input.storeRoot}`,
    'Run this before filing a bug. none_promoted is not a correctness proof.',
    '',
  ].join('\n')
}

export function formatStatusReport(input: {
  threadId: string
  authorModel: string
  reviewModels: readonly string[]
  alwaysApprove: boolean
  watch: boolean
  branch: string
  dirty: boolean
  tokensIn: number
  tokensOut: number
  filesLoaded: readonly string[]
  lastReview?: string
  layout: SessionLayout
}): string {
  return [
    'Session status',
    `- thread: ${input.threadId}`,
    `- author: ${input.authorModel}`,
    `- review: ${input.reviewModels.join(', ') || 'unset'}`,
    `- branch: ${input.branch}${input.dirty ? ' (dirty)' : ''}`,
    `- critique_run: ${input.alwaysApprove ? 'always approve' : 'ask first'}`,
    `- watch: ${input.watch ? 'on' : 'off'}`,
    `- layout: ${input.layout}`,
    `- tokens this session: ${input.tokensIn} in / ${input.tokensOut} out`,
    `- files in context: ${input.filesLoaded.slice(0, 12).join(', ') || '(none tracked)'}`,
    input.lastReview ? `- last review: ${input.lastReview}` : '- last review: none',
    '',
  ].join('\n')
}

export function formatContextReport(input: {
  filesLoaded: readonly string[]
  tokensIn: number
  tokensOut: number
  withheldChars: number
  reviewPaths: readonly string[]
}): string {
  const budget = 200_000
  const used = input.tokensIn + input.tokensOut
  const pct = Math.min(100, Math.round((used / budget) * 100))
  return [
    'Context window (estimate vs 200k budget; driver may evict earlier)',
    `- tokens: ${used} (~${pct}%)`,
    `- withheld transcript: ${input.withheldChars} chars`,
    `- loaded files: ${input.filesLoaded.join(', ') || '(none)'}`,
    `- review scope: ${input.reviewPaths.join(', ') || '(whole working tree)'}`,
    '',
  ].join('\n')
}
