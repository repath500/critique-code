import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import type { RepairCandidateRecord, RepairPortfolioRun } from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import {
  PiAuthorWriteProjection,
  relativeCasWritePathSchema,
  type PiAuthorWriteResult,
} from './pi-cas-write.ts'
import type { WorkspaceProvider } from './runtime-providers.ts'

export type AuthorWorkspaceFile = {
  path: string
  content: string
}

export type ApplyFilesToAuthorWorkspaceResult = {
  applied_paths: string[]
  patch_digest: `sha256:${string}`
  writes: PiAuthorWriteResult[]
}

function fileDigest(bytes: Buffer): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

/**
 * Applies complete file contents onto the author workspace through CAS.
 * Repair patches must be materialized to full files before this Module;
 * unified diffs are not executed as a shell patch command.
 */
export async function applyFilesToAuthorWorkspace(input: {
  workspace_root: string
  files: readonly AuthorWorkspaceFile[]
}): Promise<ApplyFilesToAuthorWorkspaceResult> {
  if (!isAbsolute(input.workspace_root)) throw new Error('Author apply workspace root must be absolute.')
  if (input.files.length === 0) throw new Error('Author apply requires at least one complete file.')
  const paths = input.files.map((file) => relativeCasWritePathSchema.parse(file.path))
  if (new Set(paths).size !== paths.length) throw new Error('Author apply cannot contain duplicate paths.')
  const projection = new PiAuthorWriteProjection({
    workspace_root: input.workspace_root,
    // A failed multi-file apply must be able to restore every write that it
    // already made. The projection counts rollback writes too.
    max_writes: Math.max(input.files.length * 2, 1),
  })
  const writes: PiAuthorWriteResult[] = []
  const previous = await Promise.all(paths.map(async (path) => {
    try {
      return await readFile(join(input.workspace_root, path))
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined
      throw error
    }
  }))
  try {
    for (const [index, file] of input.files.entries()) {
      const prior = previous[index]
      const result = await projection.execute(prior !== undefined
        ? {
          path: paths[index]!,
          operation: 'replace',
          expected_digest: fileDigest(prior),
          content: file.content,
        }
        : {
          path: paths[index]!,
          operation: 'create',
          expected_absent: true,
          content: file.content,
        })
      writes.push(result)
    }
  } catch (error) {
    const rollbackErrors: string[] = []
    for (const [index, write] of writes.map((item, writeIndex) => [writeIndex, item] as const).reverse()) {
      try {
        const prior = previous[index]
        if (prior === undefined) {
          if (!write.resulting_digest) throw new Error(`Missing resulting digest for created path ${write.path}.`)
          await projection.execute({
            path: write.path,
            operation: 'delete',
            expected_digest: write.resulting_digest,
          })
        } else {
          if (!write.resulting_digest) throw new Error(`Missing resulting digest for replaced path ${write.path}.`)
          await projection.execute({
            path: write.path,
            operation: 'replace',
            expected_digest: write.resulting_digest,
            content: prior.toString('utf8'),
          })
        }
      } catch (rollbackError) {
        rollbackErrors.push(`${write.path}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
      }
    }
    const original = error instanceof Error ? error.message : String(error)
    if (rollbackErrors.length > 0) {
      throw new Error(`Author apply failed and rollback was incomplete: ${original}; ${rollbackErrors.join('; ')}`)
    }
    throw new Error(`Author apply failed; all previously applied files were rolled back: ${original}`)
  }
  const applied_paths = [...new Set(writes.map((item) => item.path))].sort()
  const patch_digest = `sha256:${createHash('sha256').update(canonicalCritiqueJson(writes)).digest('hex')}` as const
  return { applied_paths, patch_digest, writes }
}

export function selectVerifiedRepairCandidate(run: RepairPortfolioRun): RepairCandidateRecord | undefined {
  const selectedId = run.selection.selected_candidate_id
  if (run.selection.outcome !== 'selected_verified' || !selectedId) return undefined
  const verification = run.verifications.find((item) => item.candidate_id === selectedId)
  if (verification?.status !== 'verified') return undefined
  const candidate = run.candidates.find((item) => item.assignment.candidate_id === selectedId)
  if (candidate?.status !== 'completed' || !candidate.patch || !candidate.changed_paths?.length) return undefined
  return candidate
}

/**
 * Replays a controller-captured candidate patch in an isolated worktree and
 * reads complete file contents. Unified diffs are never executed as a shell
 * patch in the author tree.
 */
export async function materializeRepairCandidateFiles(input: {
  source_repository: string
  capsule: ChangeCapsule
  candidate: Pick<RepairCandidateRecord, 'patch' | 'changed_paths'>
  workspaces: WorkspaceProvider
}): Promise<AuthorWorkspaceFile[]> {
  if (!input.candidate.patch?.trim()) throw new Error('Verified repair candidate is missing a controller-captured patch.')
  const paths = input.candidate.changed_paths ?? []
  if (paths.length === 0) throw new Error('Verified repair candidate has no changed paths.')
  const lease = await input.workspaces.allocate({
    source_repository: input.source_repository,
    capsule: input.capsule,
    purpose: 'verifier',
    additional_patch: input.candidate.patch,
  })
  try {
    const files: AuthorWorkspaceFile[] = []
    for (const path of paths) {
      try {
        files.push({ path, content: await readFile(join(lease.root, path), 'utf8') })
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
        if (code !== 'ENOENT') throw error
      }
    }
    if (files.length === 0) throw new Error('Verified repair candidate did not materialize any complete files.')
    return files
  } finally {
    await lease.release()
  }
}
