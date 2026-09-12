import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { z } from 'zod'

import type { StateRef } from '@critique/protocol'
import type { EgressController } from './egress-controller.ts'
import type { PiProjectedTool, PiKernelRole } from './pi-check-tool.ts'

const relativeSourcePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.includes('\0')
    && !value.includes('\r')
    && !value.includes('\n')
    && !value.startsWith('/')
    && !value.startsWith('\\')
    && !/^[A-Za-z]:[\\/]/.test(value)
    && !value.split(/[\\/]/).includes('..'),
  'Expected a repository-relative source path without parent traversal.',
)

export const piSourceReadInputSchema = z.object({
  path: relativeSourcePathSchema,
  start_line: z.number().int().min(1).default(1),
  end_line: z.number().int().min(1).optional(),
}).strict().superRefine((value, context) => {
  if (value.end_line !== undefined && value.end_line < value.start_line) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['end_line'], message: 'end_line cannot precede start_line.' })
  }
})

export const piSourceReadInputJsonSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 1_024 },
    start_line: { type: 'integer', minimum: 1 },
    end_line: { type: 'integer', minimum: 1 },
  },
  required: ['path'],
  additionalProperties: false,
} as const

export type SourceReadRequest = {
  workspace_root: string
  path: string
  start_line: number
  end_line: number
  max_bytes: number
  expected_digest?: `sha256:${string}`
}

export type SourceReadResult = {
  path: string
  start_line: number
  end_line: number
  total_lines: number
  content: string
  file_digest: `sha256:${string}`
  truncated: boolean
  redacted: boolean
  egress_decision_id: string
}

export type RawSourceReadResult = Omit<SourceReadResult, 'redacted' | 'egress_decision_id'>

export interface SourceReadAdapter {
  read(request: SourceReadRequest): Promise<RawSourceReadResult>
}

function nestedPath(root: string, candidate: string): boolean {
  const nested = relative(root, candidate)
  return nested === '' || (nested !== '..' && !nested.startsWith(`..${sep}`) && !isAbsolute(nested))
}

function digest(value: Buffer): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function expectedDigest(value: string | undefined): `sha256:${string}` | undefined {
  if (value === undefined) return undefined
  if (!/^sha256:[a-f0-9]{64}$/.test(value)) throw new Error('Repository state contains an invalid relevant-file digest.')
  return value as `sha256:${string}`
}

/** Portable source Adapter. Remote workspaces can provide the same Interface. */
export class PortableSourceReadAdapter implements SourceReadAdapter {
  async read(request: SourceReadRequest): Promise<RawSourceReadResult> {
    const root = await realpath(request.workspace_root)
    const source = await realpath(resolve(root, request.path))
    if (!nestedPath(root, source)) throw new Error('Source read path escapes the allocated workspace.')
    const metadata = await stat(source)
    if (!metadata.isFile()) throw new Error('Source read target is not a regular file.')
    if (metadata.size > request.max_bytes) throw new Error(`Source file exceeds the ${request.max_bytes}-byte read limit.`)
    const bytes = await readFile(source)
    if (bytes.includes(0)) throw new Error('Binary files are unavailable to Pi source reads.')
    const fileDigest = digest(bytes)
    if (request.expected_digest && request.expected_digest !== fileDigest) {
      throw new Error('Source file changed after repository state capture.')
    }
    const lines = bytes.toString('utf8').split(/\r?\n/)
    const start = Math.min(request.start_line, Math.max(lines.length, 1))
    const requestedEnd = Math.min(request.end_line, lines.length)
    const end = Math.max(start, requestedEnd)
    const selected = lines.slice(start - 1, end).map((line, offset) => `${start + offset}: ${line}`).join('\n')
    return {
      path: request.path,
      start_line: start,
      end_line: end,
      total_lines: lines.length,
      content: selected,
      file_digest: fileDigest,
      truncated: end < lines.length,
    }
  }
}

export type PiSourceToolProjectionOptions = {
  role: PiKernelRole
  workspace_root: string
  /** A static state remains supported for embedders; the local author passes
   * `get_state` so reads are checked against the same live boundary epoch as
   * checks and mutations. */
  state?: StateRef
  get_state?: () => StateRef | undefined
  adapter: SourceReadAdapter
  egress: EgressController
  allowed_path_prefixes?: readonly string[]
  max_reads?: number
  max_lines_per_read?: number
  max_file_bytes?: number
}

function pathAllowed(path: string, prefixes: readonly string[]): boolean {
  if (prefixes.length === 0) return true
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix.replace(/\/$/, '')}/`))
}

/** Bounded, state-aware source projection used instead of Pi's built-in read. */
export class PiSourceToolProjection {
  readonly #options: PiSourceToolProjectionOptions
  readonly #maxReads: number
  readonly #maxLines: number
  readonly #maxFileBytes: number
  #reads = 0

  constructor(options: PiSourceToolProjectionOptions) {
    if (!isAbsolute(options.workspace_root)) throw new Error('Pi source workspace root must be absolute.')
    this.#options = options
    this.#maxReads = Math.max(1, Math.min(options.max_reads ?? 100, 1_000))
    this.#maxLines = Math.max(1, Math.min(options.max_lines_per_read ?? 400, 2_000))
    this.#maxFileBytes = Math.max(1_024, Math.min(options.max_file_bytes ?? 512_000, 8_000_000))
  }

  async execute(rawInput: unknown): Promise<SourceReadResult> {
    if (this.#reads >= this.#maxReads) throw new Error(`Pi ${this.#options.role} source-read budget is exhausted.`)
    const input = piSourceReadInputSchema.parse(rawInput)
    if (!pathAllowed(input.path, this.#options.allowed_path_prefixes ?? [])) {
      throw new Error(`Pi ${this.#options.role} source scope does not include ${input.path}.`)
    }
    const endLine = input.end_line ?? input.start_line + this.#maxLines - 1
    if (endLine - input.start_line + 1 > this.#maxLines) {
      throw new Error(`Pi source reads are limited to ${this.#maxLines} lines per request.`)
    }
    this.#reads += 1
    const state = this.#options.get_state?.() ?? this.#options.state
    if (!state) throw new Error('Pi source read requires a captured workspace state.')
    const source = await this.#options.adapter.read({
      workspace_root: this.#options.workspace_root,
      path: input.path,
      start_line: input.start_line,
      end_line: endLine,
      max_bytes: this.#maxFileBytes,
      expected_digest: expectedDigest(state.relevant_file_digests[input.path]),
    })
    const release = await this.#options.egress.release({
      kind: 'source_context',
      path: input.path,
      content: source.content,
    })
    if (release.content === undefined) {
      throw new Error(`Source egress was denied: ${release.decision.outcome}.`)
    }
    return {
      ...source,
      content: release.content,
      redacted: release.decision.outcome === 'redacted',
      egress_decision_id: release.decision.decision_id,
    }
  }
}

export function createPiSourceProjectedTool(projection: PiSourceToolProjection): PiProjectedTool {
  return {
    name: 'critique_read_source',
    label: 'Read bounded source',
    description: 'Read one bounded line range from an allowed repository file. Returned source is redacted and content-digested.',
    effect: 'read',
    input_schema: piSourceReadInputJsonSchema,
    execute: (input) => projection.execute(input),
  }
}
