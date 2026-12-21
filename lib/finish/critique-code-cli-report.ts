// Human-facing renderings of `critique-code review` / `repair` results.
//
// JSON stays the machine contract (piped stdout, --json, --format json). These
// renderers are only presentation: they never decide status or exit codes and
// they never present `none_promoted` as a correctness proof.

import type { CritiqueCodeFinding, CritiqueCodeReviewOutcome, RepositoryIntelligenceSnapshot } from '@critique/protocol'

import { CRITIQUE_CODE_VERSION } from './critique-code-version.ts'

import {
  buildReviewBudgetPlan,
  buildReviewUsageSummary,
  formatReviewBudgetPlanText,
  formatReviewUsageMarkdown,
  formatReviewUsageTableText,
  type LaneUsageInput,
} from './review-budget-summary.ts'
import {
  buildReviewComprehensionSummary,
  formatReviewComprehensionMarkdown,
  formatReviewComprehensionText,
  type ReviewComprehensionCapsuleLike,
} from './review-comprehension.ts'
import {
  formatVerifiedAutofixMarkdown,
  type VerifiedAutofixPackage,
} from './verified-autofix-package.ts'

export {
  buildReviewBudgetPlan,
  buildReviewUsageSummary,
  formatReviewBudgetPlanText,
  formatReviewUsageMarkdown,
  formatReviewUsageTableText,
  buildReviewComprehensionSummary,
  formatReviewComprehensionMarkdown,
  formatReviewComprehensionText,
  formatVerifiedAutofixMarkdown,
}

export type CritiqueCodeReportFormat = 'text' | 'markdown' | 'json' | 'sarif' | 'github' | 'agent'
export type CritiqueCodeSeverity = CritiqueCodeFinding['severity']

export const CRITIQUE_CODE_SEVERITIES: readonly CritiqueCodeSeverity[] = ['critical', 'high', 'medium', 'low']

const PRIORITY_TO_SEVERITY: Record<string, CritiqueCodeSeverity> = {
  p0: 'critical',
  critical: 'critical',
  p1: 'high',
  high: 'high',
  p2: 'medium',
  medium: 'medium',
  p3: 'low',
  low: 'low',
}

const SEVERITY_TO_PRIORITY: Record<CritiqueCodeSeverity, 'P0' | 'P1' | 'P2' | 'P3'> = {
  critical: 'P0',
  high: 'P1',
  medium: 'P2',
  low: 'P3',
}

export function parseCritiqueCodeOnlyFilter(raw: string): CritiqueCodeSeverity[] {
  const parts = raw.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean)
  if (parts.length === 0) throw new Error('--only requires at least one severity or priority (P0..P3, critical..low).')
  const mapped: CritiqueCodeSeverity[] = []
  for (const part of parts) {
    const severity = PRIORITY_TO_SEVERITY[part]
    if (!severity) throw new Error(`Invalid --only value "${part}". Use P0, P1, P2, P3, critical, high, medium, or low.`)
    if (!mapped.includes(severity)) mapped.push(severity)
  }
  return mapped
}

export function filterFindingsByOnly(
  findings: readonly CritiqueCodeFinding[],
  only?: readonly CritiqueCodeSeverity[],
): CritiqueCodeFinding[] {
  if (!only || only.length === 0) return [...findings]
  const allowed = new Set(only)
  return findings.filter((finding) => allowed.has(finding.severity))
}

const SEVERITY_RANK: Record<CritiqueCodeSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }

type ReviewResultLike =
  | { kind: 'outcome'; outcome: CritiqueCodeReviewOutcome }
  | { kind: 'kernel_required'; limitation: string; route?: CritiqueCodeReviewOutcome['route']; preflight?: CritiqueCodeReviewOutcome['preflight'] }

type RepairResultLike = {
  kind: string
  review_run_id: string
  limitation?: string
  outcome?: CritiqueCodeReviewOutcome
  runs?: ReadonlyArray<{ status?: string; finding_id?: string; hypothesis_id?: string; limitation?: string } & Record<string, unknown>>
  applied?: ReadonlyArray<Record<string, unknown>>
  autofix_packages?: readonly VerifiedAutofixPackage[]
}

const ESC = '\x1b['
const style = {
  reset: `${ESC}0m`, bold: `${ESC}1m`, dim: `${ESC}2m`,
  red: `${ESC}38;2;230;25;25m`, orange: `${ESC}38;2;255;140;50m`, yellow: `${ESC}38;2;235;200;60m`,
  blue: `${ESC}38;2;88;196;255m`, green: `${ESC}38;2;74;246;38m`, muted: `${ESC}38;2;142;142;142m`,
}

