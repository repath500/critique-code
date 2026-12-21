import type { RepositoryIntelligenceSnapshot } from '@critique/protocol'

import { Bm25Index, buildRetrievalChunks, type RetrievalChunk } from './bm25.ts'
import { cosineSimilarity, reciprocalRankFusion, type RankedId } from './fusion.ts'
import type { SemanticProviders } from './providers.ts'

export type HybridRetrievalCandidate = {
  path: string
  reason: 'dependent'
  priority: number
  ranges: Array<{ start: number; end: number }>
  source: 'bm25' | 'semantic'
}

export type HybridRetrievalBounds = {
  maxCandidates?: number
  /** Per-channel ranking depth fed into fusion. */
  channelDepth?: number
  /** Rough token budget across retained chunk texts (4 chars/token). */
  maxApproxTokens?: number
}

export const DEFAULT_HYBRID_BOUNDS: Required<HybridRetrievalBounds> = {
  maxCandidates: 50,
  channelDepth: 100,
  maxApproxTokens: 32_000,
}

/**
 * Fuse BM25, optional semantic (embedding cosine and/or reranker) and SCIP
 * rankings with reciprocal rank fusion. BM25 is local and always allowed
 * when retrieval is on; the semantic channel runs only when a provider was
 * explicitly supplied. Changed files themselves are excluded (the compiler
 * already ranks changed regions first).
 */
export async function hybridRetrievalCandidates(options: {
  snapshot: RepositoryIntelligenceSnapshot
  queryText: string
  changedPaths: readonly string[]
  /** SCIP candidate paths in rank order, as an extra fusion channel. */
  scipRankedPaths?: readonly string[]
  providers?: SemanticProviders | null
  bounds?: HybridRetrievalBounds
}): Promise<HybridRetrievalCandidate[]> {
  const bounds = { ...DEFAULT_HYBRID_BOUNDS, ...options.bounds }
  const changed = new Set(options.changedPaths)
  const chunks = buildRetrievalChunks(options.snapshot)
  const chunkById = new Map(chunks.map((chunk) => [chunk.id, chunk]))
  const bm25 = new Bm25Index(chunks)
  const bm25Hits = bm25.search(options.queryText, bounds.channelDepth)
    .filter((hit) => !changed.has(hit.chunk.path))
  const rankings: RankedId[][] = [bm25Hits.map((hit) => ({ id: hit.chunk.id, score: hit.score }))]

  let usedSemantic = false
  const providers = options.providers ?? null
  if (providers?.embedding && chunks.length > 0) {
    try {
      const [queryEmbeddings, chunkEmbeddings]: [number[][], number[][]] = await Promise.all([
        providers.embedding.embed([options.queryText.slice(0, 8_000)]),
        providers.embedding.embed(chunks.map((chunk) => chunk.text.slice(0, 4_000))),
      ])
      const queryEmbedding = queryEmbeddings
      const queryVector = queryEmbedding[0]
      if (queryVector) {
        const semanticHits = chunks
          .map((chunk, index) => ({ chunk, score: cosineSimilarity(queryVector, chunkEmbeddings[index] ?? []) }))
          .filter((hit) => hit.score > 0 && !changed.has(hit.chunk.path))
          .sort((a, b) => b.score - a.score)
          .slice(0, bounds.channelDepth)
        rankings.push(semanticHits.map((hit) => ({ id: hit.chunk.id, score: hit.score })))
        usedSemantic = true
      }
    } catch {
      // Provider failure degrades to BM25 (+SCIP) only.
    }
  }
  if (providers?.reranker && bm25Hits.length > 0) {
    try {
      const texts = bm25Hits.map((hit) => hit.chunk.text.slice(0, 4_000))
      const scores = await providers.reranker.rerank(options.queryText.slice(0, 8_000), texts)
      const reranked = bm25Hits
        .map((hit, index) => ({ id: hit.chunk.id, score: scores[index] ?? 0 }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
      if (reranked.length > 0) {
        rankings.push(reranked)
        usedSemantic = true
      }
    } catch {
      // Reranker failure degrades gracefully.
    }
  }
  if (options.scipRankedPaths?.length) {
    // Map SCIP paths to chunk ids in the same files so fusion can boost them.
    const scipRanking: RankedId[] = []
    const seen = new Set<string>()
    for (const path of options.scipRankedPaths) {
      for (const chunk of chunks.filter((item) => item.path === path && !changed.has(item.path))) {
        if (seen.has(chunk.id)) continue
        seen.add(chunk.id)
        scipRanking.push({ id: chunk.id })
      }
    }
    if (scipRanking.length > 0) rankings.push(scipRanking.slice(0, bounds.channelDepth))
  }

  const fused = reciprocalRankFusion(rankings)
  const candidates: HybridRetrievalCandidate[] = []
  let approxTokens = 0
  for (const [rank, item] of fused.entries()) {
    if (candidates.length >= bounds.maxCandidates) break
    const chunk: RetrievalChunk | undefined = chunkById.get(item.id)
    if (!chunk) continue
    const tokenCost = Math.ceil(chunk.text.length / 4)
    if (approxTokens + tokenCost > bounds.maxApproxTokens && candidates.length > 0) break
    approxTokens += tokenCost
    candidates.push({
      path: chunk.path,
      // Rank 1 -> 860, decaying; stays below SCIP caller (950) and the
      // heuristic test rank (900) is for tests only.
      reason: 'dependent',
      priority: Math.max(500, 860 - rank * 8),
      ranges: [{ start: chunk.startLine, end: chunk.endLine }],
      source: usedSemantic ? 'semantic' : 'bm25',
    })
  }
  return candidates
}
