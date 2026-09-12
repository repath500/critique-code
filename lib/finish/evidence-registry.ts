import {
  assessEvidenceValidity,
  claimSchema,
  claimTrustIssues,
  decisionSchema,
  evidenceSchema,
  evidenceValidityReportSchema,
  findingSchema,
  findingTrustIssues,
  stateRefSchema,
  type Claim,
  type Decision,
  type Evidence,
  type EvidenceValidityReport,
  type Finding,
  type StateRef,
} from '@critique/protocol'
import { canonicalCritiqueJson, evidenceCacheKey } from './handoff.ts'

export type EvidenceRegistrySnapshot = {
  schema_version: 'critique.evidence-registry.v1'
  session_id: string
  revision: number
  state: StateRef
  evidence: Evidence[]
  claims: Claim[]
  decisions: Decision[]
  findings: Finding[]
}

export interface EvidenceRegistryStore {
  load(sessionId: string): Promise<EvidenceRegistrySnapshot | null>
  save(snapshot: EvidenceRegistrySnapshot): Promise<void>
}

export function parseEvidenceRegistrySnapshot(value: unknown): EvidenceRegistrySnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid evidence registry snapshot.')
  const candidate = value as Partial<EvidenceRegistrySnapshot>
  if (candidate.schema_version !== 'critique.evidence-registry.v1') throw new Error('Unsupported evidence registry snapshot.')
  const sessionId = assertSessionId(String(candidate.session_id ?? ''))
  if (!Number.isInteger(candidate.revision) || Number(candidate.revision) < 0) throw new Error('Invalid evidence registry revision.')
  return {
    schema_version: candidate.schema_version,
    session_id: sessionId,
    revision: Number(candidate.revision),
    state: stateRefSchema.parse(candidate.state),
    evidence: evidenceSchema.array().parse(candidate.evidence),
    claims: claimSchema.array().parse(candidate.claims),
    decisions: decisionSchema.array().parse(candidate.decisions),
    findings: findingSchema.array().parse(candidate.findings),
  }
}

function copy<T>(value: T): T {
  return structuredClone(value)
}

function sameValue(left: unknown, right: unknown): boolean {
  return canonicalCritiqueJson(left) === canonicalCritiqueJson(right)
}

function assertSessionId(sessionId: string): string {
  if (!/^ses_[A-Za-z0-9_-]+$/.test(sessionId)) throw new Error('Invalid Critique session ID.')
  return sessionId
}

function replaceById<T extends { id: string }>(items: T[], value: T): T[] {
  const existing = items.find((item) => item.id === value.id)
  if (existing && !sameValue(existing, value)) throw new Error(`Registry ID ${value.id} already contains different data.`)
  return existing ? items : [...items, value]
}

const FINDING_TRANSITIONS: Readonly<Record<Finding['lifecycle'], readonly Finding['lifecycle'][]>> = {
  DISCOVERED: ['INVESTIGATING', 'UNVERIFIED', 'DISMISSED'],
  INVESTIGATING: ['PROVEN', 'VERIFIED', 'UNVERIFIED', 'REFUTED'],
  PROVEN: ['REPAIR_PROPOSED', 'REFUTED'],
  VERIFIED: ['REPAIR_PROPOSED', 'REFUTED'],
  UNVERIFIED: ['INVESTIGATING', 'DISMISSED'],
  REFUTED: ['DISMISSED'],
  DISMISSED: [],
  REPAIR_PROPOSED: ['REPAIR_ACCEPTED', 'INVESTIGATING'],
  REPAIR_ACCEPTED: ['REPAIRED', 'INVESTIGATING'],
  REPAIRED: ['VERIFIED_FIXED', 'INVESTIGATING'],
  VERIFIED_FIXED: [],
}

function currentEvidence(
  evidenceIds: readonly string[],
  evidenceById: ReadonlyMap<string, Evidence>,
  state: StateRef,
): Evidence[] {
  return evidenceIds
    .map((id) => evidenceById.get(id))
    .filter((item): item is Evidence => Boolean(item))
    .filter((item) => assessEvidenceValidity(item, state).status === 'VALID')
}

/**
 * Deep stateful Module for evidence truth. Callers can add observations through
 * a narrow Interface, but cannot settle claims or promote findings without the
 * protocol's trust checks succeeding against current state-bound evidence.
 */
export class EvidenceRegistry {
  private snapshotValue: EvidenceRegistrySnapshot

  constructor(options: { sessionId: string; state: StateRef; snapshot?: EvidenceRegistrySnapshot }) {
    const sessionId = assertSessionId(options.sessionId)
    const state = stateRefSchema.parse(options.state)
    if (options.snapshot) {
      if (options.snapshot.session_id !== sessionId) throw new Error('Evidence registry session does not match.')
      this.snapshotValue = copy(parseEvidenceRegistrySnapshot(options.snapshot))
      return
    }
    this.snapshotValue = {
      schema_version: 'critique.evidence-registry.v1',
      session_id: sessionId,
      revision: 0,
      state,
      evidence: [],
      claims: [],
      decisions: [],
      findings: [],
    }
  }

