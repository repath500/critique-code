import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { redactCapsuleText } from '../change-capsule/index.ts'

const execFileAsync = promisify(execFile)

const DEFAULT_TIMEOUT_MS = 2_500
const DEFAULT_MAX_PATHS = 20
const DEFAULT_MAX_COMMITS_PER_PATH = 20
const DEFAULT_MAX_COMPANION_FILES = 5
const DEFAULT_MAX_SYMBOLS = 5
const DEFAULT_MAX_SYMBOL_COMMITS = 10
const NINETY_DAYS_MS = 90 * 86_400_000

const REVERT_SUBJECT_PATTERN = /^Revert\s+["']/i
const REVERT_BODY_PATTERN = /This reverts commit\s+([0-9a-f]{7,40})\b/i
const HOTFIX_PATTERN = /\b(hotfix|emergency patch|urgent fix)\b/i

export type GitCommitSummary = {
  hash: string
  author_date: string
  subject: string
  is_revert: boolean
  is_hotfix: boolean
}

export type CompanionFile = {
  path: string
  co_change_count: number
}

export type FileHistoryEntry = {
  path: string
  recent_commits: GitCommitSummary[]
  commits_last_90_days: number
  churn_score: number
  last_modified: string | null
  companion_files: CompanionFile[]
}

export type RevertEvent = {
  hash: string
  author_date: string
  subject: string
  reverted_sha: string | null
  paths: string[]
}

export type SymbolHistoryEntry = {
  symbol: string
  commits: GitCommitSummary[]
}

export type GitHistoryIntelligence = {
  schema_version: 'critique.git-history.v1'
  /** Git history is review context only; it is never Evidence. */
  context_only: true
  generated_at: string
  file_history: FileHistoryEntry[]
  revert_events: RevertEvent[]
  symbol_history: SymbolHistoryEntry[]
  limitations: string[]
}

export type CollectGitHistoryOptions = {
  repositoryRoot: string
  changedPaths: readonly string[]
  changedSymbols?: readonly string[]
  timeoutMs?: number
  maxPaths?: number
  maxCommitsPerPath?: number
  maxCompanionFiles?: number
  maxSymbols?: number
  maxSymbolCommits?: number
  now?: Date
}

type RawCommit = {
  hash: string
  authorDate: string
  subject: string
  body: string
}

function redact(text: string, maxLength = 300): string {
  return redactCapsuleText(text).text.replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

function isRevertCommit(subject: string, body: string): boolean {
  return REVERT_SUBJECT_PATTERN.test(subject.trim()) || REVERT_BODY_PATTERN.test(body)
}

function revertedSha(body: string): string | null {
  const match = REVERT_BODY_PATTERN.exec(body)
  return match?.[1] ?? null
}

async function git(
  repositoryRoot: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    timeout: timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  return stdout
}

function parseCommits(output: string): RawCommit[] {
  if (!output.trim()) return []
  const commits: RawCommit[] = []
  for (const record of output.split('\x1e')) {
    const trimmed = record.replace(/^\n+/, '')
    if (!trimmed.trim()) continue
    const parts = trimmed.split('\x1f')
    const [hash = '', authorDate = '', subject = '', ...bodyParts] = parts
    if (!hash.trim()) continue
    commits.push({
      hash: hash.trim(),
      authorDate: authorDate.trim(),
      subject: subject.trim(),
      body: bodyParts.join('\x1f').trim(),
    })
  }
  return commits
}

const COMMIT_FORMAT = '--pretty=format:%H%x1f%aI%x1f%s%x1f%b%x1e'

function toSummary(commit: RawCommit): GitCommitSummary {
  return {
    hash: commit.hash,
    author_date: commit.authorDate,
    subject: redact(commit.subject),
    is_revert: isRevertCommit(commit.subject, commit.body),
    is_hotfix: HOTFIX_PATTERN.test(commit.subject),
  }
}

async function commitPaths(
  repositoryRoot: string,
  hash: string,
  timeoutMs: number,
): Promise<string[]> {
  try {
    const output = await git(repositoryRoot, ['show', '--pretty=format:', '--name-only', hash], timeoutMs)
    return output.split('\n').map((line) => line.trim()).filter(Boolean)
  } catch {
    return []
  }
}

/**
 * Bounded, read-only git history for the changed paths. Every git invocation
 * goes through execFile with an explicit arg array (never a shell) and a
 * strict timeout. Any failure degrades to a `limitations` note plus whatever
 * context was already collected; history is context only, never Evidence.
 */
export async function collectGitHistoryIntelligence(
  options: CollectGitHistoryOptions,
): Promise<GitHistoryIntelligence> {
  const now = options.now ?? new Date()
  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 30_000))
  const maxPaths = Math.max(1, Math.min(options.maxPaths ?? DEFAULT_MAX_PATHS, 100))
  const maxCommits = Math.max(1, Math.min(options.maxCommitsPerPath ?? DEFAULT_MAX_COMMITS_PER_PATH, 100))
  const maxCompanions = Math.max(0, Math.min(options.maxCompanionFiles ?? DEFAULT_MAX_COMPANION_FILES, 20))
  const maxSymbols = Math.max(0, Math.min(options.maxSymbols ?? DEFAULT_MAX_SYMBOLS, 20))
  const maxSymbolCommits = Math.max(1, Math.min(options.maxSymbolCommits ?? DEFAULT_MAX_SYMBOL_COMMITS, 50))
  const limitations: string[] = []
  const history: GitHistoryIntelligence = {
    schema_version: 'critique.git-history.v1',
    context_only: true,
    generated_at: now.toISOString(),
    file_history: [],
    revert_events: [],
    symbol_history: [],
    limitations,
  }

  const allPaths = [...new Set(options.changedPaths.map((path) => path.trim()).filter(Boolean))]
  const paths = allPaths.slice(0, maxPaths)
  if (allPaths.length > paths.length) {
    limitations.push(`Changed paths capped at ${maxPaths} of ${allPaths.length} for git history.`)
  }
  if (paths.length === 0) return history

  // Repository probe: not a git repo (or git unavailable) degrades quietly.
  let insideWorkTree = false
  try {
    const probe = await git(options.repositoryRoot, ['rev-parse', '--is-inside-work-tree'], timeoutMs)
    insideWorkTree = probe.trim() === 'true'
  } catch {
    insideWorkTree = false
  }
  if (!insideWorkTree) {
    limitations.push('Repository is not a git work tree; git history unavailable.')
    return history
  }
  try {
    const shallow = await git(options.repositoryRoot, ['rev-parse', '--is-shallow-repository'], timeoutMs)
    if (shallow.trim() === 'true') {
      limitations.push('Repository is a shallow clone; git history is truncated at the shallow boundary.')
    }
  } catch {
    limitations.push('Could not determine whether the repository is shallow; git history may be truncated.')
  }

  const ninetyDaysAgo = new Date(now.getTime() - NINETY_DAYS_MS).toISOString()
  const revertByHash = new Map<string, RevertEvent>()
  const rawCommitsByHash = new Map<string, RawCommit>()

  for (const path of paths) {
    let rawCommits: RawCommit[] = []
    try {
      const output = await git(
        options.repositoryRoot,
        ['log', COMMIT_FORMAT, `--max-count=${maxCommits}`, '--', path],
        timeoutMs,
      )
      rawCommits = parseCommits(output)
    } catch (error) {
      limitations.push(`${path}: git log failed (${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}).`)
      continue
    }
    for (const commit of rawCommits) rawCommitsByHash.set(commit.hash, commit)

    let commitsLast90Days = 0
    let churnScore = 0
    try {
      const sinceOutput = await git(
        options.repositoryRoot,
        ['log', `--since=${ninetyDaysAgo}`, '--numstat', '--pretty=format:', '--', path],
        timeoutMs,
      )
      for (const line of sinceOutput.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const [added = '', deleted = ''] = trimmed.split('\t')
        if (/^\d+$/.test(added)) churnScore += Number(added)
        if (/^\d+$/.test(deleted)) churnScore += Number(deleted)
      }
      const countOutput = await git(
        options.repositoryRoot,
        ['log', `--since=${ninetyDaysAgo}`, '--pretty=format:%H', '--', path],
        timeoutMs,
      )
      commitsLast90Days = countOutput.split('\n').map((line) => line.trim()).filter(Boolean).length
    } catch {
      // Fall back to the author dates already fetched for this path.
      const cutoff = now.getTime() - NINETY_DAYS_MS
      commitsLast90Days = rawCommits.filter((commit) => Date.parse(commit.authorDate) >= cutoff).length
      churnScore = commitsLast90Days
      limitations.push(`${path}: 90-day churn lookup failed; estimated from recent commits.`)
    }

    // Co-changed companion files: other files in the recent commits that
    // touched this path. Frequent companions are where forgotten sibling
    // updates hide, so surface them as context.
    const companionCounts = new Map<string, number>()
    for (const commit of rawCommits.slice(0, 10)) {
      const touched = await commitPaths(options.repositoryRoot, commit.hash, timeoutMs)
      for (const other of touched) {
        if (other === path) continue
        companionCounts.set(other, (companionCounts.get(other) ?? 0) + 1)
      }
    }
    const companionFiles = [...companionCounts.entries()]
      .map(([companionPath, count]) => ({ path: companionPath, co_change_count: count }))
      .sort((a, b) => b.co_change_count - a.co_change_count || a.path.localeCompare(b.path))
      .slice(0, maxCompanions)

    history.file_history.push({
      path,
      recent_commits: rawCommits.map(toSummary),
      commits_last_90_days: commitsLast90Days,
      churn_score: churnScore,
      last_modified: rawCommits[0]?.authorDate ?? null,
      companion_files: companionFiles,
    })
  }

  // Revert events among the commits collected for the changed paths.
  for (const commit of rawCommitsByHash.values()) {
    if (!isRevertCommit(commit.subject, commit.body)) continue
    if (revertByHash.has(commit.hash)) continue
    const touched = await commitPaths(options.repositoryRoot, commit.hash, timeoutMs)
    revertByHash.set(commit.hash, {
      hash: commit.hash,
      author_date: commit.authorDate,
      subject: redact(commit.subject),
      reverted_sha: revertedSha(commit.body),
      paths: touched.sort(),
    })
  }
  history.revert_events = [...revertByHash.values()].sort((a, b) => b.author_date.localeCompare(a.author_date))

  // Symbol history: bounded `git log -S` per symbol, capped to the top N.
  const symbols = [...new Set((options.changedSymbols ?? []).map((s) => s.trim()).filter(Boolean))]
  if (symbols.length > maxSymbols) {
    limitations.push(`Symbol history capped at ${maxSymbols} of ${symbols.length} changed symbols.`)
  }
  for (const symbol of symbols.slice(0, maxSymbols)) {
    try {
      const output = await git(
        options.repositoryRoot,
        ['log', COMMIT_FORMAT, `-S${symbol}`, `--max-count=${maxSymbolCommits}`],
        timeoutMs,
      )
      const commits = parseCommits(output)
      history.symbol_history.push({ symbol, commits: commits.map(toSummary) })
    } catch {
      limitations.push(`Symbol history lookup failed for ${symbol}; skipped.`)
    }
  }

  history.file_history.sort((a, b) => a.path.localeCompare(b.path))
  return history
}

