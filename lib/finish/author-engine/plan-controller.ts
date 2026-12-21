import { createHash } from 'node:crypto'
import { z } from 'zod'

import { checkCapabilityIdSchema, type AuthorRequirement, type CheckCapabilityId } from '@critique/protocol'
import type { PiProjectedTool } from '../pi-check-tool.ts'

const safePath = z.string().trim().min(1).max(1_024).refine((value) => !value.includes('\0')
  && !value.startsWith('/')
  && !value.startsWith('\\')
  && !/^[A-Za-z]:[\\/]/.test(value)
  && !value.split(/[\\/]/).includes('..'), 'Expected repository-relative path.')

export type SensitiveSurfaceKind =
  | 'public_api'
  | 'dependency'
  | 'config'
  | 'workflow'
  | 'migration'
  | 'test_deletion'
  | 'security_boundary'

export type AuthorPlanRiskResolution = {
  code: 'public_api_change' | 'sensitive_surface' | 'config_change'
  paths: string[]
  required_checks: CheckCapabilityId[]
  resolved_by: 'plan_declaration'
}

export type AuthorPlanRecord = {
  plan_id: `auplan_${string}`
  workspace_digest: `sha256:${string}`
  requirement_steps: Array<{
    step_id?: string
    depends_on?: string[]
    acceptance_examples?: string[]
    integration_check?: string
    requirement_ids: string[]
    expected_paths: string[]
    expected_symbols: string[]
    expected_tests: string[]
    validation_capabilities: CheckCapabilityId[]
  }>
  allowed_surfaces: string[]
  sensitive_surfaces: SensitiveSurfaceKind[]
  risk_resolutions?: AuthorPlanRiskResolution[]
  justification: string
  status: 'proposed' | 'accepted' | 'stale' | 'replan_required'
  created_at: string
}

const planInputSchema = z.object({
  workspace_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  requirement_steps: z.array(z.object({
    step_id: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional(),
    depends_on: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
    acceptance_examples: z.array(z.string().trim().min(1).max(1_024)).max(20).default([]),
    integration_check: z.string().trim().min(1).max(2_000).optional(),
    requirement_ids: z.array(z.string().regex(/^req_[a-f0-9]{24}$/)).min(1).max(100),
    expected_paths: z.array(safePath).max(500).default([]),
    expected_symbols: z.array(z.string().trim().min(1).max(512)).max(200).default([]),
    expected_tests: z.array(z.string().trim().min(1).max(1_024)).max(100).default([]),
    validation_capabilities: z.array(checkCapabilityIdSchema).max(20).default([]),
  }).strict()).min(1).max(100),
  allowed_surfaces: z.array(safePath).min(1).max(500),
  sensitive_surfaces: z.array(z.enum(['public_api', 'dependency', 'config', 'workflow', 'migration', 'test_deletion', 'security_boundary'])).max(20).default([]),
  justification: z.string().trim().min(1).max(4_000),
}).strict()

export type PlanRiskSignal = {
  code: 'unplanned_path' | 'sensitive_surface' | 'test_deletion' | 'large_change' | 'public_api_change' | 'config_change' | 'plan_stale'
  severity: 'low' | 'medium' | 'high' | 'critical'
  paths: string[]
  reason: string
  response: 'observe' | 'replan' | 'reject'
}

