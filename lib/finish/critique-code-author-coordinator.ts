import { createHash } from 'node:crypto'

import {
  applyRepairToAuthorWorkspaceSchema,
  authorDoneDecisionSchema,
  authorReviewHandoffSchema,
  authorMutationRecordSchema,
  authorRequirementValidationSchema,
  authorSessionRecordSchema,
  authorTaskContractSchema,
  authorWriteScopeSchema,
  assessEvidenceValidity,
  claimTrustIssues,
  type ApplyRepairToAuthorWorkspace,
  type AuthorDoneDecision,
  type AuthorEffectResolution,
  type AuthorExpectedEffect,
  type AuthorRequirement,
  type AuthorRequirementValidation,
  type AuthorMutationRecord,
  type AuthorReviewHandoff,
  type AuthorSessionRecord,
  type AuthorUserOverride,
  type CritiqueCodeReviewOutcome,
  type RepairPortfolioRun,
} from '@critique/protocol'

import { buildWorkingTreeCapsule, findRepositoryRoot, type ChangeCapsule } from '../change-capsule/index.ts'
import { canonicalCritiqueJson } from './handoff.ts'
import { selectVerifiedRepairCandidate } from './critique-code-author-apply.ts'
import { runLocalCritiqueCodeReview, type CritiqueCodeLocalReviewResult } from './critique-code-local-session.ts'
import { compileAuthorTask } from './author-engine/task-compiler.ts'
import type { CompiledAuthorTask } from './author-engine/task-compiler.ts'
import type { AuthorMutationSource, AuthorWorkspaceObservation } from './author-engine/workspace-state.ts'
import { evidenceStrengthAtLeast, isControllerProducedRequirementValidation } from './author-engine/proof-binder.ts'
import { guardAuthorPhaseTransition, nextAuthorPhase, type AuthorPhaseEvent, type AuthorPhaseGuardFacts, type AuthorPhaseGuardResult } from './author-engine/phase-machine.ts'
import type { PiProviderGeneration } from './pi-session-harness.ts'
import type { EvidenceRegistrySnapshot } from './evidence-registry.ts'

function id(prefix: 'task' | 'aus' | 'arap', value: unknown): string {
  return `${prefix}_${createHash('sha256').update(canonicalCritiqueJson(value)).digest('hex').slice(0, 24)}`
}

function handoffKey(handoff: AuthorReviewHandoff): string {
  return `${handoff.author_session_id}:${handoff.handed_off_at}`
}

function hasCompleteReview(outcome: CritiqueCodeReviewOutcome): boolean {
  // The protocol requires a report for reviewed Outcomes. The undefined
  // status branch keeps older injected fixtures readable while real partial
  // and failed reports remain incomplete.
  return outcome.status === 'deterministic_complete'
    || (outcome.status === 'reviewed' && (outcome.report?.status === undefined || outcome.report.status === 'complete'))
}

function effectDisposition(effect: AuthorEffectResolution | undefined): string | undefined {
  return typeof effect === 'string' ? effect : effect?.disposition
}

function mutationEffect(input: {
  current: AuthorSessionRecord
  current_digest: `sha256:${string}`
  paths: readonly string[]
  at: string
}): AuthorEffectResolution {
  return {
    disposition: 'mutation_observed',
    ...(input.current.initial_workspace_digest ? { initial_digest: input.current.initial_workspace_digest } : {}),
    current_digest: input.current_digest,
    paths: [...new Set(input.paths)].sort(),
    observed_at: input.at,
  }
}

/**
 * A requirement is verified only by a validation record that is still bound
 * to the exact live workspace and satisfies that requirement's declared proof
 * policy.  Keeping this predicate in one place prevents review, resume,
 * already-satisfied, and /done paths from gradually acquiring different
 * interpretations of "verified".
 */
function qualifyingRequirementValidation(
  requirement: AuthorRequirement,
  validation: AuthorRequirementValidation,
  workspaceDigest?: string,
): boolean {
  return validation.result === 'passed'
    && validation.binding === 'valid'
    && validation.evidence_eligible
    && validation.qualification === 'qualifying'
    && (!workspaceDigest || validation.workspace_digest === workspaceDigest)
    && (requirement.proof_policy.accepted_capabilities.length === 0
      || requirement.proof_policy.accepted_capabilities.includes(validation.capability))
    && !(requirement.kind !== 'compatibility'
      && requirement.proof_policy.regression_only_capabilities.includes(validation.capability))
    && (requirement.proof_policy.accepted_semantics.length === 0
      ? requirement.accepted_proof_semantics.includes(validation.proof_semantics)
      : requirement.proof_policy.accepted_semantics.includes(validation.proof_semantics))
    && (!requirement.proof_policy.require_target || validation.targeted_paths.length > 0
      || validation.targeted_symbols.length > 0
      || validation.targeted_tests.length > 0
      || validation.targeted_regions.length > 0
      || Boolean(validation.targeted_query))
    && evidenceStrengthAtLeast(validation.maximum_strength, requirement.proof_policy.minimum_strength)
}

export type CritiqueCodeAuthorCoordinatorOptions = {
  now?: () => Date
  conversation_id: string
  review?: typeof runLocalCritiqueCodeReview
  applied?: {
    has(repairRunId: string, candidateId: string): Promise<boolean>
    record(repairRunId: string, candidateId: string): Promise<void>
  }
  require_validation?: boolean
  /** Optional live boundary capture used by the local author. This keeps
   * review handoff/verification on the same workspace epoch as mutations. */
  capture_workspace?: () => Promise<ChangeCapsule>
}

export type StartAuthorSessionInput = {
  intent: string
  acceptance_criteria?: readonly string[]
  constraints?: readonly string[]
  write_budget?: { max_writes: number; max_creates: number }
  expected_effect?: AuthorExpectedEffect
  requirements?: readonly AuthorRequirement[]
  workspace_digest?: `sha256:${string}`
  /** On resume, retain the original task baseline while binding decisions to
   * the freshly captured current state. */
  current_workspace_digest?: `sha256:${string}`
  workspace_changed_paths?: readonly string[]
}

export type RestoreAuthorSessionInput = {
  session: AuthorSessionRecord
  /** Digest captured from the live workspace during process restart. */
  current_workspace_digest?: `sha256:${string}`
  current_workspace_changed_paths?: readonly string[]
  /** Canonical controller-owned truth store loaded independently of the
   * author session envelope. */
  evidence_registry?: EvidenceRegistrySnapshot
}

