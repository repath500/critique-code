import { isAbsolute, resolve } from 'node:path'

import type { PiProjectedTool } from './pi-check-tool.ts'
import {
  PiCasWriteProjection,
  piRepairWriteInputJsonSchema,
  relativeCasWritePathSchema,
  type PiRepairWriteResult,
} from './pi-cas-write.ts'

export {
  piRepairWriteInputJsonSchema,
  piRepairWriteInputSchema,
  type PiRepairWriteResult,
} from './pi-cas-write.ts'

/**
 * Exact-file write Implementation for repair sessions. It deliberately has no
 * patch language, glob, directory creation, shell, or implicit overwrite. A
 * content digest/absence precondition makes every mutation compare-and-swap.
 */
export class PiRepairWriteProjection {
  readonly #projection: PiCasWriteProjection

  constructor(options: {
    workspace_root: string
    allowed_paths: readonly string[]
    max_writes?: number
    max_bytes_per_write?: number
  }) {
    this.#projection = new PiCasWriteProjection({
      workspace_root: options.workspace_root,
      path_policy: 'allowlist',
      allowed_paths: options.allowed_paths,
      operations: ['replace', 'delete'],
      mkdir: false,
      max_writes: options.max_writes,
      max_bytes_per_write: options.max_bytes_per_write,
      role: 'repairer',
    })
  }

  execute(rawInput: unknown): Promise<PiRepairWriteResult> {
    return this.#projection.execute(rawInput) as Promise<PiRepairWriteResult>
  }
}

export function createPiRepairWriteProjectedTool(projection: PiRepairWriteProjection): PiProjectedTool {
  return {
    name: 'critique_write_file',
    label: 'Write allowed repair file',
    description: 'Atomically replace or delete one explicitly allowed file using a current-content digest or absence precondition. Supply complete replacement content.',
    effect: 'write',
    input_schema: piRepairWriteInputJsonSchema,
    execute: (input) => projection.execute(input),
  }
}

type RepairWriteScope = { workspace_root: string; allowed_paths: string[] }

/**
 * Locality-preserving seam between Repair Portfolio allocation and the global
 * Pi session tool factory. A scope exists only for one active repair lease.
 */
export class PiRepairWriteScopeRegistry {
  readonly #scopes = new Map<string, RepairWriteScope>()

  bind(input: { workspace_id: string; workspace_root: string; allowed_paths: readonly string[] }): () => void {
    if (this.#scopes.has(input.workspace_id)) throw new Error(`Repair write scope already exists for ${input.workspace_id}.`)
    if (!isAbsolute(input.workspace_root)) throw new Error('Repair write scope root must be absolute.')
    const scope = {
      workspace_root: resolve(input.workspace_root),
      allowed_paths: input.allowed_paths.map((path) => relativeCasWritePathSchema.parse(path)),
    }
    if (scope.allowed_paths.length === 0) throw new Error('Repair write scope requires at least one allowed path.')
    this.#scopes.set(input.workspace_id, scope)
    let released = false
    return () => {
      if (released) return
      released = true
      this.#scopes.delete(input.workspace_id)
    }
  }

  tools(input: { role: string; workspace_id: string; workspace_root: string }): PiProjectedTool[] {
    if (input.role !== 'repairer') return []
    const scope = this.#scopes.get(input.workspace_id)
    if (!scope) throw new Error(`No active repair write scope for ${input.workspace_id}.`)
    if (resolve(input.workspace_root) !== scope.workspace_root) throw new Error('Repair write scope root does not match the session workspace.')
    return [createPiRepairWriteProjectedTool(new PiRepairWriteProjection({
      workspace_root: scope.workspace_root,
      allowed_paths: scope.allowed_paths,
    }))]
  }

  active(): number { return this.#scopes.size }
}
