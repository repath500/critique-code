// Human-reviewer comprehension walkthrough for a review run.
//
// Pure and deterministic: given the change capsule (and, when available, the
// native review topology and the review report), it clusters the changed
// paths into logical areas, surfaces entrypoints/contracts, test-coverage
// signals, risk traits, and any residual-risk / unexamined-scope notes. It
// is a reading aid only — it never decides status and never presents
// `none_promoted` as a correctness proof.

import type { ChangeTrait, RepositoryIntelligenceSnapshot } from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import { buildChangeSurfaceMermaid, deriveCallerImpact } from './review-comprehension-diagram.ts'
import type { NativeReviewTopology } from './review-risk-topology.ts'

export type ComprehensionRiskTrait =
  | 'public_api'
  | 'auth_security'
  | 'persistence'
  | 'concurrency'
  | 'tests'
  | 'config'
  | 'runtime'
  | 'documentation'
  | 'general_behavior'

export type ComprehensionRiskLevel = 'high' | 'medium' | 'low'

export type ComprehensionAreaGroup = {
  /** Stable slug for the area, derived from its root path. */
  id: string
  /** Human label for the area (its root path, or `Repository root`). */
  label: string
  /** Alias of `label`, kept for callers that prefer an `area` field. */
  area: string
  paths: string[]
  test_paths: string[]
  entrypoints: string[]
  contracts: string[]
  traits: ComprehensionRiskTrait[]
  risk_score: number
  risk_level: ComprehensionRiskLevel
  /** One-line, concrete description of what changed in this area and why it matters. */
  summary: string
}

export type ComprehensionTestCoverage = {
  touched_test_paths: string[]
  non_test_path_count: number
  has_test_changes: boolean
  /** `not_applicable` when there are no code (non-test, non-docs) paths. */
  signal: 'covered_by_touched_tests' | 'no_test_changes' | 'tests_only' | 'not_applicable'
  note: string
}

export type ReviewComprehensionSummary = {
  schema_version: 'critique.review-comprehension.v1'
  headline: string
  total_changed_paths: number
  areas: ComprehensionAreaGroup[]
  entrypoints: string[]
  contracts: string[]
  traits: ComprehensionRiskTrait[]
  topology_traits: ChangeTrait[]
  lenses: string[]
  test_coverage: ComprehensionTestCoverage
  review_status: string | null
  review_conclusion: string | null
  findings_count: number
  unexamined_scope: string[]
  limitations: string[]
  residual_risks: string[]
  /** Ordered reading steps for a human reviewer. */
  walkthrough: string[]
  /** External caller/dependent file paths discovered via repository intelligence (empty without it). */
  external_callers?: string[]
  /** Impacted public symbols as `path#qualified_name` (empty without intelligence). */
  impacted_symbols?: string[]
  /** Git-history / revert highlights supplied by the caller, in supplied order. */
  history_highlights?: string[]
  /** Bounded Mermaid change-surface diagram; omitted for an empty change. */
  mermaid_diagram?: string
}

/** Structurally minimal capsule: a full `ChangeCapsule` satisfies this. */
export type ReviewComprehensionCapsuleLike = {
  changed_paths: readonly string[]
  patch?: string
  untracked_files?: readonly { path: string }[]
  exclusions?: readonly { path: string; reason?: string }[]
  base_ref?: string
  base_sha?: string
  candidate_sha?: string
  digest?: string
  repository?: { root_name?: string; branch?: string | null }
}

export type ReviewComprehensionFindingLike = {
  severity?: string
  proof_state?: string
  defect_class?: string
  claim?: string
  affected_code?: readonly { path: string; start_line?: number }[]
}

/** Structurally minimal review report/outcome fields used for residual-risk notes. */
export type ReviewComprehensionReviewLike = {
  status?: string
  conclusion?: string
  depth?: string
  findings?: readonly ReviewComprehensionFindingLike[]
  limitations?: readonly string[]
  unexamined_scope?: readonly string[]
  unexamined?: readonly string[]
  incomplete_scope?: readonly string[]
}

export type BuildReviewComprehensionSummaryInput = {
  capsule: ReviewComprehensionCapsuleLike | ChangeCapsule
  topology?: NativeReviewTopology | null
  review?: ReviewComprehensionReviewLike | null
  intelligence?: RepositoryIntelligenceSnapshot | null
  history_highlights?: readonly string[]
}