function paint(color: boolean, codes: string, text: string): string {
  return color && text ? `${codes}${text}${style.reset}` : text
}

const SEVERITY_STYLE: Record<CritiqueCodeSeverity, string> = {
  critical: `${style.bold}${style.red}`, high: style.orange, medium: style.yellow, low: style.blue,
}

export function severityAtOrAbove(severity: CritiqueCodeSeverity, threshold: CritiqueCodeSeverity): boolean {
  return SEVERITY_RANK[severity] <= SEVERITY_RANK[threshold]
}

/** Findings that trip a `--fail-on` gate. Only promoted Findings count; hypotheses never do. */
export function findingsAtOrAbove(outcome: CritiqueCodeReviewOutcome | undefined, threshold: CritiqueCodeSeverity): CritiqueCodeFinding[] {
  return (outcome?.report?.findings ?? []).filter((finding) => severityAtOrAbove(finding.severity, threshold))
}

function sortedFindings(findings: readonly CritiqueCodeFinding[]): CritiqueCodeFinding[] {
  return [...findings].sort((left, right) => SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity]
    || (left.affected_code[0]?.path ?? '').localeCompare(right.affected_code[0]?.path ?? ''))
}

function location(finding: CritiqueCodeFinding): string {
  const first = finding.affected_code[0]
  if (!first) return ''
  const line = first.start_line ? `:${first.start_line}${first.end_line && first.end_line !== first.start_line ? `-${first.end_line}` : ''}` : ''
  const more = finding.affected_code.length > 1 ? ` (+${finding.affected_code.length - 1} more)` : ''
  return `${first.path}${line}${first.symbol ? ` ${first.symbol}` : ''}${more}`
}

function counts(findings: readonly CritiqueCodeFinding[]): string {
  const parts = CRITIQUE_CODE_SEVERITIES
    .map((severity) => [severity, findings.filter((finding) => finding.severity === severity).length] as const)
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${count} ${severity}`)
  return parts.join(', ')
}

/**
 * Explicit proof-state trust badge for one finding: proof state, evidence
 * count and IDs, and the affected line range. Never a fabricated percentage.
 */
export function formatProofBadge(finding: CritiqueCodeFinding): string {
  const primary = finding.affected_code[0]
  const lines = primary?.start_line
    ? primary.end_line && primary.end_line !== primary.start_line
      ? `${primary.start_line}-${primary.end_line}`
      : `${primary.start_line}`
    : 'unknown'
  const ids = finding.evidence_ids.length > 0 ? finding.evidence_ids.join(', ') : 'none'
  return `${finding.proof_state} · ${finding.evidence_ids.length} evidence · ${ids} · lines ${lines}`
}

export type OpenInvestigation = {
  hypothesis_id: string
  reason: string
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Hypotheses that were neither promoted nor refuted: still-unverified work. */
export function openInvestigations(outcome: CritiqueCodeReviewOutcome): OpenInvestigation[] {
  const report = outcome.report as unknown as Record<string, unknown> | undefined
  if (!report) return []
  const findings = (Array.isArray(report.findings) ? report.findings : []) as Array<Record<string, unknown>>
  const promoted = new Set(findings.map((finding) => stringOf(finding.hypothesis_id)).filter(Boolean))
  const cases = (Array.isArray(report.cases) ? report.cases : []) as Array<Record<string, unknown>>
  const open: OpenInvestigation[] = []
  for (const reviewCase of cases) {
    const hypothesis = recordOf(reviewCase.hypothesis)
    const hypothesisId = stringOf(hypothesis.hypothesis_id) || stringOf(reviewCase.hypothesis_id)
    if (!hypothesisId || promoted.has(hypothesisId)) continue
    const decision = recordOf(reviewCase.decision)
    if (decision.promoted === true) continue
    const outcomeName = stringOf(decision.outcome)
    if (outcomeName === 'refuted') continue
    const campaign = recordOf(reviewCase.campaign)
    let reason = 'not promoted; investigation unresolved'
    if (stringOf(reviewCase.status) === 'failed' || stringOf(reviewCase.error_message)) {
      reason = stringOf(reviewCase.error_message) || 'campaign failed'
    } else if (outcomeName === 'followup_requested') {
      reason = 'follow-up requested by controller'
    } else if (outcomeName === 'stale') {
      reason = 'stale decision'
    } else if (stringOf(campaign.status) && stringOf(campaign.status) !== 'complete') {
      reason = `campaign ${stringOf(campaign.status)}`
    } else if (outcomeName) {
      reason = `decision ${outcomeName}`
    }
    open.push({ hypothesis_id: hypothesisId, reason })
  }
  return open.sort((left, right) => left.hypothesis_id.localeCompare(right.hypothesis_id))
}

function shouldShowOpenInvestigations(
  outcome: CritiqueCodeReviewOutcome,
  open: readonly OpenInvestigation[],
): boolean {
  const report = outcome.report
  if (!report) return false
  if (report.status === 'partial' || report.status === 'failed') return true
  if (report.conclusion === 'incomplete' || report.conclusion === 'failed') return true
  if (open.length > 0) return true
  return (report.limitations ?? []).length > 0
}

function fenceSafe(text: string): string {
  return text.replace(/```+/g, '``')
}

