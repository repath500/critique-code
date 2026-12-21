import type { ScipCodeGraph } from './scip-index.ts'

/**
 * Per-tree-digest cache of parsed SCIP graphs. Bounded (LRU by insertion);
 * a new tree digest never reuses another tree's graph.
 */
export class ScipGraphCache {
  readonly #entries = new Map<string, ScipCodeGraph>()
  readonly #maxEntries: number

  constructor(maxEntries = 8) {
    this.#maxEntries = Math.max(1, Math.min(maxEntries, 64))
  }

  static key(input: { treeDigest: string; tool: string; toolVersion?: string }): string {
    return `${input.treeDigest}\0${input.tool}\0${input.toolVersion ?? ''}`
  }

  get(key: string): ScipCodeGraph | undefined {
    const graph = this.#entries.get(key)
    if (graph) {
      // Refresh recency.
      this.#entries.delete(key)
      this.#entries.set(key, graph)
    }
    return graph
  }

  set(key: string, graph: ScipCodeGraph): void {
    this.#entries.delete(key)
    this.#entries.set(key, graph)
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value
      if (oldest === undefined) break
      this.#entries.delete(oldest)
    }
  }

  get size(): number { return this.#entries.size }
  clear(): void { this.#entries.clear() }
}
