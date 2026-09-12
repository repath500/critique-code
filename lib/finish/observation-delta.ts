import {
  observationDeltaSchema,
  toolObservationSchema,
  type ObservationDelta,
  type ToolObservation,
} from '@critique/protocol'

const severityRank: Record<ToolObservation['severity'], number> = {
  info: 0,
  warning: 1,
  error: 2,
  critical: 3,
}

function uniqueByFingerprint(input: readonly ToolObservation[], side: 'baseline' | 'candidate'): Map<string, ToolObservation> {
  const observations = new Map<string, ToolObservation>()
  for (const raw of input) {
    const observation = toolObservationSchema.parse(raw)
    if (observations.has(observation.fingerprint)) {
      throw new Error(`Duplicate ${side} observation fingerprint: ${observation.fingerprint}.`)
    }
    observations.set(observation.fingerprint, observation)
  }
  return observations
}

function semanticKey(observation: ToolObservation): string {
  return JSON.stringify([
    observation.kind,
    observation.rule_id ?? '',
    observation.message.trim().toLowerCase().replace(/\s+/g, ' '),
  ])
}

function pairBySemanticIdentity(
  baseline: readonly ToolObservation[],
  candidate: readonly ToolObservation[],
): Array<{ baseline: ToolObservation; candidate: ToolObservation }> {
  const baselineGroups = new Map<string, ToolObservation[]>()
  const candidateGroups = new Map<string, ToolObservation[]>()
  for (const observation of baseline) {
    const key = semanticKey(observation)
    baselineGroups.set(key, [...(baselineGroups.get(key) ?? []), observation])
  }
  for (const observation of candidate) {
    const key = semanticKey(observation)
    candidateGroups.set(key, [...(candidateGroups.get(key) ?? []), observation])
  }

  const pairs: Array<{ baseline: ToolObservation; candidate: ToolObservation }> = []
  for (const key of [...baselineGroups.keys()].sort()) {
    const left = (baselineGroups.get(key) ?? []).sort((a, b) => a.fingerprint.localeCompare(b.fingerprint))
    const right = (candidateGroups.get(key) ?? []).sort((a, b) => a.fingerprint.localeCompare(b.fingerprint))
    const count = Math.min(left.length, right.length)
    for (let index = 0; index < count; index += 1) {
      pairs.push({ baseline: left[index]!, candidate: right[index]! })
    }
  }
  return pairs
}

/**
 * Compares normalized tool observations without asking a model to distinguish
 * candidate regressions from existing repository noise.
 */
export function compareToolObservations(options: {
  baseline: readonly ToolObservation[]
  candidate: readonly ToolObservation[]
}): ObservationDelta[] {
  const baseline = uniqueByFingerprint(options.baseline, 'baseline')
  const candidate = uniqueByFingerprint(options.candidate, 'candidate')
  const deltas: ObservationDelta[] = []

  for (const fingerprint of [...baseline.keys()].sort()) {
    const before = baseline.get(fingerprint)!
    const after = candidate.get(fingerprint)
    if (!after) continue
    baseline.delete(fingerprint)
    candidate.delete(fingerprint)
    const worsened = severityRank[after.severity] > severityRank[before.severity]
    deltas.push(observationDeltaSchema.parse({
      schema_version: 'critique.observation-delta.v1',
      disposition: worsened ? 'worsened' : 'pre_existing',
      fingerprint,
      baseline: before,
      candidate: after,
      reason: worsened
        ? `The candidate raised severity from ${before.severity} to ${after.severity}.`
        : 'The same observation exists in the baseline and was not made more severe.',
    }))
  }

  const semanticPairs = pairBySemanticIdentity([...baseline.values()], [...candidate.values()])
  for (const pair of semanticPairs) {
    baseline.delete(pair.baseline.fingerprint)
    candidate.delete(pair.candidate.fingerprint)
    deltas.push(observationDeltaSchema.parse({
      schema_version: 'critique.observation-delta.v1',
      disposition: 'moved_or_uncertain',
      fingerprint: pair.candidate.fingerprint,
      baseline: pair.baseline,
      candidate: pair.candidate,
      reason: 'The tool reported the same semantic observation under a different fingerprint or source location.',
    }))
  }

  for (const observation of [...candidate.values()].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint))) {
    deltas.push(observationDeltaSchema.parse({
      schema_version: 'critique.observation-delta.v1',
      disposition: 'introduced',
      fingerprint: observation.fingerprint,
      candidate: observation,
      reason: 'Only the candidate state emitted this observation.',
    }))
  }
  for (const observation of [...baseline.values()].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint))) {
    deltas.push(observationDeltaSchema.parse({
      schema_version: 'critique.observation-delta.v1',
      disposition: 'resolved',
      fingerprint: observation.fingerprint,
      baseline: observation,
      reason: 'Only the baseline state emitted this observation.',
    }))
  }

  const dispositionOrder: Record<ObservationDelta['disposition'], number> = {
    introduced: 0,
    worsened: 1,
    moved_or_uncertain: 2,
    pre_existing: 3,
    resolved: 4,
  }
  return deltas.sort((left, right) => (
    dispositionOrder[left.disposition] - dispositionOrder[right.disposition]
    || left.fingerprint.localeCompare(right.fingerprint)
  ))
}

