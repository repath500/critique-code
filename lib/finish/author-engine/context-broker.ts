import type {
  AuthorRequirement,
  AuthorSessionRecord,
  AuthorTaskContract,
} from '@critique/protocol'

import type { AuthorRepositoryContext } from './repository-context.ts'
import type { AuthorPlanRecord } from './plan-controller.ts'

export type AuthorKnownFact = {
  fact: string
  provenance: 'source_read' | 'repository_intelligence' | 'check' | 'controller'
  source_ids: string[]
  workspace_digest: `sha256:${string}`
}

export type AuthorFailedAttempt = {
  attempt_id: string
  reason: string
  changed_paths: string[]
  workspace_digest: `sha256:${string}`
  regression_ids?: string[]
}

export type CritiqueAuthorContext = {
  schema_version: 'critique.author-context.v1'
  task: AuthorTaskContract
  phase: AuthorSessionRecord['phase']
  workspace_digest: `sha256:${string}`
  objective: string
  requirements: Array<{
    id: string
    description: string
    status: AuthorRequirement['status']
    failure?: string
  }>
  invariants: string[]
  plan?: AuthorPlanRecord
  repository: AuthorRepositoryContext
  changed_paths: string[]
  diff_summary: {
    files: number
    additions?: number
    deletions?: number
  }
  validation_state: Array<{
    requirement_id: string
    status: AuthorRequirement['status']
    workspace_digest?: `sha256:${string}`
    check_ids: string[]
  }>
  regression_state: {
    introduced: string[]
    worsened: string[]
    pre_existing: string[]
    inconclusive: string[]
  }
  failed_attempts: AuthorFailedAttempt[]
  known_facts: AuthorKnownFact[]
  limitations: string[]
}

export function buildAuthorContext(input: {
  session: AuthorSessionRecord
  repository: AuthorRepositoryContext
  objective?: string
  plan?: AuthorPlanRecord
  diff_summary?: CritiqueAuthorContext['diff_summary']
  regression_state?: Partial<CritiqueAuthorContext['regression_state']>
  failed_attempts?: readonly AuthorFailedAttempt[]
  known_facts?: readonly AuthorKnownFact[]
}): CritiqueAuthorContext {
  const session = input.session
  const digest = session.current_workspace_digest ?? session.initial_workspace_digest ?? input.repository.workspace_digest
  const validationState = session.requirements.map((requirement) => ({
    requirement_id: requirement.id,
    status: requirement.status,
    ...(requirement.validations.at(-1) ? { workspace_digest: requirement.validations.at(-1)!.workspace_digest as `sha256:${string}` } : {}),
    check_ids: [...requirement.validation_check_ids],
  }))
  const facts = (input.known_facts ?? []).filter((fact) => fact.workspace_digest === digest)
  const failedAttempts = (input.failed_attempts ?? []).filter((attempt) => attempt.workspace_digest === digest).slice(-20)
  return {
    schema_version: 'critique.author-context.v1',
    task: session.task,
    phase: session.phase,
    workspace_digest: digest as `sha256:${string}`,
    objective: input.objective ?? session.task.intent,
    requirements: session.requirements.map((requirement) => ({
      id: requirement.id,
      description: requirement.description,
      status: requirement.status,
      ...(requirement.failure ? { failure: requirement.failure } : {}),
    })),
    invariants: [...new Set(input.session.task.constraints)],
    ...(input.plan ? { plan: input.plan } : {}),
    repository: input.repository,
    changed_paths: [...session.changed_paths].sort(),
    diff_summary: input.diff_summary ?? { files: session.changed_paths.length },
    validation_state: validationState,
    regression_state: {
      introduced: [...(input.regression_state?.introduced ?? [])],
      worsened: [...(input.regression_state?.worsened ?? [])],
      pre_existing: [...(input.regression_state?.pre_existing ?? [])],
      inconclusive: [...(input.regression_state?.inconclusive ?? [])],
    },
    failed_attempts: failedAttempts,
    known_facts: facts.slice(-40),
    limitations: [...new Set([
      ...input.repository.limitations,
      ...(input.repository.unresolved_specifiers.length > 0 ? ['Repository imports remain unresolved; absence is not proof.'] : []),
    ])].slice(0, 100),
  }
}

