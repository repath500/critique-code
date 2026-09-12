import { z } from 'zod'

import { critiqueDepthSchema, critiqueDigestSchema } from './agent-protocol.js'
import {
  checkCapabilityIdSchema,
  checkExecutionResultSchema,
  checkProofSemanticsSchema,
  checkRequestSchema,
  toolObservationSchema,
} from './check-runtime.js'
import { reviewLensSchema } from './review-controller.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)

export const changeTraitSchema = z.enum([
  'general_behavior',
  'schema_migration',
  'public_api',
  'auth_tenancy',
  'retry_queue',
  'dependency_change',
  'refactor',
  'error_path',
  'concurrency',
  'configuration',
  'docs_contract',
  'performance_sensitive',
  'ui_behavior',
])

export const reviewRiskLevelSchema = z.enum(['none', 'low', 'medium', 'high', 'critical'])
export const reviewSpendTierSchema = z.enum([
  'deterministic_only',
  'single_pass',
  'specialist_panel',
  'deep_panel',
])
export const reviewRouteReasonSchema = z.enum([
  'no_change',
  'documentation_only',
  'tests_only',
  'general_code',
  'security_surface',
  'contract_surface',
  'migration_surface',
  'stateful_surface',
  'dependency_surface',
  'performance_surface',
  'ui_surface',
  'explicit_depth',
  'capability_gap',
  'excluded_content',
])

export const reviewPrecheckRequirementSchema = z.object({
  capability: checkCapabilityIdSchema,
  importance: z.enum(['blocking', 'advisory']),
  availability: z.enum(['available', 'unavailable']),
  reason: boundedText(2_000),
}).strict()

export const critiqueCodeReviewRouteSchema = z.object({
  schema_version: z.literal('critique.review-route.v1'),
  route_id: z.string().regex(/^route_[a-f0-9]{24}$/),
  review_run_id: z.string().regex(/^review_[A-Za-z0-9_-]{1,128}$/),
  repository_state_digest: critiqueDigestSchema,
  capsule_digest: critiqueDigestSchema,
  capability_manifest_digest: critiqueDigestSchema.optional(),
  requested_depth: critiqueDepthSchema.optional(),
  recommended_depth: critiqueDepthSchema,
  selected_depth: critiqueDepthSchema,
  spend_tier: reviewSpendTierSchema,
  risk_level: reviewRiskLevelSchema,
  under_provisioned: z.boolean(),
  traits: z.array(changeTraitSchema).max(50),
  lenses: z.array(reviewLensSchema).max(20),
  obligation_ids: z.array(boundedText(255)).max(100),
  reasons: z.array(reviewRouteReasonSchema).min(1).max(30),
  prechecks: z.array(reviewPrecheckRequirementSchema).max(50),
  limitations: z.array(boundedText(2_000)).max(100),
  routed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  for (const [path, values] of [
    ['traits', value.traits], ['lenses', value.lenses], ['obligation_ids', value.obligation_ids],
    ['reasons', value.reasons], ['prechecks', value.prechecks.map((item) => item.capability)],
  ] as const) {
    if (new Set(values).size !== values.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [path], message: `Review Route ${path} must be unique.` })
    }
  }
  const expectedTier = value.reasons.includes('no_change')
    ? 'deterministic_only'
    : value.selected_depth === 'quick' ? 'single_pass'
      : value.selected_depth === 'standard' ? 'specialist_panel' : 'deep_panel'
  if (value.spend_tier !== expectedTier) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['spend_tier'], message: `Review spend tier must be ${expectedTier}.` })
  }
  if (value.reasons.includes('no_change')) {
    if (value.risk_level !== 'none' || value.traits.length > 0 || value.lenses.length > 0
      || value.obligation_ids.length > 0 || value.prechecks.length > 0 || value.selected_depth !== 'quick') {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['reasons'], message: 'No-change routing must spend nothing and claim no review surface.' })
    }
  } else if (value.risk_level === 'none' || value.traits.length === 0 || value.lenses.length === 0 || value.obligation_ids.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['risk_level'], message: 'Reviewable changes require risk, traits, lenses, and proof obligations.' })
  }
  const depthRank = { quick: 0, standard: 1, paranoid: 2 } as const
  const expectedSelected = value.reasons.includes('no_change') ? 'quick' : value.requested_depth ?? value.recommended_depth
  if (value.selected_depth !== expectedSelected) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['selected_depth'], message: 'Selected depth must honor an explicit request or use the controller recommendation.' })
  }
  const expectedUnderProvisioned = !value.reasons.includes('no_change')
    && depthRank[value.selected_depth] < depthRank[value.recommended_depth]
  if (value.under_provisioned !== expectedUnderProvisioned) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['under_provisioned'], message: 'Under-provisioning must be derived from selected and recommended depth.' })
  }
  if (!value.capability_manifest_digest && value.prechecks.some((item) => item.availability === 'available')) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['capability_manifest_digest'], message: 'Without a Capability Manifest every precheck must disclose unavailable status.' })
  }
  if (value.prechecks.some((item) => item.importance === 'blocking' && item.capability !== 'scan.secrets')) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['prechecks'], message: 'Only secret scanning may block model spend during deterministic preflight.' })
  }
})