const TRAIT_WEIGHT: Record<ComprehensionRiskTrait, number> = {
  auth_security: 5,
  persistence: 5,
  public_api: 4,
  concurrency: 4,
  config: 3,
  runtime: 3,
  general_behavior: 1,
  tests: 0,
  documentation: 0,
}

const TRAIT_LABEL: Record<ComprehensionRiskTrait, string> = {
  public_api: 'public API / contract surface',
  auth_security: 'auth, tenancy, or permissions',
  persistence: 'persistence / schema / migrations',
  concurrency: 'concurrency, queues, or retries',
  tests: 'tests',
  config: 'configuration / deployment wiring',
  runtime: 'runtime entrypoint',
  documentation: 'documentation',
  general_behavior: 'general behavior',
}

const TEST_PATH = /(?:^|\/)(?:__tests__|tests?|specs?)(?:\/|$)|\.(?:test|spec)\.[^/]+$|_test\.[^/]+$|test_[^/]+\.[^/]+$/i
const DOCS_PATH = /(?:^|\/)docs?\//i
const ENTRYPOINT_PATH = /(?:^|\/)(?:main|index|server|cli|app|handler|worker|route)\.[^/]+$|(?:^|\/)bin\/[^/]+$|(?:^|\/)api\/.+\.[^/]+$/i
const CONTRACT_PATH = /(?:^|\/)(?:api|routes?|controllers?|sdk|public)(?:\/|\.)|openapi|graphql|\.proto$|\.d\.ts$|schema/i

function isTestPath(path: string): boolean {
  return TEST_PATH.test(path)
}

function isDocsPath(path: string): boolean {
  return /\.mdx?$/.test(path) || DOCS_PATH.test(path) || /(?:^|\/)(?:README|CHANGELOG)/i.test(path)
}

function isEntrypointPath(path: string): boolean {
  return !isTestPath(path) && ENTRYPOINT_PATH.test(path)
}

function isContractPath(path: string): boolean {
  return !isTestPath(path) && CONTRACT_PATH.test(path)
}

function traitsForPath(path: string, patchChunk: string): ComprehensionRiskTrait[] {
  const traits = new Set<ComprehensionRiskTrait>()
  const probe = `${path}\n${patchChunk}`
  if (isTestPath(path)) traits.add('tests')
  else if (isDocsPath(path)) traits.add('documentation')
  else traits.add('general_behavior')
  if (/(?:^|\/)(?:api|routes?|controllers?|sdk|public)(?:\/|\.)|openapi|graphql|\.proto$|\.d\.ts$/i.test(path)
    || /export\s+(?:async\s+)?(?:function|class|const|interface|type|enum)/.test(patchChunk)) {
    traits.add('public_api')
  }
  if (/auth|tenant|organization|permission|role|session|security|credential|token|middleware|authorize/i.test(probe)) {
    traits.add('auth_security')
  }
  if (/migration|schema|prisma|\.sql$|database|persist|alembic|flyway/i.test(path)
    || /CREATE TABLE|ALTER TABLE|findMany|prisma\.|repository\./i.test(patchChunk)) {
    traits.add('persistence')
  }
  if (/queue|worker|job|cron|concurr|mutex|lock|atomic|retry|webhook/i.test(path)
    || /Promise\.all|mutex|atomic|retry|idempot|enqueue/i.test(patchChunk)) {
    traits.add('concurrency')
  }
  if (/(?:^|\/)(?:Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|vercel\.json|wrangler\.toml|\.github\/workflows\/|terraform\/|helm\/|k8s\/|package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|\.env[^/]*)$/i.test(path)
    || /(?:^|\/)[^/]+\.ya?ml$/.test(path) || /(?:^|\/)[^/]+\.toml$/.test(path)) {
    traits.add('config')
  }
  if (isEntrypointPath(path) || /(?:^|\/)(?:server|runtime|bootstrap|startup)(?:\/|\.)/i.test(path)) {
    traits.add('runtime')
  }
  return [...traits]
}

