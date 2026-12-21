// Verified autofix packaging: turns a winning, controller-verified repair
// candidate plus its original defect into a portable, machine-readable
// artifact (Zod-validated) with a human-readable markdown rendering.
//
// A package is only produced when the repair is genuinely verified: the
// patch must be non-empty, every recorded verification check must have
// passed, and there must be evidence that the original defect was
// re-proven gone (an `original_reproduction` check, or an explicit
// original-defect re-verification flag). Unverified candidates are
// rejected with a typed reason instead of being packaged.

import type { CritiqueCodeFinding } from '@critique/protocol'
import { z } from 'zod'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const severitySchema = z.enum(['critical', 'high', 'medium', 'low'])

export const verifiedAutofixVerificationCheckSchema = z.object({
  check_id: boundedText(255),
  kind: boundedText(255).optional(),
  command: boundedText(2_000).optional(),
  status: z.enum(['passed', 'failed', 'unavailable']),
  exit_code: z.number().int().optional(),
  evidence_ids: z.array(boundedText(255)).max(100).default([]),
}).strict()

export const verifiedAutofixPackageSchema = z.object({
  schema_version: z.literal('critique.verified-autofix.v1'),
  finding: z.object({
    hypothesis_id: boundedText(255).optional(),
    decision_id: boundedText(255).optional(),
    title: boundedText(2_000),
    claim: boundedText(2_000),
    mechanism: boundedText(4_000).optional(),
    severity: severitySchema,
    defect_class: boundedText(255).optional(),
    proof_state: boundedText(255).optional(),
    evidence_ids: z.array(boundedText(255)).max(500).default([]),
    location: z.object({
      path: boundedText(1_024),
      start_line: z.number().int().positive().optional(),
      end_line: z.number().int().positive().optional(),
      symbol: boundedText(512).optional(),
    }).strict(),
  }).strict(),
  candidate: z.object({
    candidate_id: boundedText(255),
    summary: boundedText(2_000).optional(),
    patch_digest: boundedText(255).optional(),
  }).strict(),
  patch: z.string().min(1),
  touched_paths: z.array(boundedText(1_024)).min(1).max(1_000),
  line_delta: z.object({
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    net: z.number().int(),
  }).strict(),
  verification: z.object({
    status: z.literal('verified'),
    original_defect_reverified: z.literal(true),
    checks: z.array(verifiedAutofixVerificationCheckSchema).min(1).max(200),
    falsification_attempts: z.array(boundedText(2_000)).max(100).default([]),
    completed_at: z.string().datetime().optional(),
  }).strict(),
  repository: z.object({
    name: boundedText(512).optional(),
    remote: boundedText(2_000).optional(),
    base_ref: boundedText(512).optional(),
    base_sha: boundedText(255).optional(),
    base_digest: boundedText(255).optional(),
  }).strict().optional(),
  generated_at: z.string().datetime().optional(),
}).strict()

export type VerifiedAutofixPackage = z.infer<typeof verifiedAutofixPackageSchema>
export type VerifiedAutofixVerificationCheck = z.infer<typeof verifiedAutofixVerificationCheckSchema>

export type VerifiedAutofixRejectionCode =
  | 'empty_patch'
  | 'missing_verification'
  | 'failed_verification'
  | 'missing_original_reverification'
  | 'unverified_candidate'
  | 'invalid_finding'
  | 'invalid_input'

export class VerifiedAutofixPackageError extends Error {
  readonly code: VerifiedAutofixRejectionCode
  readonly reason: string

  constructor(code: VerifiedAutofixRejectionCode, reason: string) {
    super(reason)
    this.name = 'VerifiedAutofixPackageError'
    this.code = code
    this.reason = reason
  }
}

export type BuildVerifiedAutofixPackageResult =
  | { ok: true; package: VerifiedAutofixPackage }
  | { ok: false; code: VerifiedAutofixRejectionCode; reason: string }

export type VerifiedAutofixFindingLike = {
  hypothesis_id?: string
  decision_id?: string
  title?: string
  claim?: string
  mechanism?: string
  expected_bad_behavior?: string
  severity?: string
  defect_class?: string
  proof_state?: string
  evidence_ids?: readonly string[]
  affected_code?: readonly { path: string; start_line?: number; end_line?: number; symbol?: string }[]
  /** Legacy flat location, accepted for structurally compatible findings. */
  file?: string
  path?: string
  line?: number
  start_line?: number
  symbol?: string
}