  static async open(options: {
    sessionId: string
    state: StateRef
    store: EvidenceRegistryStore
  }): Promise<EvidenceRegistry> {
    const snapshot = await options.store.load(options.sessionId)
    return new EvidenceRegistry({ sessionId: options.sessionId, state: options.state, snapshot: snapshot ?? undefined })
  }

  snapshot(): EvidenceRegistrySnapshot {
    return copy(this.snapshotValue)
  }

  /** Apply a multi-record promotion as one in-memory transaction. */
  transaction<T>(operation: () => T): T {
    const before = this.snapshot()
    try {
      return operation()
    } catch (error) {
      this.snapshotValue = before
      throw error
    }
  }

  async persist(store: EvidenceRegistryStore): Promise<void> {
    await store.save(this.snapshot())
  }

  observeState(stateInput: StateRef): { invalidated_evidence_ids: string[]; report: EvidenceValidityReport } {
    const state = stateRefSchema.parse(stateInput)
    const invalidated = this.snapshotValue.evidence
      .filter((item) => assessEvidenceValidity(item, this.snapshotValue.state).status === 'VALID')
      .filter((item) => assessEvidenceValidity(item, state).status === 'STALE')
      .map((item) => item.id)
    if (!sameValue(this.snapshotValue.state, state)) {
      this.snapshotValue.state = state
      this.snapshotValue.revision += 1
    }
    return { invalidated_evidence_ids: invalidated, report: this.verificationReport() }
  }

  addEvidence(input: Evidence): Evidence {
    const evidence = evidenceSchema.parse(input)
    this.snapshotValue.evidence = replaceById(this.snapshotValue.evidence, evidence)
    this.snapshotValue.revision += 1
    return copy(evidence)
  }

  addClaim(input: Claim): Claim {
    const claim = claimSchema.parse(input)
    for (const evidenceId of claim.evidence_ids) this.requireEvidence(evidenceId)
    if (claimTrustIssues(claim, currentEvidence(claim.evidence_ids, this.evidenceById(), this.snapshotValue.state)).length) {
      throw new Error(`Claim ${claim.id} cannot be settled without current independent Critique evidence.`)
    }
    this.snapshotValue.claims = replaceById(this.snapshotValue.claims, claim)
    this.snapshotValue.revision += 1
    return copy(claim)
  }

  claim(claimId: string): Claim | null {
    const claim = this.snapshotValue.claims.find((item) => item.id === claimId)
    return claim ? copy(claim) : null
  }

  settleClaim(options: {
    claimId: string
    status: 'confirmed' | 'refuted' | 'unfalsifiable'
    evidenceIds?: string[]
  }): Claim {
    const index = this.snapshotValue.claims.findIndex((claim) => claim.id === options.claimId)
    if (index < 0) throw new Error(`Unknown claim: ${options.claimId}`)
    const prior = this.snapshotValue.claims[index]!
    const evidenceIds = options.evidenceIds ?? prior.evidence_ids
    for (const evidenceId of evidenceIds) this.requireEvidence(evidenceId)
    const next = claimSchema.parse({ ...prior, status: options.status, evidence_ids: evidenceIds })
    const issues = claimTrustIssues(next, currentEvidence(evidenceIds, this.evidenceById(), this.snapshotValue.state))
    if (issues.length) throw new Error(issues.join(' '))
    this.snapshotValue.claims[index] = next
    this.snapshotValue.revision += 1
    return copy(next)
  }

  addDecision(input: Decision): Decision {
    const decision = decisionSchema.parse(input)
    this.snapshotValue.decisions = replaceById(this.snapshotValue.decisions, decision)
    this.snapshotValue.revision += 1
    return copy(decision)
  }

  decision(decisionId: string): Decision | null {
    const decision = this.snapshotValue.decisions.find((item) => item.id === decisionId)
    return decision ? copy(decision) : null
  }

  answerDecision(options: { decisionId: string; answer: string; answeredBy: 'agent' | 'human' }): Decision {
    const index = this.snapshotValue.decisions.findIndex((decision) => decision.id === options.decisionId)
    if (index < 0) throw new Error(`Unknown decision: ${options.decisionId}`)
    const next = decisionSchema.parse({
      ...this.snapshotValue.decisions[index],
      status: 'answered',
      answer: options.answer,
      answered_by: options.answeredBy,
    })
    this.snapshotValue.decisions[index] = next
    this.snapshotValue.revision += 1
    return copy(next)
  }

  addFinding(input: Finding): Finding {
    const finding = findingSchema.parse(input)
    for (const evidenceId of finding.evidence_ids) this.requireEvidence(evidenceId)
    const issues = findingTrustIssues(
      finding,
      currentEvidence(finding.evidence_ids, this.evidenceById(), this.snapshotValue.state),
    )
    if (issues.length) throw new Error(issues.join(' '))
    this.snapshotValue.findings = replaceById(this.snapshotValue.findings, finding)
    this.snapshotValue.revision += 1
    return copy(finding)
  }

