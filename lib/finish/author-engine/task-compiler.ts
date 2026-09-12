import { createHash } from 'node:crypto'

import type { AuthorExpectedEffect, AuthorRequirement, CheckCapabilityId, CheckProofSemantics } from '@critique/protocol'

export type CompileAuthorTaskInput = {
  intent: string
  acceptance_criteria?: readonly string[]
  constraints?: readonly string[]
  expected_effect?: AuthorExpectedEffect
}

export type CompiledAuthorTask = {
  requirements: AuthorRequirement[]
  /** Explicit obligations are repeated in a controller-friendly shape so
   * callers do not need to interpret the runtime status fields. */
  explicit_requirement_records: Array<{
    id: `req_${string}`
    description: string
    provenance: { source: 'intent' | 'acceptance_criterion'; source_index: number; quoted_text: string }
    kind: AuthorRequirement['kind']
    surfaces: string[]
    symbols: string[]
    proof_policy: AuthorRequirement['proof_policy']
  }>
  invariants: string[]
  invariant_records: Array<{ id: `inv_${string}`; description: string; provenance: { source: 'intent' | 'acceptance_criterion'; source_index: number; quoted_text: string } }>
  derived_hypotheses: string[]
  derived_hypothesis_records: Array<{ id: `dh_${string}`; description: string; reason: string; status: 'unconfirmed' }>
  surfaces: string[]
  explicit_requirements: string[]
  expected_effect: AuthorExpectedEffect
  limitations: string[]
  proof_plan: Array<{
    requirement_id: string
    expected_observation: string
    accepted_capabilities: CheckCapabilityId[]
    regression_only_capabilities: CheckCapabilityId[]
    accepted_semantics: CheckProofSemantics[]
    minimum_strength: 'E0_ASSERTION' | 'E1_STATIC_OBSERVATION' | 'E2_STRUCTURAL_TRACE' | 'E3_BEHAVIORAL_REPRODUCTION' | 'E4_CONTROLLED_BEFORE_AFTER' | 'E5_FALSIFICATION_RESISTANT'
  }>
}

type ExplicitClause = {
  text: string
  source: 'intent' | 'acceptance_criterion'
  source_index: number
}

function requirementId(description: string): `req_${string}` {
  const normalized = description.toLowerCase().replace(/\s+/g, ' ').trim()
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 24)
  return `req_${digest}`
}

const GENERIC_SYMBOL_TERMS = new Set([
  'a', 'an', 'add', 'allow', 'and', 'api', 'apis', 'as', 'at', 'behavior', 'behaviour',
  'change', 'compatible', 'compatibility', 'create', 'ensure', 'existing', 'expose', 'for',
  'from', 'get', 'implement', 'in', 'into', 'make', 'maintain', 'module', 'modules', 'new',
  'on', 'or', 'preserve', 'public', 'return', 'safe', 'support', 'the', 'this', 'to', 'value',
  'with', 'without', 'across', 'layer', 'layers', 'api', 'async', 'error', 'errors', 'must',
])

function extractSymbols(description: string): string[] {
  const quoted = [...description.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.trim()).filter(Boolean)
  const identifiers = description.match(/\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\b/g) ?? []
  return [...new Set([...quoted, ...identifiers])].filter((symbol) => {
    const normalized = symbol.toLowerCase()
    return symbol.length >= 2
      && !GENERIC_SYMBOL_TERMS.has(normalized)
      && !/^\d+$/.test(symbol)
      && !/^(?:true|false|null|undefined)$/.test(normalized)
  })
}

/**
 * Deterministic intake seam. It turns explicit acceptance criteria into the
 * controller's stable requirement identifiers before the author model starts.
 * A raw intent remains visible as one unverified requirement rather than being
 * silently treated as an empty task contract.
 */
