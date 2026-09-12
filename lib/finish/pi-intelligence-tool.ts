import { z } from 'zod'

import type { RepositoryIntelligenceSnapshot } from '@critique/protocol'
import type { PiProjectedTool, PiKernelRole } from './pi-check-tool.ts'
import { RepositoryIntelligenceQueries } from './repository-intelligence-query.ts'

const queryKindSchema = z.enum([
  'symbol_definition',
  'symbol_references',
  'callers',
  'callees',
  'tests_for_symbol',
  'dependency_neighborhood',
  'changed_public_symbols',
])

export const piIntelligenceToolInputSchema = z.object({
  query: queryKindSchema,
  name: z.string().trim().min(1).max(512).optional(),
  symbol_id: z.string().regex(/^sym_[a-f0-9]{24}$/).optional(),
  path: z.string().trim().min(1).max(1_024).optional(),
  paths: z.array(z.string().trim().min(1).max(1_024)).max(500).optional(),
  depth: z.number().int().min(1).max(5).optional(),
}).strict().superRefine((value, context) => {
  if (value.query === 'symbol_definition' && !value.name) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['name'], message: 'Symbol definition requires a name.' })
  }
  if (['symbol_references', 'callers', 'callees', 'tests_for_symbol'].includes(value.query) && !value.symbol_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['symbol_id'], message: `${value.query} requires a symbol ID.` })
  }
  if (value.query === 'dependency_neighborhood' && !value.path) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: 'Dependency neighborhood requires a path.' })
  }
  if (value.query === 'changed_public_symbols' && (!value.paths || value.paths.length === 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['paths'], message: 'Changed public symbols requires paths.' })
  }
})

export const piIntelligenceToolInputJsonSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', enum: queryKindSchema.options },
    name: { type: 'string', minLength: 1, maxLength: 512 },
    symbol_id: { type: 'string', pattern: '^sym_[a-f0-9]{24}$' },
    path: { type: 'string', minLength: 1, maxLength: 1_024 },
    paths: { type: 'array', maxItems: 500, items: { type: 'string', minLength: 1, maxLength: 1_024 } },
    depth: { type: 'integer', minimum: 1, maximum: 5 },
  },
  required: ['query'],
  additionalProperties: false,
} as const

export type PiIntelligenceToolOptions = {
  role: PiKernelRole
  snapshot: RepositoryIntelligenceSnapshot
  max_requests?: number
  max_results?: number
}

/** Read-only Pi projection of bounded, named Repository Intelligence queries. */
export class PiIntelligenceToolProjection {
  readonly #queries: RepositoryIntelligenceQueries
  readonly #snapshotDigest: string
  readonly #maxRequests: number
  readonly #maxResults: number
  readonly #role: PiKernelRole
  #requests = 0

  constructor(options: PiIntelligenceToolOptions) {
    this.#queries = new RepositoryIntelligenceQueries(options.snapshot)
    this.#snapshotDigest = options.snapshot.snapshot_digest
    this.#maxRequests = Math.max(1, Math.min(options.max_requests ?? 100, 1_000))
    this.#maxResults = Math.max(1, Math.min(options.max_results ?? 100, 500))
    this.#role = options.role
  }

  execute(rawInput: unknown): unknown {
    if (this.#requests >= this.#maxRequests) throw new Error(`Pi ${this.#role} Repository Intelligence budget is exhausted.`)
    const input = piIntelligenceToolInputSchema.parse(rawInput)
    this.#requests += 1
    let results: unknown
    if (input.query === 'symbol_definition') results = this.#queries.definitions(input.name!)
    else if (input.query === 'dependency_neighborhood') results = this.#queries.dependencyNeighborhood(input.path!, input.depth)
    else if (input.query === 'changed_public_symbols') results = this.#queries.changedPublicSymbols(input.paths!)
    else {
      const symbol = this.#queries.symbol(input.symbol_id!)
      if (!symbol) throw new Error(`Repository Intelligence has no symbol ${input.symbol_id}.`)
      if (input.query === 'symbol_references') results = this.#queries.references(symbol)
      else if (input.query === 'callers') results = this.#queries.callers(symbol)
      else if (input.query === 'callees') results = this.#queries.callees(symbol)
      else results = this.#queries.testsForSymbol(symbol)
    }
    const truncated = Array.isArray(results) && results.length > this.#maxResults
    if (Array.isArray(results)) results = results.slice(0, this.#maxResults)
    return {
      snapshot_digest: this.#snapshotDigest,
      query: input.query,
      results,
      truncated,
    }
  }
}

export function createPiIntelligenceProjectedTool(projection: PiIntelligenceToolProjection): PiProjectedTool {
  return {
    name: 'critique_intelligence',
    label: 'Query repository intelligence',
    description: [
      'Query the controller-owned repository graph through one named bounded operation.',
      'Use symbol IDs returned by symbol_definition for reference, caller, callee, and test queries.',
      'No arbitrary graph language or source content is available.',
    ].join(' '),
    effect: 'read',
    input_schema: piIntelligenceToolInputJsonSchema,
    execute: async (input) => projection.execute(input),
  }
}