function durableValidationIsCurrent(input: {
  session: AuthorSessionRecord
  requirement: AuthorRequirement
  validation: AuthorRequirementValidation
  live_digest?: string
  registry?: EvidenceRegistrySnapshot
}): boolean {
  const { session, requirement, validation, live_digest: liveDigest, registry } = input
  if (!registry || !validation.evidence_id || validation.task_revision !== session.task.revision) return false
  if (registry.state.tree_digest !== liveDigest || validation.workspace_digest !== liveDigest) return false
  const evidence = registry.evidence.find((item) => item.id === validation.evidence_id)
  if (!evidence || assessEvidenceValidity(evidence, registry.state).status !== 'VALID') return false
  const claim = registry.claims.find((item) => item.source === 'author'
    && item.status === 'confirmed'
    && item.evidence_ids.includes(evidence.id)
    && item.author_context?.task_id === session.task.task_id
    && item.author_context.task_revision === session.task.revision
    && item.author_context.requirement_ids.includes(requirement.id))
  return Boolean(claim
    && claimTrustIssues(claim, [evidence]).length === 0
    && qualifyingRequirementValidation(requirement, validation, liveDigest))
}

/**
 * Owns author task contract, write budget, review gate, and apply-repair
 * policy. Pi does not own these. Author transcripts never enter review prompts.
 */
export class CritiqueCodeAuthorCoordinator {
  readonly #now: () => Date
  readonly #conversationId: string
  readonly #review: typeof runLocalCritiqueCodeReview
  readonly #appliedStore?: CritiqueCodeAuthorCoordinatorOptions['applied']
  readonly #requireValidation: boolean
  readonly #captureWorkspace?: () => Promise<ChangeCapsule>
  #session: AuthorSessionRecord | undefined
  #compiledTask: CompiledAuthorTask | undefined
  #applied = new Set<string>()
  #handoffDigestSource = new Map<string, boolean>()

  constructor(options: CritiqueCodeAuthorCoordinatorOptions) {
    this.#now = options.now ?? (() => new Date())
    this.#conversationId = options.conversation_id
    this.#review = options.review ?? runLocalCritiqueCodeReview
    this.#appliedStore = options.applied
    this.#requireValidation = options.require_validation === true
    this.#captureWorkspace = options.capture_workspace
  }

  start(input: StartAuthorSessionInput): AuthorSessionRecord {
    this.#handoffDigestSource.clear()
    const created = this.#now().toISOString()
    const task = authorTaskContractSchema.parse({
      schema_version: 'critique.author-task.v1',
      task_id: id('task', { intent: input.intent, at: created }),
      intent: input.intent,
      acceptance_criteria: [...(input.acceptance_criteria ?? [])],
      constraints: [...(input.constraints ?? [])],
      expected_effect: input.expected_effect ?? 'mutation_required',
      review_gate: 'user_review',
      write_budget: input.write_budget ?? { max_writes: 40, max_creates: 20 },
      created_at: created,
    })
    const compiled = compileAuthorTask({
      intent: task.intent,
      acceptance_criteria: task.acceptance_criteria,
      constraints: task.constraints,
      expected_effect: task.expected_effect,
    })
    this.#compiledTask = compiled
    // Custom requirement descriptions are useful to embedders, but their
    // status/validation fields are never an authority at task intake.  Start
    // from a clean unknown ledger; only a live controller binder may populate
    // validation records later. Durable resume uses `restore`, which preserves
    // the already-established controller ledger after a state comparison.
    const requirements = input.requirements
      ? structuredClone(input.requirements).map((requirement) => ({
          ...requirement,
          status: 'unknown' as const,
          validation_check_ids: [],
          validations: [],
          failure: undefined,
        }))
      : compiled.requirements
    const writeScope = authorWriteScopeSchema.parse({
      schema_version: 'critique.author-write-scope.v1',
      path_policy: 'session_tree',
      mkdir: true,
      operations: ['replace', 'delete', 'create'],
      allowed_paths: [],
      max_writes: task.write_budget.max_writes,
      max_bytes_per_write: 2 * 1_024 * 1_024,
    })
    this.#session = authorSessionRecordSchema.parse({
      schema_version: 'critique.author-session.v1',
      author_session_id: id('aus', { conversation: this.#conversationId, task: task.task_id }),
      conversation_id: this.#conversationId,
      task,
      write_scope: writeScope,
      writes_used: 0,
      creates_used: 0,
      changed_paths: [],
      requirements,
      phase: 'INTAKE',
      phase_history: [],
      ...(input.workspace_digest ? {
        initial_workspace_digest: input.workspace_digest,
        current_workspace_digest: input.current_workspace_digest ?? input.workspace_digest,
      } : {}),
      workspace_epoch: 0,
      preexisting_changed_paths: [...new Set(input.workspace_changed_paths ?? [])].sort(),
      author_attempt_paths: [],
      author_mutation_paths: [],
      mutation_records: [],
      review_required: false,
      status: 'authoring',
      limitations: [],
      started_at: created,
      updated_at: created,
    })
    return this.session()
  }