export type VerifiedAutofixCheckLike = {
  check_id?: string
  id?: string
  kind?: string
  capability?: string
  command?: string
  /** Verbatim command line, as recorded by the check runtime. */
  purpose?: string
  description?: string
  status?: string
  outcome?: string
  passed?: boolean
  verified?: boolean
  exit_code?: number
  evidence_ids?: readonly string[]
  evidence_id?: string
}

export type VerifiedAutofixCandidateLike = {
  candidate_id?: string
  id?: string
  patch?: string
  diff?: string
  unified_diff?: string
  touched_paths?: readonly string[]
  changed_paths?: readonly string[]
  summary?: string
  patch_digest?: string
  status?: string
  verified?: boolean
  original_defect_reverified?: boolean
  original_reverified?: boolean
  checks?: readonly VerifiedAutofixCheckLike[]
  verification?: {
    status?: string
    checks?: readonly VerifiedAutofixCheckLike[]
    original_defect_reverified?: boolean
    original_reverified?: boolean
    falsification_attempts?: readonly string[]
    completed_at?: string
  }
  verification_evidence?: readonly VerifiedAutofixCheckLike[]
  falsification_attempts?: readonly string[]
}

export type BuildVerifiedAutofixPackageInput = {
  finding: VerifiedAutofixFindingLike | CritiqueCodeFinding
  candidate?: VerifiedAutofixCandidateLike
  patch?: string
  diff?: string
  candidate_id?: string
  touched_paths?: readonly string[]
  changed_paths?: readonly string[]
  checks?: readonly VerifiedAutofixCheckLike[]
  verification?: VerifiedAutofixCandidateLike['verification']
  verification_evidence?: readonly VerifiedAutofixCheckLike[]
  falsification_attempts?: readonly string[]
  verified?: boolean
  status?: string
  original_defect_reverified?: boolean
  original_reverified?: boolean
  repository?: string | { name?: string; remote?: string }
  repository_state_digest?: string
  base_digest?: string
  base_sha?: string
  base_commit?: string
  base_ref?: string
  revision?: string
  generated_at?: string
  verification_completed_at?: string
}

function textOf(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  }
  return undefined
}

function normalizeStatus(raw: string | undefined): 'passed' | 'failed' | 'unavailable' | 'unknown' {
  if (!raw) return 'unknown'
  const value = raw.trim().toLowerCase()
  if (['passed', 'pass', 'ok', 'success', 'succeeded', 'verified', 'complete', 'completed', 'clean'].includes(value)) return 'passed'
  if (['failed', 'fail', 'error', 'rejected'].includes(value)) return 'failed'
  if (['unavailable', 'skipped', 'not_run', 'blocked'].includes(value)) return 'unavailable'
  return 'unknown'
}

function checkPassed(check: VerifiedAutofixCheckLike): boolean {
  if (typeof check.passed === 'boolean') return check.passed
  if (typeof check.verified === 'boolean') return check.verified
  if (typeof check.exit_code === 'number') return check.exit_code === 0
  return normalizeStatus(check.status ?? check.outcome) === 'passed'
}

function checkFailed(check: VerifiedAutofixCheckLike): boolean {
  if (typeof check.passed === 'boolean') return !check.passed
  if (typeof check.exit_code === 'number') return check.exit_code !== 0
  return normalizeStatus(check.status ?? check.outcome) === 'failed'
}

function isOriginalReproductionCheck(check: VerifiedAutofixCheckLike): boolean {
  const haystack = [check.kind, check.check_id, check.id, check.capability, check.command, check.purpose, check.description]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase()
  return /original_reproduction|original-reproduction|reproduc|re-prov|original defect|defect is gone|defect gone/.test(haystack)
}

function lineDeltaForPatch(patch: string): { additions: number; deletions: number; net: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) additions += 1
    else if (line.startsWith('-')) deletions += 1
  }
  return { additions, deletions, net: additions - deletions }
}

function touchedPathsFromPatch(patch: string): string[] {
  const paths = new Set<string>()
  for (const line of patch.split('\n')) {
    const diffMatch = /^diff --git a\/.+ b\/(.+)$/.exec(line)
    if (diffMatch?.[1]) paths.add(diffMatch[1].trim())
    else if (line.startsWith('+++ b/')) paths.add(line.slice(6).trim())
  }
  return [...paths].sort()
}

