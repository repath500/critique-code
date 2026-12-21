/**
 * Optional semantic providers. Customer code must never leave our infra
 * unless a provider is explicitly configured: `semanticProviderFromEnv`
 * returns null unless the operator set a self-hosted OpenAI-compatible
 * endpoint (e.g. Qwen3-Embedding-4B / Qwen3-Reranker-4B served locally) or
 * a Voyage API key. Default posture is BM25 + SCIP only.
 */

export type EmbeddingProvider = {
  id: string
  embed(texts: readonly string[]): Promise<number[][]>
}

export type RerankerProvider = {
  id: string
  /** Returns relevance scores aligned with `texts`. */
  rerank(query: string, texts: readonly string[]): Promise<number[]>
}

export type SemanticProviders = {
  embedding?: EmbeddingProvider
  reranker?: RerankerProvider
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean
  status: number
  json(): Promise<unknown>
}>

const defaultFetch: FetchLike = async (url, init) => {
  const response = await fetch(url, { method: init.method, headers: init.headers, body: init.body })
  return { ok: response.ok, status: response.status, json: () => response.json() }
}

async function postJson(fetchImpl: FetchLike, url: string, headers: Record<string, string>, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  if (!response.ok) throw new Error(`Semantic provider request to ${url} failed with status ${response.status}.`)
  return (await response.json()) as Record<string, unknown>
}

/** OpenAI-compatible embeddings endpoint (self-hosted Qwen3-Embedding-4B, etc.). */
export function openAiCompatibleEmbeddingProvider(options: {
  baseUrl: string
  model: string
  apiKey?: string
  fetchImpl?: FetchLike
}): EmbeddingProvider {
  const baseUrl = options.baseUrl.replace(/\/$/, '')
  const fetchImpl = options.fetchImpl ?? defaultFetch
  return {
    id: `openai-compatible:${options.model}`,
    async embed(texts) {
      if (texts.length === 0) return []
      const payload = await postJson(fetchImpl, `${baseUrl}/embeddings`, {
        ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
      }, { model: options.model, input: [...texts] })
      const data = payload.data as Array<{ embedding: number[]; index: number }> | undefined
      if (!Array.isArray(data)) throw new Error('Embedding provider response has no data array.')
      return [...data].sort((a, b) => a.index - b.index).map((item) => item.embedding)
    },
  }
}

/** OpenAI-compatible-style rerank endpoint (Qwen3-Reranker-4B servers expose /rerank). */
export function openAiCompatibleRerankerProvider(options: {
  baseUrl: string
  model: string
  apiKey?: string
  fetchImpl?: FetchLike
}): RerankerProvider {
  const baseUrl = options.baseUrl.replace(/\/$/, '')
  const fetchImpl = options.fetchImpl ?? defaultFetch
  return {
    id: `openai-compatible-rerank:${options.model}`,
    async rerank(query, texts) {
      if (texts.length === 0) return []
      const payload = await postJson(fetchImpl, `${baseUrl}/rerank`, {
        ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
      }, { model: options.model, query, documents: [...texts] })
      const results = (payload.results ?? payload.data) as Array<{ index: number; relevance_score?: number; score?: number }> | undefined
      if (!Array.isArray(results)) throw new Error('Reranker provider response has no results array.')
      const scores = new Array<number>(texts.length).fill(0)
      for (const item of results) {
        if (item.index >= 0 && item.index < texts.length) scores[item.index] = item.relevance_score ?? item.score ?? 0
      }
      return scores
    },
  }
}

export function voyageEmbeddingProvider(options: { apiKey: string; model?: string; fetchImpl?: FetchLike }): EmbeddingProvider {
  const fetchImpl = options.fetchImpl ?? defaultFetch
  const model = options.model ?? 'voyage-code-4'
  return {
    id: `voyage:${model}`,
    async embed(texts) {
      if (texts.length === 0) return []
      const payload = await postJson(fetchImpl, 'https://api.voyageai.com/v1/embeddings', {
        authorization: `Bearer ${options.apiKey}`,
      }, { input: [...texts], model, input_type: 'document' })
      const data = payload.data as Array<{ embedding: number[]; index: number }> | undefined
      if (!Array.isArray(data)) throw new Error('Voyage embeddings response has no data array.')
      return [...data].sort((a, b) => a.index - b.index).map((item) => item.embedding)
    },
  }
}

export function voyageRerankerProvider(options: { apiKey: string; model?: string; fetchImpl?: FetchLike }): RerankerProvider {
  const fetchImpl = options.fetchImpl ?? defaultFetch
  const model = options.model ?? 'rerank-3'
  return {
    id: `voyage-rerank:${model}`,
    async rerank(query, texts) {
      if (texts.length === 0) return []
      const payload = await postJson(fetchImpl, 'https://api.voyageai.com/v1/rerank', {
        authorization: `Bearer ${options.apiKey}`,
      }, { query, documents: [...texts], model })
      const results = (payload.results ?? []) as Array<{ index: number; relevance_score: number }>
      const scores = new Array<number>(texts.length).fill(0)
      for (const item of results) {
        if (item.index >= 0 && item.index < texts.length) scores[item.index] = item.relevance_score
      }
      return scores
    },
  }
}

/**
 * Build providers only from explicit operator configuration:
 * - CRITIQUE_EMBEDDING_BASE_URL + CRITIQUE_EMBEDDING_MODEL (+ optional
 *   CRITIQUE_EMBEDDING_API_KEY, CRITIQUE_RERANKER_MODEL) for a self-hosted
 *   OpenAI-compatible endpoint (Qwen3-Embedding-4B / Qwen3-Reranker-4B).
 * - VOYAGE_API_KEY for Voyage voyage-code-4 / rerank-3.
 * Neither set -> null (BM25 + SCIP only; nothing leaves the machine).
 */
export function semanticProviderFromEnv(
  environment: NodeJS.ProcessEnv = process.env,
  fetchImpl?: FetchLike,
): SemanticProviders | null {
  const baseUrl = environment.CRITIQUE_EMBEDDING_BASE_URL?.trim()
  const model = environment.CRITIQUE_EMBEDDING_MODEL?.trim()
  if (baseUrl && model) {
    const apiKey = environment.CRITIQUE_EMBEDDING_API_KEY?.trim() || undefined
    const rerankerModel = environment.CRITIQUE_RERANKER_MODEL?.trim()
    return {
      embedding: openAiCompatibleEmbeddingProvider({ baseUrl, model, apiKey, fetchImpl }),
      ...(rerankerModel ? { reranker: openAiCompatibleRerankerProvider({ baseUrl, model: rerankerModel, apiKey, fetchImpl }) } : {}),
    }
  }
  const voyageKey = environment.VOYAGE_API_KEY?.trim()
  if (voyageKey) {
    return {
      embedding: voyageEmbeddingProvider({ apiKey: voyageKey, fetchImpl }),
      reranker: voyageRerankerProvider({ apiKey: voyageKey, fetchImpl }),
    }
  }
  return null
}