/**
 * Collapsible "Fix with Agent / Fix All" prompts grounded in the verified
 * findings (file/lines, claim, mechanism, proof badge). When a verified
 * autofix package exists for a finding, its candidate and checks are cited
 * and its patch is included instead of a purely generic prompt.
 */
export function buildFixWithAgentMarkdown(
  findings: readonly CritiqueCodeFinding[],
  autofixPackages: readonly VerifiedAutofixPackage[] = [],
): string {
  if (findings.length === 0) return ''
  const byHypothesis = new Map<string, VerifiedAutofixPackage>()
  for (const pkg of autofixPackages) {
    if (pkg.finding.hypothesis_id) byHypothesis.set(pkg.finding.hypothesis_id, pkg)
  }
  const lines: string[] = ['<details><summary>Fix with Agent / Fix All</summary>', '']
  findings.forEach((finding, index) => {
    const primary = finding.affected_code[0]
    const fileLine = primary
      ? `${primary.path}:${primary.start_line ?? '?'}${primary.end_line && primary.end_line !== primary.start_line ? `-${primary.end_line}` : ''}${primary.symbol ? ` (${primary.symbol})` : ''}`
      : 'unknown location'
    const pkg = byHypothesis.get(finding.hypothesis_id)
    lines.push(`**${index + 1}. ${fenceSafe(fileLine)} — ${finding.severity.toUpperCase()} · ${fenceSafe(formatProofBadge(finding))}**`, '')
    lines.push('```text')
    lines.push(`Fix this verified CritiqueCode finding (run ${String(index + 1)} of ${findings.length}). Make the smallest change that removes the mechanism; do not change unrelated behavior.`)
    lines.push(`File: ${fenceSafe(fileLine)}`)
    lines.push(`Claim: ${fenceSafe(finding.claim)}`)
    lines.push(`Mechanism: ${fenceSafe(finding.mechanism)}`)
    lines.push(`Impact: ${fenceSafe(finding.expected_bad_behavior)}`)
    lines.push(`Proof: ${fenceSafe(formatProofBadge(finding))} from ${finding.evidence_ids.length} evidence item(s).`)
    if (pkg) {
      lines.push(`Verified autofix candidate ${fenceSafe(pkg.candidate.candidate_id)} already exists (${pkg.verification.checks.length} check(s) passed, original defect re-proven fixed). Prefer applying and re-verifying that patch; touched files: ${pkg.touched_paths.map((path) => fenceSafe(path)).join(', ')}.`)
    } else {
      lines.push('No verified autofix package is attached. Implement the minimal fix, then re-run the reproduction/evidence checks and the relevant tests; show that the original failure is gone.')
    }
    lines.push('```', '')
    if (pkg) {
      lines.push('Verified patch:', '', '```diff')
      lines.push(fenceSafe(pkg.patch.replace(/\n+$/, '')))
      lines.push('```', '')
    }
  })
  lines.push(`**Fix all (${findings.length} finding${findings.length === 1 ? '' : 's'})**`, '')
  lines.push('```text')
  lines.push(`Fix all ${findings.length} verified CritiqueCode findings below, in severity order. For each one, make the smallest change that removes its mechanism, keep unrelated behavior unchanged, and re-verify with its evidence checks plus relevant tests before moving on.`)
  findings.forEach((finding, index) => {
    lines.push(`${index + 1}. ${fenceSafe(location(finding))} — ${fenceSafe(finding.claim)} (${finding.severity.toUpperCase()}, ${fenceSafe(formatProofBadge(finding))})`)
  })
  lines.push('Finish by summarizing the diff per finding and the checks you re-ran.')
  lines.push('```', '')
  lines.push('</details>')
  return `${lines.join('\n')}\n`
}

