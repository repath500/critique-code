import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { ChangeCapsule } from '../../change-capsule/index.ts'
import type { WorkspaceLease } from '../runtime-providers.ts'
import type { GitWorktreePoolProvider } from '../worktree-pool.ts'
import type { PiProviderGeneration } from '../pi-session-harness.ts'

export type AuthorCandidateRecord = {
  candidate_id: `rpcand_${string}`
  base_workspace_digest: `sha256:${string}`
  patch_digest: `sha256:${string}`
  changed_paths: string[]
  file_digests: Record<string, `sha256:${string}` | null>
  plan_id?: string
  requirement_coverage: Record<string, 'qualifying' | 'supporting' | 'missing'>
  regressions: string[]
  risk_score: number
  cost_usd?: number
  generations?: PiProviderGeneration[]
  limitations: string[]
}

export type CandidateEvaluation = {
  coverage: Record<string, 'qualifying' | 'supporting' | 'missing'>
  regressions?: string[]
  risk_score?: number
  cost_usd?: number
  generations?: PiProviderGeneration[]
  file_digests?: Record<string, `sha256:${string}` | null>
  limitations?: string[]
}

function digest(value: unknown): `sha256:${string}` { return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}` }

async function changedFileDigests(root: string, paths: readonly string[]): Promise<Record<string, `sha256:${string}` | null>> {
  const output: Record<string, `sha256:${string}` | null> = {}
  for (const path of [...new Set(paths)].sort()) {
    try {
      const metadata = await lstat(resolve(root, path))
      if (!metadata.isFile() || metadata.isSymbolicLink()) { output[path] = null; continue }
      output[path] = `sha256:${createHash('sha256').update(await readFile(resolve(root, path))).digest('hex')}`
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') output[path] = null
      else throw error
    }
  }
  return output
}

/**
 * Candidate orchestration over the existing GitWorktreePoolProvider. Workers
 * receive independent worktrees; the parent is untouched until a deterministic
 * winner is selected and explicitly applied by the caller.
 */
export class AuthorCandidateController {
  readonly #pool: GitWorktreePoolProvider
  readonly #leases = new Map<string, WorkspaceLease>()
  constructor(pool: GitWorktreePoolProvider) { this.#pool = pool }

  async runCandidate(input: {
    source_repository: string
    capsule: ChangeCapsule
    plan_id?: string
    worker: (lease: WorkspaceLease) => Promise<CandidateEvaluation>
  }): Promise<AuthorCandidateRecord> {
    const lease = await this.#pool.allocate({
      source_repository: input.source_repository,
      capsule: input.capsule,
      purpose: 'repair',
      local_environment: undefined,
    })
    this.#leases.set(lease.id, lease)
    try {
      const evaluation = await input.worker(lease)
      const diff = await lease.captureDiff()
      const fileDigests = evaluation.file_digests ?? await changedFileDigests(lease.root, diff.changed_paths)
      const patchDigest = digest({ patch: diff.patch, changed_paths: diff.changed_paths })
      return {
        candidate_id: `rpcand_${createHash('sha256').update(`${input.capsule.digest}:${patchDigest}:${lease.id}`).digest('hex').slice(0, 24)}`,
        base_workspace_digest: input.capsule.digest,
        patch_digest: patchDigest,
        changed_paths: [...diff.changed_paths].sort(),
        file_digests: { ...fileDigests },
        ...(input.plan_id ? { plan_id: input.plan_id } : {}),
        requirement_coverage: { ...evaluation.coverage },
        regressions: [...(evaluation.regressions ?? [])],
        risk_score: evaluation.risk_score ?? 0,
        ...(evaluation.cost_usd === undefined ? {} : { cost_usd: evaluation.cost_usd }),
        ...(evaluation.generations ? { generations: structuredClone(evaluation.generations) } : {}),
        limitations: [...(evaluation.limitations ?? [])],
      }
    } finally {
      await lease.release()
      this.#leases.delete(lease.id)
    }
  }

  choose(
    candidates: readonly AuthorCandidateRecord[],
    options: {
      expected_requirements?: readonly string[]
      base_workspace_digest?: `sha256:${string}`
      allow_empty_coverage?: boolean
    } = {},
  ): AuthorCandidateRecord | undefined {
    const expected = options.expected_requirements
      ? [...new Set(options.expected_requirements.filter(Boolean))]
      : []
    const viable = candidates.filter((candidate) => {
      if (options.base_workspace_digest && candidate.base_workspace_digest !== options.base_workspace_digest) {
        return false
      }
      if (candidate.regressions.length > 0) return false
      const entries = Object.entries(candidate.requirement_coverage)
      if (expected.length > 0) {
        return expected.every((requirementId) => candidate.requirement_coverage[requirementId] === 'qualifying')
      }
      if (entries.length === 0) return options.allow_empty_coverage === true
      return entries.every(([, coverage]) => coverage === 'qualifying')
    })
    const costRank = (candidate: AuthorCandidateRecord): number => (
      typeof candidate.cost_usd === 'number' && Number.isFinite(candidate.cost_usd) && candidate.cost_usd >= 0
        ? candidate.cost_usd
        : Number.POSITIVE_INFINITY
    )
    return [...viable].sort((left, right) => left.risk_score - right.risk_score
      || left.changed_paths.length - right.changed_paths.length
      || costRank(left) - costRank(right)
      || left.candidate_id.localeCompare(right.candidate_id))[0]
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#leases.values()].map((lease) => lease.release().catch(() => undefined)))
    this.#leases.clear()
  }
}
