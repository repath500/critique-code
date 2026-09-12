export type AuthorCycleStopReason = 'author_turn_budget' | 'review_cycle_budget' | 'repair_attempt_budget'

export type AuthorCycleState = {
  schema_version: 'critique.author-cycle-state.v1'
  budget: {
    max_author_turns: number
    max_review_cycles: number
    max_repair_attempts_per_finding: number
  }
  usage: {
    author_turns: number
    review_cycles: number
    repair_attempts_by_finding: Record<string, number>
  }
  stop_reason?: AuthorCycleStopReason
}

const DEFAULTS: AuthorCycleState['budget'] = {
  max_author_turns: 256,
  max_review_cycles: 12,
  max_repair_attempts_per_finding: 3,
}

function bounded(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && value! > 0 && value! <= 10_000 ? value! : fallback
}

export function isAuthorCycleState(value: unknown): value is AuthorCycleState {
  if (!value || typeof value !== 'object') return false
  const state = value as Partial<AuthorCycleState>
  const budget = state.budget
  const usage = state.usage
  return state.schema_version === 'critique.author-cycle-state.v1'
    && Boolean(budget && usage)
    && bounded(budget?.max_author_turns, -1) === budget?.max_author_turns
    && bounded(budget?.max_review_cycles, -1) === budget?.max_review_cycles
    && bounded(budget?.max_repair_attempts_per_finding, -1) === budget?.max_repair_attempts_per_finding
    && Number.isInteger(usage?.author_turns) && usage!.author_turns >= 0
    && Number.isInteger(usage?.review_cycles) && usage!.review_cycles >= 0
    && Object.entries(usage?.repair_attempts_by_finding ?? {}).every(([id, count]) => id.length > 0 && Number.isInteger(count) && count >= 0)
    && (state.stop_reason === undefined || ['author_turn_budget', 'review_cycle_budget', 'repair_attempt_budget'].includes(state.stop_reason))
}

export function createAuthorCycleState(
  budget?: Partial<AuthorCycleState['budget']>,
  restored?: unknown,
): AuthorCycleState {
  if (isAuthorCycleState(restored)) return structuredClone(restored)
  return {
    schema_version: 'critique.author-cycle-state.v1',
    budget: {
      max_author_turns: bounded(budget?.max_author_turns, DEFAULTS.max_author_turns),
      max_review_cycles: bounded(budget?.max_review_cycles, DEFAULTS.max_review_cycles),
      max_repair_attempts_per_finding: bounded(budget?.max_repair_attempts_per_finding, DEFAULTS.max_repair_attempts_per_finding),
    },
    usage: { author_turns: 0, review_cycles: 0, repair_attempts_by_finding: {} },
  }
}

export function recordAuthorCycle(
  current: AuthorCycleState,
  event: { kind: 'author_turn' } | { kind: 'review' } | { kind: 'repair'; finding_ids: readonly string[] },
): { state: AuthorCycleState; allowed: boolean; limitation?: string } {
  const state = structuredClone(current)
  delete state.stop_reason
  if (event.kind === 'author_turn') {
    if (state.usage.author_turns >= state.budget.max_author_turns) {
      state.stop_reason = 'author_turn_budget'
      return { state, allowed: false, limitation: `Task author-turn budget is exhausted at ${state.budget.max_author_turns} turns.` }
    }
    state.usage.author_turns += 1
    return { state, allowed: true }
  }
  if (event.kind === 'review') {
    if (state.usage.review_cycles >= state.budget.max_review_cycles) {
      state.stop_reason = 'review_cycle_budget'
      return { state, allowed: false, limitation: `Task review-cycle budget is exhausted at ${state.budget.max_review_cycles} reviews.` }
    }
    state.usage.review_cycles += 1
    return { state, allowed: true }
  }
  const findingIds = [...new Set(event.finding_ids)].sort()
  const exhausted = findingIds.find((id) => (state.usage.repair_attempts_by_finding[id] ?? 0) >= state.budget.max_repair_attempts_per_finding)
  if (exhausted) {
    state.stop_reason = 'repair_attempt_budget'
    return { state, allowed: false, limitation: `Repair attempt budget is exhausted for ${exhausted} at ${state.budget.max_repair_attempts_per_finding} attempts.` }
  }
  for (const id of findingIds) state.usage.repair_attempts_by_finding[id] = (state.usage.repair_attempts_by_finding[id] ?? 0) + 1
  return { state, allowed: true }
}
