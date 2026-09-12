import type { AuthorSessionRecord } from '@critique/protocol'

export type AuthorPhaseEvent =
  | 'intake_complete'
  | 'exploration_complete'
  | 'plan_accepted'
  | 'mutation_observed'
  | 'validation_requested'
  | 'validation_passed'
  | 'validation_failed'
  | 'review_requested'
  | 'review_complete'
  | 'repair_required'
  | 'repair_applied'
  | 'final_verify'
  | 'complete'
  | 'blocked'

export type AuthorPhaseGuardFacts = {
  explicit_requirements: number
  mapped_requirements: number
  accepted_plan: boolean
  mutation_observed: boolean
  already_satisfied: boolean
  all_requirements_validated: boolean
  regression_clear: boolean
  review_complete: boolean
  blocking_findings: number
  repair_verified: boolean
  workspace_current: boolean
}

export type AuthorPhaseGuardResult = {
  allowed: boolean
  guard_results: Record<string, boolean>
  reason: string
}

const transitionTable: Record<AuthorSessionRecord['phase'], Partial<Record<AuthorPhaseEvent, AuthorSessionRecord['phase']>>> = {
  INTAKE: { intake_complete: 'EXPLORE', blocked: 'REPLAN' },
  EXPLORE: { exploration_complete: 'PLAN', plan_accepted: 'IMPLEMENT', blocked: 'REPLAN' },
  PLAN: { plan_accepted: 'IMPLEMENT', exploration_complete: 'PLAN', blocked: 'REPLAN' },
  IMPLEMENT: { mutation_observed: 'IMPLEMENT', validation_requested: 'VALIDATE', review_requested: 'REVIEW', blocked: 'REPLAN' },
  VALIDATE: { validation_passed: 'REVIEW', validation_failed: 'REPLAN', mutation_observed: 'IMPLEMENT', review_requested: 'REVIEW' },
  REPLAN: { exploration_complete: 'PLAN', plan_accepted: 'IMPLEMENT', validation_requested: 'VALIDATE', blocked: 'REPLAN' },
  REVIEW: { review_complete: 'FINAL_VERIFY', repair_required: 'REPAIR', validation_requested: 'VALIDATE', blocked: 'REPLAN' },
  REPAIR: { repair_applied: 'VALIDATE', validation_failed: 'REPLAN', blocked: 'REPLAN' },
  FINAL_VERIFY: { final_verify: 'FINAL_VERIFY', complete: 'FINAL_VERIFY', validation_failed: 'REPLAN', mutation_observed: 'IMPLEMENT' },
}

export function nextAuthorPhase(current: AuthorSessionRecord['phase'], event: AuthorPhaseEvent): AuthorSessionRecord['phase'] {
  return transitionTable[current][event] ?? (() => {
    throw new Error(`Author phase ${current} cannot consume event ${event}.`)
  })()
}

/**
 * Validate exit conditions separately from the transition table. Pi can pick
 * any action within a phase; only these controller facts can move the author
 * across a correctness boundary.
 */
export function guardAuthorPhaseTransition(
  current: AuthorSessionRecord['phase'],
  event: AuthorPhaseEvent,
  facts: AuthorPhaseGuardFacts,
): AuthorPhaseGuardResult {
  const guardResults: Record<string, boolean> = {}
  const requireGuard = (name: string, value: boolean) => { guardResults[name] = value; return value }
  try {
    nextAuthorPhase(current, event)
  } catch (error) {
    return { allowed: false, guard_results: guardResults, reason: error instanceof Error ? error.message : String(error) }
  }
  if (current === 'INTAKE' && event === 'intake_complete') {
    requireGuard('task_compiled', facts.explicit_requirements > 0 || facts.workspace_current)
  } else if (current === 'EXPLORE' && event === 'exploration_complete') {
    requireGuard('requirements_mapped_or_limited', facts.mapped_requirements >= facts.explicit_requirements)
  } else if ((current === 'PLAN' || current === 'REPLAN') && event === 'plan_accepted') {
    requireGuard('accepted_plan', facts.accepted_plan)
  } else if (current === 'IMPLEMENT' && event === 'validation_requested') {
    requireGuard('mutation_or_no_change_request', facts.mutation_observed || facts.already_satisfied)
  } else if (current === 'VALIDATE' && event === 'validation_passed') {
    requireGuard('all_requirements_validated', facts.all_requirements_validated)
    requireGuard('regression_clear', facts.regression_clear)
  } else if (current === 'REVIEW' && event === 'review_complete') {
    requireGuard('review_complete', facts.review_complete)
    requireGuard('requirements_current', facts.workspace_current)
    requireGuard('all_requirements_validated', facts.all_requirements_validated)
    requireGuard('no_blocking_findings', facts.blocking_findings === 0)
  } else if (current === 'REVIEW' && event === 'repair_required') {
    requireGuard('review_complete', facts.review_complete)
    requireGuard('blocking_findings', facts.blocking_findings > 0)
  } else if (current === 'REPAIR' && event === 'repair_applied') {
    requireGuard('verified_repair', facts.repair_verified)
  } else if (current === 'FINAL_VERIFY' && event === 'complete') {
    requireGuard('all_requirements_validated', facts.all_requirements_validated)
    requireGuard('regression_clear', facts.regression_clear)
    requireGuard('workspace_current', facts.workspace_current)
    requireGuard('review_complete', facts.review_complete)
  }
  const failed = Object.entries(guardResults).filter(([, value]) => !value).map(([name]) => name)
  return {
    allowed: failed.length === 0,
    guard_results: guardResults,
    reason: failed.length === 0 ? `Phase ${current} accepted ${event}.` : `Phase ${current} cannot accept ${event}; failed guard(s): ${failed.join(', ')}.`,
  }
}

export function transitionAuthorPhaseChecked(input: {
  current: AuthorSessionRecord['phase']
  event: AuthorPhaseEvent
  facts: AuthorPhaseGuardFacts
}): { phase: AuthorSessionRecord['phase']; guard: AuthorPhaseGuardResult } {
  const guard = guardAuthorPhaseTransition(input.current, input.event, input.facts)
  if (!guard.allowed) throw new Error(guard.reason)
  return { phase: nextAuthorPhase(input.current, input.event), guard }
}

export class AuthorPhaseMachine {
  #phase: AuthorSessionRecord['phase']
  constructor(initial: AuthorSessionRecord['phase'] = 'INTAKE') { this.#phase = initial }
  phase(): AuthorSessionRecord['phase'] { return this.#phase }
  transition(event: AuthorPhaseEvent): AuthorSessionRecord['phase'] {
    this.#phase = nextAuthorPhase(this.#phase, event)
    return this.#phase
  }
}

export function phaseObjective(phase: AuthorSessionRecord['phase']): string {
  switch (phase) {
    case 'INTAKE': return 'Understand the explicit task contract and preserve user constraints.'
    case 'EXPLORE': return 'Map relevant definitions, callers, consumers, and tests before editing.'
    case 'PLAN': return 'Declare expected surfaces and evidence for each requirement.'
    case 'IMPLEMENT': return 'Make the smallest plan-aligned mutation through controller tools.'
    case 'VALIDATE': return 'Run controller-scheduled checks and bind evidence to the live state.'
    case 'REPLAN': return 'Resolve failed evidence, regressions, or scope divergence with a revised plan.'
    case 'REVIEW': return 'Obtain an independent review over the exact current workspace state.'
    case 'REPAIR': return 'Apply only a verified repair candidate and preserve requirement truth.'
    case 'FINAL_VERIFY': return 'Revalidate every requirement and review the final exact state before done.'
  }
}
