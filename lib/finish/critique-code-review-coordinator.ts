import {
  critiqueCodeReviewOutcomeSchema,
  type CapabilityManifest,
  type CritiqueCodeReviewOutcome,
} from '@critique/protocol'

import type { CritiqueCodeHarness, RunCritiqueCodeReviewInput } from './critique-code-harness.ts'
import type { CritiqueCodePreflightController } from './critique-code-preflight.ts'
import type { CritiqueCodeOutcomeStore } from './critique-code-report-store.ts'
import type { CritiqueCodeReviewRouter } from './review-spend-router.ts'

type Router = Pick<CritiqueCodeReviewRouter, 'route'>
type Preflight = Pick<CritiqueCodePreflightController, 'run'>
type ReviewHarness = Pick<CritiqueCodeHarness, 'review'>

export type CritiqueCodeReviewCoordinatorOptions = {
  router: Router
  preflight: Preflight
  harness: ReviewHarness
  store?: Pick<CritiqueCodeOutcomeStore, 'save'>
  now?: () => Date
}

export type RunCoordinatedCritiqueCodeReviewInput = Omit<RunCritiqueCodeReviewInput, 'preflight'> & {
  capability_manifest?: CapabilityManifest
}

/**
 * Top-level Review Coordinator Module. Its small Interface enforces Route ->
 * Preflight -> Agent Harness ordering. Callers receive a protocol Outcome for
 * no-change and blocked runs without creating any Pi session.
 */
export class CritiqueCodeReviewCoordinator {
  readonly #router: Router
  readonly #preflight: Preflight
  readonly #harness: ReviewHarness
  readonly #store?: Pick<CritiqueCodeOutcomeStore, 'save'>
  readonly #now: () => Date

  constructor(options: CritiqueCodeReviewCoordinatorOptions) {
    this.#router = options.router
    this.#preflight = options.preflight
    this.#harness = options.harness
    this.#store = options.store
    this.#now = options.now ?? (() => new Date())
  }

  async review(input: RunCoordinatedCritiqueCodeReviewInput): Promise<CritiqueCodeReviewOutcome> {
    const route = this.#router.route({
      review_run_id: input.review_run_id,
      repository_state_digest: input.repository_state_digest,
      command: input.command,
      capsule: input.capsule,
      ...(input.depth ? { requested_depth: input.depth } : {}),
      ...(input.capability_manifest ? { capability_manifest: input.capability_manifest } : {}),
    })
    const preflight = await this.#preflight.run({
      route,
      capsule: input.capsule,
      ...(input.capability_manifest ? { capability_manifest: input.capability_manifest } : {}),
    })
    if (!preflight.model_spend_allowed) {
      return this.#finish(critiqueCodeReviewOutcomeSchema.parse({
        schema_version: 'critique.code-review-outcome.v1', route, preflight,
        status: preflight.status === 'deterministic_complete' ? 'deterministic_complete' : 'blocked',
        completed_at: this.#now().toISOString(),
      }))
    }
    const report = await this.#harness.review({ ...input, depth: route.selected_depth, preflight })
    return this.#finish(critiqueCodeReviewOutcomeSchema.parse({
      schema_version: 'critique.code-review-outcome.v1', route, preflight, status: report.status === 'failed' ? 'failed' : 'reviewed', report,
      completed_at: this.#now().toISOString(),
    }))
  }

  async #finish(outcome: CritiqueCodeReviewOutcome): Promise<CritiqueCodeReviewOutcome> {
    await this.#store?.save(outcome)
    return outcome
  }
}
