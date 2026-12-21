import { operationByCapability } from './check-capability-operation.ts'
import { createHash } from 'node:crypto'
import { z } from 'zod'

import {
  capabilityManifestSchema,
  checkCapabilityIdSchema,
  checkOperationSchema,
  checkRequestSchema,
  checkExecutionResultSchema,
  checkProofSemanticsSchema,
  resolvedCheckSchema,
  toolObservationSchema,
  type CapabilityManifest,
  type CheckCapabilityId,
  type CheckExecutionResult,
  type CheckRequest,
  type CheckProofSemantics,
  type ResolvedCheck,
  type StateRef,
  type EvidenceStrength,
  type PiKernelRole,
  type PiReviewRole,
  type ToolObservation,
} from '@critique/protocol'
import type { CheckResultAssessment } from './check-result-controller.ts'
import { canonicalCritiqueJson } from './handoff.ts'

export type { PiKernelRole, PiReviewRole }

const piCheckTargetSchema = z.object({
  paths: z.array(z.string()).max(500).default([]),
  regions: z.array(z.object({
    path: z.string(), start_line: z.number().int().positive(), end_line: z.number().int().positive(),
  }).strict()).max(500).default([]),
  symbols: z.array(z.string()).max(200).default([]),
  test_ids: z.array(z.string()).max(100).default([]),
  contract_ids: z.array(z.string()).max(100).default([]),
  query: z.string().optional(),
}).strict().default({})

export const piCheckToolInputSchema = z.object({
  capability: checkCapabilityIdSchema,
  operation: checkOperationSchema,
  target: piCheckTargetSchema,
  purpose: z.string().trim().min(1).max(2_000),
  expected_observation: z.string().trim().min(1).max(2_000).optional(),
  budget_class: z.enum(['metadata', 'light', 'focused', 'deep']).default('focused'),
}).strict()

export type PiCheckToolInput = z.infer<typeof piCheckToolInputSchema>

export type CheckRequestOutcome = {
  result: CheckExecutionResult
  assessment: CheckResultAssessment
  observations: ToolObservation[]
  proof_semantics: CheckProofSemantics
  /** Controller-only execution provenance. It is retained in the ledger but
   * never exposed in the model-facing tool result. */
  resolved_check?: ResolvedCheck
}

export interface CheckRequestController {
  execute(request: CheckRequest): Promise<CheckRequestOutcome>
  /**
   * Optional state rebinding seam.  Local Check Runtime implementations use
   * this to resolve the exact live workspace state immediately before an
   * author check.  Test/fake controllers can omit it and retain their own
   * deterministic behavior.
   */
  forWorkspace?(input: { state: StateRef; workspace_root?: string }): CheckRequestController
}

export type PiCheckToolResult = {
  request_id: string
  check_id: string
  status: CheckExecutionResult['status']
  exit_code?: number
  evidence_eligible: boolean
  maximum_strength: EvidenceStrength
  proof_semantics: CheckProofSemantics
  binding: CheckResultAssessment['binding']
  workspace_digest: string
  observations: ToolObservation[]
  limitations: string[]
}

export const piCheckToolInputJsonSchema = {
  type: 'object',
  properties: {
    capability: { type: 'string', minLength: 1, maxLength: 128 },
    operation: { type: 'string', minLength: 1, maxLength: 128 },
    target: {
      type: 'object',
      properties: {
        paths: { type: 'array', maxItems: 500, items: { type: 'string' } },
        regions: {
          type: 'array', maxItems: 500,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' }, start_line: { type: 'integer', minimum: 1 }, end_line: { type: 'integer', minimum: 1 },
            },
            required: ['path', 'start_line', 'end_line'], additionalProperties: false,
          },
        },
        symbols: { type: 'array', maxItems: 200, items: { type: 'string' } },
        test_ids: { type: 'array', maxItems: 100, items: { type: 'string' } },
        contract_ids: { type: 'array', maxItems: 100, items: { type: 'string' } },
        query: { type: 'string' },
      },
      additionalProperties: false,
    },
    purpose: { type: 'string', minLength: 1, maxLength: 2_000 },
    expected_observation: { type: 'string', minLength: 1, maxLength: 2_000 },
    budget_class: { type: 'string', enum: ['metadata', 'light', 'focused', 'deep'] },
  },
  required: ['capability', 'operation', 'purpose'],
  additionalProperties: false,
} as const

export type PiProjectedTool = {
  name: string
  label: string
  description: string
  effect: 'read' | 'check' | 'write' | 'may_write'
  input_schema: Readonly<Record<string, unknown>>
  execute(input: unknown): Promise<unknown>
  /** Pi executionMode override. Default: parallel for `read`, sequential otherwise. */
  execution_mode?: 'parallel' | 'sequential'
}

export type PiCheckLedgerEntry = {
  sequence: number
  role: PiKernelRole
  request: CheckRequest
  response?: PiCheckToolResult
  outcome?: CheckRequestOutcome
  error?: string
  started_at: string
  completed_at: string
}

export type PiCheckToolProjectionOptions = {
  session_id: string
  role: PiKernelRole
  manifest: CapabilityManifest
  controller: CheckRequestController
  allowed_capabilities?: readonly CheckCapabilityId[]
  max_requests?: number
  now?: () => Date
  on_entry?: (entry: PiCheckLedgerEntry) => void | Promise<void>
}

function requestId(sessionId: string, sequence: number, input: PiCheckToolInput): string {
  const hash = createHash('sha256').update(canonicalCritiqueJson({ sessionId, sequence, input })).digest('hex').slice(0, 24)
  return `chkreq_${hash}`
}