function wrap(text: string, width: number, indent: string): string {
  const words = text.replace(/\s+/g, ' ').trim().split(' ')
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    if (line && line.length + 1 + word.length > width - indent.length) {
      lines.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) lines.push(line)
  return lines.map((row) => `${indent}${row}`).join('\n')
}

function headline(outcome: CritiqueCodeReviewOutcome): { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted'; detail: string } {
  const report = outcome.report
  if (outcome.status === 'deterministic_complete') {
    return { label: 'No changes to review', tone: 'muted', detail: 'The Route found no change; no model spend.' }
  }
  if (outcome.status === 'blocked') {
    return { label: 'Blocked before model review', tone: 'bad', detail: outcome.preflight.blocking_reasons[0] ?? 'Deterministic preflight blocked model spend.' }
  }
  if (!report || report.status === 'failed') {
    return { label: 'Review failed', tone: 'bad', detail: report?.limitations[0] ?? 'The native review did not complete.' }
  }
  const partial = report.status === 'partial'
  if (report.findings.length > 0) {
    return {
      label: `${report.findings.length} finding${report.findings.length === 1 ? '' : 's'} promoted`,
      tone: 'bad',
      detail: `${counts(report.findings)}${partial ? ' · investigation partial' : ''}`,
    }
  }
  return partial
    ? { label: 'Review incomplete', tone: 'warn', detail: 'Some campaigns failed; nothing was promoted from what finished.' }
    : { label: 'No findings promoted', tone: 'ok', detail: 'none_promoted is not a correctness proof.' }
}

const TONE_STYLE = { ok: `${style.bold}${style.green}`, warn: `${style.bold}${style.yellow}`, bad: `${style.bold}${style.red}`, muted: style.muted }

