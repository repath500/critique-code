import { z } from 'zod'

import { critiqueDigestSchema } from './agent-protocol.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const relativePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.includes('\0') && !value.includes('\r') && !value.includes('\n')
    && !value.startsWith('/') && !value.startsWith('\\')
    && !/^[A-Za-z]:[\\/]/.test(value) && !value.split(/[\\/]/).includes('..'),
  'Expected a repository-relative path without parent traversal.',
)
const threatReferenceSchema = z.string().regex(/^(?:asset|entry|trust|flow)_[a-f0-9]{24}$/)

export const threatModelSchema = z.object({
  schema_version: z.literal('critique.threat-model.v1'),
  threat_model_id: z.string().regex(/^thm_[a-f0-9]{24}$/),
  repository_state_digest: critiqueDigestSchema,
  changed_paths: z.array(relativePathSchema).max(1_000),
  assets: z.array(z.object({
    asset_id: z.string().regex(/^asset_[a-f0-9]{24}$/),
    name: boundedText(512),
    classification: z.enum(['credential', 'personal_data', 'financial', 'authorization', 'integrity', 'availability', 'other']),
    sensitivity: z.enum(['critical', 'high', 'medium', 'low']),
    paths: z.array(relativePathSchema).max(100),
  }).strict()).max(200),
  entry_points: z.array(z.object({
    entry_id: z.string().regex(/^entry_[a-f0-9]{24}$/),
    name: boundedText(512),
    path: relativePathSchema,
    symbol: boundedText(512).optional(),
    attacker_controlled_inputs: z.array(boundedText(512)).max(100),
    authentication: z.enum(['none', 'optional', 'required', 'unknown']),
  }).strict()).max(500),
  trust_boundaries: z.array(z.object({
    boundary_id: z.string().regex(/^trust_[a-f0-9]{24}$/),
    name: boundedText(512),
    from_zone: boundedText(255),
    to_zone: boundedText(255),
    controls: z.array(boundedText(1_000)).max(100),
    paths: z.array(relativePathSchema).max(100),
  }).strict()).max(200),
  data_flows: z.array(z.object({
    flow_id: z.string().regex(/^flow_[a-f0-9]{24}$/),
    name: boundedText(512),
    entry_id: z.string().regex(/^entry_[a-f0-9]{24}$/),
    asset_ids: z.array(z.string().regex(/^asset_[a-f0-9]{24}$/)).min(1).max(100),
    boundary_ids: z.array(z.string().regex(/^trust_[a-f0-9]{24}$/)).max(100),
    paths: z.array(relativePathSchema).min(1).max(200),
  }).strict()).max(500),
  attacker_capabilities: z.array(z.enum([
    'anonymous_remote', 'authenticated_user', 'tenant_peer', 'malicious_dependency',
    'compromised_worker', 'local_user', 'supply_chain_actor',
  ])).max(20),
  assumptions: z.array(boundedText(2_000)).max(100),
  limitations: z.array(boundedText(2_000)).min(1).max(100),
  created_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const entries = new Set(value.entry_points.map((item) => item.entry_id))
  const assets = new Set(value.assets.map((item) => item.asset_id))
  const boundaries = new Set(value.trust_boundaries.map((item) => item.boundary_id))
  for (const [index, flow] of value.data_flows.entries()) {
    if (!entries.has(flow.entry_id)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['data_flows', index, 'entry_id'], message: 'Data flow references an unknown entry point.' })
    if (flow.asset_ids.some((id) => !assets.has(id))) context.addIssue({ code: z.ZodIssueCode.custom, path: ['data_flows', index, 'asset_ids'], message: 'Data flow references an unknown asset.' })
    if (flow.boundary_ids.some((id) => !boundaries.has(id))) context.addIssue({ code: z.ZodIssueCode.custom, path: ['data_flows', index, 'boundary_ids'], message: 'Data flow references an unknown trust boundary.' })
  }
})

export { threatReferenceSchema }
export type ThreatModel = z.infer<typeof threatModelSchema>
export type ThreatReference = z.infer<typeof threatReferenceSchema>