function lineForFact(fact: AuthorKnownFact): string {
  return `- ${fact.fact} [${fact.provenance}; ${fact.source_ids.join(', ') || 'controller'}]`
}

/** Stable, bounded rendering for a fresh Pi phase session. */
export function renderAuthorContext(context: CritiqueAuthorContext, maxBytes = 32_000): string {
  const lines = [
    'Critique author context packet (controller truth; prior transcript omitted)',
    `PHASE: ${context.phase}`,
    `OBJECTIVE: ${context.objective}`,
    `WORKSPACE_DIGEST: ${context.workspace_digest}`,
    `CHANGED_PATHS: ${context.changed_paths.join(', ') || '(none observed by controller)'}`,
    'REQUIREMENTS:',
    ...context.requirements.map((item) => `- ${item.id} [${item.status}] ${item.description}${item.failure ? ` — ${item.failure}` : ''}`),
    context.invariants.length > 0 ? 'INVARIANTS:\n' + context.invariants.map((item) => `- ${item}`).join('\n') : undefined,
    context.plan ? `PLAN: ${context.plan.plan_id} (${context.plan.status}); allowed surfaces: ${context.plan.allowed_surfaces.join(', ') || 'none'}` : 'PLAN: none accepted',
    `DIFF: ${context.diff_summary.files} files${context.diff_summary.additions === undefined ? '' : `, +${context.diff_summary.additions}/-${context.diff_summary.deletions ?? 0}`}`,
    'VALIDATION:',
    ...context.validation_state.map((item) => `- ${item.requirement_id} [${item.status}] checks=${item.check_ids.join(', ') || 'none'}${item.workspace_digest ? ` @ ${item.workspace_digest}` : ''}`),
    `REGRESSIONS: introduced=${context.regression_state.introduced.join(', ') || 'none'}; worsened=${context.regression_state.worsened.join(', ') || 'none'}; pre-existing=${context.regression_state.pre_existing.join(', ') || 'none'}; inconclusive=${context.regression_state.inconclusive.join(', ') || 'none'}`,
    context.failed_attempts.length > 0 ? 'FAILED ATTEMPTS:\n' + context.failed_attempts.map((attempt) => `- ${attempt.attempt_id}: ${attempt.reason} (${attempt.changed_paths.join(', ') || 'no paths'})`).join('\n') : undefined,
    context.known_facts.length > 0 ? 'KNOWN FACTS:\n' + context.known_facts.map(lineForFact).join('\n') : 'KNOWN FACTS: none retained for this workspace state',
    context.repository.symbols.length > 0 ? `RELEVANT SYMBOLS: ${context.repository.symbols.slice(0, 30).map((item) => `${item.name}@${item.path}:${item.start_line}`).join(', ')}` : 'RELEVANT SYMBOLS: none identified; inspect with bounded tools',
    context.repository.relevant_tests.length > 0 ? `RELEVANT TESTS: ${context.repository.relevant_tests.slice(0, 30).map((item) => item.path).join(', ')}` : 'RELEVANT TESTS: none identified',
    context.limitations.length > 0 ? `LIMITATIONS: ${context.limitations.join(' | ')}` : undefined,
    'Use the phase tools to make decisions. A model statement or quiet review cannot satisfy a requirement without controller evidence.',
  ].filter((line): line is string => Boolean(line))
  let output = lines.join('\n')
  if (Buffer.byteLength(output) <= maxBytes) return output
  const required = lines.slice(0, 13).join('\n')
  const tail = '\n[context clipped; omitted low-ranked repository facts]\n'
  output = required.slice(0, Math.max(0, maxBytes - Buffer.byteLength(tail))) + tail
  return output
}
