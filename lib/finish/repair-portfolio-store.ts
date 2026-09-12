import { join } from 'node:path'

import {
  repairPortfolioRunSchema,
  type RepairPortfolioRun,
} from '@critique/protocol'
import { publishImmutableArtifact, readImmutableArtifact } from './immutable-artifact-store.ts'

export interface RepairPortfolioStore {
  save(run: RepairPortfolioRun): Promise<void>
  load(portfolioId: string): Promise<RepairPortfolioRun | null>
}

function safePortfolioId(value: string): string {
  if (!/^rpp_[a-f0-9]{24}$/.test(value)) throw new Error('Invalid Repair Portfolio identity.')
  return value
}

/**
 * Atomic immutable local Adapter for complete Repair Portfolio artifacts.
 * Hard-link publication provides no-replace semantics even across competing
 * writers; an existing identity must contain byte-identical validated content.
 */
export class FileRepairPortfolioStore implements RepairPortfolioStore {
  readonly #root: string

  constructor(root: string) { this.#root = root }

  async save(raw: RepairPortfolioRun): Promise<void> {
    const run = repairPortfolioRunSchema.parse(raw)
    await publishImmutableArtifact({
      directory: this.#root, file_name: `${safePortfolioId(run.plan.portfolio_id)}.json`,
      identity: run.plan.portfolio_id, serialized: `${JSON.stringify(run)}\n`, label: 'Repair Portfolio artifact',
    })
  }

  async load(portfolioId: string): Promise<RepairPortfolioRun | null> {
    const path = join(this.#root, `${safePortfolioId(portfolioId)}.json`)
    try {
      return repairPortfolioRunSchema.parse(JSON.parse(await readImmutableArtifact(path, 'Repair Portfolio artifact')) as unknown)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code === 'ENOENT') return null
      throw error
    }
  }

}