export function acceptAuthorPlan(input: {
  plan: unknown
  requirements: readonly AuthorRequirement[]
  workspace_digest: `sha256:${string}`
  now?: () => Date
}): AuthorPlanRecord {
  const raw = planInputSchema.parse(input.plan)
  if (raw.workspace_digest !== input.workspace_digest) throw new Error('Author plan is bound to a stale workspace state.')
  const steps = new Map<string, typeof raw.requirement_steps[number]>()
  for (const step of raw.requirement_steps) {
    if (!step.step_id && step.depends_on.length) throw new Error('Dependent steps must declare a step_id.')
    if (!step.step_id) continue
    if (steps.has(step.step_id)) throw new Error(`Duplicate plan step: ${step.step_id}`)
    steps.set(step.step_id, step)
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new Error(`Plan dependency cycle at ${id}.`)
    if (visited.has(id)) return
    const step = steps.get(id)
    if (!step) throw new Error(`Unknown plan dependency: ${id}`)
    visiting.add(id)
    for (const dependency of step.depends_on) visit(dependency)
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of steps.keys()) visit(id)
  const known = new Set(input.requirements.map((requirement) => requirement.id))
  const covered = new Set(raw.requirement_steps.flatMap((step) => step.requirement_ids))
  const unknown = [...covered].filter((id) => !known.has(id))
  if (unknown.length > 0) throw new Error(`Author plan referenced unknown requirements: ${unknown.join(', ')}`)
  const missing = input.requirements.filter((requirement) => !covered.has(requirement.id))
  if (missing.length > 0) throw new Error(`Author plan must cover every requirement: ${missing.map((item) => item.id).join(', ')}`)
  const expectedPaths = raw.requirement_steps.flatMap((step) => step.expected_paths)
  const uncoveredExpected = expectedPaths.filter((path) => !raw.allowed_surfaces.some((pattern) => globMatches(pattern, path)))
  if (uncoveredExpected.length > 0) {
    throw new Error(`Author plan expected path(s) outside allowed surfaces: ${[...new Set(uncoveredExpected)].join(', ')}`)
  }
  if (raw.sensitive_surfaces.length > 0 && expectedPaths.some(isBareWildcardPattern)) {
    throw new Error('Sensitive-surface plans cannot use bare wildcard expected_paths (* or **); declare concrete paths or scoped prefixes.')
  }
  const createdAt = (input.now ?? (() => new Date()))().toISOString()
  const planId = `auplan_${createHash('sha256').update(JSON.stringify({ ...raw, createdAt: undefined })).digest('hex').slice(0, 24)}` as `auplan_${string}`
  const riskResolutions = buildPlanRiskResolutions(raw)
  return {
    plan_id: planId,
    ...raw,
    ...(riskResolutions.length > 0 ? { risk_resolutions: riskResolutions } : {}),
    workspace_digest: input.workspace_digest,
    status: 'accepted',
    created_at: createdAt,
  } as AuthorPlanRecord
}

function isBareWildcardPattern(pattern: string): boolean {
  const trimmed = pattern.trim()
  return trimmed === '*' || trimmed === '**' || trimmed === '**/*'
}

function isPublicApiPath(path: string): boolean {
  return /(^|\/)(index|public|api|exports?)\.[^.]+$/i.test(path)
}

function sensitiveSurfaceKindForPath(path: string): SensitiveSurfaceKind | undefined {
  if (/(^|\/)(package\.json|pnpm-lock|package-lock|yarn\.lock)(\/|$)/i.test(path)) return 'dependency'
  if (/(^|\/)\.github\/workflows(\/|$)/i.test(path)) return 'workflow'
  if (/(^|\/)migrations?(\/|$)/i.test(path)) return 'migration'
  if (/(^|\/)(tsconfig[^/]*|vite\.config[^/]*|jest\.config[^/]*)/i.test(path)) return 'config'
  return undefined
}

function isConfigOrWorkflowPath(path: string): boolean {
  return /(?:package\.json|tsconfig|vite\.config|jest\.config|\.github\/workflows)/i.test(path)
}

function plannedSensitiveMatch(
  plan: Pick<AuthorPlanRecord, 'sensitive_surfaces' | 'requirement_steps'>,
  kind: SensitiveSurfaceKind,
  path: string,
): boolean {
  if (!plan.sensitive_surfaces.includes(kind)) return false
  return plan.requirement_steps.some((step) =>
    step.expected_paths.some((pattern) => !isBareWildcardPattern(pattern) && globMatches(pattern, path)))
}

function buildPlanRiskResolutions(
  plan: Pick<AuthorPlanRecord, 'sensitive_surfaces' | 'requirement_steps'>,
): AuthorPlanRiskResolution[] {
  const resolutions: AuthorPlanRiskResolution[] = []
  const expected = [...new Set(plan.requirement_steps.flatMap((step) => step.expected_paths))]
  const declaredChecks = [...new Set(plan.requirement_steps.flatMap((step) => step.validation_capabilities))]
  const requiredChecks: CheckCapabilityId[] = declaredChecks.length > 0 ? declaredChecks : ['test.project', 'typecheck.native']
  const publicApiPaths = expected.filter((path) => isPublicApiPath(path) && plannedSensitiveMatch(plan, 'public_api', path))
  if (publicApiPaths.length > 0) {
    resolutions.push({ code: 'public_api_change', paths: publicApiPaths, required_checks: requiredChecks, resolved_by: 'plan_declaration' })
  }
  const sensitivePaths = expected.filter((path) => {
    const kind = sensitiveSurfaceKindForPath(path)
    return Boolean(kind && plannedSensitiveMatch(plan, kind, path))
  })
  if (sensitivePaths.length > 0) {
    resolutions.push({ code: 'sensitive_surface', paths: sensitivePaths, required_checks: requiredChecks, resolved_by: 'plan_declaration' })
  }
  const configPaths = expected.filter((path) => {
    const kind = sensitiveSurfaceKindForPath(path)
    return Boolean((kind === 'config' || kind === 'workflow' || kind === 'dependency') && isConfigOrWorkflowPath(path) && plannedSensitiveMatch(plan, kind, path))
  })
  if (configPaths.length > 0) {
    resolutions.push({ code: 'config_change', paths: configPaths, required_checks: requiredChecks, resolved_by: 'plan_declaration' })
  }
  return resolutions
}

