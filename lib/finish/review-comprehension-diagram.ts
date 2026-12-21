// Mermaid change-surface & caller-impact diagram for a review run.
//
// Pure and deterministic: given the change capsule, the comprehension
// summary, and (when available) the repository intelligence snapshot, it
// renders a bounded `flowchart LR` showing changed files styled by risk,
// external callers/dependents, touched-test vs missing-coverage signals,
// and promoted-finding badges on affected files. Node IDs are synthesized
// (never raw paths) and every label is quoted and sanitized, so adversarial
// paths cannot break Mermaid syntax or inject HTML.

import type { RepositoryIntelligenceSnapshot } from '@critique/protocol'

import { RepositoryIntelligenceQueries } from './repository-intelligence-query.ts'
import type { ReviewComprehensionSummary } from './review-comprehension.ts'

export type DiagramFindingLike = {
  severity?: string
  proof_state?: string
  defect_class?: string
  claim?: string
  affected_code?: readonly { path: string; start_line?: number; end_line?: number; symbol?: string }[]
}

export type BuildChangeSurfaceMermaidInput = {
  capsule: {
    changed_paths: readonly string[]
    untracked_files?: readonly { path: string }[]
  }
  comprehension: ReviewComprehensionSummary
  intelligence?: RepositoryIntelligenceSnapshot | null
  findings?: readonly DiagramFindingLike[]
  maxNodes?: number
}

export type ChangeSurfaceMermaidResult = {
  mermaid: string
  node_count: number
  edge_count: number
  truncated: boolean
}

export type CallerImpact = {
  external_callers: string[]
  impacted_symbols: string[]
  /** `[fromPath, toPath]` edges: external caller/dependent -> changed file. */
  edges: Array<[string, string]>
}

const TEST_PATH = /(?:^|\/)(?:__tests__|tests?|specs?)(?:\/|$)|\.(?:test|spec)\.[^/]+$|_test\.[^/]+$|test_[^/]+\.[^/]+$/i
const DOCS_PATH = /\.(?:mdx?)$/i

function isTestPath(path: string): boolean {
  return TEST_PATH.test(path)
}

function isDocsPath(path: string): boolean {
  return DOCS_PATH.test(path) || /(?:^|\/)docs?\//i.test(path) || /(?:^|\/)(?:README|CHANGELOG)/i.test(path)
}

/**
 * Sanitize arbitrary text for a quoted Mermaid label: strip HTML tags,
 * quotes, and characters that can terminate the label or start Mermaid
 * syntax, collapse whitespace, and bound the length.
 */
