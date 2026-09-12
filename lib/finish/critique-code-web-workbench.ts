import { findingFingerprint } from './critique-code-session-ops.ts'

export type FindingLifecycle = 'open' | 'promoted' | 'repairing' | 'verified' | 'dismissed'

export type WorkbenchFinding = {
  id: string
  claim: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  lens: string
  path: string
  start_line?: number
  status: FindingLifecycle
  review_run_id: string
  evidence: true
}

export function findingLifecycle(input: {
  dismissed?: boolean
  repairing?: boolean
  verified?: boolean
  promoted?: boolean
}): FindingLifecycle {
  if (input.dismissed) return 'dismissed'
  if (input.verified) return 'verified'
  if (input.repairing) return 'repairing'
  if (input.promoted) return 'promoted'
  return 'open'
}

export function toWorkbenchFinding(input: {
  finding: {
    hypothesis_id: string
    claim: string
    severity: 'critical' | 'high' | 'medium' | 'low'
    defect_class: string
    affected_code: ReadonlyArray<{ path: string; start_line?: number }>
  }
  review_run_id: string
  suppressed?: ReadonlySet<string>
  repairing_ids?: ReadonlySet<string>
  verified_ids?: ReadonlySet<string>
}): WorkbenchFinding {
  const { finding } = input
  const location = finding.affected_code[0]
  const fingerprint = findingFingerprint(finding)
  const dismissed = input.suppressed?.has(fingerprint) === true
  const repairing = input.repairing_ids?.has(finding.hypothesis_id) === true
  const verified = input.verified_ids?.has(finding.hypothesis_id) === true
  return {
    id: finding.hypothesis_id,
    claim: finding.claim,
    severity: finding.severity,
    lens: finding.defect_class,
    path: location?.path ?? '',
    ...(location?.start_line !== undefined ? { start_line: location.start_line } : {}),
    status: findingLifecycle({ dismissed, repairing, verified, promoted: true }),
    review_run_id: input.review_run_id,
    evidence: true,
  }
}

export function filterWorkbenchFindings(
  findings: readonly WorkbenchFinding[],
  filter: {
    severity?: 'critical' | 'high' | 'medium' | 'low' | 'all'
    lens?: string
    path?: string
    status?: FindingLifecycle | 'all'
    query?: string
  },
): WorkbenchFinding[] {
  const query = filter.query?.trim().toLowerCase() ?? ''
  const lens = filter.lens?.trim() ?? ''
  const path = filter.path?.trim() ?? ''
  return findings.filter((finding) => {
    if (filter.severity && filter.severity !== 'all' && finding.severity !== filter.severity) return false
    if (lens && finding.lens !== lens) return false
    if (path && !finding.path.includes(path)) return false
    if (filter.status && filter.status !== 'all' && finding.status !== filter.status) return false
    if (query) {
      const haystack = `${finding.claim} ${finding.path} ${finding.lens} ${finding.id}`.toLowerCase()
      if (!haystack.includes(query)) return false
    }
    return true
  })
}

export type CompareColumn = {
  model: string
  review_run_id?: string
  findings: WorkbenchFinding[]
}

export type CompareSplit = {
  left: CompareColumn
  right: CompareColumn
  shared: string[]
  only_left: string[]
  only_right: string[]
}

export function compareFindingSets(left: CompareColumn, right: CompareColumn): CompareSplit {
  const leftClaims = uniqueClaims(left.findings)
  const rightClaims = uniqueClaims(right.findings)
  const rightSet = new Set(rightClaims)
  const leftSet = new Set(leftClaims)
  return {
    left,
    right,
    shared: leftClaims.filter((claim) => rightSet.has(claim)),
    only_left: leftClaims.filter((claim) => !rightSet.has(claim)),
    only_right: rightClaims.filter((claim) => !leftSet.has(claim)),
  }
}

export type TimelineNode =
  | { kind: 'checkpoint'; id: string; at: string; label: string; review_run_id?: string }
  | { kind: 'review'; id: string; at: string; conclusion: string; promoted: number; depth?: string }
  | { kind: 'snapshot'; id: string; at: string; label: string }

export function checkpointTimeline(input: {
  cursor?: { review_run_id: string; created_at: string; conclusion?: string } | null
  snapshots?: ReadonlyArray<{ id: string; label: string; created_at: string }>
  runs?: ReadonlyArray<{ review_run_id: string; completed_at: string; conclusion: string; promoted: number; depth?: string }>
}): TimelineNode[] {
  const nodes: TimelineNode[] = []
  if (input.cursor) {
    nodes.push({
      kind: 'checkpoint',
      id: input.cursor.review_run_id,
      at: input.cursor.created_at,
      label: input.cursor.conclusion ?? 'checkpoint',
      review_run_id: input.cursor.review_run_id,
    })
  }
  for (const snapshot of input.snapshots ?? []) {
    nodes.push({
      kind: 'snapshot',
      id: snapshot.id,
      at: snapshot.created_at,
      label: snapshot.label,
    })
  }
  for (const run of input.runs ?? []) {
    nodes.push({
      kind: 'review',
      id: run.review_run_id,
      at: run.completed_at,
      conclusion: run.conclusion,
      promoted: run.promoted,
      ...(run.depth ? { depth: run.depth } : {}),
    })
  }
  return nodes.toSorted((left, right) => left.at.localeCompare(right.at))
}

export type ReviewHistoryRow = {
  review_run_id: string
  conclusion: string
  promoted: number
  depth?: string
  lens?: string
  model?: string
  at: string
  none_promoted: boolean
}

export function reviewHistoryRow(input: {
  review_run_id: string
  conclusion: string
  findings?: ReadonlyArray<{ severity?: string }>
  depth?: string
  model?: string
  completed_at: string
  focus?: string
}): ReviewHistoryRow {
  const none_promoted = input.conclusion === 'none_promoted'
  return {
    review_run_id: input.review_run_id,
    conclusion: input.conclusion,
    promoted: none_promoted ? 0 : (input.findings?.length ?? 0),
    ...(input.depth ? { depth: input.depth } : {}),
    ...(input.focus ? { lens: input.focus } : {}),
    ...(input.model ? { model: input.model } : {}),
    at: input.completed_at,
    none_promoted,
  }
}

export const REVIEW_DEPTHS = ['quick', 'standard', 'paranoid'] as const
export const REVIEW_LENSES = ['general', 'security', 'performance', 'reliability', 'stress'] as const

export function formatReviewCommand(input: {
  mode?: 'since' | 'all'
  depth?: string
  focus?: readonly string[]
  severity?: 'all' | 'critical' | 'warnings'
}): string {
  const tokens = ['/review']
  if (input.mode === 'all') tokens.push('all')
  if (input.severity === 'critical' || input.severity === 'warnings') tokens.push(input.severity)
  return tokens.join(' ')
}

export function reviewIntentSuffix(input: { depth?: string; focus?: readonly string[] }): string {
  const depth = input.depth?.trim() ?? ''
  const focus = (input.focus ?? []).map((item) => item.trim()).filter(Boolean)
  const parts = [
    ...(depth ? [depth] : []),
    ...(focus.length > 0 ? [focus.join(',')] : []),
  ]
  return parts.join(' · ')
}

function uniqueClaims(findings: readonly WorkbenchFinding[]): string[] {
  const seen = new Set<string>()
  const claims: string[] = []
  for (const finding of findings) {
    if (seen.has(finding.claim)) continue
    seen.add(finding.claim)
    claims.push(finding.claim)
  }
  return claims
}