export function formatCritiqueCodeReviewText(
  result: ReviewResultLike,
  options: {
    color?: boolean
    width?: number
    failOn?: CritiqueCodeSeverity
    only?: readonly CritiqueCodeSeverity[]
    capsule?: ReviewComprehensionCapsuleLike
    generations?: readonly LaneUsageInput[]
    includeBudgetPlan?: boolean
    intelligence?: RepositoryIntelligenceSnapshot | null
    history_highlights?: readonly string[]
  } = {},
): string {
  const color = options.color === true
  const width = Math.max(60, Math.min(options.width ?? 100, 120))
  const out: string[] = []
  if (result.kind === 'kernel_required') {
    out.push(`${paint(color, `${style.bold}${style.yellow}`, 'Review needs a model')}  ${paint(color, style.muted, 'kernel_required')}`)
    out.push(wrap(result.limitation, width, '  '))
    out.push('', paint(color, style.muted, '  Run `critique-code login` or `critique-code keys`, or pass --models provider/model.'))
    return `${out.join('\n')}\n`
  }
  const outcome = result.outcome
  const route = outcome.route
  const head = headline(outcome)
  out.push(`${paint(color, TONE_STYLE[head.tone], head.label)}  ${paint(color, style.muted, head.detail)}`)
  if (options.includeBudgetPlan) {
    out.push(paint(color, style.muted, formatReviewBudgetPlanText(buildReviewBudgetPlan(route)).trimEnd()))
  }
  const meta = [
    `depth ${route.selected_depth}${route.requested_depth && route.requested_depth !== route.selected_depth ? ` (asked ${route.requested_depth})` : ''}`,
    `risk ${route.risk_level}`,
    route.lenses.length ? `lenses ${route.lenses.join(', ')}` : '',
    outcome.report ? `${outcome.report.panel.accepted_hypothesis_ids.length} hypotheses` : '',
    outcome.report ? `proof ${outcome.report.proof_budget.spent_units}/${outcome.report.proof_budget.limit_units} units` : '',
  ].filter(Boolean)
  out.push(paint(color, style.muted, meta.join(' · ')))
  if (route.under_provisioned) out.push(paint(color, style.yellow, `Under-provisioned: recommended depth is ${route.recommended_depth}.`))

  if (options.capsule) {
    const comprehension = buildReviewComprehensionSummary({
      capsule: options.capsule,
      review: outcome.report ?? undefined,
      intelligence: options.intelligence ?? null,
      history_highlights: options.history_highlights,
    })
    out.push('', formatReviewComprehensionText(comprehension).trimEnd())
  } else if (options.history_highlights?.length) {
    out.push('', paint(color, style.muted, 'Git history / revert highlights:'))
    for (const highlight of options.history_highlights) {
      if (highlight.trim()) out.push(paint(color, style.muted, `  - ${highlight.trim()}`))
    }
  }

  const findings = sortedFindings(filterFindingsByOnly(outcome.report?.findings ?? [], options.only))
  for (const [index, finding] of findings.entries()) {
    out.push('')
    const tag = paint(color, SEVERITY_STYLE[finding.severity], finding.severity.toUpperCase().padEnd(8))
    const proof = paint(color, style.muted, `${formatProofBadge(finding)} · ${finding.defect_class.replace(/_/g, ' ')}`)
    out.push(`${paint(color, style.muted, `${String(index + 1).padStart(2)}.`)} ${tag} ${paint(color, style.bold, location(finding))}  ${proof}`)
    out.push(wrap(finding.claim, width, '             '))
    out.push(paint(color, style.dim, wrap(`Why: ${finding.mechanism}`, width, '             ')))
    out.push(paint(color, style.dim, wrap(`Impact: ${finding.expected_bad_behavior}`, width, '             ')))
  }

  const open = openInvestigations(outcome)
  const showOpen = shouldShowOpenInvestigations(outcome, open)
  if (showOpen && outcome.report) {
    out.push('')
    out.push(paint(color, `${style.bold}${style.yellow}`, 'Open / Unverified Investigations'))
    if (outcome.report.conclusion === 'none_promoted') {
      out.push(paint(color, style.muted, wrap('none_promoted means no blocking defects were promoted; it is not a correctness proof.', width, '  ')))
    } else {
      out.push(paint(color, style.muted, wrap('Absence of a promoted finding is not a correctness proof; the items below remain unverified.', width, '  ')))
    }
    for (const item of open) {
      out.push(wrap(`- ${item.hypothesis_id} — ${item.reason} (unverified)`, width, '  '))
    }
    for (const limitation of outcome.report.limitations.slice(0, 5)) {
      out.push(wrap(`- Limitation: ${limitation}`, width, '  '))
    }
  }

  if (options.generations && options.generations.length > 0) {
    out.push('', formatReviewUsageTableText(buildReviewUsageSummary(options.generations)).trimEnd())
  }

  const checks = outcome.preflight.checks
  if (checks.length > 0) {
    const material = checks.filter((check) => check.disposition === 'material_observation').map((check) => check.capability)
    const unavailable = checks.filter((check) => check.disposition === 'unavailable').map((check) => check.capability)
    const clean = checks.filter((check) => check.disposition === 'clean').length
    out.push('')
    out.push(paint(color, style.muted, `Preflight: ${clean} clean${material.length ? `, observations from ${material.join(', ')}` : ''}${unavailable.length ? `, unavailable ${unavailable.join(', ')}` : ''}`))
  }
  const limitations = [...(showOpen ? [] : (outcome.report?.limitations ?? [])), ...outcome.preflight.limitations].slice(0, 3)
  for (const limitation of limitations) out.push(paint(color, style.muted, wrap(`Limitation: ${limitation}`, width, '')))

  out.push('')
  if (options.failOn) {
    const tripped = findingsAtOrAbove(outcome, options.failOn).length
    out.push(paint(color, tripped ? style.red : style.green, tripped
      ? `--fail-on ${options.failOn}: ${tripped} finding${tripped === 1 ? '' : 's'} at or above ${options.failOn}.`
      : `--fail-on ${options.failOn}: passed.`))
  }
  const footer = [`run ${route.review_run_id}`]
  if (findings.length > 0) footer.push(`repair with: critique-code repair ${route.review_run_id}`)
  footer.push('--json for the full Outcome')
  out.push(paint(color, style.muted, footer.join(' · ')))
  return `${out.join('\n')}\n`
}

