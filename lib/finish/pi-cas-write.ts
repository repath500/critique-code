import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { z } from 'zod'

import type { PiProjectedTool } from './pi-check-tool.ts'

export type CasWriteOperation = 'replace' | 'delete' | 'create'
export type CasWritePathPolicy = 'allowlist' | 'session_tree'
export type CasWriteRole = 'author' | 'repairer'

export const relativeCasWritePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.includes('\0') && !value.includes('\r') && !value.includes('\n')
    && !value.startsWith('/') && !value.startsWith('\\')
    && !/^[A-Za-z]:[\\/]/.test(value) && !value.split(/[\\/]/).includes('..'),
  'Expected a repository-relative write path without parent traversal.',
)

const digestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/)

export type CasWriteResult = {
  path: string
  operation: CasWriteOperation
  previous_digest: `sha256:${string}` | null
  resulting_digest: `sha256:${string}` | null
  bytes_written: number
}

export type PiRepairWriteResult = {
  path: string
  operation: 'replace' | 'delete'
  previous_digest: `sha256:${string}` | null
  resulting_digest: `sha256:${string}` | null
  bytes_written: number
}

export type PiAuthorWriteResult = CasWriteResult

const patchHunkSchema = z.object({
  old: z.string().min(1).max(256 * 1_024),
  replacement: z.string().max(512 * 1_024),
  occurrence: z.number().int().nonnegative().max(10_000).optional(),
}).strict()

export const piAuthorPatchInputSchema = z.object({
  path: relativeCasWritePathSchema,
  expected_digest: digestSchema,
  hunks: z.array(patchHunkSchema).min(1).max(64),
}).strict()

export const piAuthorPatchInputJsonSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 1_024 },
    expected_digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
    hunks: {
      type: 'array',
      minItems: 1,
      maxItems: 64,
      items: {
        type: 'object',
        properties: {
          old: { type: 'string', minLength: 1, maxLength: 256 * 1_024 },
          replacement: { type: 'string', maxLength: 512 * 1_024 },
          occurrence: { type: 'integer', minimum: 0, maximum: 10_000 },
        },
        required: ['old', 'replacement'],
        additionalProperties: false,
      },
    },
  },
  required: ['path', 'expected_digest', 'hunks'],
  additionalProperties: false,
} as const

export type CasWriteProjectionOptions = {
  workspace_root: string
  path_policy: CasWritePathPolicy
  allowed_paths?: readonly string[]
  operations: readonly CasWriteOperation[]
  mkdir: boolean
  max_writes?: number
  max_bytes_per_write?: number
  role: CasWriteRole
}

function writeLabel(role: CasWriteRole): string {
  return role === 'author' ? 'author' : 'repair'
}

function createCasWriteInputSchema(operations: readonly CasWriteOperation[], role: CasWriteRole) {
  const authorCreate = operations.includes('create')
  return z.object({
    path: relativeCasWritePathSchema,
    operation: z.enum(operations as [CasWriteOperation, ...CasWriteOperation[]]),
    expected_digest: digestSchema.optional(),
    expected_absent: z.boolean().default(false),
    content: z.string().max(2 * 1_024 * 1_024).optional(),
  }).strict().superRefine((value, context) => {
    if ((value.expected_digest ? 1 : 0) + (value.expected_absent ? 1 : 0) !== 1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expected_digest'],
        message: `A ${writeLabel(role)} write requires exactly one current-state precondition.`,
      })
    }
    if (value.operation === 'replace' && value.content === undefined) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['content'], message: 'Replacement writes require complete file content.' })
    }
    if (authorCreate && value.operation === 'replace' && value.expected_absent) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['expected_absent'], message: 'Replacement writes require the current-content digest.' })
    }
    if (value.operation === 'create' && !value.expected_absent) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['expected_absent'], message: 'Create writes require the target to be absent.' })
    }
    if (value.operation === 'create' && value.content === undefined) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['content'], message: 'Create writes require complete file content.' })
    }
    if (value.operation === 'delete' && value.content !== undefined) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['content'], message: 'Delete writes cannot carry file content.' })
    }
    if (value.operation === 'delete' && value.expected_absent) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['expected_absent'], message: 'Deleting an absent file is not a valid repair mutation.' })
    }
  })
}

export const piRepairWriteInputSchema = createCasWriteInputSchema(['replace', 'delete'], 'repairer')
export const piAuthorWriteInputSchema = createCasWriteInputSchema(['replace', 'delete', 'create'], 'author')

export const piRepairWriteInputJsonSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 1_024 },
    operation: { type: 'string', enum: ['replace', 'delete'] },
    expected_digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
    expected_absent: { type: 'boolean' },
    content: { type: 'string', maxLength: 2 * 1_024 * 1_024 },
  },
  required: ['path', 'operation'],
  additionalProperties: false,
} as const

export const piAuthorWriteInputJsonSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 1_024 },
    operation: { type: 'string', enum: ['replace', 'delete', 'create'] },
    expected_digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
    expected_absent: { type: 'boolean' },
    content: { type: 'string', maxLength: 2 * 1_024 * 1_024 },
  },
  required: ['path', 'operation'],
  additionalProperties: false,
} as const

function digest(bytes: Buffer | string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

function lineCount(bytes: Buffer): number {
  if (bytes.byteLength === 0) return 0
  let lines = 0
  for (const byte of bytes) if (byte === 0x0a) lines += 1
  if (bytes[bytes.byteLength - 1] !== 0x0a) lines += 1
  return lines
}

function nested(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

function ioCode(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
}

function defaultAuthorCreatePrecondition(raw: unknown, role: CasWriteRole): unknown {
  if (role !== 'author' || !raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const row = raw as Record<string, unknown>
  if (row.operation !== 'create') return raw
  if (row.expected_absent !== undefined || row.expected_digest !== undefined) return raw
  return { ...row, expected_absent: true }
}

function writeSchemaFailure(role: CasWriteRole, error: unknown): Error {
  if (error instanceof z.ZodError) {
    const parts = error.issues.slice(0, 6).map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'input'
      return `${path} ${issue.message}`
    })
    const extra = error.issues.length > 6 ? ` (+${error.issues.length - 6} more)` : ''
    return new Error(`Pi ${writeLabel(role)} write failed: ${parts.join('; ')}${extra}`)
  }
  return error instanceof Error ? error : new Error(String(error))
}

function patchSchemaFailure(error: unknown): Error {
  if (error instanceof z.ZodError) {
    const parts = error.issues.slice(0, 6).map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'input'
      return `${path} ${issue.message}`
    })
    const extra = error.issues.length > 6 ? ` (+${error.issues.length - 6} more)` : ''
    return new Error(`Pi author patch failed: ${parts.join('; ')}${extra}`)
  }
  return error instanceof Error ? error : new Error(String(error))
}

type ResolvedTarget = { parent: string; target: string }

const targetLocks = new Map<string, Promise<void>>()

async function withTargetLock<T>(target: string, work: () => Promise<T>): Promise<T> {
  const prior = targetLocks.get(target) ?? Promise.resolve()
  let release: (() => void) | undefined
  const current = new Promise<void>((resolveLock) => { release = resolveLock })
  const queued = prior.then(() => current)
  targetLocks.set(target, queued)
  await prior
  try {
    return await work()
  } finally {
    release!()
    if (targetLocks.get(target) === queued) targetLocks.delete(target)
  }
}

function hunkLocations(content: string, needle: string): number[] {
  const locations: number[] = []
  let from = 0
  while (from <= content.length) {
    const location = content.indexOf(needle, from)
    if (location < 0) return locations
    locations.push(location)
    from = location + 1
  }
  return locations
}

/**
 * Exact-file compare-and-swap write Implementation. Path policy, allowed
 * operations, and parent-directory creation are projection-specific; the
 * mutation itself is always a digest/absence precondition plus atomic rename.
 */
export class PiCasWriteProjection {
  readonly #workspaceRoot: string
  readonly #pathPolicy: CasWritePathPolicy
  readonly #allowedPaths: ReadonlySet<string>
  readonly #mkdir: boolean
  readonly #maxWrites: number
  readonly #maxBytesPerWrite: number
  readonly #role: CasWriteRole
  readonly #schema: ReturnType<typeof createCasWriteInputSchema>
  #writes = 0

  constructor(options: CasWriteProjectionOptions) {
    if (!isAbsolute(options.workspace_root)) throw new Error(`Pi ${writeLabel(options.role)} workspace root must be absolute.`)
    const parsedPaths = (options.allowed_paths ?? []).map((path) => relativeCasWritePathSchema.parse(path))
    if (options.path_policy === 'allowlist' && parsedPaths.length === 0) {
      throw new Error(`Pi ${writeLabel(options.role)} writes require an explicit non-empty path allowlist.`)
    }
    this.#workspaceRoot = resolve(options.workspace_root)
    this.#pathPolicy = options.path_policy
    this.#allowedPaths = new Set(parsedPaths)
    this.#mkdir = options.mkdir
    this.#maxWrites = Math.max(1, Math.min(options.max_writes ?? 40, 200))
    this.#maxBytesPerWrite = Math.max(1_024, Math.min(options.max_bytes_per_write ?? 2 * 1_024 * 1_024, 8 * 1_024 * 1_024))
    this.#role = options.role
    this.#schema = createCasWriteInputSchema(options.operations, options.role)
  }