function validateOutcome(outcome: CheckRequestOutcome): CheckRequestOutcome {
  const result = checkExecutionResultSchema.parse(outcome.result)
  const observations = outcome.observations.map((observation) => toolObservationSchema.parse(observation))
  if (observations.some((observation) => observation.check_id !== result.check_id)) {
    throw new Error('Check controller returned an Observation for a different resolved check.')
  }
  return {
    result,
    assessment: {
      binding: outcome.assessment.binding,
      evidence_eligible: Boolean(outcome.assessment.evidence_eligible),
      maximum_strength: outcome.assessment.maximum_strength,
      limitations: [...outcome.assessment.limitations],
    },
    observations,
    proof_semantics: checkProofSemanticsSchema.parse(outcome.proof_semantics),
    ...(outcome.resolved_check ? { resolved_check: resolvedCheckSchema.parse(outcome.resolved_check) } : {}),
  }
}

/**
 * Pi-facing projection of the Check Runtime. The model controls only intent;
 * the injected controller owns resolution, execution, parsing, and evidence.
 */
export class PiCheckToolProjection {
  readonly #sessionId: string
  readonly #role: PiKernelRole
  readonly #controller: CheckRequestController
  readonly #allowed: ReadonlySet<CheckCapabilityId>
  readonly #maxRequests: number
  readonly #now: () => Date
  readonly #onEntry?: PiCheckToolProjectionOptions['on_entry']
  readonly #entries: PiCheckLedgerEntry[] = []
  #sequence = 0

  constructor(options: PiCheckToolProjectionOptions) {
    const manifest = capabilityManifestSchema.parse(options.manifest)
    const available = new Set(manifest.available_capabilities)
    const requested = options.allowed_capabilities ?? manifest.available_capabilities
    for (const capability of requested) {
      if (!available.has(capability)) throw new Error(`Pi role policy includes unavailable capability ${capability}.`)
    }
    this.#sessionId = options.session_id
    this.#role = options.role
    this.#controller = options.controller
    this.#allowed = new Set(requested)
    this.#maxRequests = Math.max(1, Math.min(options.max_requests ?? 50, 1_000))
    this.#now = options.now ?? (() => new Date())
    this.#onEntry = options.on_entry
  }

  capabilities(): CheckCapabilityId[] {
    return [...this.#allowed].sort()
  }

  ledger(): PiCheckLedgerEntry[] {
    return structuredClone(this.#entries)
  }

  async execute(rawInput: unknown): Promise<PiCheckToolResult> {
    if (this.#sequence >= this.#maxRequests) throw new Error(`Pi ${this.#role} check-request budget is exhausted.`)
    const input = piCheckToolInputSchema.parse(rawInput)
    if (!this.#allowed.has(input.capability)) {
      throw new Error(`Pi ${this.#role} role cannot request capability ${input.capability}.`)
    }
    this.#sequence += 1
    const startedAt = this.#now().toISOString()
    const request = checkRequestSchema.parse({
      schema_version: 'critique.check-request.v1',
      request_id: requestId(this.#sessionId, this.#sequence, input),
      ...input,
    })

    try {
      const outcome = validateOutcome(await this.#controller.execute(structuredClone(request)))
      const response: PiCheckToolResult = {
        request_id: request.request_id,
        check_id: outcome.result.check_id,
        status: outcome.result.status,
        ...(outcome.result.exit_code === undefined ? {} : { exit_code: outcome.result.exit_code }),
        evidence_eligible: outcome.assessment.evidence_eligible,
        maximum_strength: outcome.assessment.maximum_strength,
        proof_semantics: outcome.proof_semantics,
        binding: outcome.assessment.binding,
        workspace_digest: outcome.result.attestation.workspace_state_digest,
        observations: outcome.observations,
        limitations: outcome.assessment.limitations,
      }
      const entry: PiCheckLedgerEntry = {
        sequence: this.#sequence,
        role: this.#role,
        request,
        response,
        outcome,
        started_at: startedAt,
        completed_at: this.#now().toISOString(),
      }
      this.#entries.push(entry)
      await this.#onEntry?.(structuredClone(entry))
      return structuredClone(response)
    } catch (error) {
      const entry: PiCheckLedgerEntry = {
        sequence: this.#sequence,
        role: this.#role,
        request,
        error: error instanceof Error ? error.message : String(error),
        started_at: startedAt,
        completed_at: this.#now().toISOString(),
      }
      this.#entries.push(entry)
      await this.#onEntry?.(structuredClone(entry))
      throw error
    }
  }
}

export function describePiCheckTool(projection: PiCheckToolProjection): string {
  const capabilities = projection.capabilities()
  return [
    'Request one controller-owned repository check.',
    'Provide capability, operation, targets, purpose, and expected observation only.',
    'You cannot provide an executable, shell command, working directory, network policy, or resource limits.',
    `Available capabilities: ${capabilities.length ? capabilities.map((capability) => `${capability} (operation: ${operationByCapability[capability]})`).join(', ') : '(none)'}.`,
  ].join(' ')
}

export function createPiCheckProjectedTool(projection: PiCheckToolProjection): PiProjectedTool {
  return {
    name: 'critique_check',
    label: 'Request controlled check',
    description: describePiCheckTool(projection),
    effect: 'check',
    input_schema: piCheckToolInputJsonSchema,
    execute: (input) => projection.execute(input),
  }
}