export function compileAuthorTask(input: CompileAuthorTaskInput): CompiledAuthorTask {
  const acceptanceClauses = (input.acceptance_criteria ?? []).flatMap((item, sourceIndex) => splitExplicitIntent(item)
    .map((text): ExplicitClause => ({ text: text.trim(), source: 'acceptance_criterion', source_index: sourceIndex })))
    .filter((item) => item.text.length > 0)
  const uniqueClauses = (items: readonly ExplicitClause[]): ExplicitClause[] => {
    const seen = new Set<string>()
    return items.filter((item) => {
      const key = item.text.toLowerCase().replace(/\s+/g, ' ').trim()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }
  const acceptance = uniqueClauses(acceptanceClauses)
  const intentClauses = uniqueClauses(splitExplicitIntent(input.intent).map((text): ExplicitClause => ({
    text: text.trim(), source: 'intent', source_index: 0,
  })).filter((item) => item.text.length > 0))
  const clauses = acceptance.length > 0 ? acceptance : intentClauses
  const source = clauses.length > 0
    ? clauses
    : (input.intent.trim() ? [{ text: input.intent.trim(), source: 'intent' as const, source_index: 0 }] : [])
  const sourceText = source.map((item) => item.text)
  const invariants = [...new Set([
    ...sourceText.filter((item) => /\b(preserve|compatible|regress(?:ion)?|must not break|without breaking)\b/i.test(item)),
    ...(input.constraints ?? []).map((item) => item.trim()).filter(Boolean),
  ])]
  const surfaces = [...new Set(sourceText.flatMap(surfacesFromClause))]
  const derivedHypotheses = [...new Set(sourceText.flatMap((item) => surfacesFromExplicitClause(item)
    .map((surface) => `Inspect ${surface} and its direct consumers before implementation.`)))]
  const requirements = source.map((clause) => {
    const description = clause.text
    const id = requirementId(description)
    const proof = proofPolicyFor(description, input.expected_effect)
    const clauseSurfaces = surfacesFromClause(description)
    const clauseSymbols = extractSymbols(description)
    return {
      id,
      description,
      source: clause.source,
      provenance: { source_index: clause.source_index, quoted_text: description },
      kind: requirementKind(description),
      surfaces: clauseSurfaces,
      symbols: clauseSymbols,
      status: 'unknown' as const,
      accepted_proof_semantics: proof.accepted_semantics,
      proof_policy: {
        accepted_capabilities: proof.accepted_capabilities,
        regression_only_capabilities: proof.regression_only_capabilities,
        accepted_semantics: proof.accepted_semantics,
        minimum_strength: proof.minimum_strength,
        require_target: true,
      },
      validation_check_ids: [],
      validations: [],
    }
  })
  const explicitRequirementRecords = requirements.map((requirement) => ({
    id: requirement.id as `req_${string}`,
    description: requirement.description,
    provenance: {
      source: requirement.source,
      source_index: requirement.provenance?.source_index ?? 0,
      quoted_text: requirement.provenance?.quoted_text ?? requirement.description,
    },
    kind: requirement.kind,
    surfaces: [...requirement.surfaces],
    symbols: [...requirement.symbols],
    proof_policy: structuredClone(requirement.proof_policy),
  }))
  const invariantRecords = invariants.map((description, index) => {
    const explicit = source.find((item) => item.text === description)
    const constraintIndex = (input.constraints ?? []).findIndex((item) => item.trim() === description)
    return {
    id: `inv_${createHash('sha256').update(`${description.toLowerCase().replace(/\s+/g, ' ').trim()}\0${index}`).digest('hex').slice(0, 24)}` as `inv_${string}`,
    description,
    provenance: {
      source: explicit?.source ?? 'intent' as const,
      source_index: explicit?.source_index ?? Math.max(0, constraintIndex),
      quoted_text: description,
    },
  }})
  const hypothesisRecords = derivedHypotheses.map((description) => ({
    id: `dh_${createHash('sha256').update(description).digest('hex').slice(0, 24)}` as `dh_${string}`,
    description,
    reason: 'Named surface requires caller/consumer inspection before implementation.',
    status: 'unconfirmed' as const,
  }))
  return {
    requirements,
    explicit_requirement_records: explicitRequirementRecords,
    invariants,
    invariant_records: invariantRecords,
    derived_hypotheses: derivedHypotheses,
    derived_hypothesis_records: hypothesisRecords,
    surfaces,
    explicit_requirements: source.map((item) => item.text),
    expected_effect: input.expected_effect ?? 'mutation_required',
    limitations: source.length === 0 ? ['Task intent is empty; no explicit completion requirements were compiled.'] : [],
    proof_plan: requirements.map((requirement) => ({
      requirement_id: requirement.id,
      expected_observation: `Demonstrate required outcome: ${requirement.description}`,
      accepted_capabilities: requirement.proof_policy.accepted_capabilities,
      regression_only_capabilities: requirement.proof_policy.regression_only_capabilities,
      accepted_semantics: requirement.accepted_proof_semantics,
      minimum_strength: requirement.proof_policy.minimum_strength,
    })),
  }
}

function requirementKind(description: string): AuthorRequirement['kind'] {
  const text = description.toLowerCase()
  if (/\b(async|await|race|concurrent|safe)\b/.test(text)) return 'async_safety'
  if (/\b(error|reject|throw|invalid|failure|exception)\b/.test(text)) return 'error_path'
  if (/\b(preserve|compatible|regression|without breaking|must not break)\b/.test(text)) return 'compatibility'
  if (/\b(document|docs|readme|comment)\b/.test(text)) return 'documentation'
  if (/\b(export|api|endpoint|public|expose|interface)\b/.test(text)) return 'public_api'
  if (/\b(rename|exists|present|structural|shape)\b/.test(text)) return 'structural'
  return 'behavior'
}

/**
 * Split only task language that explicitly enumerates independent work. This
 * deliberately does not infer new acceptance criteria: uncertain repository
 * facts become exploration hypotheses, never completion blockers.
 */
function splitExplicitIntent(intent: string): string[] {
  const normalized = intent.trim()
  if (!normalized) return []
  const enumerated = normalized
    .split(/\s*(?:\n\s*(?:[-*]|\d+[.)])\s+|;\s+)/)
    .map((item) => item.trim())
    .filter(Boolean)
  const expanded = enumerated.flatMap((item) => expandExplicitClause(item))
  return [...new Set(expanded)]
}

function expandExplicitClause(item: string): string[] {
    // Keep the remainder of a coordinated sentence intact while expanding
    // only the explicitly named cross-surface action.
    const across = item.match(/^(.+?)\s+across\s+(.+?)(?=,\s*(?:preserve|preserves|maintain|ensure|expose|make|keep|without|and\s+(?:preserve|maintain|ensure|expose|make))\b|$)/i)
    const prefix = across?.[1]?.trim()
    const surfaceText = across?.[2]?.trim()
    const suffix = across ? item.slice((across[0] ?? '').length).replace(/^\s*,\s*/, '').trim() : ''
    if (!prefix || !surfaceText) return splitCoordinatedClauses(item)
    const surfaces = surfaceText
      .replace(/\s+(?:APIs?|modules?|layers?)\.?$/i, '')
      .split(/\s*,\s*|\s+and\s+/i)
      .map((surface) => surface.trim())
      .filter(Boolean)
    const crossSurface = surfaces.length > 1
      ? surfaces.map((surface) => `${prefix} in ${surface}.`)
      : [item]
    return suffix ? [...crossSurface, ...splitCoordinatedClauses(suffix)] : crossSurface
}

function splitCoordinatedClauses(clause: string): string[] {
  const pieces = clause
    .split(/\s*,\s*(?=(?:and\s+)?(?:add|allow|ensure|expose|make|preserve|maintain|keep|rename|remove|reject|support|implement|return|handle)\b)/i)
    .flatMap((piece) => piece.split(/\s+and\s+(?=(?:add|allow|ensure|expose|make|preserve|maintain|keep|rename|remove|reject|support|implement|return|handle)\b)/i))
    .map((piece) => piece.trim())
    .filter(Boolean)
  return pieces.length > 0 ? pieces : [clause]
}

function surfacesFromExplicitClause(clause: string): string[] {
  const match = clause.match(/\bin\s+([A-Za-z0-9_/-]+)(?:\s+(?:API|module|layer))?\.?$/i)
  return match ? [match[1]!] : []
}

function surfacesFromClause(clause: string): string[] {
  const across = clause.match(/\bacross\s+(.+?)(?:\.|$)/i)?.[1]
  if (across) {
    return across.split(/\s*,\s*|\s+and\s+/i)
      .map((item) => item.replace(/\s+(?:APIs?|modules?|layers?)$/i, '').trim())
      .filter(Boolean)
  }
  return surfacesFromExplicitClause(clause)
}

function proofPolicyFor(description: string, expectedEffect?: AuthorExpectedEffect): {
  accepted_capabilities: CheckCapabilityId[]
  regression_only_capabilities: CheckCapabilityId[]
  accepted_semantics: CheckProofSemantics[]
  minimum_strength: CompiledAuthorTask['proof_plan'][number]['minimum_strength']
} {
  const text = description.toLowerCase()
  if (/\b(preserve|compatible|compatibility|regression|without breaking|must not break|existing behavior|existing behaviour)\b/.test(text)) {
    return {
      accepted_capabilities: ['test.project', 'typecheck.native', 'lint.native', 'coverage.changed'],
      regression_only_capabilities: ['test.focused', 'test.project', 'typecheck.native', 'lint.native', 'coverage.changed'],
      accepted_semantics: ['repository_test', 'coverage_threshold', 'benchmark_regression', 'contract_break'],
      minimum_strength: 'E3_BEHAVIORAL_REPRODUCTION',
    }
  }
  if (expectedEffect === 'read_only' || /\b(document|docs|readme|comment|type|interface|export|expose|exists?|rename|structural|shape|present)\b/.test(text)) {
    return {
      accepted_capabilities: ['test.focused', 'search.structural', 'typecheck.native'],
      regression_only_capabilities: [],
      accepted_semantics: ['repository_test', 'structural_presence', 'contract_break'],
      minimum_strength: /\b(type|interface|export|expose|exists?|rename|structural|shape|present)\b/.test(text) ? 'E2_STRUCTURAL_TRACE' : 'E1_STATIC_OBSERVATION',
    }
  }
  return {
    accepted_capabilities: ['test.focused', 'browser.test', 'contract.openapi'],
    regression_only_capabilities: [],
    accepted_semantics: ['repository_test', 'reproduction_probe', 'contract_break', 'coverage_threshold'],
    minimum_strength: 'E3_BEHAVIORAL_REPRODUCTION',
  }
}