function areaKeyForPath(path: string): { id: string; label: string } {
  const parts = path.split('/').filter(Boolean)
  if (parts.length <= 1) return { id: '(root)', label: 'Repository root' }
  const genericRoots = new Set(['app', 'src', 'lib', 'packages'])
  const first = parts[0]!
  if (genericRoots.has(first) && parts[1]) {
    const label = `${first}/${parts[1]}`
    return { id: label, label }
  }
  return { id: first, label: first }
}

/** Split a unified diff into per-file chunks keyed by the `b/` path. */
function patchChunksByPath(patch: string | undefined): Map<string, string> {
  const chunks = new Map<string, string>()
  if (!patch) return chunks
  let currentPath: string | null = null
  let currentLines: string[] = []
  const flush = () => {
    if (currentPath) chunks.set(currentPath, currentLines.join('\n'))
  }
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      flush()
      currentLines = [line]
      const match = /^diff --git a\/.+ b\/(.+)$/.exec(line)
      currentPath = match?.[1] ?? null
    } else if (currentPath) {
      currentLines.push(line)
    }
  }
  flush()
  return chunks
}

function riskLevelForScore(score: number): ComprehensionRiskLevel {
  if (score >= 8) return 'high'
  if (score >= 4) return 'medium'
  return 'low'
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'root'
}

function summarizeArea(
  label: string,
  paths: string[],
  traits: ComprehensionRiskTrait[],
  entrypoints: string[],
  contracts: string[],
): string {
  const risky = traits.filter((trait) => trait !== 'general_behavior' && trait !== 'tests' && trait !== 'documentation')
  const traitText = risky.length > 0
    ? `Touches ${risky.map((trait) => TRAIT_LABEL[trait]).join(', ')}.`
    : traits.includes('tests') && paths.every((path) => isTestPath(path))
      ? 'Test-only change.'
      : traits.includes('documentation')
        ? 'Documentation change.'
        : 'General behavior change.'
  const entryText = entrypoints.length > 0 ? ` Entrypoint(s): ${entrypoints.join(', ')}.` : ''
  const contractText = contracts.length > 0 ? ` Contract surface: ${contracts.join(', ')}.` : ''
  return `${paths.length} file${paths.length === 1 ? '' : 's'} under ${label}. ${traitText}${entryText}${contractText}`
}

