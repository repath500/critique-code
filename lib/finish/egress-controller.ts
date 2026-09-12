import { createHash } from 'node:crypto'

import {
  egressDecisionSchema,
  toolProvenanceSchema,
  type EgressArtifactKind,
  type EgressDecision,
  type EgressSecretFinding,
  type ToolProvenance,
} from '@critique/protocol'
import { canonicalCritiqueJson } from './handoff.ts'

export type SecretMatch = {
  rule_id: string
  category: EgressSecretFinding['category']
  start_offset: number
  end_offset: number
  matched_digest: `sha256:${string}`
}

export type SecretScanResult = {
  content_digest: `sha256:${string}`
  matches: SecretMatch[]
}

/** The real Seam for built-in pattern and managed Gitleaks scanner Adapters. */
export interface SecretScannerAdapter {
  readonly provenance: ToolProvenance
  scan(input: { content: string; path?: string }): Promise<SecretScanResult>
}

export type EgressRelease = {
  decision: EgressDecision
  content?: string
}

export type EgressControllerOptions = {
  scanner: SecretScannerAdapter
  policies?: Partial<Record<EgressArtifactKind, 'block' | 'redact'>>
  max_bytes?: number
  max_findings?: number
  now?: () => Date
  on_decision?: (decision: EgressDecision) => void | Promise<void>
}

const defaultPolicies: Record<EgressArtifactKind, 'block' | 'redact'> = {
  change_patch: 'block',
  source_context: 'redact',
  tool_output: 'redact',
  observation: 'redact',
  repair_patch: 'block',
  replay_artifact: 'block',
  model_prompt: 'redact',
  model_response: 'redact',
}