function mdEscape(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

export function formatCritiqueCodeReviewMarkdown(
  result: ReviewResultLike,
  options: {
    failOn?: CritiqueCodeSeverity
    only?: readonly CritiqueCodeSeverity[]
    capsule?: ReviewComprehensionCapsuleLike
    generations?: readonly LaneUsageInput[]
    intelligence?: RepositoryIntelligenceSnapshot | null
    history_highlights?: readonly string[]
    autofix_packages?: readonly VerifiedAutofixPackage[]
  } = {},
): string {
  if (result.kind === 'kernel_required') {
    return `### CritiqueCode review: model required\n\n${result.limitation}\n`
  }
  const outcome = result.outcome
  const head = headline(outcome)
  const route = outcome.route
  const lines = [
    `### CritiqueCode review: ${head.label}`,
    '',
    `${head.detail}`,
    '',
    `Depth \`${route.selected_depth}\` · risk \`${route.risk_level}\`${route.lenses.length ? ` · lenses ${route.lenses.map((lens) => `\`${lens}\``).join(', ')}` : ''} · run \`${route.review_run_id}\``,
  ]
  if (options.capsule) {
    const comprehension = buildReviewComprehensionSummary({
      capsule: options.capsule,
      review: outcome.report ?? undefined,
      intelligence: options.intelligence ?? null,
      history_highlights: options.history_highlights,
    })
    lines.push('', formatReviewComprehensionMarkdown(comprehension).trimEnd())
  } else if (options.history_highlights?.length) {
    const highlights = options.history_highlights.map((item) => item.trim()).filter(Boolean)
    if (highlights.length > 0) {
      lines.push('', '#### Git history / revert highlights', '')
      for (const highlight of highlights) lines.push(`- ${mdEscape(highlight)}`)
    }
  }
  const findings = sortedFindings(filterFindingsByOnly(outcome.report?.findings ?? [], options.only))
  if (findings.length > 0) {
    lines.push('', '| Severity | Location | Finding | Proof |', '| --- | --- | --- | --- |')
    for (const finding of findings) {
      lines.push(`| ${finding.severity} | \`${mdEscape(location(finding))}\` | ${mdEscape(finding.claim)} | ${mdEscape(formatProofBadge(finding))} |`)
    }
    lines.push('', '<details><summary>Mechanisms</summary>', '')
    for (const finding of findings) {
      lines.push(`- **${mdEscape(location(finding))}**: ${mdEscape(finding.mechanism)} _Impact:_ ${mdEscape(finding.expected_bad_behavior)}`)
    }
    lines.push('', '</details>')
  }
  const open = openInvestigations(outcome)
  const showOpen = shouldShowOpenInvestigations(outcome, open)
  if (showOpen && outcome.report) {
    lines.push('', '#### Open / Unverified Investigations', '')
    if (outcome.report.conclusion === 'none_promoted') {
      lines.push('> Review conclusion is `none_promoted`: no blocking defects were promoted, which is not a correctness proof.')
    } else {
      lines.push('> Absence of a promoted finding is not a correctness proof; the items below remain unverified.')
    }
    lines.push('')
    for (const item of open) {
      lines.push(`- \`${mdEscape(item.hypothesis_id)}\` — ${mdEscape(item.reason)} (unverified)`)
    }
    for (const limitation of outcome.report.limitations.slice(0, 5)) {
      lines.push(`- Limitation: ${mdEscape(limitation)}`)
    }
  }
  if (findings.length > 0) {
    lines.push('', buildFixWithAgentMarkdown(findings, options.autofix_packages ?? []).trimEnd())
  }
  if (options.generations && options.generations.length > 0) {
    lines.push('', formatReviewUsageMarkdown(buildReviewUsageSummary(options.generations)).trimEnd())
  }
  if (options.failOn) {
    const tripped = findingsAtOrAbove(outcome, options.failOn).length
    lines.push('', tripped ? `**Gate failed** (\`--fail-on ${options.failOn}\`): ${tripped} finding(s).` : `Gate passed (\`--fail-on ${options.failOn}\`).`)
  }
  const limitations = showOpen ? [] : (outcome.report?.limitations ?? [])
  if (limitations.length > 0) lines.push('', ...limitations.slice(0, 5).map((item) => `> ${mdEscape(item)}`))
  return `${lines.join('\n')}\n`
}

function sarifLevel(severity: CritiqueCodeSeverity): 'error' | 'warning' | 'note' {
  if (severity === 'critical' || severity === 'high') return 'error'
  if (severity === 'medium') return 'warning'
  return 'note'
}

/** Valid SARIF 2.1.0 log for GitHub Code Scanning and CI pipelines. */
export function formatCritiqueCodeReviewSarif(
  result: ReviewResultLike,
  options: { only?: readonly CritiqueCodeSeverity[]; toolVersion?: string } = {},
): string {
  const findings = result.kind === 'outcome'
    ? sortedFindings(filterFindingsByOnly(result.outcome.report?.findings ?? [], options.only))
    : []
  const ruleMap = new Map<string, { id: string; name: string; shortDescription: { text: string } }>()
  const sarifResults = findings.map((finding) => {
    const ruleId = `critique/${finding.defect_class}`
    if (!ruleMap.has(ruleId)) {
      ruleMap.set(ruleId, {
        id: ruleId,
        name: finding.defect_class,
        shortDescription: { text: `Critique ${finding.defect_class.replace(/_/g, ' ')} finding` },
      })
    }
    const primary = finding.affected_code[0]
    return {
      ruleId,
      level: sarifLevel(finding.severity),
      message: { text: `${finding.claim} — ${finding.mechanism} Impact: ${finding.expected_bad_behavior}` },
      ...(primary ? {
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: primary.path },
            ...(primary.start_line ? {
              region: {
                startLine: primary.start_line,
                ...(primary.end_line ? { endLine: primary.end_line } : {}),
              },
            } : {}),
          },
        }],
      } : {}),
      properties: {
        hypothesis_id: finding.hypothesis_id,
        decision_id: finding.decision_id,
        severity: finding.severity,
        priority: SEVERITY_TO_PRIORITY[finding.severity],
        proof_state: finding.proof_state,
        evidence_ids: finding.evidence_ids,
      },
    }
  })
  const log = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: {
        driver: {
          name: 'CritiqueCode',
          version: options.toolVersion ?? CRITIQUE_CODE_VERSION,
          rules: [...ruleMap.values()],
        },
      },
      results: sarifResults,
    }],
  }
  return `${JSON.stringify(log, null, 2)}\n`
}