function locationForFinding(finding: VerifiedAutofixFindingLike): VerifiedAutofixPackage['finding']['location'] | null {
  const first = finding.affected_code?.[0]
  const path = textOf(first?.path, finding.file, finding.path)
  if (!path) return null
  const startLine = first?.start_line ?? finding.start_line ?? finding.line
  const endLine = first?.end_line
  const symbol = textOf(first?.symbol, finding.symbol)
  return {
    path,
    ...(typeof startLine === 'number' && Number.isInteger(startLine) && startLine > 0 ? { start_line: startLine } : {}),
    ...(typeof endLine === 'number' && Number.isInteger(endLine) && endLine > 0 ? { end_line: endLine } : {}),
    ...(symbol ? { symbol } : {}),
  }
}

function buildPackage(input: BuildVerifiedAutofixPackageInput): VerifiedAutofixPackage {
  const finding = input.finding as VerifiedAutofixFindingLike

  const patch = textOf(input.patch, input.diff, input.candidate?.patch, input.candidate?.diff, input.candidate?.unified_diff)
  if (!patch) {
    throw new VerifiedAutofixPackageError('empty_patch', 'Verified autofix requires a non-empty unified diff patch.')
  }

  const severityRaw = textOf(finding.severity)
  const severity = severitySchema.safeParse(severityRaw)
  const claim = textOf(finding.claim, finding.title)
  const location = locationForFinding(finding)
  if (!severity.success || !claim || !location) {
    throw new VerifiedAutofixPackageError(
      'invalid_finding',
      'Verified autofix requires a finding with a valid severity, a claim/title, and an affected location (path).',
    )
  }

  const candidate = input.candidate ?? {}
  const candidateStatus = textOf(input.status, candidate.status, candidate.verification?.status)?.toLowerCase()
  const explicitlyUnverified = candidateStatus !== undefined
    && ['failed', 'rejected', 'partial', 'blocked', 'not_run', 'unverified', 'pending'].includes(candidateStatus)
  if (explicitlyUnverified) {
    throw new VerifiedAutofixPackageError(
      'unverified_candidate',
      `Repair candidate is not verified (status "${candidateStatus}"); only a verified winner may be packaged.`,
    )
  }
  const verifiedFlag = typeof input.verified === 'boolean'
    ? input.verified
    : typeof candidate.verified === 'boolean'
      ? candidate.verified
      : undefined
  if (verifiedFlag === false) {
    throw new VerifiedAutofixPackageError('unverified_candidate', 'Repair candidate is marked unverified; only a verified winner may be packaged.')
  }

  const rawChecks: VerifiedAutofixCheckLike[] = [
    ...(input.checks ?? []),
    ...(input.verification?.checks ?? []),
    ...(input.verification_evidence ?? []),
    ...(candidate.checks ?? []),
    ...(candidate.verification?.checks ?? []),
    ...(candidate.verification_evidence ?? []),
  ]
  if (rawChecks.length === 0) {
    throw new VerifiedAutofixPackageError(
      'missing_verification',
      'Verified autofix requires executed verification evidence (check IDs/commands and outcomes); none was supplied.',
    )
  }
  if (rawChecks.some((check) => checkFailed(check))) {
    const failed = rawChecks.find((check) => checkFailed(check))
    throw new VerifiedAutofixPackageError(
      'failed_verification',
      `Verification check "${textOf(failed?.check_id, failed?.id, failed?.kind) ?? 'unknown'}" failed; an unverified repair cannot be packaged.`,
    )
  }
  if (!rawChecks.every((check) => checkPassed(check))) {
    throw new VerifiedAutofixPackageError(
      'missing_verification',
      'Every verification check must record a passed outcome (and exit code when the check executed a command).',
    )
  }

  const originalReverifiedFlag = input.original_defect_reverified === true
    || input.original_reverified === true
    || candidate.original_defect_reverified === true
    || candidate.original_reverified === true
    || candidate.verification?.original_defect_reverified === true
    || candidate.verification?.original_reverified === true
    || input.verification?.original_defect_reverified === true
    || input.verification?.original_reverified === true
  const hasOriginalReproduction = rawChecks.some((check) => isOriginalReproductionCheck(check))
  if (!originalReverifiedFlag && !hasOriginalReproduction) {
    throw new VerifiedAutofixPackageError(
      'missing_original_reverification',
      'Verified autofix requires evidence that the original defect was re-proven fixed (an original_reproduction check or an explicit original-defect re-verification flag).',
    )
  }

  const checks: VerifiedAutofixVerificationCheck[] = rawChecks.map((check, index) => {
    const checkId = textOf(check.check_id, check.id, check.kind, check.capability) ?? `check-${index + 1}`
    const command = textOf(check.command, check.purpose)
    const evidenceIds = [
      ...(check.evidence_ids ?? []),
      ...(check.evidence_id ? [check.evidence_id] : []),
    ].filter((value, position, all) => value.trim().length > 0 && all.indexOf(value) === position)
    return {
      check_id: checkId,
      ...(textOf(check.kind, check.capability) ? { kind: textOf(check.kind, check.capability) } : {}),
      ...(command ? { command } : {}),
      status: 'passed' as const,
      ...(typeof check.exit_code === 'number' && Number.isInteger(check.exit_code) ? { exit_code: check.exit_code } : {}),
      evidence_ids: evidenceIds,
    }
  })

  const touchedPaths = [
    ...new Set([
      ...(input.touched_paths ?? []),
      ...(input.changed_paths ?? []),
      ...(candidate.touched_paths ?? []),
      ...(candidate.changed_paths ?? []),
      ...touchedPathsFromPatch(patch),
    ].map((value) => value.trim()).filter(Boolean)),
  ].sort()
  if (touchedPaths.length === 0) {
    throw new VerifiedAutofixPackageError('invalid_input', 'Verified autofix requires at least one touched path.')
  }

  const repositoryBlock: VerifiedAutofixPackage['repository'] = {}
  if (typeof input.repository === 'string' && input.repository.trim()) repositoryBlock.name = input.repository.trim()
  else if (input.repository && typeof input.repository === 'object') {
    if (input.repository.name?.trim()) repositoryBlock.name = input.repository.name.trim()
    if (input.repository.remote?.trim()) repositoryBlock.remote = input.repository.remote.trim()
  }
  if (input.base_ref?.trim()) repositoryBlock.base_ref = input.base_ref.trim()
  const baseSha = textOf(input.base_sha, input.base_commit, input.revision)
  if (baseSha) repositoryBlock.base_sha = baseSha
  const baseDigest = textOf(input.base_digest, input.repository_state_digest)
  if (baseDigest) repositoryBlock.base_digest = baseDigest

  const falsificationAttempts = [
    ...(input.falsification_attempts ?? []),
    ...(input.verification?.falsification_attempts ?? []),
    ...(candidate.falsification_attempts ?? []),
    ...(candidate.verification?.falsification_attempts ?? []),
  ].map((value) => value.trim()).filter(Boolean)

  const completedAt = textOf(input.verification_completed_at, input.verification?.completed_at, candidate.verification?.completed_at)

  const pkg: VerifiedAutofixPackage = {
    schema_version: 'critique.verified-autofix.v1',
    finding: {
      ...(textOf(finding.hypothesis_id) ? { hypothesis_id: textOf(finding.hypothesis_id) } : {}),
      ...(textOf(finding.decision_id) ? { decision_id: textOf(finding.decision_id) } : {}),
      title: textOf(finding.title) ?? claim,
      claim,
      ...(textOf(finding.mechanism) ? { mechanism: textOf(finding.mechanism) } : {}),
      severity: severity.data,
      ...(textOf(finding.defect_class) ? { defect_class: textOf(finding.defect_class) } : {}),
      ...(textOf(finding.proof_state) ? { proof_state: textOf(finding.proof_state) } : {}),
      evidence_ids: [...(finding.evidence_ids ?? [])],
      location,
    },
    candidate: {
      candidate_id: textOf(input.candidate_id, candidate.candidate_id, candidate.id) ?? 'verified-candidate',
      ...(textOf(candidate.summary) ? { summary: textOf(candidate.summary) } : {}),
      ...(textOf(candidate.patch_digest) ? { patch_digest: textOf(candidate.patch_digest) } : {}),
    },
    patch,
    touched_paths: touchedPaths,
    line_delta: lineDeltaForPatch(patch),
    verification: {
      status: 'verified',
      original_defect_reverified: true,
      checks,
      falsification_attempts: falsificationAttempts,
      ...(completedAt ? { completed_at: completedAt } : {}),
    },
    ...(Object.keys(repositoryBlock).length > 0 ? { repository: repositoryBlock } : {}),
    ...(textOf(input.generated_at) ? { generated_at: textOf(input.generated_at) } : {}),
  }

  const parsed = verifiedAutofixPackageSchema.safeParse(pkg)
  if (!parsed.success) {
    throw new VerifiedAutofixPackageError('invalid_input', `Verified autofix package failed schema validation: ${parsed.error.issues[0]?.message ?? 'invalid package'}.`)
  }
  return parsed.data
}