  async execute(rawInput: unknown): Promise<CasWriteResult> {
    let input: z.infer<ReturnType<typeof createCasWriteInputSchema>>
    try {
      input = this.#schema.parse(defaultAuthorCreatePrecondition(rawInput, this.#role))
    } catch (error) {
      throw writeSchemaFailure(this.#role, error)
    }
    this.#assertPathAllowed(input.path)
    const location = await this.#resolveTarget(input.path, this.#mkdir && input.operation === 'create')
    return withTargetLock(location.target, async () => {
      if (this.#writes >= this.#maxWrites) throw new Error(`Pi ${writeLabel(this.#role)} write budget is exhausted.`)
      const previous = await this.#readExisting(location.target)
      const previousDigest = previous ? digest(previous) : null
      if (input.expected_absent && previous) {
        throw new Error(
          `Pi ${writeLabel(this.#role)} write precondition failed: target now exists`
          + ` (current ${previousDigest ?? 'absent'}; ${lineCount(previous)} line(s)).`,
        )
      }
      if (input.expected_digest && previousDigest !== input.expected_digest) {
        throw new Error(
          `Pi ${writeLabel(this.#role)} write precondition failed: target content changed`
          + ` (expected ${input.expected_digest}, current ${previousDigest ?? 'absent'}; ${previous ? lineCount(previous) : 0} line(s)).`,
        )
      }

      if (input.operation === 'delete') {
        await unlink(location.target)
        this.#writes += 1
        return { path: input.path, operation: input.operation, previous_digest: previousDigest, resulting_digest: null, bytes_written: 0 }
      }
      const bytes = Buffer.from(input.content!, 'utf8')
      if (bytes.byteLength > this.#maxBytesPerWrite) throw new Error(`Pi ${writeLabel(this.#role)} write exceeds ${this.#maxBytesPerWrite} bytes.`)
      const temporary = resolve(location.parent, `.critique-write-${randomUUID()}.tmp`)
      try {
        await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' })
        await rename(temporary, location.target)
      } catch (error) {
        await unlink(temporary).catch(() => undefined)
        throw error
      }
      this.#writes += 1
      return {
        path: input.path,
        operation: input.operation,
        previous_digest: previousDigest,
        resulting_digest: digest(bytes),
        bytes_written: bytes.byteLength,
      }
    })
  }

  async patch(rawInput: unknown): Promise<CasWriteResult> {
    if (this.#role !== 'author') throw new Error('Pi repair mutations do not support author patch semantics.')
    let input: z.infer<typeof piAuthorPatchInputSchema>
    try {
      input = piAuthorPatchInputSchema.parse(rawInput)
    } catch (error) {
      throw patchSchemaFailure(error)
    }
    this.#assertPathAllowed(input.path)
    const location = await this.#resolveTarget(input.path, false)
    const previous = await this.#readExisting(location.target)
    const currentDigest = previous ? digest(previous) : null
    if (!previous || currentDigest !== input.expected_digest) {
      throw new Error(
        'Pi author patch precondition failed: target content changed'
        + ` (expected ${input.expected_digest}, current ${currentDigest ?? 'absent'}; ${previous ? lineCount(previous) : 0} line(s)).`,
      )
    }
    let content: string
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(previous)
    } catch {
      throw new Error('Pi author patch requires a UTF-8 text file.')
    }
    for (const [index, hunk] of input.hunks.entries()) {
      if (hunk.old === hunk.replacement) throw new Error(`Pi author patch hunk ${index + 1} does not change the file.`)
      const locations = hunkLocations(content, hunk.old)
      const locationIndex = hunk.occurrence ?? (locations.length === 1 ? 0 : -1)
      if (locationIndex < 0 || locationIndex >= locations.length) {
        if (locations.length > 1 && hunk.occurrence === undefined) {
          throw new Error(`Pi author patch hunk ${index + 1} matches ${locations.length} locations; supply occurrence.`)
        }
        throw new Error(`Pi author patch hunk ${index + 1} did not match the requested occurrence.`)
      }
      const locationIndexInContent = locations[locationIndex]!
      content = `${content.slice(0, locationIndexInContent)}${hunk.replacement}${content.slice(locationIndexInContent + hunk.old.length)}`
    }
    return this.execute({
      path: input.path,
      operation: 'replace',
      expected_digest: input.expected_digest,
      content,
    })
  }

  #assertPathAllowed(path: string): void {
    if (this.#pathPolicy === 'allowlist' && !this.#allowedPaths.has(path)) {
      throw new Error(`Pi ${writeLabel(this.#role)} path policy does not include ${path}.`)
    }
  }

  async #resolveTarget(relativePath: string, createParents: boolean): Promise<ResolvedTarget> {
    const root = await realpath(this.#workspaceRoot)
    if (createParents) await this.#ensureParents(root, relativePath)
    const parent = await realpath(dirname(resolve(root, relativePath)))
    if (!nested(root, parent)) throw new Error(`Pi ${writeLabel(this.#role)} write parent escapes the allocated workspace.`)
    const target = resolve(parent, relativePath.split(/[\\/]/).at(-1)!)
    if (!nested(root, target)) throw new Error(`Pi ${writeLabel(this.#role)} write target escapes the allocated workspace.`)
    return { parent, target }
  }

  async #readExisting(target: string): Promise<Buffer | undefined> {
    try {
      const metadata = await lstat(target)
      if (metadata.isSymbolicLink() || !metadata.isFile()) throw new Error(`Pi ${writeLabel(this.#role)} target must be a regular non-symlink file.`)
      return readFile(target)
    } catch (error) {
      if (ioCode(error) !== 'ENOENT') throw error
      return undefined
    }
  }

  async #ensureParents(root: string, relativePath: string): Promise<void> {
    const segments = relativePath.split(/[\\/]/).filter((part) => part.length > 0 && part !== '.')
    const parentSegments = segments.slice(0, -1)
    let current = root
    for (const segment of parentSegments) {
      const next = resolve(current, segment)
      if (!nested(root, next)) throw new Error(`Pi ${writeLabel(this.#role)} write parent escapes the allocated workspace.`)
      try {
        const metadata = await lstat(next)
        if (metadata.isSymbolicLink()) throw new Error(`Pi ${writeLabel(this.#role)} target must be a regular non-symlink file.`)
        if (!metadata.isDirectory()) throw new Error(`Pi ${writeLabel(this.#role)} write parent must be a directory.`)
        current = await realpath(next)
        if (!nested(root, current)) throw new Error(`Pi ${writeLabel(this.#role)} write parent escapes the allocated workspace.`)
      } catch (error) {
        if (ioCode(error) !== 'ENOENT') throw error
        await mkdir(next, { mode: 0o700 })
        current = next
      }
    }
  }
}