export function buildReviewComprehensionSummary(
  input: BuildReviewComprehensionSummaryInput,
): ReviewComprehensionSummary {
  const capsule = input.capsule
  const topology = input.topology ?? null
  const review = input.review ?? null

  const trackedPaths = [...new Set((capsule.changed_paths ?? []).filter(Boolean))].sort()
  const untrackedPaths = (capsule.untracked_files ?? []).map((file) => file.path).filter(Boolean)
  const paths = [...new Set([...trackedPaths, ...untrackedPaths])].sort()
  const chunks = patchChunksByPath(capsule.patch)

  type Accumulator = {
    id: string
    label: string
    paths: string[]
    traits: Set<ComprehensionRiskTrait>
  }
  const byArea = new Map<string, Accumulator>()
  for (const path of paths) {
    const { id, label } = areaKeyForPath(path)
    const acc = byArea.get(id) ?? { id, label, paths: [], traits: new Set<ComprehensionRiskTrait>() }
    acc.paths.push(path)
    for (const trait of traitsForPath(path, chunks.get(path) ?? '')) acc.traits.add(trait)
    byArea.set(id, acc)
  }

  const areas: ComprehensionAreaGroup[] = [...byArea.values()]
    .map((acc) => {
      const sortedPaths = [...acc.paths].sort()
      const traits = [...acc.traits].sort()
      const entrypoints = sortedPaths.filter(isEntrypointPath)
      const contracts = sortedPaths.filter(isContractPath)
      const riskScore = traits.reduce((sum, trait) => sum + TRAIT_WEIGHT[trait], 0) + Math.min(sortedPaths.length, 5)
      return {
        id: slug(acc.id),
        label: acc.label,
        area: acc.label,
        paths: sortedPaths,
        test_paths: sortedPaths.filter(isTestPath),
        entrypoints,
        contracts,
        traits,
        risk_score: riskScore,
        risk_level: riskLevelForScore(riskScore),
        summary: summarizeArea(acc.label, sortedPaths, traits, entrypoints, contracts),
      }
    })
    .sort((left, right) => right.risk_score - left.risk_score
      || right.paths.length - left.paths.length
      || left.label.localeCompare(right.label))

  const entrypoints = paths.filter(isEntrypointPath)
  const contracts = paths.filter(isContractPath)
  const traits = [...new Set(areas.flatMap((area) => area.traits))].sort()
  const touchedTestPaths = paths.filter(isTestPath)
  const nonTestPaths = paths.filter((path) => !isTestPath(path))
  const codePaths = nonTestPaths.filter((path) => !isDocsPath(path))

  let testSignal: ComprehensionTestCoverage['signal']
  let testNote: string
  if (codePaths.length === 0 && nonTestPaths.length === 0 && touchedTestPaths.length > 0) {
    testSignal = 'tests_only'
    testNote = 'Only test files changed; no production behavior was touched.'
  } else if (codePaths.length === 0) {
    testSignal = 'not_applicable'
    testNote = paths.length === 0 ? 'No changes to review.' : 'No code paths changed, so test coverage does not apply.'
  } else if (touchedTestPaths.length > 0) {
    testSignal = 'covered_by_touched_tests'
    testNote = `${touchedTestPaths.length} test file${touchedTestPaths.length === 1 ? '' : 's'} touched alongside ${codePaths.length} code path${codePaths.length === 1 ? '' : 's'}.`
  } else {
    testSignal = 'no_test_changes'
    testNote = `No test files touched among ${codePaths.length} code path${codePaths.length === 1 ? '' : 's'}; rely on existing coverage or add a focused test.`
  }

  const limitations = [...(review?.limitations ?? [])].sort()
  const unexaminedScope = [
    ...(review?.unexamined_scope ?? []),
    ...(review?.unexamined ?? []),
    ...(review?.incomplete_scope ?? []),
  ].map((item) => String(item)).filter(Boolean).sort()

  const residualRisks: string[] = []
  const isPartial = review?.status === 'partial'
  const isFailed = review?.status === 'failed'
  if (isPartial || review?.conclusion === 'incomplete') {
    residualRisks.push('Review status is partial/incomplete: some campaigns did not finish, so unexamined scope may remain.')
  }
  if (isFailed) {
    residualRisks.push('Review status is failed: no reliable coverage claim can be made from this run.')
  }
  for (const scope of unexaminedScope) residualRisks.push(`Unexamined scope: ${scope}`)
  for (const limitation of limitations) residualRisks.push(`Limitation: ${limitation}`)
  if (testSignal === 'no_test_changes') residualRisks.push(testNote)
  if (review?.conclusion === 'none_promoted') {
    residualRisks.push('Review conclusion is none_promoted: no blocking defects were promoted, which is not a correctness proof.')
  }
  const uniqueResidualRisks = [...new Set(residualRisks)]

  const findingsCount = review?.findings?.length ?? 0
  let headline: string
  if (paths.length === 0) {
    headline = 'No changes to review.'
  } else if (review?.conclusion === 'none_promoted') {
    headline = `${paths.length} changed path${paths.length === 1 ? '' : 's'} reviewed, no findings promoted.`
  } else if (findingsCount > 0) {
    headline = `${paths.length} changed path${paths.length === 1 ? '' : 's'}, ${findingsCount} finding${findingsCount === 1 ? '' : 's'} promoted.`
  } else if (isPartial || isFailed) {
    headline = `${paths.length} changed path${paths.length === 1 ? '' : 's'}; review ${review?.status} — treat coverage as partial.`
  } else {
    headline = `${paths.length} changed path${paths.length === 1 ? '' : 's'} across ${areas.length} area${areas.length === 1 ? '' : 's'}.`
  }

  const impact = input.intelligence
    ? deriveCallerImpact(input.intelligence, paths)
    : { external_callers: [] as string[], impacted_symbols: [] as string[], edges: [] as Array<[string, string]> }
  const historyHighlights = [...new Set(
    (input.history_highlights ?? []).map((item) => String(item).trim()).filter(Boolean),
  )]

  const walkthrough: string[] = []
  if (paths.length === 0) {
    walkthrough.push('Nothing changed; there is nothing to walk through.')
  } else {
    for (const area of areas.slice(0, 3)) {
      walkthrough.push(`Start with ${area.label} (${area.risk_level} risk): ${area.summary}`)
    }
    if (entrypoints.length > 0) walkthrough.push(`Trace entrypoints first: ${entrypoints.join(', ')}.`)
    if (contracts.length > 0) walkthrough.push(`Check contracts/callers for: ${contracts.join(', ')}.`)
    if (impact.external_callers.length > 0) {
      const shown = impact.external_callers.slice(0, 5)
      const more = impact.external_callers.length - shown.length
      walkthrough.push(`Check external callers/dependents before accepting: ${shown.join(', ')}${more > 0 ? ` (+${more} more)` : ''}.`)
    }
    if (historyHighlights.length > 0) {
      walkthrough.push('Skim the git-history highlights below for reverts or prior fixes in these areas.')
    }
    if (testSignal === 'no_test_changes') {
      walkthrough.push('No test files changed — verify existing coverage exercises the changed behavior before accepting.')
    } else if (touchedTestPaths.length > 0) {
      walkthrough.push(`Confirm the touched tests would fail on the prior behavior: ${touchedTestPaths.join(', ')}.`)
    }
    if (uniqueResidualRisks.length > 0) walkthrough.push('Read the residual-risk notes before deciding; partial coverage is not a clean bill of health.')
  }

  const base: ReviewComprehensionSummary = {
    schema_version: 'critique.review-comprehension.v1',
    headline,
    total_changed_paths: paths.length,
    areas,
    entrypoints,
    contracts,
    traits,
    topology_traits: topology ? [...topology.traits] : [],
    lenses: topology ? [...new Set(topology.lenses)] : [],
    test_coverage: {
      touched_test_paths: touchedTestPaths,
      non_test_path_count: nonTestPaths.length,
      has_test_changes: touchedTestPaths.length > 0,
      signal: testSignal,
      note: testNote,
    },
    review_status: review?.status ?? null,
    review_conclusion: review?.conclusion ?? null,
    findings_count: findingsCount,
    unexamined_scope: unexaminedScope,
    limitations,
    residual_risks: uniqueResidualRisks,
    walkthrough,
    external_callers: impact.external_callers,
    impacted_symbols: impact.impacted_symbols,
    history_highlights: historyHighlights,
  }
  if (paths.length === 0) return base
  const { mermaid } = buildChangeSurfaceMermaid({
    capsule,
    comprehension: base,
    intelligence: input.intelligence ?? null,
    findings: review?.findings ?? [],
  })
  return { ...base, mermaid_diagram: mermaid }
}