function globMatches(pattern: string, path: string): boolean {
  const marked = pattern.replaceAll('**', '\u0000').replaceAll('*', '\u0001')
  const escaped = marked.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('\u0000', '.*')
    .replaceAll('\u0001', '[^/]*')
  return new RegExp(`^${escaped}$`).test(path)
}

export function assessAuthorPlanMutation(input: {
  plan: AuthorPlanRecord | undefined
  workspace_digest: `sha256:${string}`
  requested_paths: readonly string[]
  actual_paths?: readonly string[]
  deleted_paths?: readonly string[]
  added_lines?: number
  deleted_lines?: number
}): PlanRiskSignal[] {
  if (!input.plan) return [{ code: 'plan_stale', severity: 'high', paths: [...input.requested_paths], reason: 'No accepted author plan exists for this mutation.', response: 'replan' }]
  const signals: PlanRiskSignal[] = []
  if (input.plan.status !== 'accepted' || input.plan.workspace_digest !== input.workspace_digest) {
    signals.push({
      code: 'plan_stale',
      severity: 'high',
      paths: [...input.requested_paths],
      reason: input.plan.status !== 'accepted'
        ? `Author plan status is ${input.plan.status}; re-accept a plan for the live workspace state.`
        : 'Accepted plan was created for an older workspace state.',
      response: 'replan',
    })
  }
  const paths = [...new Set([...(input.actual_paths ?? []), ...input.requested_paths])]
  const allowed = input.plan.allowed_surfaces
  const outside = allowed.length > 0 ? paths.filter((path) => !allowed.some((pattern) => globMatches(pattern, path))) : []
  if (outside.length > 0) signals.push({ code: 'unplanned_path', severity: 'high', paths: outside, reason: 'Mutation is outside the accepted plan surface.', response: 'replan' })

  const sensitive = paths.filter((path) => /(^|\/)(package\.json|pnpm-lock|package-lock|yarn\.lock|tsconfig|\.github\/workflows|migrations?)(\/|$)/i.test(path))
  if (sensitive.length > 0) {
    const unplannedSensitive = sensitive.filter((path) => {
      const kind = sensitiveSurfaceKindForPath(path)
      return !kind || !plannedSensitiveMatch(input.plan!, kind, path)
    })
    const plannedSensitive = sensitive.filter((path) => !unplannedSensitive.includes(path))
    if (unplannedSensitive.length > 0) {
      signals.push({ code: 'sensitive_surface', severity: 'high', paths: unplannedSensitive, reason: 'Dependency, configuration, workflow, or migration surface changed.', response: 'replan' })
    }
    if (plannedSensitive.length > 0) {
      signals.push({ code: 'sensitive_surface', severity: 'medium', paths: plannedSensitive, reason: 'Declared sensitive surface changed; required contract and regression checks must pass before completion.', response: 'observe' })
    }
  }

  // A touched test is not necessarily a deletion. Only callers that have
  // observed an actual delete (or an explicit delete operation) may raise the
  // critical test-deletion signal. Never downgraded by model declarations.
  const deletedTests = [...new Set(input.deleted_paths ?? [])].filter((path) => /(?:^|\/)(?:test|tests|__tests__|spec)(?:\/|$)|(?:\.test|\.spec)\./i.test(path))
  if (deletedTests.length > 0) signals.push({ code: 'test_deletion', severity: 'critical', paths: deletedTests, reason: 'Test surface changed; deletion/softening requires explicit justification.', response: 'reject' })
  if ((input.added_lines ?? 0) + (input.deleted_lines ?? 0) > 1_000) signals.push({ code: 'large_change', severity: 'medium', paths, reason: 'Large patch requires an explicit scope review.', response: 'replan' })

  const apiPaths = paths.filter(isPublicApiPath)
  if (apiPaths.length > 0) {
    const unplannedApi = apiPaths.filter((path) => !plannedSensitiveMatch(input.plan!, 'public_api', path))
    const plannedApi = apiPaths.filter((path) => !unplannedApi.includes(path))
    if (unplannedApi.length > 0) {
      signals.push({ code: 'public_api_change', severity: 'high', paths: unplannedApi, reason: 'Likely public export/API surface changed; map consumers and run contract/regression checks.', response: 'replan' })
    }
    if (plannedApi.length > 0) {
      signals.push({ code: 'public_api_change', severity: 'medium', paths: plannedApi, reason: 'Declared public_api surface; consumer mapping and contract/regression checks are required before completion.', response: 'observe' })
    }
  }

  const configPaths = paths.filter(isConfigOrWorkflowPath)
  if (configPaths.length > 0) {
    const unplannedConfig = configPaths.filter((path) => {
      const kind = sensitiveSurfaceKindForPath(path)
      return !kind || !plannedSensitiveMatch(input.plan!, kind, path)
    })
    const plannedConfig = configPaths.filter((path) => !unplannedConfig.includes(path))
    if (unplannedConfig.length > 0) {
      signals.push({ code: 'config_change', severity: 'high', paths: unplannedConfig, reason: 'Configuration/workflow changed outside ordinary implementation.', response: 'replan' })
    }
    if (plannedConfig.length > 0) {
      signals.push({ code: 'config_change', severity: 'medium', paths: plannedConfig, reason: 'Declared configuration/workflow surface; project regression checks are required before completion.', response: 'observe' })
    }
  }
  return signals
}