/** Clean prompt/Context Pack lines. History is context only, never Evidence. */
export function formatGitHistoryContextLines(
  history: GitHistoryIntelligence,
  maxLines?: number,
): string[] {
  const cap = Math.max(0, maxLines ?? 40)
  const lines: string[] = []
  const push = (line: string) => {
    if (lines.length < cap) lines.push(line)
  }

  for (const file of history.file_history) {
    push(
      `Git history for ${file.path} (context only, not Evidence): ` +
      `${file.commits_last_90_days} commit(s) in 90 days, churn ${file.churn_score}` +
      `${file.last_modified ? `, last modified ${file.last_modified}` : ''}.`,
    )
    for (const commit of file.recent_commits.slice(0, 3)) {
      const tags = [commit.is_revert ? 'revert' : null, commit.is_hotfix ? 'hotfix' : null]
        .filter(Boolean)
        .join(', ')
      push(`  - ${commit.hash.slice(0, 12)} ${commit.author_date} ${commit.subject}${tags ? ` [${tags}]` : ''}`)
    }
    if (file.companion_files.length > 0) {
      const companions = file.companion_files
        .map((companion) => `${companion.path} (×${companion.co_change_count})`)
        .join(', ')
      push(`  Co-changed companions (check for forgotten sibling updates): ${companions}`)
    }
  }
  for (const event of history.revert_events) {
    push(
      `Revert in history (context only, not Evidence): ${event.hash.slice(0, 12)} ` +
      `${event.author_date} ${event.subject}` +
      `${event.paths.length > 0 ? ` — touched ${event.paths.join(', ')}` : ''}`,
    )
  }
  for (const entry of history.symbol_history) {
    if (entry.commits.length === 0) continue
    const latest = entry.commits[0]
    push(
      `Symbol ${entry.symbol} history (context only, not Evidence): ` +
      `${latest?.hash.slice(0, 12)} ${latest?.author_date} ${latest?.subject}`,
    )
  }
  for (const limitation of history.limitations) {
    push(`Git history limitation: ${limitationsLine(limitation)}`)
  }
  return lines
}

function limitationsLine(limitation: string): string {
  return redactCapsuleText(limitation).text.slice(0, 300)
}