function mdEscape(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

export function formatReviewComprehensionText(summary: ReviewComprehensionSummary): string {
  const lines: string[] = []
  lines.push(`Review comprehension: ${summary.headline}`)
  lines.push('')
  lines.push('What changed and why it matters:')
  if (summary.areas.length === 0) {
    lines.push('  No changed paths.')
  }
  for (const area of summary.areas) {
    const traitText = area.traits.length > 0 ? ` · ${area.traits.join(', ')}` : ''
    lines.push(`  [${area.risk_level} risk] ${area.label} — ${area.summary}${traitText}`)
    for (const path of area.paths) lines.push(`    - ${path}`)
  }
  if (summary.entrypoints.length > 0) {
    lines.push('')
    lines.push(`Entrypoints touched: ${summary.entrypoints.join(', ')}`)
  }
  if (summary.contracts.length > 0) {
    lines.push(`Contracts touched: ${summary.contracts.join(', ')}`)
  }
  if (summary.external_callers?.length) {
    const shown = summary.external_callers.slice(0, 10)
    const more = summary.external_callers.length - shown.length
    lines.push(`External callers/dependents: ${shown.join(', ')}${more > 0 ? ` (+${more} more)` : ''}`)
  }
  if (summary.impacted_symbols?.length) {
    const shown = summary.impacted_symbols.slice(0, 10)
    const more = summary.impacted_symbols.length - shown.length
    lines.push(`Impacted public symbols: ${shown.join(', ')}${more > 0 ? ` (+${more} more)` : ''}`)
  }
  lines.push('')
  lines.push(`Test coverage: ${summary.test_coverage.note}`)
  if (summary.history_highlights?.length) {
    lines.push('')
    lines.push('Git history / revert highlights:')
    for (const highlight of summary.history_highlights) lines.push(`  - ${highlight}`)
  }
  if (summary.lenses.length > 0) {
    lines.push(`Review lenses: ${summary.lenses.join(', ')}`)
  }
  if (summary.traits.length > 0) {
    lines.push(`Risk traits: ${summary.traits.join(', ')}`)
  }
  if (summary.residual_risks.length > 0) {
    lines.push('')
    lines.push('Residual risk / unexamined scope:')
    for (const risk of summary.residual_risks) lines.push(`  - ${risk}`)
  }
  if (summary.walkthrough.length > 0) {
    lines.push('')
    lines.push('Suggested walkthrough:')
    summary.walkthrough.forEach((step, index) => lines.push(`  ${index + 1}. ${step}`))
  }
  return `${lines.join('\n')}\n`
}

export function formatReviewComprehensionMarkdown(summary: ReviewComprehensionSummary): string {
  const lines: string[] = []
  lines.push('### Review comprehension', '')
  lines.push(summary.headline, '')
  lines.push('**What changed and why it matters**', '')
  if (summary.areas.length === 0) lines.push('- No changed paths.', '')
  for (const area of summary.areas) {
    lines.push(`- **${mdEscape(area.label)}** (${area.risk_level} risk${area.traits.length > 0 ? `, ${mdEscape(area.traits.join(', '))}` : ''}): ${mdEscape(area.summary)}`)
    for (const path of area.paths) lines.push(`  - \`${mdEscape(path)}\``)
  }
  if (summary.areas.length > 0) lines.push('')
  if (summary.entrypoints.length > 0) {
    lines.push(`**Entrypoints touched:** ${summary.entrypoints.map((path) => `\`${mdEscape(path)}\``).join(', ')}`, '')
  }
  if (summary.contracts.length > 0) {
    lines.push(`**Contracts touched:** ${summary.contracts.map((path) => `\`${mdEscape(path)}\``).join(', ')}`, '')
  }
  if (summary.external_callers?.length) {
    const shown = summary.external_callers.slice(0, 10)
    const more = summary.external_callers.length - shown.length
    lines.push(`**External callers/dependents:** ${shown.map((path) => `\`${mdEscape(path)}\``).join(', ')}${more > 0 ? ` (+${more} more)` : ''}`, '')
  }
  if (summary.impacted_symbols?.length) {
    const shown = summary.impacted_symbols.slice(0, 10)
    const more = summary.impacted_symbols.length - shown.length
    lines.push(`**Impacted public symbols:** ${shown.map((symbol) => `\`${mdEscape(symbol)}\``).join(', ')}${more > 0 ? ` (+${more} more)` : ''}`, '')
  }
  if (summary.mermaid_diagram) {
    lines.push('#### Change surface', '')
    lines.push('```mermaid')
    lines.push(summary.mermaid_diagram.replace(/\n+$/, ''))
    lines.push('```', '')
  }
  lines.push(`**Test coverage:** ${mdEscape(summary.test_coverage.note)}`, '')
  if (summary.history_highlights?.length) {
    lines.push('#### Git history / revert highlights', '')
    for (const highlight of summary.history_highlights) lines.push(`- ${mdEscape(highlight)}`)
    lines.push('')
  }
  if (summary.lenses.length > 0) {
    lines.push(`**Review lenses:** ${summary.lenses.map((lens) => `\`${mdEscape(lens)}\``).join(', ')}`, '')
  }
  if (summary.traits.length > 0) {
    lines.push(`**Risk traits:** ${summary.traits.map((trait) => `\`${mdEscape(trait)}\``).join(', ')}`, '')
  }
  if (summary.residual_risks.length > 0) {
    lines.push('#### Residual risk / unexamined scope', '')
    for (const risk of summary.residual_risks) lines.push(`- ${mdEscape(risk)}`)
    lines.push('')
  }
  if (summary.walkthrough.length > 0) {
    lines.push('#### Suggested walkthrough', '')
    summary.walkthrough.forEach((step, index) => lines.push(`${index + 1}. ${mdEscape(step)}`))
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}