function githubEscapeProperty(value: string): string {
  return value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/:/g, '%3A').replace(/,/g, '%2C')
}

function githubEscapeData(value: string): string {
  return value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

/** GitHub Actions workflow commands (`::error`, `::warning`, `::notice`). */
export function formatCritiqueCodeReviewGitHub(
  result: ReviewResultLike,
  options: { only?: readonly CritiqueCodeSeverity[] } = {},
): string {
  if (result.kind === 'kernel_required') {
    return `::warning title=CritiqueCode review needs a model::${githubEscapeData(result.limitation)}\n`
  }
  const findings = sortedFindings(filterFindingsByOnly(result.outcome.report?.findings ?? [], options.only))
  const open = openInvestigations(result.outcome)
  const showOpen = shouldShowOpenInvestigations(result.outcome, open)
  const openWarning = showOpen && result.outcome.report
    ? `::warning title=${githubEscapeProperty('Open / Unverified Investigations')}::${githubEscapeData(`${open.length} unresolved investigation(s)${result.outcome.report.conclusion === 'none_promoted' ? '; none_promoted is not a correctness proof' : '; absence of promoted findings is not a correctness proof'}`)}`
    : ''
  if (findings.length === 0) {
    const head = headline(result.outcome)
    const notice = `::notice title=${githubEscapeProperty(head.label)}::${githubEscapeData(head.detail)}`
    return `${openWarning ? `${notice}\n${openWarning}` : notice}\n`
  }
  const findingLines = findings.map((finding) => {
    const level = finding.severity === 'critical' || finding.severity === 'high'
      ? 'error'
      : finding.severity === 'medium' ? 'warning' : 'notice'
    const primary = finding.affected_code[0]
    const props = [
      primary ? `file=${githubEscapeProperty(primary.path)}` : '',
      primary?.start_line ? `line=${primary.start_line}` : '',
      primary?.end_line ? `endLine=${primary.end_line}` : '',
      `title=${githubEscapeProperty(`[${SEVERITY_TO_PRIORITY[finding.severity]}][${finding.defect_class}] ${finding.claim.slice(0, 120)}`)}`,
    ].filter(Boolean).join(',')
    const body = `${finding.claim} Why: ${finding.mechanism} Impact: ${finding.expected_bad_behavior} [${formatProofBadge(finding)}]`
    return `::${level} ${props}::${githubEscapeData(body)}`
  }).join('\n')
  return `${openWarning ? `${findingLines}\n${openWarning}` : findingLines}\n`
}

/** Compact, stable machine JSON designed for external coding agents (Claude Code, Codex, Cursor). */
export function formatCritiqueCodeReviewAgent(
  result: ReviewResultLike,
  options: { only?: readonly CritiqueCodeSeverity[] } = {},
): string {
  if (result.kind === 'kernel_required') {
    return `${JSON.stringify({
      schema_version: 'critique.agent-review.v1',
      status: 'kernel_required',
      limitation: result.limitation,
      findings: [],
    }, null, 2)}\n`
  }
  const outcome = result.outcome
  const findings = sortedFindings(filterFindingsByOnly(outcome.report?.findings ?? [], options.only))
  const payload = {
    schema_version: 'critique.agent-review.v1',
    review_run_id: outcome.route.review_run_id,
    status: outcome.report?.status ?? outcome.status,
    conclusion: outcome.report?.conclusion ?? outcome.status,
    depth: outcome.route.selected_depth,
    findings: findings.map((finding) => ({
      id: finding.hypothesis_id,
      priority: SEVERITY_TO_PRIORITY[finding.severity],
      severity: finding.severity,
      defect_class: finding.defect_class,
      proof_state: finding.proof_state,
      file: finding.affected_code[0]?.path ?? null,
      start_line: finding.affected_code[0]?.start_line ?? null,
      end_line: finding.affected_code[0]?.end_line ?? null,
      symbol: finding.affected_code[0]?.symbol ?? null,
      claim: finding.claim,
      mechanism: finding.mechanism,
      expected_bad_behavior: finding.expected_bad_behavior,
      evidence_ids: finding.evidence_ids,
    })),
    limitations: [...(outcome.report?.limitations ?? []), ...outcome.preflight.limitations].slice(0, 10),
    ...(findings.length > 0 ? { suggested_repair_command: `critique-code repair ${outcome.route.review_run_id}` } : {}),
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

export function formatCritiqueCodeRepairText(result: RepairResultLike, options: { color?: boolean } = {}): string {
  const color = options.color === true
  const lines: string[] = []
  const runs = result.runs ?? []
  const applied = result.applied ?? []
  const autofixes = result.autofix_packages ?? []
  if (result.kind === 'portfolio') {
    lines.push(`${paint(color, `${style.bold}${applied.length ? style.green : style.yellow}`, applied.length ? `${applied.length} verified repair${applied.length === 1 ? '' : 's'} applied` : 'No repair applied')}  ${paint(color, style.muted, `${runs.length} portfolio run${runs.length === 1 ? '' : 's'}${autofixes.length ? ` · ${autofixes.length} verified autofix package${autofixes.length === 1 ? '' : 's'}` : ''}`)}`)
    for (const run of runs) {
      const status = typeof run.status === 'string' ? run.status : 'unknown'
      lines.push(`  ${paint(color, status === 'verified' || status === 'applied' ? style.green : style.muted, status.padEnd(12))} ${run.hypothesis_id ?? run.finding_id ?? ''}${run.limitation ? `  ${paint(color, style.dim, String(run.limitation))}` : ''}`)
    }
  } else {
    lines.push(`${paint(color, `${style.bold}${style.yellow}`, result.kind.replace(/_/g, ' '))}  ${paint(color, style.muted, result.review_run_id)}`)
    if (result.limitation) lines.push(`  ${result.limitation}`)
  }
  lines.push(paint(color, style.muted, '--json for the full result'))
  return `${lines.join('\n')}\n`
}

export function formatCritiqueCodeRepairMarkdown(result: RepairResultLike): string {
  const autofixes = result.autofix_packages ?? []
  if (autofixes.length > 0) {
    return `${autofixes.map((pkg) => formatVerifiedAutofixMarkdown(pkg).trimEnd()).join('\n\n---\n\n')}\n`
  }
  return `${formatCritiqueCodeRepairText(result, { color: false }).trimEnd()}\n`
}

export function formatCritiqueCodeCapabilitiesText(input: { repository_root: string; manifest: unknown }, options: { color?: boolean } = {}): string {
  const color = options.color === true
  const manifest = (input.manifest ?? {}) as { checks?: Array<{ capability?: string; availability?: string; project_id?: string; command?: unknown }>; projects?: unknown[] }
  const checks = Array.isArray(manifest.checks) ? manifest.checks : []
  const lines = [`${paint(color, style.bold, 'Capabilities')}  ${paint(color, style.muted, input.repository_root)}`]
  if (checks.length === 0) {
    lines.push(paint(color, style.muted, '  No checks discovered. Add test/lint/typecheck scripts so the harness can prove claims.'))
  }
  for (const check of checks) {
    const available = check.availability !== 'unavailable'
    lines.push(`  ${paint(color, available ? style.green : style.muted, available ? '✓' : '·')} ${String(check.capability ?? 'unknown').padEnd(22)} ${paint(color, style.muted, check.project_id ?? '')}`)
  }
  lines.push(paint(color, style.muted, '--json for the full manifest'))
  return `${lines.join('\n')}\n`
}
