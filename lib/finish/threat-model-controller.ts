import { createHash } from 'node:crypto'
import { z } from 'zod'

import {
  repositoryIntelligenceSnapshotSchema,
  threatModelSchema,
  type RepositoryIntelligenceSnapshot,
  type ThreatModel,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'

const keySchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,127}$/)
const pathSchema = z.string().trim().min(1).max(1_024)
const draftSchema = z.object({
  changed_paths: z.array(pathSchema).max(1_000),
  assets: z.array(z.object({
    key: keySchema, name: z.string().trim().min(1).max(512),
    classification: z.enum(['credential', 'personal_data', 'financial', 'authorization', 'integrity', 'availability', 'other']),
    sensitivity: z.enum(['critical', 'high', 'medium', 'low']), paths: z.array(pathSchema).max(100),
  }).strict()).max(200),
  entry_points: z.array(z.object({
    key: keySchema, name: z.string().trim().min(1).max(512), path: pathSchema,
    symbol: z.string().trim().min(1).max(512).optional(),
    attacker_controlled_inputs: z.array(z.string().trim().min(1).max(512)).max(100),
    authentication: z.enum(['none', 'optional', 'required', 'unknown']),
  }).strict()).max(500),
  trust_boundaries: z.array(z.object({
    key: keySchema, name: z.string().trim().min(1).max(512),
    from_zone: z.string().trim().min(1).max(255), to_zone: z.string().trim().min(1).max(255),
    controls: z.array(z.string().trim().min(1).max(1_000)).max(100), paths: z.array(pathSchema).max(100),
  }).strict()).max(200),
  data_flows: z.array(z.object({
    key: keySchema, name: z.string().trim().min(1).max(512), entry_key: keySchema,
    asset_keys: z.array(keySchema).min(1).max(100), boundary_keys: z.array(keySchema).max(100),
    paths: z.array(pathSchema).min(1).max(200),
  }).strict()).max(500),
  attacker_capabilities: z.array(z.enum([
    'anonymous_remote', 'authenticated_user', 'tenant_peer', 'malicious_dependency',
    'compromised_worker', 'local_user', 'supply_chain_actor',
  ])).max(20),
  assumptions: z.array(z.string().trim().min(1).max(2_000)).max(100),
  limitations: z.array(z.string().trim().min(1).max(2_000)).max(99),
}).strict()

function stableId(prefix: 'asset' | 'entry' | 'trust' | 'flow' | 'thm', input: unknown): string {
  return `${prefix}_${createHash('sha256').update(canonicalCritiqueJson(input)).digest('hex').slice(0, 24)}`
}

function assertUniqueKeys(kind: string, values: Array<{ key: string }>): void {
  if (new Set(values.map((value) => value.key)).size !== values.length) throw new Error(`Threat model has duplicate ${kind} keys.`)
}

export type ThreatModelControllerOptions = {
  intelligence: RepositoryIntelligenceSnapshot
  repository_paths: readonly string[]
  now?: () => Date
}

/**
 * Threat-model Module. It validates model-authored analysis against repository
 * state and known paths, assigns controller identities, and keeps the artifact
 * explicitly below the Evidence Controller seam.
 */
export class ThreatModelController {
  readonly #intelligence: RepositoryIntelligenceSnapshot
  readonly #paths: ReadonlySet<string>
  readonly #now: () => Date

  constructor(options: ThreatModelControllerOptions) {
    this.#intelligence = repositoryIntelligenceSnapshotSchema.parse(options.intelligence)
    this.#paths = new Set([...options.repository_paths, ...this.#intelligence.files.map((file) => file.path)])
    this.#now = options.now ?? (() => new Date())
  }

