import {
  decodeProtoFields,
  protoPackedInt32s,
  protoString,
  type ProtoField,
} from './scip-protobuf.ts'

/**
 * SCIP (Sourcegraph Code Intelligence Protocol) index subset.
 *
 * Wire layout (scip.proto): Index.documents = 2; Document.relative_path = 1,
 * Document.occurrences = 2, Document.symbols = 3; Occurrence.range = 1
 * (packed int32: startLine,startCol,endLine,endCol, or startLine,startCol,
 * endCol for single-line ranges), Occurrence.symbol = 2,
 * Occurrence.symbol_roles = 3 (bitmask; bit 0 = Definition);
 * SymbolInformation.symbol = 1, SymbolInformation.is_definition = 4.
 * All ranges from SCIP are 0-based; this module converts to 1-based lines.
 */

export type ScipBounds = {
  maxDocuments?: number
  maxSymbols?: number
  maxOccurrences?: number
  maxCandidates?: number
  /** Changed symbols considered per query. */
  maxChangedSymbols?: number
}

export const DEFAULT_SCIP_BOUNDS: Required<ScipBounds> = {
  maxDocuments: 100_000,
  maxSymbols: 500_000,
  maxOccurrences: 2_000_000,
  maxCandidates: 500,
  maxChangedSymbols: 2_000,
}

export type ScipDefinition = {
  symbol: string
  path: string
  startLine: number
  endLine: number
  /** Display name: last SCIP token segment of the symbol id. */
  name: string
}

export type ScipOccurrence = {
  symbol: string
  path: string
  startLine: number
  endLine: number
  isDefinition: boolean
}

export type ScipCandidate = {
  path: string
  reason: 'caller' | 'callee' | 'dependent' | 'test'
  priority: number
  ranges?: Array<{ start: number; end: number }>
  source: 'scip'
  symbol: string
}

const SYMBOL_ROLE_DEFINITION = 1

function symbolDisplayName(symbol: string): string {
  const trimmed = symbol.replace(/[^A-Za-z0-9_$/]+$/, '')
  const segments = trimmed.split(/[^A-Za-z0-9_$]+/).filter(Boolean)
  return segments.at(-1) ?? symbol
}

function rangeOf(occurrenceFields: readonly ProtoField[]): { startLine: number; endLine: number } | undefined {
  const range = protoPackedInt32s(occurrenceFields, 1)
  if (range.length < 2) return undefined
  const startLine = range[0]! + 1
  // 3-element ranges are [startLine, startCol, endCol] on one line; the
  // 4-element form is [startLine, startCol, endLine, endCol].
  const endLine = (range.length >= 4 ? range[2]! : range[0]!) + 1
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) return undefined
  return { startLine, endLine }
}

function firstString(fields: readonly ProtoField[], fieldNumber: number): string | undefined {
  const field = fields.find((item) => item.field === fieldNumber && item.wire === 2)
  return field ? protoString(field.value) : undefined
}

function firstVarint(fields: readonly ProtoField[], fieldNumber: number): number | undefined {
  const field = fields.find((item) => item.field === fieldNumber && item.wire === 0)
  return field && typeof field.value === 'number' ? field.value : undefined
}

export class ScipCodeGraph {
  readonly #definitions = new Map<string, ScipDefinition>()
  readonly #occurrencesBySymbol = new Map<string, ScipOccurrence[]>()
  readonly #documents = new Map<string, { definitions: ScipDefinition[]; occurrences: ScipOccurrence[] }>()
  readonly #bounds: Required<ScipBounds>

  constructor(bounds: ScipBounds = {}) {
    this.#bounds = { ...DEFAULT_SCIP_BOUNDS, ...bounds }
  }

  get symbolCount(): number { return this.#definitions.size }
  get documentCount(): number { return this.#documents.size }

  definition(symbol: string): ScipDefinition | undefined {
    return this.#definitions.get(symbol)
  }

  /** Enclosing defined symbol in `path` containing `line` (smallest span). */
  enclosingSymbol(path: string, line: number): ScipDefinition | undefined {
    const doc = this.#documents.get(path)
    if (!doc) return undefined
    return doc.definitions
      .filter((def) => def.startLine <= line && def.endLine >= line)
      .sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))[0]
  }

  referencesOf(symbol: string): readonly ScipOccurrence[] {
    return this.#occurrencesBySymbol.get(symbol) ?? []
  }