/**
 * Build a verified autofix package, throwing a typed
 * `VerifiedAutofixPackageError` when the repair is not verified.
 */
export function buildVerifiedAutofixPackage(input: BuildVerifiedAutofixPackageInput): VerifiedAutofixPackage {
  return buildPackage(input)
}

/** Safe variant: returns `{ ok: false, code, reason }` instead of throwing. */
export function tryBuildVerifiedAutofixPackage(input: BuildVerifiedAutofixPackageInput): BuildVerifiedAutofixPackageResult {
  try {
    return { ok: true, package: buildPackage(input) }
  } catch (error) {
    if (error instanceof VerifiedAutofixPackageError) {
      return { ok: false, code: error.code, reason: error.reason }
    }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, code: 'invalid_input', reason: message }
  }
}

function mdEscape(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function locationText(pkg: VerifiedAutofixPackage): string {
  const { location } = pkg.finding
  const line = location.start_line
    ? `:${location.start_line}${location.end_line && location.end_line !== location.start_line ? `-${location.end_line}` : ''}`
    : ''
  return `${location.path}${line}${location.symbol ? ` ${location.symbol}` : ''}`
}

export function formatVerifiedAutofixMarkdown(pkg: VerifiedAutofixPackage): string {
  const lines: string[] = []
  lines.push(`### Verified autofix: ${mdEscape(pkg.finding.title)}`, '')
  lines.push(`- **Severity:** ${pkg.finding.severity}${pkg.finding.defect_class ? ` (${mdEscape(pkg.finding.defect_class)})` : ''}`)
  lines.push(`- **Location:** \`${mdEscape(locationText(pkg))}\``)
  lines.push(`- **Candidate:** \`${mdEscape(pkg.candidate.candidate_id)}\``)
  if (pkg.candidate.summary) lines.push(`- **Summary:** ${mdEscape(pkg.candidate.summary)}`)
  lines.push(`- **Finding:** ${mdEscape(pkg.finding.claim)}`)
  if (pkg.finding.mechanism) lines.push(`- **Mechanism:** ${mdEscape(pkg.finding.mechanism)}`)
  lines.push('')
  lines.push('```diff')
  lines.push(pkg.patch.replace(/\n+$/, ''))
  lines.push('```', '')
  lines.push('#### Verification proof', '')
  lines.push('- [x] Original defect re-proven fixed on the patched state.')
  for (const check of pkg.verification.checks) {
    const kindText = check.kind ? ` (${mdEscape(check.kind)})` : ''
    const commandText = check.command ? ` — \`${mdEscape(check.command)}\`` : ''
    const exitText = typeof check.exit_code === 'number' ? `, exit ${check.exit_code}` : ''
    const evidenceText = check.evidence_ids.length > 0 ? ` [evidence: ${check.evidence_ids.map((id) => `\`${mdEscape(id)}\``).join(', ')}]` : ''
    lines.push(`- [x] \`${mdEscape(check.check_id)}\`${kindText} — passed${exitText}${commandText}${evidenceText}`)
  }
  if (pkg.verification.falsification_attempts.length > 0) {
    lines.push('')
    lines.push('Falsification attempts:', '')
    for (const attempt of pkg.verification.falsification_attempts) lines.push(`- ${mdEscape(attempt)}`)
  }
  lines.push('')
  lines.push('#### Safety summary', '')
  lines.push(`- **Touched files:** ${pkg.touched_paths.map((path) => `\`${mdEscape(path)}\``).join(', ')}`)
  lines.push(`- **Line delta:** +${pkg.line_delta.additions}/-${pkg.line_delta.deletions} (net ${pkg.line_delta.net >= 0 ? `+${pkg.line_delta.net}` : pkg.line_delta.net})`)
  if (pkg.repository?.base_digest) lines.push(`- **Base digest:** \`${mdEscape(pkg.repository.base_digest)}\``)
  if (pkg.repository?.base_sha) lines.push(`- **Base commit:** \`${mdEscape(pkg.repository.base_sha)}\``)
  if (pkg.repository?.name) lines.push(`- **Repository:** ${mdEscape(pkg.repository.name)}`)
  if (pkg.candidate.patch_digest) lines.push(`- **Patch digest:** \`${mdEscape(pkg.candidate.patch_digest)}\``)
  lines.push('')
  return `${lines.join('\n')}\n`
}