export class PiAuthorWriteProjection {
  readonly #projection: PiCasWriteProjection

  constructor(options: {
    workspace_root: string
    max_writes?: number
    max_bytes_per_write?: number
  }) {
    this.#projection = new PiCasWriteProjection({
      workspace_root: options.workspace_root,
      path_policy: 'session_tree',
      operations: ['replace', 'delete', 'create'],
      mkdir: true,
      max_writes: options.max_writes,
      max_bytes_per_write: options.max_bytes_per_write,
      role: 'author',
    })
  }

  execute(rawInput: unknown): Promise<PiAuthorWriteResult> {
    return this.#projection.execute(rawInput)
  }

  patch(rawInput: unknown): Promise<PiAuthorWriteResult> {
    return this.#projection.patch(rawInput)
  }
}

export function createPiAuthorWriteProjectedTool(projection: PiAuthorWriteProjection): PiProjectedTool {
  return {
    name: 'critique_write_file',
    label: 'Write session file',
    description: 'Atomically create, replace, or delete one repository-relative file using a current-content digest or absence precondition. Create may make missing parent directories inside the workspace. Supply complete file content.',
    effect: 'write',
    input_schema: piAuthorWriteInputJsonSchema,
    execute: (input) => projection.execute(input),
  }
}

export function createPiAuthorPatchProjectedTool(projection: PiAuthorWriteProjection): PiProjectedTool {
  return {
    name: 'critique_patch',
    label: 'Patch session file',
    description: 'Atomically apply one or more exact text hunks to an existing UTF-8 repository file. Supply its current digest. Each hunk must match exactly once, or specify the zero-based occurrence when the anchor repeats.',
    effect: 'write',
    input_schema: piAuthorPatchInputJsonSchema,
    execute: (input) => projection.patch(input),
  }
}
