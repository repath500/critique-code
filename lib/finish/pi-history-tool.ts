import { z } from 'zod'

import type { PiProjectedTool, PiKernelRole } from './pi-check-tool.ts'

export type ReviewHistoryCommit = {
  commit: string
  subject: string
  authored_at?: string
  author?: string
  paths?: readonly string[]
  reverted?: boolean
}

export type ReviewHistoryRevert = {
  revert_commit: string
  reverted_commit: string
  subject: string
  paths: readonly string[]
  reverted_at?: string
  reason?: string
}

export type ReviewHistoryCoChange = {
  path: string
  count: number
  last_changed_at?: string
  commits?: readonly string[]
}

export type ReviewKnowledgeBaseEntry = {
  entry_id: string
  kind: 'invariant' | 'risk_area' | 'dismissal_note'
  summary: string
  paths?: readonly string[]
  symbols?: readonly string[]
  recorded_at?: string
  source_commit?: string
}

type MaybePromise<T> = T | Promise<T>

/** Read-only, bounded historical context. Nothing returned here is verified evidence. */
export interface ReviewHistoryToolBackend {
  recent_commits(request: { path: string; limit: number }): MaybePromise<readonly ReviewHistoryCommit[]>
  revert_history(request: { paths?: readonly string[]; limit: number }): MaybePromise<readonly ReviewHistoryRevert[]>
  co_changed_files(request: { path: string; limit: number }): MaybePromise<readonly ReviewHistoryCoChange[]>
  knowledge_base_lookup(request: {
    paths?: readonly string[]
    symbols?: readonly string[]
    limit: number
  }): MaybePromise<readonly ReviewKnowledgeBaseEntry[]>
}

const historyQueryKindSchema = z.enum([
  'recent_commits',
  'revert_history',
  'co_changed_files',
  'knowledge_base_lookup',
])

export const piHistoryToolInputSchema = z.object({
  query: historyQueryKindSchema,
  path: z.string().trim().min(1).max(1_024).optional(),
  paths: z.array(z.string().trim().min(1).max(1_024)).min(1).max(500).optional(),
  symbols: z.array(z.string().trim().min(1).max(512)).min(1).max(500).optional(),
  limit: z.number().int().min(1).max(500).optional(),
}).strict().superRefine((value, context) => {
  if (['recent_commits', 'co_changed_files'].includes(value.query) && !value.path) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: `${value.query} requires a path.` })
  }
  if (value.query === 'knowledge_base_lookup' && !value.paths && !value.symbols) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['paths'], message: 'Knowledge base lookup requires paths or symbols.' })
  }
})

export const piHistoryToolInputJsonSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', enum: historyQueryKindSchema.options },
    path: { type: 'string', minLength: 1, maxLength: 1_024 },
    paths: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'string', minLength: 1, maxLength: 1_024 } },
    symbols: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'string', minLength: 1, maxLength: 512 } },
    limit: { type: 'integer', minimum: 1, maximum: 500 },
  },
  required: ['query'],
  additionalProperties: false,
} as const

export type PiHistoryToolOptions = {
  role: PiKernelRole
  backend: ReviewHistoryToolBackend
  max_requests?: number
  max_results?: number
}

/** Read-only Pi projection of bounded review history and knowledge-base lookups. */
export class PiHistoryToolProjection {
  readonly #backend: ReviewHistoryToolBackend
  readonly #maxRequests: number
  readonly #maxResults: number
  readonly #role: PiKernelRole
  #requests = 0

  constructor(options: PiHistoryToolOptions) {
    this.#backend = options.backend
    this.#maxRequests = Math.max(1, Math.min(options.max_requests ?? 100, 1_000))
    this.#maxResults = Math.max(1, Math.min(options.max_results ?? 100, 500))
    this.#role = options.role
  }

  async execute(rawInput: unknown): Promise<unknown> {
    if (this.#requests >= this.#maxRequests) throw new Error(`Pi ${this.#role} Review History budget is exhausted.`)
    const input = piHistoryToolInputSchema.parse(rawInput)
    this.#requests += 1
    const limit = Math.min(input.limit ?? this.#maxResults, this.#maxResults)
    let backendResults: readonly unknown[]
    if (input.query === 'recent_commits') {
      backendResults = await this.#backend.recent_commits({ path: input.path!, limit })
    } else if (input.query === 'revert_history') {
      backendResults = await this.#backend.revert_history({
        ...(input.paths !== undefined ? { paths: input.paths } : {}),
        limit,
      })
    } else if (input.query === 'co_changed_files') {
      backendResults = await this.#backend.co_changed_files({ path: input.path!, limit })
    } else {
      backendResults = await this.#backend.knowledge_base_lookup({
        ...(input.paths !== undefined ? { paths: input.paths } : {}),
        ...(input.symbols !== undefined ? { symbols: input.symbols } : {}),
        limit,
      })
    }
    if (!Array.isArray(backendResults)) {
      throw new Error('Review History backend returned malformed results.')
    }
    const truncated = backendResults.length > limit
    const results = truncated ? backendResults.slice(0, limit) : backendResults
    return {
      query: input.query,
      context_only: true,
      evidence_eligible: false,
      results,
      truncated,
      limit,
    }
  }
}

export function createPiHistoryProjectedTool(projection: PiHistoryToolProjection): PiProjectedTool {
  return {
    name: 'critique_history',
    label: 'Query bounded review history',
    description: [
      'Query historical commits, reverts, co-changed files, and the review knowledge base through one named bounded read-only operation.',
      'Results are context only and are never evidence-eligible; verify any historical claim against current source, tests, or checks.',
    ].join(' '),
    effect: 'read',
    input_schema: piHistoryToolInputJsonSchema,
    execute: (input) => projection.execute(input),
  }
}