  /**
   * Restore durable controller state after a process restart.  The transcript
   * is intentionally absent; only the schema-bound contract, proof ledger,
   * phase history, and live workspace digest are resumed.  If the workspace
   * moved while the process was down, every previous proof/review is marked
   * stale and the session is routed to REPLAN instead of replaying writes.
   */
  restore(input: RestoreAuthorSessionInput): AuthorSessionRecord {
    const parsed = authorSessionRecordSchema.parse(input.session)
    if (parsed.conversation_id !== this.#conversationId) {
      throw new Error('Cannot restore an author session into a different controller conversation.')
    }
    this.#handoffDigestSource.clear()
    this.#applied.clear()
    const liveDigest = input.current_workspace_digest
    const digestChanged = Boolean(liveDigest && parsed.current_workspace_digest && liveDigest !== parsed.current_workspace_digest)
    const at = this.#now().toISOString()
    const nextPhase = digestChanged ? 'REPLAN' as const : parsed.phase
    const phaseHistory = digestChanged
      ? [...parsed.phase_history, {
          from: parsed.phase,
          to: nextPhase,
          event: 'mutation_observed',
          reason: 'The repository changed while the durable author session was not running; previous proof is stale.',
          workspace_digest: liveDigest,
          guard_results: { workspace_current: false },
          transitioned_at: at,
        }].slice(-200)
      : parsed.phase_history
    // Session JSON is never sufficient by itself. Retain only receipts whose
    // independently persisted canonical evidence and author claim still bind
    // the same task revision, requirement, and live repository state.
    const restoredRequirements = parsed.requirements.map((requirement) => {
      const validations = requirement.validations.filter((validation) => durableValidationIsCurrent({
        session: parsed, requirement, validation, live_digest: liveDigest, registry: input.evidence_registry,
      }))
      if (validations.length > 0) return {
        ...requirement,
        status: 'verified' as const,
        validation_check_ids: [...new Set(validations.map((validation) => validation.check_id))],
        validations,
        failure: undefined,
      }
      return requirement.validations.length > 0 || requirement.status === 'verified'
        ? {
            ...requirement,
            status: 'stale' as const,
            validation_check_ids: [],
            validations: [],
            failure: 'Persisted validation has no current canonical evidence; rerun controller validation on the live workspace.',
          }
        : requirement
    })
    const requirements = digestChanged
      ? restoredRequirements.map((requirement) => requirement.status === 'verified'
        ? {
            ...requirement,
            status: 'stale' as const,
            failure: 'Repository changed while the author session was paused; rerun controller validation.',
          }
        : requirement)
      : restoredRequirements
    this.#compiledTask = compileAuthorTask({
      intent: parsed.task.intent,
      acceptance_criteria: parsed.task.acceptance_criteria,
      constraints: parsed.task.constraints,
      expected_effect: parsed.task.expected_effect,
    })
    this.#session = authorSessionRecordSchema.parse({
      ...parsed,
      requirements,
      ...(liveDigest ? { current_workspace_digest: liveDigest } : {}),
      ...(input.current_workspace_changed_paths ? {
          changed_paths: [...new Set([...parsed.changed_paths, ...input.current_workspace_changed_paths])].sort(),
        } : {}),
      ...(digestChanged ? {
        phase: nextPhase,
        phase_history: phaseHistory,
        last_review_run_id: undefined,
        review_required: true,
        effect_resolution: {
          disposition: 'not_proven' as const,
          ...(liveDigest ? { current_digest: liveDigest } : {}),
          reason: 'The repository changed while the author session was paused; task effect and proof must be re-established.',
          decided_at: at,
        },
      } : {}),
      ...(liveDigest && parsed.current_workspace_digest !== liveDigest && !digestChanged ? {
        // A legacy snapshot may not have recorded its current digest. Bind it
        // to the newly captured state without manufacturing a proof.
        effect_resolution: {
          disposition: 'not_proven' as const,
          current_digest: liveDigest,
          reason: 'The resumed snapshot had no current workspace digest.',
          decided_at: at,
        },
      } : {}),
      workspace_epoch: parsed.workspace_epoch + (digestChanged ? 1 : 0),
      updated_at: at,
    })
    return this.session()
  }

  session(): AuthorSessionRecord {
    if (!this.#session) throw new Error('Author session has not started.')
    return structuredClone(this.#session)
  }

  recordWrite(input: {
    path: string
    operation: 'replace' | 'delete' | 'create'
    /** Optional live diff from the immutable task baseline. When supplied it
     * keeps reverted intermediate attempts out of the net mutation set while
     * retaining their paths in `author_attempt_paths`. */
    author_mutation_paths?: readonly string[]
  }): AuthorSessionRecord {
    const current = this.session()
    const writes = current.writes_used + 1
    const creates = current.creates_used + (input.operation === 'create' ? 1 : 0)
    const paths = [...new Set([...current.changed_paths, input.path])].sort()
    const authorAttemptPaths = [...new Set([...current.author_attempt_paths, input.path])].sort()
    const authorMutationPaths = input.author_mutation_paths === undefined
      ? [...new Set([...current.author_mutation_paths, input.path])].sort()
      : [...new Set(input.author_mutation_paths)].sort()
    const budgetHit = writes >= current.write_scope.max_writes || creates >= current.task.write_budget.max_creates
    const at = this.#now().toISOString()
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      writes_used: writes,
      creates_used: creates,
      changed_paths: paths,
      author_attempt_paths: authorAttemptPaths,
      author_mutation_paths: authorMutationPaths,
      phase: 'IMPLEMENT',
      ...(current.phase !== 'IMPLEMENT' ? {
        phase_history: [...current.phase_history, {
          from: current.phase,
          to: 'IMPLEMENT' as const,
          event: 'mutation_observed',
          reason: `Author ${input.operation} changed ${input.path}.`,
          ...(current.current_workspace_digest ? { workspace_digest: current.current_workspace_digest } : {}),
          guard_results: {},
          transitioned_at: at,
        }].slice(-200),
      } : {}),
      ...(current.current_workspace_digest || current.initial_workspace_digest
        ? {
            effect_resolution: mutationEffect({
              current,
              current_digest: (current.current_workspace_digest ?? current.initial_workspace_digest!) as `sha256:${string}`,
              paths: authorMutationPaths,
              at,
            }),
          }
        : { effect_resolution: 'mutation' as const }),
      last_review_run_id: undefined,
      requirements: current.requirements.map((requirement) => requirement.status === 'verified'
        ? {
            ...requirement,
            status: 'stale',
            failure: 'Repository changed after this validation; rerun an accepted controller check.',
          }
        : requirement),
      review_required: current.review_required || budgetHit,
      status: budgetHit ? 'review_pending' : current.status,
      updated_at: at,
    })
    return this.session()
  }

  /** Record a mutation observed at the workspace boundary, including edits
   * made by an approved command, repair applier, undo, or an external editor.
   * This deliberately does not spend the author write budget. */
  recordWorkspaceObservation(input: {
    source: AuthorMutationSource
    workspace_digest: `sha256:${string}`
    changed_paths?: readonly string[]
    changed?: boolean
    /** Controller-computed paths that differ from the task-start baseline.
     * This is distinct from the paths attempted during the session. */
    author_mutation_paths?: readonly string[]
  }): AuthorSessionRecord {
    const current = this.session()
    const changed = input.changed ?? (
      current.current_workspace_digest === undefined
      || current.current_workspace_digest !== input.workspace_digest
    )
    const paths = [...new Set([...current.changed_paths, ...(input.changed_paths ?? [])])].sort()
    const authorAttemptPaths = input.source === 'external'
      ? current.author_attempt_paths
      : [...new Set([...current.author_attempt_paths, ...(input.changed_paths ?? [])])].sort()
    const authorMutationPaths = input.source === 'external'
      ? current.author_mutation_paths
      : input.author_mutation_paths !== undefined
        ? [...new Set(input.author_mutation_paths)].sort()
        : input.workspace_digest === current.initial_workspace_digest
          ? []
          : [...new Set([...current.author_mutation_paths, ...(input.changed_paths ?? [])])].sort()
    const at = this.#now().toISOString()
    const nextPhase = changed && input.source === 'external' && ['VALIDATE', 'REVIEW', 'FINAL_VERIFY'].includes(current.phase)
      ? 'REPLAN' as const
      : current.phase
    const next = {
      ...current,
      changed_paths: paths,
      author_attempt_paths: authorAttemptPaths,
      author_mutation_paths: authorMutationPaths,
      current_workspace_digest: input.workspace_digest,
      phase: nextPhase,
      ...(nextPhase !== current.phase ? {
        phase_history: [...current.phase_history, {
          from: current.phase,
          to: nextPhase,
          event: 'mutation_observed',
          reason: 'The live workspace changed outside the current proof/review state.',
          workspace_digest: input.workspace_digest,
          guard_results: {},
          transitioned_at: at,
        }].slice(-200),
      } : {}),
      ...(changed ? { workspace_epoch: current.workspace_epoch + 1 } : {}),
      ...(changed ? {
        requirements: current.requirements.map((requirement) => requirement.status === 'verified'
          ? {
              ...requirement,
              status: 'stale' as const,
              failure: 'Repository changed after this validation; rerun an accepted controller check.',
            }
          : requirement),
        review_required: current.review_required,
        last_review_run_id: undefined,
      } : {}),
      ...(changed && input.source !== 'external' ? {
        effect_resolution: mutationEffect({ current, current_digest: input.workspace_digest, paths: authorMutationPaths, at }),
      } : changed ? {
        effect_resolution: authorMutationPaths.length > 0
          ? mutationEffect({ current, current_digest: input.workspace_digest, paths: authorMutationPaths, at })
          : {
              disposition: 'not_proven' as const,
              current_digest: input.workspace_digest,
              reason: 'An external workspace change invalidated the previous task effect resolution.',
              decided_at: at,
            },
      } : {}),
      updated_at: at,
    }
    this.#session = authorSessionRecordSchema.parse(next)
    return this.session()
  }

  recordExternalMutation(observation: AuthorWorkspaceObservation, options?: {
    author_mutation_paths?: readonly string[]
  }): AuthorSessionRecord {
    return this.recordWorkspaceObservation({
      source: observation.source,
      workspace_digest: observation.after.digest,
      changed_paths: observation.changed_paths,
      changed: observation.changed,
      ...(options?.author_mutation_paths === undefined ? {} : { author_mutation_paths: options.author_mutation_paths }),
    })
  }

  /** Persist the state-bound mutation event emitted by the single live
   * workspace boundary.  Invalidation itself is performed by
   * `recordWorkspaceObservation`; this method only appends the replayable
   * audit record and refuses forged sequence/digest data. */
  recordMutationRecord(record: AuthorMutationRecord): AuthorSessionRecord {
    const current = this.session()
    const parsed = authorMutationRecordSchema.parse(record)
    if (parsed.source === 'external' && parsed.disposition !== 'external') {
      throw new Error('External mutation records must carry external disposition.')
    }
    if ((parsed.source === 'rollback' || parsed.source === 'undo') && parsed.disposition !== 'reverted') {
      throw new Error('Rollback and undo mutation records must be marked reverted.')
    }
    const duplicate = current.mutation_records.some((item) => item.mutation_id === parsed.mutation_id)
    if (duplicate) return current
    const priorSequence = current.mutation_records.at(-1)?.state_sequence ?? 0
    if (parsed.state_sequence < priorSequence || (parsed.changed && parsed.state_sequence !== priorSequence + 1)) {
      throw new Error('Mutation record sequence is not the next controller state transition.')
    }
    if (parsed.changed && parsed.after_digest !== current.current_workspace_digest) {
      throw new Error('Mutation record is not bound to the coordinator live workspace digest.')
    }
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      mutation_records: [...current.mutation_records, parsed].slice(-1_000),
      updated_at: this.#now().toISOString(),
    })
    return this.session()
  }

  /** Record a controller-owned no-mutation outcome for read-only or
   * mutation-optional tasks.  `mutation_required` uses the stricter
   * `recordAlreadySatisfied` proof instead. */
  recordReadOnlyCompleted(input: { workspace_digest: `sha256:${string}` }): AuthorSessionRecord {
    const current = this.session()
    if (current.task.expected_effect === 'mutation_required') {
      throw new Error('Mutation-required tasks need an already-satisfied proof, not a read-only resolution.')
    }
    if (current.author_mutation_paths.length > 0) throw new Error('Read-only completion cannot follow an author mutation.')
    const expected = current.current_workspace_digest ?? current.initial_workspace_digest
    if (!expected || expected !== input.workspace_digest) throw new Error('Read-only completion is bound to a stale workspace state.')
    const at = this.#now().toISOString()
    const phaseHistory = current.phase === 'FINAL_VERIFY'
      ? current.phase_history
      : [...current.phase_history, {
          from: current.phase,
          to: 'FINAL_VERIFY' as const,
          event: 'final_verify',
          reason: 'Controller recorded a state-bound read-only completion.',
          workspace_digest: input.workspace_digest,
          guard_results: { workspace_current: true, mutation_observed: false },
          transitioned_at: at,
        }].slice(-200)
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      current_workspace_digest: input.workspace_digest,
      phase: 'FINAL_VERIFY',
      phase_history: phaseHistory,
      review_required: false,
      effect_resolution: {
        disposition: 'read_only_completed',
        current_digest: input.workspace_digest,
        decided_at: at,
      },
      updated_at: at,
    })
    return this.session()
  }

  /** Controller-owned proof that no mutation was required because the task
   * was already satisfied in the observed workspace state. */
  recordAlreadySatisfied(input: {
    workspace_digest: `sha256:${string}`
    requirement_ids: readonly string[]
    proof_check_ids?: readonly string[]
  }): AuthorSessionRecord {
    const current = this.session()
    if (current.task.expected_effect !== 'mutation_required') {
      throw new Error('already_satisfied proof is only meaningful for mutation-required tasks.')
    }
    // `changed_paths` also contains edits that were already present when the
    // task began.  Those paths are part of the preserved baseline and must not
    // make a controller-owned already-satisfied proof impossible.  Only the
    // author-owned mutation ledger is authoritative for this guard.
    if (current.initial_workspace_digest !== input.workspace_digest) {
      throw new Error('already_satisfied proof is bound to a stale workspace state.')
    }
    if (current.current_workspace_digest !== undefined && current.current_workspace_digest !== input.workspace_digest) {
      throw new Error('already_satisfied proof is bound to a stale workspace state.')
    }
    if (current.author_mutation_paths.length > 0) {
      throw new Error('already_satisfied proof requires the final workspace to match the task-start state with no net author mutation.')
    }
    const ids = new Set(input.requirement_ids)
    if (ids.size === 0) throw new Error('already_satisfied proof requires at least one explicit requirement.')
    const unknown = [...ids].filter((id) => !current.requirements.some((requirement) => requirement.id === id))
    if (unknown.length > 0) throw new Error(`already_satisfied proof referenced unknown requirements: ${unknown.join(', ')}`)
    if (ids.size !== current.requirements.length) throw new Error('already_satisfied proof must cover every explicit requirement.')
    const qualifyingValidationIds: string[] = []
    for (const requirement of current.requirements) {
      for (const validation of requirement.validations) {
        const qualifies = ids.has(requirement.id)
          && qualifyingRequirementValidation(requirement, validation, input.workspace_digest)
        if (qualifies) qualifyingValidationIds.push(validation.validation_id ?? validation.check_id, validation.check_id)
      }
    }
    if (input.proof_check_ids && !input.proof_check_ids.every((checkId) => qualifyingValidationIds.includes(checkId))) {
      throw new Error('already_satisfied proof references a check that is not a current qualifying validation.')
    }
    if (input.proof_check_ids && input.proof_check_ids.length === 0) {
      throw new Error('already_satisfied proof must name at least one qualifying validation when proof_check_ids is supplied.')
    }
    const allProofs = current.requirements.every((requirement) => requirement.validations.some((validation) =>
      ids.has(requirement.id) && qualifyingRequirementValidation(requirement, validation, input.workspace_digest)))
    if (!allProofs) throw new Error('already_satisfied proof requires fresh, controller-bound behavioral evidence for every requirement.')
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      current_workspace_digest: input.workspace_digest,
      requirements: current.requirements.map((requirement) => {
        const qualifying = requirement.validations.filter((validation) =>
          ids.has(requirement.id) && qualifyingRequirementValidation(requirement, validation, input.workspace_digest))
        return qualifying.length > 0
          ? {
              ...requirement,
              status: 'verified' as const,
              validation_check_ids: [...new Set([...requirement.validation_check_ids, ...qualifying.map((validation) => validation.check_id)])],
              failure: undefined,
            }
          : requirement
      }),
      effect_resolution: {
        disposition: 'already_satisfied',
        initial_digest: input.workspace_digest,
        current_digest: input.workspace_digest,
        requirement_validation_ids: input.proof_check_ids
          ? [...new Set(current.requirements.flatMap((requirement) => requirement.validations
            .filter((validation) => input.proof_check_ids!.includes(validation.validation_id ?? validation.check_id) || input.proof_check_ids!.includes(validation.check_id))
            .map((validation) => validation.validation_id ?? validation.check_id)))]
          : current.requirements.flatMap((requirement) => requirement.validations
            .filter((validation) => qualifyingRequirementValidation(requirement, validation, input.workspace_digest))
            .map((validation) => validation.validation_id ?? validation.check_id)),
        decided_at: this.#now().toISOString(),
      },
      phase: 'FINAL_VERIFY',
      phase_history: current.phase === 'FINAL_VERIFY'
        ? current.phase_history
        : [...current.phase_history, {
            from: current.phase,
            to: 'FINAL_VERIFY' as const,
            event: 'final_verify' as const,
            reason: 'Controller accepted already-satisfied proof for every explicit requirement.',
            workspace_digest: input.workspace_digest,
            guard_results: { workspace_current: true, all_requirements_validated: true, mutation_observed: false },
            transitioned_at: this.#now().toISOString(),
          }].slice(-200),
      review_required: false,
      updated_at: this.#now().toISOString(),
    })
    return this.session()
  }

  setPhase(phase: AuthorSessionRecord['phase'], reason = 'controller phase update'): AuthorSessionRecord {
    const current = this.session()
    if (current.phase === phase) return current
    const transitionedAt = this.#now().toISOString()
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      phase,
      phase_history: [...current.phase_history, {
        from: current.phase,
        to: phase,
        event: 'controller_set',
        reason,
        ...(current.current_workspace_digest ? { workspace_digest: current.current_workspace_digest } : {}),
        guard_results: {},
        transitioned_at: transitionedAt,
      }].slice(-200),
      updated_at: transitionedAt,
    })
    return this.session()
  }

  transitionPhase(event: AuthorPhaseEvent, reason: string = event): AuthorSessionRecord {
    const current = this.session()
    const next = nextAuthorPhase(current.phase, event)
    if (next === current.phase) return current
    const transitionedAt = this.#now().toISOString()
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      phase: next,
      phase_history: [...current.phase_history, {
        from: current.phase,
        to: next,
        event,
        reason,
        ...(current.current_workspace_digest ? { workspace_digest: current.current_workspace_digest } : {}),
        guard_results: {},
        transitioned_at: transitionedAt,
      }].slice(-200),
      updated_at: transitionedAt,
    })
    return this.session()
  }

  /** Guarded transition variant used by headless orchestration. The legacy
   * permissive setter remains available for restoring old snapshots and UI
   * hints, but completion-critical transitions should carry guard evidence. */
  transitionPhaseChecked(event: AuthorPhaseEvent, facts: AuthorPhaseGuardFacts, reason?: string): { session: AuthorSessionRecord; guard: AuthorPhaseGuardResult } {
    const current = this.session()
    const guard = guardAuthorPhaseTransition(current.phase, event, facts)
    if (!guard.allowed) throw new Error(guard.reason)
    const next = nextAuthorPhase(current.phase, event)
    if (next === current.phase) return { session: current, guard }
    const transitionedAt = this.#now().toISOString()
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      phase: next,
      phase_history: [...current.phase_history, {
        from: current.phase,
        to: next,
        event,
        reason: reason ?? guard.reason,
        ...(current.current_workspace_digest ? { workspace_digest: current.current_workspace_digest } : {}),
        guard_results: guard.guard_results,
        transitioned_at: transitionedAt,
      }].slice(-200),
      updated_at: transitionedAt,
    })
    return { session: this.session(), guard }
  }

  requirements(): AuthorRequirement[] {
    return this.session().requirements
  }

  requirementPrompt(): string {
    const requirements = this.requirements()
    if (requirements.length === 0) return ''
    return [
      'Controller requirement ledger:',
      ...requirements.map((requirement) => `- ${requirement.id} [${requirement.status}] ${requirement.description} (proof: ${requirement.accepted_proof_semantics.join('|')}; minimum ${requirement.proof_policy.minimum_strength})`),
      ...(this.#compiledTask?.invariants.length
        ? ['Task invariants (must be preserved):', ...this.#compiledTask.invariants.map((invariant) => `- ${invariant}`)]
        : []),
      ...(this.#compiledTask?.derived_hypotheses.length
        ? ['Derived exploration hypotheses (inspect them; they are not completion requirements):', ...this.#compiledTask.derived_hypotheses.map((hypothesis) => `- ${hypothesis}`)]
        : []),
      'Bind each controller check to the requirement IDs it validates through target.contract_ids. The controller independently checks target semantics, state digest, capability, and evidence strength. A review is not completion; every requirement needs a fresh qualifying controller check before /done.',
    ].join('\n')
  }

  /**
   * Record only a complete controller assessment. The author may request a
   * check, but it cannot manufacture the digest, binding, strength, targets,
   * or qualification required by this method.
   */
  recordValidation(input: {
    requirement_ids: readonly string[]
    assessment: AuthorRequirementValidation
    failure?: string
  }): AuthorSessionRecord {
    const current = this.session()
    const ids = [...new Set(input.requirement_ids)]
    if (ids.length === 0) return current
    const known = new Set(current.requirements.map((requirement) => requirement.id))
    const unknown = ids.filter((id) => !known.has(id))
    if (unknown.length > 0) throw new Error(`Validation referenced unknown author requirement: ${unknown.join(', ')}`)
    if (ids.length !== 1) throw new Error('Each controller validation assessment must bind exactly one requirement.')
    if (!isControllerProducedRequirementValidation(input.assessment)) {
      throw new Error('Controller validation assessment must come from the controller proof binder; author-supplied proof records are not accepted.')
    }
    const assessment = authorRequirementValidationSchema.parse(input.assessment)
    const requirementId = ids[0]!
    if (!assessment.requirement_id || assessment.requirement_id !== requirementId) {
      throw new Error('Controller validation assessment must identify the requested requirement.')
    }
    if (!assessment.request_id) throw new Error('Controller validation assessment must retain its Check Runtime request ID.')
    if (!current.current_workspace_digest) throw new Error('Controller validation requires a live workspace digest captured at task start.')
    if (assessment.workspace_digest !== current.current_workspace_digest) {
      throw new Error('Controller validation is bound to a stale workspace state.')
    }
    const at = this.#now().toISOString()
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      requirements: current.requirements.map((requirement) => {
        if (requirement.id !== requirementId) return requirement
        const proof = {
          ...assessment,
          validation_id: assessment.validation_id ?? `reqval_${createHash('sha256').update(canonicalCritiqueJson({ requirement: requirement.id, request: assessment.request_id, check: assessment.check_id, digest: assessment.workspace_digest })).digest('hex').slice(0, 24)}`,
          requirement_id: requirement.id,
        }
        const sufficient = proof.result === 'passed'
          && proof.qualification === 'qualifying'
          && proof.binding === 'valid'
          && proof.evidence_eligible
          && evidenceStrengthAtLeast(proof.maximum_strength, requirement.proof_policy.minimum_strength)
          && (requirement.proof_policy.accepted_capabilities.length === 0
            || requirement.proof_policy.accepted_capabilities.includes(proof.capability))
          && !(requirement.kind !== 'compatibility'
            && requirement.proof_policy.regression_only_capabilities.includes(proof.capability))
          && (requirement.proof_policy.accepted_semantics.length === 0
            ? requirement.accepted_proof_semantics.includes(proof.proof_semantics)
            : requirement.proof_policy.accepted_semantics.includes(proof.proof_semantics))
          && (proof.targeted_paths.length > 0 || proof.targeted_symbols.length > 0 || proof.targeted_tests.length > 0 || proof.targeted_regions.length > 0 || Boolean(proof.targeted_query))
          && proof.workspace_digest === current.current_workspace_digest
        if (!sufficient) {
          return {
            ...requirement,
            status: 'failed',
            validations: [...requirement.validations, proof],
            ...(input.failure?.trim() ? { failure: input.failure.trim().slice(0, 2_000) } : { failure: [...proof.binding_reasons, ...proof.reasons].filter((item, index, all) => all.indexOf(item) === index).join(' ') || `Check ${proof.check_id} did not provide accepted controller-bound proof.` }),
          }
        }
        return {
          ...requirement,
          status: 'verified',
          validation_check_ids: [...new Set([...requirement.validation_check_ids, proof.check_id])],
          validations: [...requirement.validations, proof],
          failure: undefined,
        }
      }),
      phase: 'VALIDATE',
      ...(current.phase !== 'VALIDATE' ? {
        phase_history: [...current.phase_history, {
          from: current.phase,
          to: 'VALIDATE' as const,
          event: 'validation_requested',
          reason: `Controller assessed ${assessment.check_id}.`,
          workspace_digest: current.current_workspace_digest,
          guard_results: {},
          transitioned_at: at,
        }].slice(-200),
      } : {}),
      updated_at: at,
    })
    return this.session()
  }

  requestReview(reason: 'write_budget' | 'user_review' | 'user_done', input?: {
    capsule_digest?: `sha256:${string}`
  }): AuthorReviewHandoff {
    const current = this.session()
    if (current.changed_paths.length === 0 && reason === 'write_budget') {
      throw new Error('Author write-budget review requires at least one write.')
    }
    const suppliedDigest = input?.capsule_digest !== undefined
    const capsuleDigest = input?.capsule_digest
      ?? `sha256:${createHash('sha256').update(current.changed_paths.join('\0')).digest('hex')}`
    const handoff = authorReviewHandoffSchema.parse({
      schema_version: 'critique.author-review-handoff.v1',
      author_session_id: current.author_session_id,
      task_id: current.task.task_id,
      intent: current.task.intent,
      acceptance_criteria: current.task.acceptance_criteria,
      constraints: current.task.constraints,
      capsule_digest: capsuleDigest,
      changed_paths: current.changed_paths,
      write_count: current.writes_used,
      gate: reason,
      author_transcript_withheld: true,
      handed_off_at: this.#now().toISOString(),
    })
    this.#handoffDigestSource.set(handoffKey(handoff), suppliedDigest)
    const transitionedAt = handoff.handed_off_at
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      phase: current.phase === 'FINAL_VERIFY' ? current.phase : 'REVIEW',
      ...(current.phase !== 'FINAL_VERIFY' && current.phase !== 'REVIEW' ? {
        phase_history: [...current.phase_history, {
          from: current.phase,
          to: 'REVIEW' as const,
          event: 'review_requested',
          reason,
          ...(current.current_workspace_digest ? { workspace_digest: current.current_workspace_digest } : {}),
          guard_results: {},
          transitioned_at: transitionedAt,
        }].slice(-200),
      } : {}),
      review_required: true,
      status: 'review_pending',
      updated_at: transitionedAt,
    })
    return handoff
  }

  async runReview(input: {
    cwd: string
    transcript: string
    handoff: AuthorReviewHandoff
    on_generation?: (generation: PiProviderGeneration) => void | Promise<void>
  }): Promise<{ result: CritiqueCodeLocalReviewResult; handoff: AuthorReviewHandoff }> {
    const requestedHandoff = authorReviewHandoffSchema.parse(input.handoff)
    if (input.transcript && requestedHandoff.intent.includes(input.transcript)) {
      throw new Error('Author transcript leaked into the review handoff intent.')
    }
    const serialized = JSON.stringify(requestedHandoff)
    if (input.transcript && serialized.includes(input.transcript)) {
      throw new Error('Author transcript leaked into the specialist review handoff.')
    }
    const repositoryRoot = await findRepositoryRoot(input.cwd)
    const captured = await (this.#captureWorkspace?.() ?? buildWorkingTreeCapsule({ repositoryRoot }))
    this.recordWorkspaceObservation({
      source: 'external',
      workspace_digest: captured.digest,
      changed_paths: [],
    })
    const hasSuppliedDigest = this.#handoffDigestSource.get(handoffKey(requestedHandoff)) ?? true
    if (hasSuppliedDigest && captured.digest !== requestedHandoff.capsule_digest) {
      throw new Error(`Author review handoff captured capsule is stale: expected ${requestedHandoff.capsule_digest}, but the current workspace is ${captured.digest}.`)
    }
    const handoff = hasSuppliedDigest
      ? requestedHandoff
      : authorReviewHandoffSchema.parse({ ...requestedHandoff, capsule_digest: captured.digest })
    const result = await this.#review({
      cwd: input.cwd,
      intent: handoff.intent,
      acceptance_criteria: handoff.acceptance_criteria,
      constraints: handoff.constraints,
      expected_capsule_digest: captured.digest,
      ...(input.on_generation ? { on_generation: input.on_generation } : {}),
    })
    const afterReview = await (this.#captureWorkspace?.() ?? buildWorkingTreeCapsule({ repositoryRoot }))
    if (afterReview.digest !== captured.digest) {
      throw new Error(`Author review workspace changed during the review: captured ${captured.digest}, but the current workspace is ${afterReview.digest}.`)
    }
    if (result.kind === 'outcome') {
      const current = this.session()
      const complete = hasCompleteReview(result.outcome)
      const reportStatus = result.outcome.report?.status ?? result.outcome.status
      const blockingFindings = result.outcome.report?.findings.length ?? 0
      const currentDigest = current.current_workspace_digest
      const requirementsCurrent = !this.#requireValidation || (Boolean(currentDigest)
        && current.requirements.every((requirement) => requirement.status === 'verified'
          && requirement.validations.some((validation) => qualifyingRequirementValidation(requirement, validation, currentDigest))))
      // A clean review is necessary but not sufficient.  If the controller
      // has not yet bound qualifying proof for every requirement, remain in
      // VALIDATE so a silent reviewer cannot create a no-change completion.
      const nextPhase = complete
        ? blockingFindings > 0 ? 'REPAIR' : requirementsCurrent ? 'FINAL_VERIFY' : 'VALIDATE'
        : 'REVIEW'
      const transitionedAt = this.#now().toISOString()
      const phaseHistory = nextPhase !== current.phase
        ? [...current.phase_history, {
            from: current.phase,
            to: nextPhase as AuthorSessionRecord['phase'],
            event: blockingFindings > 0 ? 'repair_required' as const : 'review_complete' as const,
            reason: blockingFindings > 0
              ? 'Independent review produced actionable findings.'
              : requirementsCurrent
                ? 'Independent review completed without blocking findings and all requirement proofs are current.'
                : 'Independent review completed without blocking findings; controller validation is still required.',
            ...(current.current_workspace_digest ? { workspace_digest: current.current_workspace_digest } : {}),
            guard_results: {
              review_complete: complete,
              no_blocking_findings: blockingFindings === 0,
              requirements_current: requirementsCurrent,
            },
            transitioned_at: transitionedAt,
          }]
        : current.phase_history
      this.#session = authorSessionRecordSchema.parse({
        ...current,
        phase: nextPhase,
        phase_history: phaseHistory.slice(-200),
        last_review_run_id: result.outcome.route.review_run_id,
        status: !complete ? 'blocked' : blockingFindings > 0 ? 'repairing' : 'authoring',
        // `review_required` tracks the independent review gate itself.  A
        // clean review can be fresh even when requirement validation is still
        // pending; the completion gate will require that evidence separately
        // without needlessly rerunning `/review` on EOF.
        review_required: !complete,
        limitations: !complete
          ? [...current.limitations, `Review remained ${reportStatus}; author completion is blocked until a complete review report is available.`].slice(0, 100)
          : current.limitations,
        updated_at: transitionedAt,
      })
    }
    return { result, handoff }
  }

  async applyVerifiedRepair(input: {
    run: RepairPortfolioRun
    applied_paths: readonly string[]
    patch_digest: `sha256:${string}`
  }): Promise<ApplyRepairToAuthorWorkspace> {
    const current = this.session()
    const candidate = selectVerifiedRepairCandidate(input.run)
    if (!candidate) {
      throw new Error('Author apply requires a stored Repair Portfolio selection with a verified winner.')
    }
    const applyKey = `${input.run.plan.repair_run_id}:${candidate.assignment.candidate_id}`
    if (this.#applied.has(applyKey) || await this.#appliedStore?.has(input.run.plan.repair_run_id, candidate.assignment.candidate_id)) {
      throw new Error('Verified repair candidate was already applied to this author workspace.')
    }
    const record = applyRepairToAuthorWorkspaceSchema.parse({
      schema_version: 'critique.author-apply-repair.v1',
      apply_id: id('arap', { session: current.author_session_id, candidate: candidate.assignment.candidate_id, run: input.run.plan.repair_run_id }),
      author_session_id: current.author_session_id,
      repair_run_id: input.run.plan.repair_run_id,
      selected_candidate_id: candidate.assignment.candidate_id,
      applied_paths: [...input.applied_paths],
      patch_digest: input.patch_digest,
      applied_at: this.#now().toISOString(),
    })
    this.#applied.add(applyKey)
    await this.#appliedStore?.record(input.run.plan.repair_run_id, candidate.assignment.candidate_id)
    const appliedAt = record.applied_at
    const nextDigest = (current.current_workspace_digest ?? current.initial_workspace_digest) as `sha256:${string}` | undefined
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      last_repair_run_id: input.run.plan.repair_run_id,
      changed_paths: [...new Set([...current.changed_paths, ...input.applied_paths])].sort(),
      phase: 'VALIDATE',
      phase_history: [...current.phase_history, {
        from: current.phase,
        to: 'VALIDATE' as const,
        event: 'repair_applied' as const,
        reason: 'A verified repair winner was applied; all prior proof must be rerun.',
        ...(nextDigest ? { workspace_digest: nextDigest } : {}),
        guard_results: { verified_repair: true },
        transitioned_at: appliedAt,
      }].slice(-200),
      ...(nextDigest ? {
        effect_resolution: mutationEffect({ current, current_digest: nextDigest, paths: [...new Set([...current.author_mutation_paths, ...input.applied_paths])], at: appliedAt }),
      } : { effect_resolution: 'mutation' as const }),
      last_review_run_id: undefined,
      requirements: current.requirements.map((requirement) => requirement.status === 'verified'
        ? {
            ...requirement,
            status: 'stale' as const,
            failure: 'Verified repair changed the repository; rerun controller validation.',
          }
        : requirement),
      status: 'review_pending',
      review_required: true,
      updated_at: appliedAt,
    })
    return record
  }

  decideDone(input: {
    outcome: CritiqueCodeReviewOutcome
    override?: AuthorUserOverride
    workspace_digest?: `sha256:${string}`
  }): AuthorDoneDecision {
    const current = this.session()
    if (!current.last_review_run_id) throw new Error('Author done requires a reviewed Outcome.')
    if (this.#requireValidation) {
      if (input.workspace_digest && current.current_workspace_digest
        && input.workspace_digest !== current.current_workspace_digest) {
        throw new Error('Author done is bound to a stale workspace state; reconcile before finalization.')
      }
      const netMutationObserved = current.author_mutation_paths.length > 0
        || (current.initial_workspace_digest !== undefined
          && current.current_workspace_digest !== undefined
          && current.initial_workspace_digest !== current.current_workspace_digest)
      if (current.task.expected_effect === 'mutation_required' && !netMutationObserved) {
        if (effectDisposition(current.effect_resolution) !== 'already_satisfied') {
          throw new Error('Author done requires a mutation or controller-owned already-satisfied behavioral proof for every requirement.')
        }
      }
      const stateDigest = input.workspace_digest ?? current.current_workspace_digest
      if (!stateDigest) throw new Error('Author done requires a live workspace digest captured immediately before finalization.')
      if (current.current_workspace_digest !== stateDigest) throw new Error('Author done is bound to a stale workspace state; reconcile before finalization.')
      const unresolved = current.requirements.filter((requirement) => requirement.status !== 'verified'
        || !requirement.validations.some((validation) => qualifyingRequirementValidation(requirement, validation, stateDigest)))
      if (unresolved.length > 0) {
        throw new Error(`Author done requires a passed controller validation for every requirement; unverified requirement(s): ${unresolved.map((item) => item.id).join(', ')}`)
      }
    }
    const completeReview = hasCompleteReview(input.outcome)
    const findings = input.outcome.report?.findings ?? []
    if (!completeReview && !input.override && findings.length === 0) {
      throw new Error(`Author done requires a complete review; the last review is ${input.outcome.report?.status ?? input.outcome.status}. Record an explicit user override to continue.`)
    }
    const blocking = completeReview
      ? findings.filter((item) => item.severity === 'critical' || item.severity === 'high')
      : findings
    const decision = authorDoneDecisionSchema.parse({
      schema_version: 'critique.author-done.v1',
      author_session_id: current.author_session_id,
      last_review_run_id: current.last_review_run_id,
      blocking_findings: blocking,
      none_promoted_is_not_correctness_proof: true,
      ...(input.override ? { user_override: input.override } : {}),
      completion_basis: blocking.length > 0 && !input.override
        ? 'blocked'
        : input.override ? 'user_override' : 'verified',
      outcome: blocking.length > 0 && !input.override ? 'blocked' : 'complete',
      decided_at: this.#now().toISOString(),
    })
    this.#session = authorSessionRecordSchema.parse({
      ...current,
      ...(input.override ? { user_override: input.override } : {}),
      ...(decision.outcome === 'complete' ? {
        phase: 'FINAL_VERIFY' as const,
        phase_history: [...current.phase_history, {
          from: current.phase,
          to: 'FINAL_VERIFY' as const,
          event: 'complete',
          reason: 'Final completion gate accepted live proof, regression, and review state.',
          ...(current.current_workspace_digest ? { workspace_digest: current.current_workspace_digest } : {}),
          guard_results: {
            all_requirements_validated: true,
            regression_clear: true,
            workspace_current: true,
            review_complete: completeReview,
          },
          transitioned_at: decision.decided_at,
        }].slice(-200),
      } : {}),
      status: decision.outcome === 'complete' ? 'complete' : 'blocked',
      limitations: [
        ...current.limitations,
        ...(!completeReview ? [`Review remained ${input.outcome.report?.status ?? input.outcome.status}; it was not treated as a successful completion.`] : []),
        ...(input.override ? [`User override recorded: ${input.override.reason}`] : []),
        'none_promoted is not a correctness proof.',
      ].slice(0, 100),
      updated_at: decision.decided_at,
    })
    return decision
  }
}