  /**
   * Exact candidates for changed symbols: definition occurrences inside
   * changed files/ranges identify the changed symbols; every other
   * occurrence of those symbols is a caller/reference, occurrences inside a
   * changed symbol's body are callees, and references from test files are
   * tests. SCIP priorities sit above heuristic ones (caller 800, test 900,
   * callee 650, dependent 700 in the context pack).
   */
  candidatesForChanged(input: {
    changedPaths: readonly string[]
    changedRanges?: ReadonlyMap<string, Array<{ start: number; end: number }>>
    isTestPath?: (path: string) => boolean
  }): ScipCandidate[] {
    const changedPaths = new Set(input.changedPaths)
    const changedSymbols: ScipDefinition[] = []
    for (const def of this.#definitions.values()) {
      if (changedSymbols.length >= this.#bounds.maxChangedSymbols) break
      if (!changedPaths.has(def.path)) continue
      const ranges = input.changedRanges?.get(def.path)
      if (ranges?.length && !ranges.some((range) => def.startLine <= range.end && def.endLine >= range.start)) continue
      changedSymbols.push(def)
    }
    const isTest = input.isTestPath ?? ((path: string) => /(?:^|\/)(?:test|tests|__tests__)\//.test(path) || /\.(?:test|spec)\.[^/]+$/.test(path))
    const byKey = new Map<string, ScipCandidate & { _ranges: Array<{ start: number; end: number }> }>()
    const add = (candidate: ScipCandidate) => {
      if (byKey.size >= this.#bounds.maxCandidates && !byKey.has(candidate.path + candidate.reason + candidate.symbol)) return
      const key = `${candidate.path}\0${candidate.reason}\0${candidate.symbol}`
      const prior = byKey.get(key)
      const ranges = [...(prior?._ranges ?? []), ...(candidate.ranges ?? [])]
      byKey.set(key, { ...candidate, priority: Math.max(candidate.priority, prior?.priority ?? 0), _ranges: ranges })
    }
    for (const def of changedSymbols) {
      for (const occurrence of this.referencesOf(def.symbol)) {
        if (occurrence.isDefinition) continue
        const range = [{ start: occurrence.startLine, end: occurrence.endLine }]
        if (isTest(occurrence.path)) {
          add({ path: occurrence.path, reason: 'test', priority: 920, ranges: range, source: 'scip', symbol: def.symbol })
        } else if (occurrence.path !== def.path) {
          add({ path: occurrence.path, reason: 'caller', priority: 950, ranges: range, source: 'scip', symbol: def.symbol })
        } else {
          add({ path: occurrence.path, reason: 'dependent', priority: 880, ranges: range, source: 'scip', symbol: def.symbol })
        }
      }
      // Callees: non-definition occurrences inside the changed symbol's body.
      const ownDoc = this.#documents.get(def.path)
      for (const occurrence of ownDoc?.occurrences ?? []) {
        if (occurrence.isDefinition || occurrence.symbol === def.symbol) continue
        if (occurrence.startLine < def.startLine || occurrence.endLine > def.endLine) continue
        const calleeDef = this.#definitions.get(occurrence.symbol)
        if (!calleeDef) continue
        add({
          path: calleeDef.path, reason: 'callee', priority: 850,
          ranges: [{ start: calleeDef.startLine, end: calleeDef.endLine }],
          source: 'scip', symbol: occurrence.symbol,
        })
      }
    }
    return [...byKey.values()]
      .map(({ _ranges, ...candidate }) => (candidate.ranges?.length ? { ...candidate, ranges: _ranges } : candidate))
      .sort((a, b) => b.priority - a.priority || a.path.localeCompare(b.path))
      .slice(0, this.#bounds.maxCandidates)
  }

  static parse(bytes: Uint8Array, bounds: ScipBounds = {}): ScipCodeGraph {
    const graph = new ScipCodeGraph(bounds)
    const resolved = graph.#bounds
    const indexFields = decodeProtoFields(bytes)
    const definedSymbols = new Set<string>()
    let occurrencesTotal = 0
    for (const field of indexFields.filter((item) => item.field === 2 && item.wire === 2)) {
      if (graph.#documents.size >= resolved.maxDocuments) break
      const docFields = decodeProtoFields(field.value as Uint8Array)
      const path = firstString(docFields, 1)
      if (!path || path.includes('\0') || path.startsWith('/')) continue
      const doc: { definitions: ScipDefinition[]; occurrences: ScipOccurrence[] } = { definitions: [], occurrences: [] }
      graph.#documents.set(path, doc)
      for (const symField of docFields.filter((item) => item.field === 3 && item.wire === 2)) {
        if (graph.#definitions.size >= resolved.maxSymbols) break
        const symFields = decodeProtoFields(symField.value as Uint8Array)
        const symbol = firstString(symFields, 1)
        if (!symbol) continue
        // SymbolInformation carries no range of its own; the definition
        // range comes from the matching Definition occurrence below. Record
        // a placeholder keyed by symbol so definition ranges can attach.
        if (!graph.#definitions.has(symbol)) {
          graph.#definitions.set(symbol, { symbol, path, startLine: 1, endLine: 1, name: symbolDisplayName(symbol) })
        }
      }
      for (const occField of docFields.filter((item) => item.field === 2 && item.wire === 2)) {
        if (occurrencesTotal >= resolved.maxOccurrences) break
        occurrencesTotal += 1
        const occFields = decodeProtoFields(occField.value as Uint8Array)
        const symbol = firstString(occFields, 2)
        const range = rangeOf(occFields)
        if (!symbol || !range) continue
        const roles = firstVarint(occFields, 3) ?? 0
        const isDefinition = (roles & SYMBOL_ROLE_DEFINITION) !== 0
        const occurrence: ScipOccurrence = { symbol, path, ...range, isDefinition }
        doc.occurrences.push(occurrence)
        const list = graph.#occurrencesBySymbol.get(symbol) ?? []
        list.push(occurrence)
        graph.#occurrencesBySymbol.set(symbol, list)
        if (isDefinition) {
          definedSymbols.add(symbol)
          const existing = graph.#definitions.get(symbol)
          const def: ScipDefinition = { symbol, path, ...range, name: existing?.name ?? symbolDisplayName(symbol) }
          graph.#definitions.set(symbol, def)
          if (!doc.definitions.some((item) => item.symbol === symbol)) doc.definitions.push(def)
        }
      }
    }
    // Drop placeholder definitions that never got a Definition occurrence:
    // without a range they cannot anchor changed-symbol detection.
    for (const symbol of [...graph.#definitions.keys()]) {
      if (!definedSymbols.has(symbol)) graph.#definitions.delete(symbol)
    }
    for (const doc of graph.#documents.values()) {
      doc.definitions = doc.definitions.filter((def) => definedSymbols.has(def.symbol))
    }
    return graph
  }
}

/** Build a minimal SCIP index buffer; used by tests to mint fixtures. */
export function buildScipIndexFixture(documents: Array<{
  path: string
  occurrences: Array<{ symbol: string; startLine: number; startColumn?: number; endLine?: number; endColumn?: number; isDefinition?: boolean }>
  symbols?: string[]
}>, encode: {
  bytesField: (field: number, bytes: Uint8Array) => Uint8Array
  stringField: (field: number, value: string) => Uint8Array
  varintField: (field: number, value: number) => Uint8Array
  packedInt32Field: (field: number, values: readonly number[]) => Uint8Array
}): Uint8Array {
  const concat = (parts: readonly Uint8Array[]): Uint8Array => {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) { out.set(part, offset); offset += part.length }
    return out
  }
  const docBuffers = documents.map((doc) => {
    const parts: Uint8Array[] = [encode.stringField(1, doc.path)]
    for (const occurrence of doc.occurrences) {
      const startLine = occurrence.startLine - 1
      const endLine = (occurrence.endLine ?? occurrence.startLine) - 1
      const range = endLine === startLine
        ? [startLine, occurrence.startColumn ?? 0, occurrence.endColumn ?? 1]
        : [startLine, occurrence.startColumn ?? 0, endLine, occurrence.endColumn ?? 0]
      const occParts = [encode.packedInt32Field(1, range), encode.stringField(2, occurrence.symbol)]
      if (occurrence.isDefinition) occParts.push(encode.varintField(3, SYMBOL_ROLE_DEFINITION))
      parts.push(encode.bytesField(2, concat(occParts)))
    }
    for (const symbol of doc.symbols ?? []) {
      parts.push(encode.bytesField(3, concat([encode.stringField(1, symbol), encode.varintField(4, 1)])))
    }
    return encode.bytesField(2, concat(parts))
  })
  return concat(docBuffers)
}