function digest(value: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function decisionId(value: unknown): string {
  return `egr_${createHash('sha256').update(canonicalCritiqueJson(value)).digest('hex').slice(0, 24)}`
}

function secretFinding(match: SecretMatch, content: string, path?: string): EgressSecretFinding {
  const fingerprint = digest(canonicalCritiqueJson({
    rule_id: match.rule_id,
    category: match.category,
    path: path ?? null,
    line: content.slice(0, match.start_offset).split('\n').length,
    matched_digest: match.matched_digest,
  }))
  return {
    finding_id: `sec_${fingerprint.slice('sha256:'.length, 'sha256:'.length + 24)}`,
    fingerprint,
    rule_id: match.rule_id,
    category: match.category,
    ...(path ? { path } : {}),
    start_line: content.slice(0, match.start_offset).split('\n').length,
  }
}

function normalizedMatches(matches: readonly SecretMatch[], content: string, maximum: number): SecretMatch[] {
  const selected: SecretMatch[] = []
  const sorted = [...matches].sort((left, right) =>
    Number(left.category === 'generic_secret') - Number(right.category === 'generic_secret')
    || left.start_offset - right.start_offset
    || right.end_offset - left.end_offset)
  for (const match of sorted) {
    if (!Number.isInteger(match.start_offset) || !Number.isInteger(match.end_offset)
      || match.start_offset < 0 || match.end_offset <= match.start_offset || match.end_offset > content.length) {
      throw new Error(`Secret scanner returned an invalid range for ${match.rule_id}.`)
    }
    if (digest(content.slice(match.start_offset, match.end_offset)) !== match.matched_digest) {
      throw new Error(`Secret scanner returned an invalid matched digest for ${match.rule_id}.`)
    }
    if (selected.some((prior) => match.start_offset < prior.end_offset && match.end_offset > prior.start_offset)) continue
    selected.push(match)
    if (selected.length >= maximum) break
  }
  return selected.sort((left, right) => left.start_offset - right.start_offset)
}

function redactMatches(content: string, matches: readonly SecretMatch[]): string {
  let cursor = 0
  const output: string[] = []
  for (const match of matches) {
    output.push(content.slice(cursor, match.start_offset), `[REDACTED:${match.rule_id}]`)
    cursor = match.end_offset
  }
  output.push(content.slice(cursor))
  return output.join('')
}

/**
 * Deep Egress Controller Module. One release Interface hides scanner integrity,
 * limits, normalization, policy, redaction, audit identity, and fail-closed
 * behavior, concentrating secret-handling Locality at the outbound Seam.
 */
export class EgressController {
  readonly #scanner: SecretScannerAdapter
  readonly #policies: Record<EgressArtifactKind, 'block' | 'redact'>
  readonly #maxBytes: number
  readonly #maxFindings: number
  readonly #now: () => Date
  readonly #onDecision?: EgressControllerOptions['on_decision']

  constructor(options: EgressControllerOptions) {
    this.#scanner = options.scanner
    toolProvenanceSchema.parse(options.scanner.provenance)
    this.#policies = { ...defaultPolicies, ...(options.policies ?? {}) }
    this.#maxBytes = Math.max(1_024, Math.min(options.max_bytes ?? 8 * 1024 * 1024, 128 * 1024 * 1024))
    this.#maxFindings = Math.max(1, Math.min(options.max_findings ?? 500, 500))
    this.#now = options.now ?? (() => new Date())
    this.#onDecision = options.on_decision
  }

  async release(input: { kind: EgressArtifactKind; content: string; path?: string }): Promise<EgressRelease> {
    const inputDigest = digest(input.content)
    const inputBytes = Buffer.byteLength(input.content)
    const policy = this.#policies[input.kind]
    if (inputBytes > this.#maxBytes) {
      return this.#finalize({
        input, inputDigest, inputBytes, policy, outcome: 'limit_exceeded', findings: [],
        limitations: [`Artifact exceeds the ${this.#maxBytes}-byte egress scan limit.`],
      })
    }
    try {
      const scan = await this.#scanner.scan({ content: input.content, ...(input.path ? { path: input.path } : {}) })
      if (scan.content_digest !== inputDigest) throw new Error('Secret scanner result is bound to different content.')
      const matches = normalizedMatches(scan.matches, input.content, this.#maxFindings)
      const findings = matches.map((match) => secretFinding(match, input.content, input.path))
      if (findings.length === 0) {
        return this.#finalize({ input, inputDigest, inputBytes, policy, outcome: 'allowed', findings, content: input.content })
      }
      if (policy === 'block') {
        return this.#finalize({ input, inputDigest, inputBytes, policy, outcome: 'blocked', findings })
      }
      return this.#finalize({
        input, inputDigest, inputBytes, policy, outcome: 'redacted', findings,
        content: redactMatches(input.content, matches),
      })
    } catch (error) {
      return this.#finalize({
        input, inputDigest, inputBytes, policy, outcome: 'scanner_error', findings: [],
        limitations: [`Secret scanner failed closed: ${error instanceof Error ? error.message : String(error)}`],
      })
    }
  }

  async #finalize(input: {
    input: { kind: EgressArtifactKind; content: string; path?: string }
    inputDigest: `sha256:${string}`
    inputBytes: number
    policy: 'block' | 'redact'
    outcome: EgressDecision['outcome']
    findings: EgressSecretFinding[]
    content?: string
    limitations?: string[]
  }): Promise<EgressRelease> {
    const identity = {
      artifact_kind: input.input.kind,
      path: input.input.path ?? null,
      policy: input.policy,
      outcome: input.outcome,
      input_digest: input.inputDigest,
      findings: input.findings.map((finding) => finding.fingerprint),
      scanner: this.#scanner.provenance,
    }
    const decision = egressDecisionSchema.parse({
      schema_version: 'critique.egress-decision.v1',
      decision_id: decisionId(identity),
      artifact_kind: input.input.kind,
      ...(input.input.path ? { path: input.input.path } : {}),
      policy: input.policy,
      outcome: input.outcome,
      input_digest: input.inputDigest,
      ...(input.content === undefined ? {} : {
        output_digest: digest(input.content),
        output_bytes: Buffer.byteLength(input.content),
      }),
      input_bytes: input.inputBytes,
      scanner: this.#scanner.provenance,
      finding_count: input.findings.length,
      findings: input.findings,
      limitations: input.limitations ?? [],
      decided_at: this.#now().toISOString(),
    })
    await this.#onDecision?.(structuredClone(decision))
    return {
      decision: structuredClone(decision),
      ...(input.content === undefined ? {} : { content: input.content }),
    }
  }
}

type PatternRule = {
  id: string
  category: SecretMatch['category']
  pattern: RegExp
}

const builtInRules: PatternRule[] = [
  { id: 'private-key', category: 'private_key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { id: 'github-token', category: 'token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { id: 'openai-key', category: 'credential', pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { id: 'aws-access-key', category: 'credential', pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { id: 'connection-string', category: 'connection_string', pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"`]+/gi },
  { id: 'jwt', category: 'token', pattern: /\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g },
  {
    id: 'generic-secret-assignment', category: 'generic_secret',
    pattern: /\b(?:(?:api|access|auth|secret|token|password|passwd|pwd)[_-]?key|token|secret|password)\s*[:=]\s*["']?[^"'\s]{8,}/gi,
  },
]

/** Cheap built-in Adapter used before a managed Gitleaks capability is available. */
export class PatternSecretScannerAdapter implements SecretScannerAdapter {
  readonly provenance: ToolProvenance

  constructor(provenance: ToolProvenance) {
    this.provenance = toolProvenanceSchema.parse(provenance)
  }

  async scan(input: { content: string }): Promise<SecretScanResult> {
    const matches: SecretMatch[] = []
    for (const rule of builtInRules) {
      for (const match of input.content.matchAll(rule.pattern)) {
        if (match.index === undefined || !match[0]) continue
        matches.push({
          rule_id: rule.id,
          category: rule.category,
          start_offset: match.index,
          end_offset: match.index + match[0].length,
          matched_digest: digest(match[0]),
        })
      }
    }
    return { content_digest: digest(input.content), matches }
  }
}
