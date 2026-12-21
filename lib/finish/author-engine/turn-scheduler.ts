export type TurnRequirementState = {
  id: string
  description: string
  status: string
  failure?: string
}

export type TurnFailureClass =
  | 'setup'
  | 'permission'
  | 'flaky'
  | 'stale_edit'
  | 'implementation'

export type AuthorTurnControllerState = {
  expected_effect: 'mutation_required' | 'read_only' | 'mutation_optional'
  turns_used: number
  max_turns: number
  stop_reason?: 'complete' | 'max_tokens' | 'aborted' | 'error' | 'timeout' | 'controller_abort'
  mutated_paths: readonly string[]
  workspace_digest?: string
  previous_workspace_digest?: string
  requirements: readonly TurnRequirementState[]
  validation_ran?: boolean
  validation_passed?: boolean
  validation_limitations?: readonly string[]
  regressions?: readonly string[]
  review_findings_count?: number
  last_failure_signature?: string
  previous_failure_signature?: string
  recovery_attempts?: number
  deadline_exceeded?: boolean
  budget_exhausted?: boolean
  approval_required?: boolean
  cancelled?: boolean
}

export type AuthorTurnDecision =
  | { action: 'finalize'; reason: string }
  | { action: 'validate'; reason: string }
  | { action: 'continue'; prompt: string; reason: string }
  | { action: 'recover'; classification: TurnFailureClass; prompt: string; reason: string }
  | { action: 'stop'; status: 'blocked' | 'budget' | 'timeout' | 'cancelled'; reason: string }

const SETUP_PATTERN = /\b(?:ENOENT|MODULE_NOT_FOUND|Cannot find module|command not found|not installed|missing dependency|ECONNREFUSED|ENOTFOUND|fixture missing|setup|configure a repository test script|checks need setup)\b/i
const PERMISSION_PATTERN = /\b(?:EACCES|EPERM|permission denied|unauthorized|forbidden|approval required|access denied)\b/i
const FLAKY_PATTERN = /\b(?:flaky|transient|ETIMEDOUT|timeout|timed out|EAI_AGAIN|rate limit|429|503)\b/i
const STALE_EDIT_PATTERN = /\b(?:stale|changed after|digest mismatch|conflict|cas write|precondition failed)\b/i

export function classifyTurnFailure(text: string): TurnFailureClass {
  if (PERMISSION_PATTERN.test(text)) return 'permission'
  if (SETUP_PATTERN.test(text)) return 'setup'
  if (STALE_EDIT_PATTERN.test(text)) return 'stale_edit'
  if (FLAKY_PATTERN.test(text)) return 'flaky'
  return 'implementation'
}

export function buildCompactTurnPacket(input: {
  unresolved: readonly TurnRequirementState[]
  changed_paths: readonly string[]
  limitations?: readonly string[]
  regressions?: readonly string[]
  next_action: string
}): string {
  const lines: string[] = ['Unresolved controller state (finish only what remains):']
  if (input.unresolved.length > 0) {
    lines.push('Requirements still unresolved:')
    for (const req of input.unresolved.slice(0, 12)) {
      const detail = req.failure ? ` — ${req.failure.replace(/\s+/g, ' ').trim().slice(0, 240)}` : ''
      lines.push(`- ${req.id} [${req.status}]: ${req.description}${detail}`)
    }
  }
  if (input.changed_paths.length > 0) {
    lines.push(`Changed files so far: ${input.changed_paths.slice(0, 20).join(', ')}`)
  }
  if (input.regressions && input.regressions.length > 0) {
    lines.push(`Regressions observed: ${input.regressions.slice(0, 8).join('; ')}`)
  }
  if (input.limitations && input.limitations.length > 0) {
    lines.push(`Failed observations: ${input.limitations.slice(0, 4).map((item) => item.replace(/\s+/g, ' ').trim().slice(0, 240)).join(' | ')}`)
  }
  lines.push(`Next action: ${input.next_action}`)
  return lines.join('\n')
}

