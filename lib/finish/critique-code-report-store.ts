import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  critiqueCodeReviewOutcomeSchema,
  critiqueCodeReviewReportSchema,
  type CritiqueCodeReviewOutcome,
  type CritiqueCodeReviewReport,
} from '@critique/protocol'
import { publishImmutableArtifact, readImmutableArtifact } from './immutable-artifact-store.ts'

export function defaultCritiqueCodeStoreRoot(repositoryRoot: string): string {
  return join(repositoryRoot, '.critique', 'code')
}

export interface CritiqueCodeReportStore {
  save(report: CritiqueCodeReviewReport): Promise<void>
  load(reviewRunId: string): Promise<CritiqueCodeReviewReport | null>
}

export interface CritiqueCodeOutcomeStore {
  save(outcome: CritiqueCodeReviewOutcome): Promise<void>
  load(reviewRunId: string): Promise<CritiqueCodeReviewOutcome | null>
}

function safeRunId(value: string): string {
  if (!/^review_[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('Invalid CritiqueCode review run identity.')
  return value
}

async function ensureStoreGitignore(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  try {
    await writeFile(join(directory, '.gitignore'), '*\n', { mode: 0o600, flag: 'wx' })
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code !== 'EEXIST') throw error
  }
}

/** Atomic immutable local Adapter for native CritiqueCode reports. */
export class FileCritiqueCodeReportStore implements CritiqueCodeReportStore {
  readonly #root: string

  constructor(root: string) { this.#root = root }

  async save(raw: CritiqueCodeReviewReport): Promise<void> {
    const report = critiqueCodeReviewReportSchema.parse(raw)
    await ensureStoreGitignore(this.#root)
    await publishImmutableArtifact({
      directory: this.#root, file_name: `${safeRunId(report.review_run_id)}.json`,
      identity: report.review_run_id, serialized: `${JSON.stringify(report)}\n`, label: 'CritiqueCode report',
    })
  }

  async load(reviewRunId: string): Promise<CritiqueCodeReviewReport | null> {
    const path = join(this.#root, `${safeRunId(reviewRunId)}.json`)
    try {
      return critiqueCodeReviewReportSchema.parse(JSON.parse(await readImmutableArtifact(path, 'CritiqueCode report')) as unknown)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code === 'ENOENT') return null
      throw error
    }
  }
}

/** Atomic immutable Adapter for routed outcomes, including zero-spend and blocked runs. */
export class FileCritiqueCodeOutcomeStore implements CritiqueCodeOutcomeStore {
  readonly #root: string

  constructor(root: string) { this.#root = root }

  async save(raw: CritiqueCodeReviewOutcome): Promise<void> {
    const outcome = critiqueCodeReviewOutcomeSchema.parse(raw)
    const reviewRunId = safeRunId(outcome.route.review_run_id)
    await ensureStoreGitignore(this.#root)
    await publishImmutableArtifact({
      directory: this.#root, file_name: `${reviewRunId}.outcome.json`, identity: `${reviewRunId}_outcome`,
      serialized: `${JSON.stringify(outcome)}\n`, label: 'CritiqueCode outcome',
    })
  }

  async load(reviewRunIdValue: string): Promise<CritiqueCodeReviewOutcome | null> {
    const reviewRunId = safeRunId(reviewRunIdValue)
    const path = join(this.#root, `${reviewRunId}.outcome.json`)
    try {
      return critiqueCodeReviewOutcomeSchema.parse(JSON.parse(await readImmutableArtifact(path, 'CritiqueCode outcome')) as unknown)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code === 'ENOENT') return null
      throw error
    }
  }
}

function appliedKey(repairRunId: string, candidateId: string): string {
  if (!/^repair_[A-Za-z0-9_-]{1,128}$/.test(repairRunId)) throw new Error('Invalid Repair Portfolio run identity.')
  if (!/^rpcand_[a-f0-9]{24}$/.test(candidateId)) throw new Error('Invalid repair candidate identity.')
  return `${repairRunId}__${candidateId}`
}

/** Survives process restart so a verified winner cannot apply twice. */
export class FileAppliedRepairStore {
  readonly #root: string

  constructor(root: string) {
    this.#root = join(root, 'applied')
  }

  async has(repairRunId: string, candidateId: string): Promise<boolean> {
    const path = join(this.#root, `${appliedKey(repairRunId, candidateId)}.json`)
    try {
      await readImmutableArtifact(path, 'applied repair')
      return true
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code === 'ENOENT') return false
      throw error
    }
  }

  async record(repairRunId: string, candidateId: string): Promise<void> {
    const key = appliedKey(repairRunId, candidateId)
    await ensureStoreGitignore(this.#root)
    await publishImmutableArtifact({
      directory: this.#root,
      file_name: `${key}.json`,
      identity: key,
      serialized: `${JSON.stringify({
        schema_version: 'critique.applied-repair.v1',
        repair_run_id: repairRunId,
        selected_candidate_id: candidateId,
      })}\n`,
      label: 'applied repair',
    })
  }
}