export function renderPlan(plan: AuthorPlanRecord): string {
  return [
    `Accepted author plan ${plan.plan_id} @ ${plan.workspace_digest}`,
    `Allowed surfaces: ${plan.allowed_surfaces.join(', ') || 'controller will observe all paths'}`,
    ...plan.requirement_steps.map((step) => `- ${step.step_id ? `${step.step_id} (after: ${step.depends_on?.join(', ') || 'none'}): ` : ''}${step.requirement_ids.join(', ')}: paths=${step.expected_paths.join(', ') || 'unspecified'} symbols=${step.expected_symbols.join(', ') || 'unspecified'} tests=${step.expected_tests.join(', ') || 'controller mapped'} checks=${step.validation_capabilities.join(', ') || 'scheduled'} examples=${step.acceptance_examples?.join('; ') || 'unspecified'} integration=${step.integration_check || 'unspecified'}`),
    `Sensitive surfaces: ${plan.sensitive_surfaces.join(', ') || 'none declared'}`,
    `Justification: ${plan.justification}`,
  ].join('\n')
}

export function createPiAuthorPlanProjectedTool(input: {
  getRequirements: () => readonly AuthorRequirement[]
  getWorkspaceDigest: () => `sha256:${string}` | undefined
  onAccepted: (plan: AuthorPlanRecord) => void | Promise<void>
  now?: () => Date
}): PiProjectedTool {
  return {
    name: 'critique_plan',
    label: 'Declare implementation plan',
    description: 'Submit a bounded plan covering every controller requirement. For multi-stage work use step_id and depends_on to declare ordering, acceptance_examples for observable behavior, and integration_check for cross-step validation. The controller checks paths and state; a plan is not proof.',
    effect: 'read',
    input_schema: {
      type: 'object',
      properties: {
        workspace_digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
        requirement_steps: {
          type: 'array', minItems: 1, maxItems: 100,
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              step_id: { type: 'string' },
              depends_on: { type: 'array', items: { type: 'string' } },
              acceptance_examples: { type: 'array', items: { type: 'string' } },
              integration_check: { type: 'string' },
              requirement_ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
              expected_paths: { type: 'array', items: { type: 'string' } },
              expected_symbols: { type: 'array', items: { type: 'string' } },
              expected_tests: { type: 'array', items: { type: 'string' } },
              validation_capabilities: { type: 'array', items: { type: 'string' } },
            },
            required: ['requirement_ids'],
          },
        },
        allowed_surfaces: { type: 'array' },
        sensitive_surfaces: { type: 'array' },
        justification: { type: 'string', minLength: 1, maxLength: 4_000 },
      },
      required: ['workspace_digest', 'requirement_steps', 'allowed_surfaces', 'justification'],
      additionalProperties: false,
    },
    async execute(raw: unknown) {
      const digest = input.getWorkspaceDigest()
      if (!digest) throw new Error('Cannot accept a plan before the controller has captured a workspace state.')
      const plan = acceptAuthorPlan({ plan: raw, requirements: input.getRequirements(), workspace_digest: digest, now: input.now })
      await input.onAccepted(plan)
      return { plan, rendered: renderPlan(plan) }
    },
  }
}