/**
 * Pure conditional scheduler replacing fixed continuation arrays in headless
 * mode and autonomous goal loops. It never manufactures verification: returning
 * `finalize` hands off to controller validation and independent review.
 */
export function decideNextAuthorTurn(state: AuthorTurnControllerState): AuthorTurnDecision {
  if (state.cancelled || state.stop_reason === 'aborted' || state.stop_reason === 'controller_abort') {
    return { action: 'stop', status: 'cancelled', reason: 'Run was cancelled; stopping with no further model turns.' }
  }
  if (state.deadline_exceeded || state.stop_reason === 'timeout') {
    return { action: 'stop', status: 'timeout', reason: 'Wall deadline exceeded; preserving current candidate diff.' }
  }
  if (state.approval_required) {
    return { action: 'stop', status: 'blocked', reason: 'User approval is required before continuing.' }
  }
  if (state.budget_exhausted) {
    return { action: 'stop', status: 'budget', reason: 'Spend budget exhausted; preserving current candidate diff.' }
  }

  const unresolved = state.requirements.filter((req) => req.status !== 'verified' && req.status !== 'validated' && req.status !== 'satisfied')
  const failed = state.requirements.filter((req) => req.status === 'failed')
  const limitations = [...(state.validation_limitations ?? [])].filter(Boolean)
  const regressions = [...(state.regressions ?? [])].filter(Boolean)
  const hasCandidate = state.mutated_paths.length > 0
  const unchangedWorkspace = Boolean(
    state.workspace_digest
    && state.previous_workspace_digest
    && state.workspace_digest === state.previous_workspace_digest,
  )
  const repeatedFailure = Boolean(
    state.last_failure_signature
    && state.previous_failure_signature
    && state.last_failure_signature === state.previous_failure_signature,
  )

  if (state.expected_effect === 'read_only') {
    if (state.stop_reason === 'complete' || state.turns_used >= state.max_turns) {
      return { action: 'stop', status: state.stop_reason === 'complete' ? 'blocked' : 'budget', reason: 'Read-only turn completed.' }
    }
  }

  // If validation already ran and passed with zero regressions and zero unresolved
  // requirements, finalize directly through independent review without another prompt.
  if (state.validation_ran && state.validation_passed && regressions.length === 0 && unresolved.length === 0) {
    return { action: 'finalize', reason: 'Candidate passed scheduled validation; proceeding directly to native review.' }
  }

  // A candidate exists and validation has not yet checked this turn's state:
  // check it directly before spending another outer prompt.
  if (hasCandidate && !state.validation_ran && state.stop_reason !== 'error') {
    return { action: 'validate', reason: 'Candidate patch exists; run controller validation before issuing another prompt.' }
  }

  // Check for fatal/unchanged infra or repeated failure signatures before spending more turns.
  const combinedFailureText = [
    ...failed.map((req) => req.failure ?? ''),
    ...limitations,
    ...regressions,
  ].filter(Boolean).join(' ')
  if (combinedFailureText && (repeatedFailure || (state.validation_ran && !state.validation_passed && unchangedWorkspace))) {
    const classification = classifyTurnFailure(combinedFailureText)
    const recoveries = state.recovery_attempts ?? 0
    if ((classification === 'setup' || classification === 'permission') && unchangedWorkspace) {
      return {
        action: 'stop',
        status: 'blocked',
        reason: `Unchanged ${classification} blocker prevents progress: ${combinedFailureText.slice(0, 200)}`,
      }
    }
    if (recoveries >= 1) {
      return {
        action: 'stop',
        status: 'blocked',
        reason: `Repeated ${classification} failure with no new progress; stopping with candidate retained.`,
      }
    }
    if (state.turns_used < state.max_turns) {
      const strategy = classification === 'stale_edit'
        ? 'Re-read the affected files at their current digest before applying a targeted edit.'
        : classification === 'flaky'
          ? 'Re-run only the affected failing check once after confirming workspace state is clean.'
          : 'Inspect an unchanged caller or sibling test and try a different minimal fix.'
      return {
        action: 'recover',
        classification,
        reason: `Repeated ${classification} failure detected; issuing one bounded recovery turn.`,
        prompt: buildCompactTurnPacket({
          unresolved: failed.length > 0 ? failed : unresolved,
          changed_paths: state.mutated_paths,
          limitations,
          regressions,
          next_action: strategy,
        }),
      }
    }
  }

  // Setup/permission blockers on a failed validation should stop immediately even on first hit
  // if no candidate fix can resolve them.
  if (state.validation_ran && !state.validation_passed && combinedFailureText) {
    const classification = classifyTurnFailure(combinedFailureText)
    if (classification === 'permission' || (classification === 'setup' && /checks need setup|configure a repository test script/i.test(combinedFailureText))) {
      return {
        action: 'stop',
        status: 'blocked',
        reason: `Validation blocked by ${classification}: ${combinedFailureText.slice(0, 200)}`,
      }
    }
  }

  // If turn budget is exhausted, finalize if we have a candidate or stop cleanly.
  if (state.turns_used >= state.max_turns) {
    if (hasCandidate || state.expected_effect !== 'mutation_required') {
      return { action: 'finalize', reason: 'Turn limit reached with candidate state; proceeding to completion gate.' }
    }
    return { action: 'stop', status: 'budget', reason: 'Turn limit reached before producing a candidate patch.' }
  }

  // If a review produced promoted findings, route a targeted repair continuation.
  if ((state.review_findings_count ?? 0) > 0) {
    return {
      action: 'continue',
      reason: `Independent review reported ${state.review_findings_count} promoted finding(s).`,
      prompt: buildCompactTurnPacket({
        unresolved,
        changed_paths: state.mutated_paths,
        limitations,
        regressions,
        next_action: 'Address the promoted review findings with minimal targeted edits, then re-run validation.',
      }),
    }
  }

  // If validation ran and failed (or missed a requirement), issue a compact targeted packet.
  if (state.validation_ran && (!state.validation_passed || regressions.length > 0 || failed.length > 0 || unresolved.length > 0)) {
    const targets = failed.length > 0 ? failed : unresolved
    return {
      action: 'continue',
      reason: `Controller validation left ${targets.length} requirement(s) unresolved or introduced regression(s).`,
      prompt: buildCompactTurnPacket({
        unresolved: targets,
        changed_paths: state.mutated_paths,
        limitations,
        regressions,
        next_action: 'Implement the missing behavior or fix the failing observation, keeping already-passing changes intact.',
      }),
    }
  }

  // When a mutation-required task made changes and didn't fail validation, finalize cleanly.
  if (hasCandidate && state.stop_reason === 'complete') {
    return { action: 'finalize', reason: 'Candidate exists and author completed cleanly; proceeding to validation and review.' }
  }

  // No candidate yet on a mutation-required task: ask once more with unresolved requirements.
  if (state.expected_effect === 'mutation_required' && !hasCandidate && unchangedWorkspace && state.turns_used >= 2) {
    return { action: 'stop', status: 'blocked', reason: 'No workspace edits produced across consecutive turns.' }
  }

  if (state.expected_effect !== 'mutation_required' && state.stop_reason === 'complete') {
    return { action: 'finalize', reason: 'Author completed cleanly; proceeding to completion gate.' }
  }

  return {
    action: 'continue',
    reason: hasCandidate ? 'Unresolved requirements remain after author turn.' : 'No candidate edits observed yet.',
    prompt: buildCompactTurnPacket({
      unresolved,
      changed_paths: state.mutated_paths,
      limitations,
      regressions,
      next_action: hasCandidate
        ? 'Complete the remaining requirements and ensure relevant checks pass.'
        : 'Read the relevant files and apply the smallest change that satisfies the unresolved requirements.',
    }),
  }
}