export const critiqueCodePreflightCheckSchema = z.object({
  preflight_check_id: z.string().regex(/^prechk_[a-f0-9]{24}$/),
  capability: checkCapabilityIdSchema,
  project_id: boundedText(255).optional(),
  attempted: z.boolean(),
  disposition: z.enum(['clean', 'material_observation', 'unavailable']),
  request: checkRequestSchema.optional(),
  result: checkExecutionResultSchema.optional(),
  proof_semantics: checkProofSemanticsSchema.optional(),
  observations: z.array(toolObservationSchema).max(100_000),
  limitations: z.array(boundedText(2_000)).max(50),
}).strict().superRefine((value, context) => {
  if (value.attempted !== Boolean(value.request && value.result && value.proof_semantics)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['attempted'], message: 'Attempted prechecks require request, result, and proof semantics together.' })
  }
  if (value.attempted && value.request?.capability !== value.capability) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['request', 'capability'], message: 'Preflight Check capability must match its request.' })
  }
  if (!value.attempted && (value.request || value.result || value.proof_semantics || value.observations.length > 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['attempted'], message: 'Unattempted prechecks cannot claim Check Runtime execution or observations.' })
  }
  if (value.disposition !== 'unavailable' && !value.attempted) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['disposition'], message: 'Clean or material prechecks must have executed.' })
  }
  if (value.disposition === 'unavailable' && value.limitations.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['limitations'], message: 'Unavailable prechecks require an exact resumption limitation.' })
  }
  if (value.result && value.observations.some((item) => item.check_id !== value.result!.check_id)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['observations'], message: 'Preflight Observations must belong to the resolved Check.' })
  }
})

export const critiqueCodePreflightSchema = z.object({
  schema_version: z.literal('critique.review-preflight.v1'),
  preflight_id: z.string().regex(/^preflight_[a-f0-9]{24}$/),
  route: critiqueCodeReviewRouteSchema,
  status: z.enum(['deterministic_complete', 'ready', 'partial', 'blocked']),
  model_spend_allowed: z.boolean(),
  checks: z.array(critiqueCodePreflightCheckSchema).max(5_000),
  blocking_reasons: z.array(boundedText(2_000)).max(50),
  limitations: z.array(boundedText(2_000)).max(200),
  completed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const routeCapabilities = new Set(value.route.prechecks.map((item) => item.capability))
  const checkCapabilities = new Set(value.checks.map((item) => item.capability))
  if (routeCapabilities.size !== checkCapabilities.size
    || [...routeCapabilities].some((capability) => !checkCapabilities.has(capability))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['checks'], message: 'Preflight Checks must cover every routed capability and no others.' })
  }
  const requirements = new Map(value.route.prechecks.map((item) => [item.capability, item]))
  for (const [index, check] of value.checks.entries()) {
    const requirement = requirements.get(check.capability)
    if (requirement?.availability === 'unavailable' && check.attempted) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['checks', index, 'attempted'], message: 'A route-declared unavailable capability cannot claim execution.' })
    }
    if (check.result && (check.result.state.tree_digest !== value.route.repository_state_digest
      || check.result.attestation.workspace_state_digest !== value.route.repository_state_digest)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['checks', index, 'result'], message: 'Preflight Check must bind the routed candidate state.' })
    }
  }
  const noChange = value.route.spend_tier === 'deterministic_only'
  const secrets = value.checks.filter((item) => item.capability === 'scan.secrets')
  const secretBlocked = !noChange && (secrets.length === 0 || secrets.some((item) => item.disposition !== 'clean'))
  const advisoryUnavailable = value.checks.some((item) =>
    requirements.get(item.capability)?.importance === 'advisory' && item.disposition === 'unavailable')
  const expectedStatus = noChange ? 'deterministic_complete'
    : secretBlocked ? 'blocked'
      : advisoryUnavailable ? 'partial' : 'ready'
  if (value.status !== expectedStatus) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: `Preflight status must be ${expectedStatus}.` })
  }
  const expectedSpend = expectedStatus === 'ready' || expectedStatus === 'partial'
  if (value.model_spend_allowed !== expectedSpend) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['model_spend_allowed'], message: 'Model spend permission must be derived from deterministic preflight status.' })
  }
  if ((expectedStatus === 'blocked') !== (value.blocking_reasons.length > 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['blocking_reasons'], message: 'Only blocked preflight requires explicit blocking reasons.' })
  }
})

export type ChangeTrait = z.infer<typeof changeTraitSchema>
export type ReviewRiskLevel = z.infer<typeof reviewRiskLevelSchema>
export type ReviewSpendTier = z.infer<typeof reviewSpendTierSchema>
export type ReviewRouteReason = z.infer<typeof reviewRouteReasonSchema>
export type ReviewPrecheckRequirement = z.infer<typeof reviewPrecheckRequirementSchema>
export type CritiqueCodeReviewRoute = z.infer<typeof critiqueCodeReviewRouteSchema>
export type CritiqueCodePreflightCheck = z.infer<typeof critiqueCodePreflightCheckSchema>
export type CritiqueCodePreflight = z.infer<typeof critiqueCodePreflightSchema>