  create(input: { repository_state_digest: `sha256:${string}`; draft: unknown }): ThreatModel {
    if (input.repository_state_digest !== this.#intelligence.state_digest) {
      throw new Error('Threat model repository state does not match Repository Intelligence.')
    }
    const draft = draftSchema.parse(input.draft)
    assertUniqueKeys('asset', draft.assets)
    assertUniqueKeys('entry-point', draft.entry_points)
    assertUniqueKeys('trust-boundary', draft.trust_boundaries)
    assertUniqueKeys('data-flow', draft.data_flows)
    const assetDrafts = [...draft.assets].sort((left, right) => left.key.localeCompare(right.key))
    const entryDrafts = [...draft.entry_points].sort((left, right) => left.key.localeCompare(right.key))
    const boundaryDrafts = [...draft.trust_boundaries].sort((left, right) => left.key.localeCompare(right.key))
    const flowDrafts = [...draft.data_flows].sort((left, right) => left.key.localeCompare(right.key))
    const referencedPaths = [
      ...draft.changed_paths,
      ...draft.assets.flatMap((item) => item.paths),
      ...draft.entry_points.map((item) => item.path),
      ...draft.trust_boundaries.flatMap((item) => item.paths),
      ...draft.data_flows.flatMap((item) => item.paths),
    ]
    const unknown = [...new Set(referencedPaths.filter((path) => !this.#paths.has(path)))].sort()
    if (unknown.length > 0) throw new Error(`Threat model references unknown repository paths: ${unknown.join(', ')}.`)

    const assets = assetDrafts.map(({ key, ...asset }) => ({ asset_id: stableId('asset', { key, asset }), ...asset }))
    const entries = entryDrafts.map(({ key, ...entry }) => ({ entry_id: stableId('entry', { key, entry }), ...entry }))
    const boundaries = boundaryDrafts.map(({ key, ...item }) => ({ boundary_id: stableId('trust', { key, item }), ...item }))
    const assetIds = new Map(assetDrafts.map((item, index) => [item.key, assets[index]!.asset_id]))
    const entryIds = new Map(entryDrafts.map((item, index) => [item.key, entries[index]!.entry_id]))
    const boundaryIds = new Map(boundaryDrafts.map((item, index) => [item.key, boundaries[index]!.boundary_id]))
    const flows = flowDrafts.map(({ key, entry_key, asset_keys, boundary_keys, ...flow }) => {
      const entryId = entryIds.get(entry_key)
      const mappedAssets = asset_keys.map((assetKey) => assetIds.get(assetKey))
      const mappedBoundaries = boundary_keys.map((boundaryKey) => boundaryIds.get(boundaryKey))
      if (!entryId || mappedAssets.some((id) => !id) || mappedBoundaries.some((id) => !id)) {
        throw new Error(`Threat model data flow ${key} references an unknown key.`)
      }
      return {
        flow_id: stableId('flow', { key, flow, entryId, mappedAssets, mappedBoundaries }),
        ...flow,
        entry_id: entryId,
        asset_ids: mappedAssets as string[],
        boundary_ids: mappedBoundaries as string[],
      }
    })
    const content = {
      repository_state_digest: input.repository_state_digest,
      changed_paths: [...new Set(draft.changed_paths)].sort(),
      assets, entry_points: entries, trust_boundaries: boundaries, data_flows: flows,
      attacker_capabilities: [...new Set(draft.attacker_capabilities)].sort(),
      assumptions: [...new Set(draft.assumptions)].sort(),
      limitations: [
        ...new Set([
          ...draft.limitations,
          'This threat model is state-bound structured analysis, not evidence that a vulnerability exists or is absent.',
        ]),
      ],
    }
    return threatModelSchema.parse({
      schema_version: 'critique.threat-model.v1',
      threat_model_id: stableId('thm', content),
      ...content,
      created_at: this.#now().toISOString(),
    })
  }
}

function draftKey(prefix: string, path: string, index: number): string {
  const slug = path.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'path'
  return `${prefix}-${index}-${slug}`.slice(0, 128)
}

/**
 * Controller-authored structural Threat Model from changed-path intelligence.
 * It unlocks security lanes; it is not evidence and not a complete analysis.
 */
export function compileStructuralThreatModel(input: {
  repository_state_digest: `sha256:${string}`
  changed_paths: readonly string[]
  intelligence: RepositoryIntelligenceSnapshot
  now?: () => Date
}): ThreatModel | undefined {
  const paths = [...new Set(input.changed_paths)].filter(Boolean).sort().slice(0, 50)
  if (paths.length === 0) return undefined
  const filesByPath = new Map(input.intelligence.files.map((file) => [file.path, file]))
  const assets = paths.map((path, index) => ({
    key: draftKey('asset', path, index),
    name: `Changed file ${path}`,
    classification: 'integrity' as const,
    sensitivity: 'medium' as const,
    paths: [path],
  }))
  const entry_points = paths.map((path, index) => {
    const exported = filesByPath.get(path)?.symbols.find((symbol) => symbol.exported)
    return {
      key: draftKey('entry', path, index),
      name: `Changed surface ${path}`,
      path,
      ...(exported ? { symbol: exported.name } : {}),
      attacker_controlled_inputs: ['untrusted caller input'],
      authentication: 'unknown' as const,
    }
  })
  const controller = new ThreatModelController({
    intelligence: input.intelligence,
    repository_paths: paths,
    now: input.now,
  })
  return controller.create({
    repository_state_digest: input.repository_state_digest,
    draft: {
      changed_paths: paths,
      assets,
      entry_points,
      trust_boundaries: [{
        key: 'process-boundary',
        name: 'Untrusted caller to changed process',
        from_zone: 'untrusted',
        to_zone: 'process',
        controls: ['unknown'],
        paths,
      }],
      data_flows: paths.map((path, index) => ({
        key: draftKey('flow', path, index),
        name: `Reach changed surface ${path}`,
        entry_key: draftKey('entry', path, index),
        asset_keys: [draftKey('asset', path, index)],
        boundary_keys: ['process-boundary'],
        paths: [path],
      })),
      attacker_capabilities: ['local_user'],
      assumptions: [],
      limitations: [
        'Controller-authored structural draft from changed-path Repository Intelligence; it is not a complete threat model.',
      ],
    },
  })
}
