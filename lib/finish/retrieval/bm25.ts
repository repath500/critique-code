import type { RepositoryIntelligenceSnapshot } from '@critique/protocol'

export type RetrievalChunk = {
  id: string
  path: string
  startLine: number
  endLine: number
  text: string
}

export function tokenizeForRetrieval(text: string): string[] {
  // Split identifiers (camelCase/snake_case) so `retryLimit` matches `retry`.
  const tokens: string[] = []
  for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9]*|[0-9]+/g)) {
    const raw = match[0]
    const parts = raw
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(/\s+/)
    for (const part of parts) {
      const lower = part.toLowerCase()
      if (lower.length >= 2) tokens.push(lower)
      if (lower.includes('_')) {
        for (const sub of lower.split('_')) if (sub.length >= 2) tokens.push(sub)
      }
    }
  }
  return tokens
}

/**
 * Function-level chunks from the intelligence snapshot: one chunk per
 * symbol, carrying its name/qualified name, the calls made inside its span
 * and its imports. Files without symbols get one file-level chunk.
 */
export function buildRetrievalChunks(snapshot: RepositoryIntelligenceSnapshot, bounds: { maxChunks?: number } = {}): RetrievalChunk[] {
  const maxChunks = Math.max(100, Math.min(bounds.maxChunks ?? 20_000, 200_000))
  const chunks: RetrievalChunk[] = []
  for (const file of snapshot.files) {
    if (chunks.length >= maxChunks) break
    const imports = file.imports.map((item) => item.specifier).join(' ')
    if (file.symbols.length === 0) {
      chunks.push({
        id: `${file.path}#file`, path: file.path, startLine: 1, endLine: 1,
        text: `${file.path} ${imports}`,
      })
      continue
    }
    for (const symbol of file.symbols) {
      if (chunks.length >= maxChunks) break
      const calls = file.calls
        .filter((call) => call.line >= symbol.start_line && call.line <= symbol.end_line)
        .map((call) => call.callee)
        .join(' ')
      chunks.push({
        id: `${file.path}#${symbol.symbol_id}`,
        path: file.path,
        startLine: symbol.start_line,
        endLine: symbol.end_line,
        text: `${file.path} ${symbol.kind} ${symbol.name} ${symbol.qualified_name} ${calls} ${imports}`,
      })
    }
  }
  return chunks
}

export type Bm25Hit = { chunk: RetrievalChunk; score: number }

export class Bm25Index {
  readonly #chunks: readonly RetrievalChunk[]
  readonly #termFreqs: Array<Map<string, number>>
  readonly #docLens: number[]
  readonly #avgLen: number
  readonly #idf = new Map<string, number>()

  constructor(chunks: readonly RetrievalChunk[]) {
    this.#chunks = chunks
    this.#termFreqs = chunks.map((chunk) => {
      const freqs = new Map<string, number>()
      for (const token of tokenizeForRetrieval(chunk.text)) freqs.set(token, (freqs.get(token) ?? 0) + 1)
      return freqs
    })
    this.#docLens = this.#termFreqs.map((freqs) => [...freqs.values()].reduce((sum, n) => sum + n, 0))
    this.#avgLen = this.#docLens.length ? this.#docLens.reduce((sum, n) => sum + n, 0) / this.#docLens.length : 0
    const df = new Map<string, number>()
    for (const freqs of this.#termFreqs) for (const term of freqs.keys()) df.set(term, (df.get(term) ?? 0) + 1)
    const total = Math.max(1, chunks.length)
    for (const [term, count] of df) {
      this.#idf.set(term, Math.log(1 + (total - count + 0.5) / (count + 0.5)))
    }
  }

  get size(): number { return this.#chunks.length }

  search(query: string, topK: number, options: { k1?: number; b?: number } = {}): Bm25Hit[] {
    const k1 = options.k1 ?? 1.5
    const b = options.b ?? 0.75
    const terms = [...new Set(tokenizeForRetrieval(query))]
    if (terms.length === 0 || this.#avgLen === 0) return []
    const hits: Bm25Hit[] = []
    for (let index = 0; index < this.#chunks.length; index += 1) {
      const freqs = this.#termFreqs[index]!
      const docLen = this.#docLens[index]!
      let score = 0
      for (const term of terms) {
        const tf = freqs.get(term)
        const idf = this.#idf.get(term)
        if (!tf || idf === undefined) continue
        score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * docLen / this.#avgLen))
      }
      if (score > 0) hits.push({ chunk: this.#chunks[index]!, score })
    }
    return hits.sort((a, b2) => b2.score - a.score || a.chunk.path.localeCompare(b2.chunk.path)).slice(0, Math.max(1, topK))
  }
}