  finding(findingId: string): Finding | null {
    const finding = this.snapshotValue.findings.find((item) => item.id === findingId)
    return finding ? copy(finding) : null
  }

  transitionFinding(input: Finding): Finding {
    const finding = findingSchema.parse(input)
    const index = this.snapshotValue.findings.findIndex((item) => item.id === finding.id)
    if (index < 0) throw new Error(`Unknown finding: ${finding.id}`)
    const prior = this.snapshotValue.findings[index]!
    if (prior.fingerprint !== finding.fingerprint) throw new Error('Finding fingerprint cannot change across lifecycle transitions.')
    if (prior.lifecycle !== finding.lifecycle && !FINDING_TRANSITIONS[prior.lifecycle].includes(finding.lifecycle)) {
      throw new Error(`Invalid finding lifecycle transition: ${prior.lifecycle} -> ${finding.lifecycle}.`)
    }
    for (const evidenceId of finding.evidence_ids) this.requireEvidence(evidenceId)
    const issues = findingTrustIssues(
      finding,
      currentEvidence(finding.evidence_ids, this.evidenceById(), this.snapshotValue.state),
    )
    if (issues.length) throw new Error(issues.join(' '))
    this.snapshotValue.findings[index] = finding
    this.snapshotValue.revision += 1
    return copy(finding)
  }

  findReusableEvidence(options: {
    claim: string
    command?: string
    relevantFileDigests?: Record<string, `sha256:${string}`>
    toolVersion?: string
  }): Evidence | null {
    const target = evidenceCacheKey({
      ...options,
      state: this.snapshotValue.state,
    })
    const match = this.snapshotValue.evidence.find((item) => (
      assessEvidenceValidity(item, this.snapshotValue.state, options.toolVersion).status === 'VALID'
      && evidenceCacheKey({
        claim: item.claim,
        command: item.command,
        state: item.state,
        relevantFileDigests: item.state.relevant_file_digests,
        toolVersion: item.tool_version,
      }) === target
    ))
    return match ? copy(match) : null
  }

  verificationReport(criteria: readonly string[] = []): EvidenceValidityReport {
    const state = this.snapshotValue.state
    const evidenceById = this.evidenceById()
    const perArea = this.snapshotValue.evidence.map((item) => {
      const validity = assessEvidenceValidity(item, state)
      return {
        area: item.relevant_paths.length ? item.relevant_paths.join(', ') : item.claim,
        evidence_ids: [item.id],
        status: validity.status,
        reason: validity.reason,
      }
    })
    const findingsNow = this.snapshotValue.findings.map((finding) => {
      const valid = currentEvidence(finding.evidence_ids, evidenceById, state)
      return {
        finding_id: finding.id,
        status: finding.lifecycle === 'VERIFIED_FIXED' && valid.length > 0
          ? 'fixed' as const
          : (finding.lifecycle === 'PROVEN' || finding.lifecycle === 'VERIFIED') && valid.length > 0
            ? 'still_present' as const
            : 'unknown' as const,
        evidence_ids: valid.map((item) => item.id),
      }
    })
    const criteriaNow = criteria.map((criterion) => {
      const matching = this.snapshotValue.claims.filter((claim) => claim.target?.criteria.includes(criterion))
      const confirmed = matching.find((claim) => (
        claim.status === 'confirmed'
        && claimTrustIssues(claim, currentEvidence(claim.evidence_ids, evidenceById, state)).length === 0
      ))
      const partial = matching.some((claim) => claim.evidence_ids.length > 0)
      return {
        id: criterion,
        status: confirmed ? 'VERIFIED' as const : partial ? 'PARTIAL' as const : 'UNVERIFIED' as const,
        evidence_ids: confirmed
          ? currentEvidence(confirmed.evidence_ids, evidenceById, state).map((item) => item.id)
          : [],
      }
    })
    return evidenceValidityReportSchema.parse({
      state,
      per_area: perArea,
      findings_now: findingsNow,
      criteria_now: criteriaNow,
    })
  }

  private evidenceById(): Map<string, Evidence> {
    return new Map(this.snapshotValue.evidence.map((item) => [item.id, item]))
  }

  private requireEvidence(evidenceId: string): Evidence {
    const evidence = this.snapshotValue.evidence.find((item) => item.id === evidenceId)
    if (!evidence) throw new Error(`Unknown evidence: ${evidenceId}`)
    return evidence
  }
}

export class MemoryEvidenceRegistryStore implements EvidenceRegistryStore {
  private readonly snapshots = new Map<string, EvidenceRegistrySnapshot>()

  async load(sessionId: string): Promise<EvidenceRegistrySnapshot | null> {
    const snapshot = this.snapshots.get(sessionId)
    return snapshot ? copy(snapshot) : null
  }

  async save(snapshot: EvidenceRegistrySnapshot): Promise<void> {
    const prior = this.snapshots.get(snapshot.session_id)
    if (prior && snapshot.revision < prior.revision) {
      throw new Error('Cannot overwrite a newer evidence registry revision.')
    }
    this.snapshots.set(snapshot.session_id, copy(snapshot))
  }
}
