import {
  threatModelSchema,
  threatReferenceSchema,
  type ThreatModel,
  type ThreatReference,
} from '@critique/protocol'

function referencesFor(model: ThreatModel): ThreatReference[] {
  return [
    ...model.assets.map((item) => item.asset_id),
    ...model.entry_points.map((item) => item.entry_id),
    ...model.trust_boundaries.map((item) => item.boundary_id),
    ...model.data_flows.map((item) => item.flow_id),
  ]
}

/**
 * Controller-owned registry for state-bound Threat Model identities. The
 * registry turns model-authored references into a checkable Interface: a
 * specialist may cite known objects, but cannot mint its own threat IDs.
 */
export class ThreatModelRegistry {
  readonly #models: ThreatModel[]
  readonly #referencesByState = new Map<string, ReadonlySet<ThreatReference>>()

  constructor(rawModels: readonly unknown[] = []) {
    this.#models = rawModels.map((model) => threatModelSchema.parse(model))
    const modelIds = this.#models.map((model) => model.threat_model_id)
    if (new Set(modelIds).size !== modelIds.length) {
      throw new Error('Threat Model registry cannot contain duplicate model identities.')
    }

    const mutable = new Map<string, Set<ThreatReference>>()
    for (const model of this.#models) {
      const stateReferences = mutable.get(model.repository_state_digest) ?? new Set<ThreatReference>()
      for (const reference of referencesFor(model)) stateReferences.add(reference)
      mutable.set(model.repository_state_digest, stateReferences)
    }
    for (const [state, references] of mutable) this.#referencesByState.set(state, references)
  }

  models(repositoryStateDigest?: string): ThreatModel[] {
    return this.#models
      .filter((model) => repositoryStateDigest === undefined || model.repository_state_digest === repositoryStateDigest)
      .map((model) => structuredClone(model))
  }

  assertReferences(repositoryStateDigest: string, rawReferences: readonly string[], options: { required: boolean }): void {
    const references = rawReferences.map((reference) => threatReferenceSchema.parse(reference))
    if (options.required && references.length === 0) {
      throw new Error('Security Hypotheses must cite at least one registered Threat Model object.')
    }
    if (references.length === 0) return

    const known = this.#referencesByState.get(repositoryStateDigest)
    if (!known) {
      throw new Error('No Threat Model is registered for the specialist repository state.')
    }
    const unknown = [...new Set(references.filter((reference) => !known.has(reference)))].sort()
    if (unknown.length > 0) {
      throw new Error(`Hypothesis cites unknown or stale Threat Model references: ${unknown.join(', ')}.`)
    }
  }
}
