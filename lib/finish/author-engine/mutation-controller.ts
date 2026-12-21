import { createHash } from 'node:crypto'

import type { AuthorMutationSource, AuthorWorkspaceState } from './workspace-state.ts'
import { workspaceStateChanged, workspacePathDelta } from './workspace-state.ts'

export type AuthorMutationRecord = {
  mutation_id: `mut_${string}`
  source: AuthorMutationSource
  before_digest: `sha256:${string}`
  after_digest: `sha256:${string}`
  requested_paths: string[]
  actual_paths: string[]
  state_sequence: number
  changed: boolean
  disposition: 'accepted' | 'reverted' | 'external'
  reversible_batch_id?: string
  recorded_at: string
}

export type MutationControllerOptions = {
  initial_state: AuthorWorkspaceState
  now?: () => Date
  on_mutation?: (record: AuthorMutationRecord) => void | Promise<void>
}

function mutationId(input: unknown): `mut_${string}` {
  return `mut_${createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 24)}`
}

/**
 * State transition ledger shared by every author mutation seam.  It is
 * intentionally independent from Git: a mutation is accepted only after the
 * live workspace observer has captured its after state.
 */
export class AuthorMutationController {
  readonly #now: () => Date
  readonly #onMutation?: MutationControllerOptions['on_mutation']
  #state: AuthorWorkspaceState
  #sequence = 0

  constructor(options: MutationControllerOptions) {
    this.#state = structuredClone(options.initial_state)
    this.#now = options.now ?? (() => new Date())
    this.#onMutation = options.on_mutation
  }

  state(): AuthorWorkspaceState { return structuredClone(this.#state) }
  sequence(): number { return this.#sequence }

  /** Advances the controller baseline when the workspace boundary rebases its
   * own digest without a content mutation (e.g. git metadata drift). */
  rebase(input: { expected_before_digest: string; after: AuthorWorkspaceState }): boolean {
    if (input.expected_before_digest !== this.#state.digest) return false
    this.#state = structuredClone(input.after)
    return true
  }

  async recordMutation(input: {
    source: AuthorMutationSource
    before: AuthorWorkspaceState
    after: AuthorWorkspaceState
    requested_paths?: readonly string[]
    reversible_batch_id?: string
    disposition?: 'accepted' | 'reverted' | 'external'
  }): Promise<AuthorMutationRecord> {
    // Mutation records are controller observations, not claims supplied by a
    // tool/model.  Requiring the caller's before-state to match our last live
    // state prevents a stale or replayed record from silently overwriting the
    // ledger (and would otherwise let a forged after-state rebind proofs).
    if (input.before.digest !== this.#state.digest) {
      throw new Error('Mutation record starts from a stale workspace state.')
    }
    const changed = workspaceStateChanged(input.before, input.after)
    // Treat acknowledgement by downstream ledgers as part of the same
    // transaction. If it fails, retain the prior controller state so the live
    // workspace boundary can retry this exact observation without a sequence
    // gap or a permanently stale `before` digest.
    const nextSequence = changed ? this.#sequence + 1 : this.#sequence
    const record: AuthorMutationRecord = {
      mutation_id: mutationId({ source: input.source, before: input.before.digest, after: input.after.digest, sequence: nextSequence }),
      source: input.source,
      before_digest: input.before.digest,
      after_digest: input.after.digest,
      requested_paths: [...new Set(input.requested_paths ?? [])].sort(),
      actual_paths: workspacePathDelta(input.before, input.after),
      state_sequence: nextSequence,
      changed,
      disposition: input.disposition ?? (input.source === 'external' ? 'external' : 'accepted'),
      ...(input.reversible_batch_id ? { reversible_batch_id: input.reversible_batch_id } : {}),
      recorded_at: this.#now().toISOString(),
    }
    if (changed) await this.#onMutation?.(structuredClone(record))
    if (changed) this.#sequence = nextSequence
    this.#state = structuredClone(input.after)
    return record
  }

  /** Reconcile an externally changed tree without attributing writes to Pi. */
  async reconcile(after: AuthorWorkspaceState, source: AuthorMutationSource = 'external'): Promise<AuthorMutationRecord> {
    return this.recordMutation({ source, before: this.#state, after })
  }
}
