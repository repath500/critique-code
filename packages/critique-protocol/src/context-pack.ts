import { z } from 'zod'

import { critiqueDigestSchema } from './agent-protocol.js'
import { reviewLensSchema } from './review-controller.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const relativePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.includes('\0') && !value.includes('\r') && !value.includes('\n')
    && !value.startsWith('/') && !value.startsWith('\\')
    && !/^[A-Za-z]:[\\/]/.test(value) && !value.split(/[\\/]/).includes('..'),
  'Expected a repository-relative path without parent traversal.',
)

export const contextPackSectionSchema = z.object({
  section_id: z.string().regex(/^ctxs_[a-f0-9]{24}$/),
  path: relativePathSchema,
  start_line: z.number().int().positive(),
  end_line: z.number().int().positive(),
  reason: z.enum(['changed_region', 'changed_file', 'caller', 'callee', 'test', 'dependency', 'dependent']),
  /** Provenance of the candidate selection; absent means heuristic graph walk. */
  source: z.enum(['heuristic', 'scip', 'bm25', 'semantic']).optional(),
  priority: z.number().int().min(1).max(1_000),
  source_digest: critiqueDigestSchema,
  content: z.string().max(2 * 1_024 * 1_024),
  content_digest: critiqueDigestSchema,
  content_bytes: z.number().int().nonnegative().max(2 * 1_024 * 1_024),
  redacted: z.boolean(),
  egress_decision_id: z.string().regex(/^egr_[a-f0-9]{24}$/),
}).strict().refine((value) => value.end_line >= value.start_line, {
  path: ['end_line'], message: 'Context Pack section end cannot precede its start.',
})

export const contextPackSchema = z.object({
  schema_version: z.literal('critique.context-pack.v1'),
  context_pack_id: z.string().regex(/^ctx_[a-f0-9]{24}$/),
  repository_state_digest: critiqueDigestSchema,
  intelligence_snapshot_digest: critiqueDigestSchema,
  role: z.enum(['critic', 'specialist', 'repairer', 'verifier']),
  lens: reviewLensSchema.optional(),
  budget: z.object({
    limit_bytes: z.number().int().positive().max(8 * 1_024 * 1_024),
    used_bytes: z.number().int().nonnegative().max(8 * 1_024 * 1_024),
    remaining_bytes: z.number().int().nonnegative().max(8 * 1_024 * 1_024),
  }).strict(),
  sections: z.array(contextPackSectionSchema).max(200),
  omitted: z.array(z.object({ path: relativePathSchema, reason: boundedText(1_000) }).strict()).max(1_000),
  limitations: z.array(boundedText(2_000)).max(100),
  compiled_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const identities = value.sections.map((item) => `${item.path}:${item.start_line}:${item.end_line}`)
  if (new Set(identities).size !== identities.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['sections'], message: 'Context Pack source ranges must be unique.' })
  }
  const used = value.sections.reduce((sum, section) => sum + section.content_bytes, 0)
  if (used !== value.budget.used_bytes || value.budget.remaining_bytes !== value.budget.limit_bytes - used || used > value.budget.limit_bytes) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['budget'], message: 'Context Pack budget must equal retained section bytes.' })
  }
  if (value.role === 'specialist' && !value.lens) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['lens'], message: 'Specialist Context Packs require an assigned lens.' })
  }
  if (value.role !== 'specialist' && value.lens) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['lens'], message: 'Only Specialist Context Packs carry a lens.' })
  }
})

export type ContextPackSection = z.infer<typeof contextPackSectionSchema>
export type ContextPack = z.infer<typeof contextPackSchema>