export function sanitizeMermaidLabel(raw: string, maxLength = 90): string {
  let text = String(raw ?? '')
  text = text.replace(/<[^>]*>/g, ' ')
  // Drop any stray angle brackets left by tag-shaped fragments (for example
  // a path segment ending at a `<` before a `/`).
  text = text.replace(/[<>]/g, ' ')
  text = text.replace(/[\r\n\t]+/g, ' ')
  text = text.replace(/"/g, "'")
  text = text.replace(/`/g, "'")
  text = text.replace(/\\/g, '/')
  text = text.replace(/[\[\]{}|;]/g, (ch) => (ch === '|' ? '/' : ch === ';' ? ',' : ch === '[' || ch === '{' ? '(' : ')'))
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length > maxLength) text = `${text.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`
  return text || 'node'
}

function normalizeSnapshot(intelligence: RepositoryIntelligenceSnapshot): RepositoryIntelligenceSnapshot {
  const files = (intelligence.files ?? []).map((file) => ({
    ...file,
    symbols: file.symbols ?? [],
    imports: file.imports ?? [],
    calls: file.calls ?? [],
  }))
  return { ...intelligence, files } as RepositoryIntelligenceSnapshot
}

/**
 * Derive external callers/dependents and impacted public symbols for the
 * changed paths from a repository intelligence snapshot. Files that are
 * themselves changed are never reported as external.
 */
export function deriveCallerImpact(
  intelligence: RepositoryIntelligenceSnapshot,
  changedPaths: readonly string[],
): CallerImpact {
  const changedSet = new Set(changedPaths.filter(Boolean))
  if (!intelligence?.files?.length || changedSet.size === 0) {
    return { external_callers: [], impacted_symbols: [], edges: [] }
  }
  const queries = new RepositoryIntelligenceQueries(normalizeSnapshot(intelligence))
  const publicSymbols = queries.changedPublicSymbols([...changedSet])
  const impactedSymbols = [...new Set(publicSymbols.map((symbol) => `${symbol.path}#${symbol.qualified_name}`))].sort()

  const edgeKeys = new Set<string>()
  const addEdge = (from: string, to: string) => {
    if (!from || !to || from === to || changedSet.has(from) || !changedSet.has(to)) return
    edgeKeys.add(`${from}\u0000${to}`)
  }
  for (const symbol of publicSymbols) {
    for (const caller of queries.callers(symbol)) addEdge(caller.path, symbol.path)
  }
  for (const path of [...changedSet].sort()) {
    try {
      const neighborhood = queries.dependencyNeighborhood(path, 1)
      for (const dependent of neighborhood.dependents) addEdge(dependent, path)
    } catch {
      // Changed path is not indexed in this snapshot; it simply contributes
      // no dependent edges.
    }
  }
  const edges: Array<[string, string]> = [...edgeKeys]
    .map((key) => key.split('\u0000') as [string, string])
    .sort((left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]))
  const externalCallers = [...new Set(edges.map(([from]) => from))].sort()
  return { external_callers: externalCallers, impacted_symbols: impactedSymbols, edges }
}

type DesiredNode = {
  kind: 'changed' | 'external' | 'missing' | 'overflow'
  path: string
  label: string
  className: 'high' | 'medium' | 'low' | 'test' | 'external' | 'missing' | 'overflow'
}

const RISK_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 }

export function buildChangeSurfaceMermaid(
  input: BuildChangeSurfaceMermaidInput,
): ChangeSurfaceMermaidResult {
  const comprehension = input.comprehension
  const maxNodesRaw = input.maxNodes ?? 24
  const maxNodes = Number.isFinite(maxNodesRaw) && maxNodesRaw >= 1
    ? Math.min(200, Math.floor(maxNodesRaw))
    : 24

  const capsulePaths = [
    ...(input.capsule?.changed_paths ?? []),
    ...((input.capsule?.untracked_files ?? []).map((file) => file.path)),
  ].filter(Boolean)
  const areaPaths = (comprehension?.areas ?? []).flatMap((area) => area.paths ?? [])
  const changedPaths = [...new Set([...capsulePaths, ...(capsulePaths.length === 0 ? areaPaths : [])])].sort()
  const changedSet = new Set(changedPaths)

  const riskByPath = new Map<string, string>()
  const areaByPath = new Map<string, string>()
  for (const area of comprehension?.areas ?? []) {
    for (const path of area.paths ?? []) {
      riskByPath.set(path, area.risk_level ?? 'low')
      areaByPath.set(path, area.label ?? area.area ?? '')
    }
  }

  const findingsByPath = new Map<string, DiagramFindingLike[]>()
  for (const finding of input.findings ?? []) {
    for (const affected of finding.affected_code ?? []) {
      if (!affected?.path) continue
      findingsByPath.set(affected.path, [...(findingsByPath.get(affected.path) ?? []), finding])
    }
  }

  const impact: CallerImpact = input.intelligence
    ? deriveCallerImpact(input.intelligence, changedPaths)
    : {
      external_callers: [...(comprehension?.external_callers ?? [])].filter((path) => !changedSet.has(path)).sort(),
      impacted_symbols: [...(comprehension?.impacted_symbols ?? [])],
      edges: [],
    }

  const touchedTests = new Set((comprehension?.test_coverage?.touched_test_paths ?? []).filter(Boolean))
  const codePaths = changedPaths.filter((path) => !isTestPath(path) && !isDocsPath(path))
  const showMissing = comprehension?.test_coverage?.signal === 'no_test_changes' && codePaths.length > 0

  const desired: DesiredNode[] = []
  const changedSorted = [...changedPaths].sort((left, right) => {
    const riskDelta = (RISK_RANK[riskByPath.get(left) ?? 'low'] ?? 2) - (RISK_RANK[riskByPath.get(right) ?? 'low'] ?? 2)
    if (riskDelta !== 0) return riskDelta
    const findingDelta = (findingsByPath.get(right)?.length ?? 0) - (findingsByPath.get(left)?.length ?? 0)
    if (findingDelta !== 0) return findingDelta
    return left.localeCompare(right)
  })
  for (const path of changedSorted) {
    const risk = riskByPath.get(path) ?? 'low'
    const area = areaByPath.get(path) ?? ''
    const pathFindings = findingsByPath.get(path) ?? []
    const badge = pathFindings.length > 0
      ? ` [${pathFindings.length} finding${pathFindings.length === 1 ? '' : 's'}: ${String(pathFindings[0]?.severity ?? '').toUpperCase() || '?'}/${String(pathFindings[0]?.proof_state ?? '').toUpperCase() || '?'}]`
      : ''
    const label = isTestPath(path) || touchedTests.has(path)
      ? `${path} · test (touched)${badge}`
      : `${path}${area ? ` · ${area}` : ''} · ${risk} risk${badge}`
    desired.push({
      kind: 'changed',
      path,
      label,
      className: isTestPath(path) ? 'test' : (risk as DesiredNode['className']),
    })
  }
  for (const path of impact.external_callers) {
    if (changedSet.has(path)) continue
    desired.push({ kind: 'external', path, label: `${path} · external caller/dependent`, className: 'external' })
  }
  if (showMissing) {
    desired.push({
      kind: 'missing',
      path: '',
      label: `No test changes (${codePaths.length} code path${codePaths.length === 1 ? '' : 's'})`,
      className: 'missing',
    })
  }

  const totalDesired = desired.length
  const truncated = totalDesired > maxNodes
  const kept = truncated ? desired.slice(0, Math.max(0, maxNodes - 1)) : desired
  const hidden = totalDesired - kept.length
  const rendered: DesiredNode[] = truncated
    ? [...kept, { kind: 'overflow', path: '', label: `+${hidden} more not shown`, className: 'overflow' }]
    : kept

  if (rendered.length === 0) {
    const mermaid = [
      'flowchart LR',
      '  classDef high fill:#f8d7da,stroke:#b42318,color:#1a1a1a',
      '  classDef medium fill:#fef3c7,stroke:#b54708,color:#1a1a1a',
      '  classDef low fill:#dbeafe,stroke:#175cd3,color:#1a1a1a',
      '  classDef test fill:#d1fadf,stroke:#027a48,color:#1a1a1a',
      '  classDef external fill:#e4e7ec,stroke:#344054,color:#1a1a1a',
      '  classDef missing fill:#fee4e2,stroke:#b42318,color:#7a271a',
      '  classDef overflow fill:#f2f4f7,stroke:#6941c6,color:#1a1a1a',
      '  n0["No changes"]:::low',
      '',
    ].join('\n')
    return { mermaid, node_count: 1, edge_count: 0, truncated: false }
  }

  const idByPath = new Map<string, string>()
  rendered.forEach((node, index) => {
    if (node.path) idByPath.set(node.path, `n${index}`)
  })
  const idByIndex = rendered.map((_, index) => `n${index}`)

  type Edge = { from: string; to: string; dashed: boolean }
  const edgeMap = new Map<string, Edge>()
  const addEdge = (fromPath: string, toPath: string, dashed: boolean) => {
    const from = idByPath.get(fromPath)
    const to = idByPath.get(toPath)
    if (!from || !to || from === to) return
    const key = `${from}\u0000${to}\u0000${dashed ? 'd' : 's'}`
    if (!edgeMap.has(key)) edgeMap.set(key, { from, to, dashed })
  }
  for (const [from, to] of impact.edges) addEdge(from, to, false)

  const keptPaths = new Set(kept.map((node) => node.path).filter(Boolean))
  const keptTouchedTests = [...touchedTests].filter((path) => keptPaths.has(path)).sort()
  for (const codePath of codePaths) {
    if (!keptPaths.has(codePath)) continue
    for (const testPath of keptTouchedTests) {
      if (testPath !== codePath) addEdge(codePath, testPath, true)
    }
  }
  const missingIndex = rendered.findIndex((node) => node.kind === 'missing')
  if (missingIndex >= 0) {
    const missingId = idByIndex[missingIndex]!
    for (const codePath of codePaths) {
      const from = idByPath.get(codePath)
      if (!from || from === missingId) continue
      const key = `${from}\u0000${missingId}\u0000d`
      if (!edgeMap.has(key)) edgeMap.set(key, { from, to: missingId, dashed: true })
    }
  }

  const edges = [...edgeMap.values()].sort((left, right) => {
    const leftFrom = Number(left.from.slice(1))
    const rightFrom = Number(right.from.slice(1))
    if (leftFrom !== rightFrom) return leftFrom - rightFrom
    const leftTo = Number(left.to.slice(1))
    const rightTo = Number(right.to.slice(1))
    if (leftTo !== rightTo) return leftTo - rightTo
    return Number(left.dashed) - Number(right.dashed)
  })

  const lines: string[] = [
    'flowchart LR',
    '  classDef high fill:#f8d7da,stroke:#b42318,color:#1a1a1a',
    '  classDef medium fill:#fef3c7,stroke:#b54708,color:#1a1a1a',
    '  classDef low fill:#dbeafe,stroke:#175cd3,color:#1a1a1a',
    '  classDef test fill:#d1fadf,stroke:#027a48,color:#1a1a1a',
    '  classDef external fill:#e4e7ec,stroke:#344054,color:#1a1a1a',
    '  classDef missing fill:#fee4e2,stroke:#b42318,color:#7a271a',
    '  classDef overflow fill:#f2f4f7,stroke:#6941c6,color:#1a1a1a',
  ]
  rendered.forEach((node, index) => {
    lines.push(`  n${index}["${sanitizeMermaidLabel(node.label)}"]:::${node.className}`)
  })
  for (const edge of edges) {
    lines.push(edge.dashed ? `  ${edge.from} -.-> ${edge.to}` : `  ${edge.from} --> ${edge.to}`)
  }
  lines.push('')

  return {
    mermaid: lines.join('\n'),
    node_count: rendered.length,
    edge_count: edges.length,
    truncated,
  }
}
