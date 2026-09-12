import { z } from 'zod'

import { critiqueDigestSchema } from './agent-protocol.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const relativePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.includes('\0')
    && !value.includes('\r')
    && !value.includes('\n')
    && !value.startsWith('/')
    && !value.startsWith('\\')
    && !/^[A-Za-z]:[\\/]/.test(value)
    && !value.split(/[\\/]/).includes('..'),
  'Expected a repository-relative path without parent traversal.',
)

export const repositorySymbolSchema = z.object({
  symbol_id: z.string().regex(/^sym_[a-f0-9]{24}$/),
  name: boundedText(512),
  qualified_name: boundedText(1_024),
  kind: z.enum(['function', 'class', 'interface', 'type', 'enum', 'variable', 'method']),
  exported: z.boolean(),
  start_line: z.number().int().positive(),
  end_line: z.number().int().positive(),
}).strict().refine((value) => value.end_line >= value.start_line, {
  path: ['end_line'], message: 'Symbol end line must not precede its start line.',
})

export const repositoryImportBindingSchema = z.object({
  imported: boundedText(512),
  local: boundedText(512),
}).strict()

export const repositoryImportSchema = z.object({
  kind: z.enum(['import', 'reexport', 'require', 'dynamic']),
  specifier: boundedText(1_024),
  line: z.number().int().positive(),
  bindings: z.array(repositoryImportBindingSchema).max(1_000).default([]),
}).strict()

export const repositoryCallSchema = z.object({
  callee: boundedText(1_024),
  line: z.number().int().positive(),
}).strict()

export const repositoryIntelligenceFileSchema = z.object({
  path: relativePathSchema,
  content_digest: critiqueDigestSchema,
  bytes: z.number().int().nonnegative().max(20_000_000),
  language: boundedText(64),
  parser_id: boundedText(128),
  symbols: z.array(repositorySymbolSchema).max(10_000),
  imports: z.array(repositoryImportSchema).max(10_000),
  calls: z.array(repositoryCallSchema).max(50_000),
  is_test: z.boolean(),
}).strict()

export const repositoryIntelligenceSnapshotSchema = z.object({
  schema_version: z.literal('critique.repository-intelligence.v1'),
  repository_key: z.string().regex(/^repo_[a-f0-9]{24}$/),
  state_digest: critiqueDigestSchema,
  snapshot_digest: critiqueDigestSchema,
  files: z.array(repositoryIntelligenceFileSchema).max(100_000),
  build: z.object({
    parsed_files: z.number().int().nonnegative(),
    reused_files: z.number().int().nonnegative(),
    removed_files: z.number().int().nonnegative(),
    skipped_files: z.number().int().nonnegative(),
    indexed_bytes: z.number().int().nonnegative(),
    limitations: z.array(boundedText(2_000)).max(100).default([]),
  }).strict(),
  built_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.build.parsed_files + value.build.reused_files !== value.files.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['build'],
      message: 'Parsed and reused file counts must equal indexed files.',
    })
  }
})

export type RepositorySymbol = z.infer<typeof repositorySymbolSchema>
export type RepositoryImportBinding = z.infer<typeof repositoryImportBindingSchema>
export type RepositoryImport = z.infer<typeof repositoryImportSchema>
export type RepositoryCall = z.infer<typeof repositoryCallSchema>
export type RepositoryIntelligenceFile = z.infer<typeof repositoryIntelligenceFileSchema>
export type RepositoryIntelligenceSnapshot = z.infer<typeof repositoryIntelligenceSnapshotSchema>
