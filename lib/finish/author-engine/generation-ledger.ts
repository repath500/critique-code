import { createHash } from 'node:crypto'

import type { PiCostStatus, PiProviderGeneration, PiKernelUsage } from '../pi-session-harness.ts'

function callId(input: unknown): `picall_${string}` {
  return `picall_${createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 24)}`
}

function roundUsd(value: number): number {
  return Number(value.toFixed(12))
}

function hasExplicitCost(usage: PiKernelUsage): boolean {
  return typeof usage.cost_usd === 'number' && Number.isFinite(usage.cost_usd) && usage.cost_usd >= 0
}

function effectiveCostStatus(usage: PiKernelUsage): PiCostStatus {
  if (usage.cost_status) return usage.cost_status
  if (!hasExplicitCost(usage)) return 'unknown'
  return 'billed'
}

function reconcileUsage(previous: PiKernelUsage, receipt: PiKernelUsage): PiKernelUsage {
  if (!hasUsage(previous)) return receipt
  // A later transport can provide the price without repeating token counters.
  const priced = hasExplicitCost(receipt) && effectiveCostStatus(receipt) !== 'unknown'
  return {
    ...previous,
    ...(receipt.cache_read_tokens !== undefined ? { cache_read_tokens: receipt.cache_read_tokens } : {}),
    ...(receipt.cache_write_tokens !== undefined ? { cache_write_tokens: receipt.cache_write_tokens } : {}),
    ...(priced ? { cost_usd: receipt.cost_usd, cost_status: effectiveCostStatus(receipt) } : {}),
  }
}

function addUsage(left: PiKernelUsage, right: PiKernelUsage): PiKernelUsage {
  const cacheRead = (left.cache_read_tokens ?? 0) + (right.cache_read_tokens ?? 0)
  const cacheWrite = (left.cache_write_tokens ?? 0) + (right.cache_write_tokens ?? 0)
  const leftHasCost = hasExplicitCost(left)
  const rightHasCost = hasExplicitCost(right)
  return {
    input_tokens: left.input_tokens + right.input_tokens,
    output_tokens: left.output_tokens + right.output_tokens,
    reasoning_tokens: left.reasoning_tokens + right.reasoning_tokens,
    ...(cacheRead > 0 ? { cache_read_tokens: cacheRead } : {}),
    ...(cacheWrite > 0 ? { cache_write_tokens: cacheWrite } : {}),
    ...(leftHasCost || rightHasCost ? { cost_usd: roundUsd((left.cost_usd ?? 0) + (right.cost_usd ?? 0)) } : {}),
  }
}

function hasUsage(usage: PiKernelUsage): boolean {
  return usage.input_tokens > 0
    || usage.output_tokens > 0
    || usage.reasoning_tokens > 0
    || (usage.cache_read_tokens ?? 0) > 0
    || (usage.cache_write_tokens ?? 0) > 0
    || (usage.cost_usd ?? 0) > 0
}

export type GenerationLedgerBucket = {
  calls: number
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  known_cost_usd: number
  unpriced_calls: number
  unreconciled_calls: number
}

export type GenerationLedgerSummary = {
  total_calls: number
  reconciled_calls: number
  unreconciled_calls: number
  unpriced_calls: number
  free_calls: number
  estimated_calls: number
  known_cost_usd: number
  total_usage: PiKernelUsage
  by_phase: Record<string, GenerationLedgerBucket>
  by_model: Record<string, GenerationLedgerBucket>
  by_role: Record<string, GenerationLedgerBucket>
  complete: boolean
}

function emptyBucket(): GenerationLedgerBucket {
  return {
    calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    known_cost_usd: 0,
    unpriced_calls: 0,
    unreconciled_calls: 0,
  }
}

function accumulateBucket(bucket: GenerationLedgerBucket, row: PiProviderGeneration): void {
  const status = effectiveCostStatus(row.usage)
  bucket.calls += 1
  bucket.input_tokens += row.usage.input_tokens
  bucket.output_tokens += row.usage.output_tokens
  bucket.reasoning_tokens += row.usage.reasoning_tokens
  bucket.cache_read_tokens += row.usage.cache_read_tokens ?? 0
  bucket.cache_write_tokens += row.usage.cache_write_tokens ?? 0
  if (hasExplicitCost(row.usage) && status !== 'unknown') {
    bucket.known_cost_usd = roundUsd(bucket.known_cost_usd + (row.usage.cost_usd ?? 0))
  } else if (status === 'unknown') {
    bucket.unpriced_calls += 1
  }
  if (row.accounting !== 'reconciled' || !row.provider_generation_id || row.source === 'local_fallback') {
    bucket.unreconciled_calls += 1
  }
}

/** Idempotent generation ledger; deduplication is by call identity, never by tokens. */
export class PiProviderGenerationLedger {
  readonly #rows = new Map<string, PiProviderGeneration>()
  /** Provider generation IDs are the authoritative identity when available.
   * Keep a second index so a transport that supplies different local call IDs
   * for message_end/agent_end cannot double-count one billable response. */
  readonly #providerIdentities = new Map<string, string>()
  #anonymousSequence = 0

  record(input: Omit<PiProviderGeneration, 'call_id'> & { call_id?: `picall_${string}` }): PiProviderGeneration {
    const row = {
      ...input,
      // Without an upstream identity, equal usage values are not evidence that
      // two events are the same generation. Allocate a unique local identity
      // and mark the row unreconciled instead of dropping a real call.
      call_id: input.call_id ?? callId({
        session: input.session_id,
        provider_generation_id: input.provider_generation_id,
        start: input.request_started_at,
        sequence: ++this.#anonymousSequence,
      }),
    }
    if (!row.provider_generation_id && row.provider.toLowerCase() === 'openrouter') {
      row.accounting = 'unreconciled'
    }
    if (row.provider_generation_id) {
      const providerIdentity = `${row.provider.toLowerCase()}:${row.provider_generation_id}`
      const existingCallId = this.#providerIdentities.get(providerIdentity)
      if (existingCallId) {
        const existing = this.#rows.get(existingCallId)
        if (existing) {
          // A transport may first expose an unreconciled receipt and attach
          // the provider ID on a later event. Upgrade that same receipt, but
          // never replace an already-reconciled row merely because a
          // duplicate event reports different token values.
          if (existing.accounting !== 'reconciled' && row.accounting === 'reconciled') {
            const upgraded: PiProviderGeneration = {
              ...existing,
              ...row,
              call_id: existing.call_id,
              usage: reconcileUsage(existing.usage, row.usage),
            }
            this.#rows.set(existing.call_id, structuredClone(upgraded))
            return structuredClone(upgraded)
          }
          return structuredClone(existing)
        }
      }
      this.#providerIdentities.set(providerIdentity, row.call_id)
    }
    const existing = this.#rows.get(row.call_id)
    if (existing) {
      if (!existing.provider_generation_id && row.provider_generation_id) {
        const upgraded: PiProviderGeneration = {
          ...existing,
          ...row,
          call_id: existing.call_id,
          usage: reconcileUsage(existing.usage, row.usage),
        }
        this.#rows.set(existing.call_id, structuredClone(upgraded))
        this.#providerIdentities.set(`${upgraded.provider.toLowerCase()}:${upgraded.provider_generation_id}`, existing.call_id)
        return structuredClone(upgraded)
      }
      if (existing.provider_generation_id !== row.provider_generation_id) return structuredClone(existing)
      return structuredClone(existing)
    }
    this.#rows.set(row.call_id, structuredClone(row))
    return structuredClone(row)
  }

  rows(): PiProviderGeneration[] { return [...this.#rows.values()].sort((left, right) => left.request_started_at.localeCompare(right.request_started_at) || left.call_id.localeCompare(right.call_id)) }
  totalUsage(): PiKernelUsage {
    return this.rows().reduce<PiKernelUsage>((total, row) => addUsage(total, row.usage), { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0 })
  }
  summary(): GenerationLedgerSummary {
    const rows = this.rows()
    const byPhase: Record<string, GenerationLedgerBucket> = {}
    const byModel: Record<string, GenerationLedgerBucket> = {}
    const byRole: Record<string, GenerationLedgerBucket> = {}
    let reconciledCalls = 0
    let unreconciledCalls = 0
    let unpricedCalls = 0
    let freeCalls = 0
    let estimatedCalls = 0
    let knownCostUsd = 0
    for (const row of rows) {
      const status = effectiveCostStatus(row.usage)
      const isReconciled = row.accounting === 'reconciled' && Boolean(row.provider_generation_id) && row.source !== 'local_fallback'
      if (isReconciled) reconciledCalls += 1
      else unreconciledCalls += 1
      if (status === 'free') freeCalls += 1
      else if (status === 'estimated') estimatedCalls += 1
      if (hasExplicitCost(row.usage) && status !== 'unknown') {
        knownCostUsd = roundUsd(knownCostUsd + (row.usage.cost_usd ?? 0))
      } else if (status === 'unknown') {
        unpricedCalls += 1
      }
      const phaseKey = row.phase || 'unknown'
      const modelKey = row.model || 'unknown'
      const roleKey = row.role || (phaseKey.startsWith('worker:') ? 'worker' : phaseKey)
      accumulateBucket(byPhase[phaseKey] ??= emptyBucket(), row)
      accumulateBucket(byModel[modelKey] ??= emptyBucket(), row)
      accumulateBucket(byRole[roleKey] ??= emptyBucket(), row)
    }
    return {
      total_calls: rows.length,
      reconciled_calls: reconciledCalls,
      unreconciled_calls: unreconciledCalls,
      unpriced_calls: unpricedCalls,
      free_calls: freeCalls,
      estimated_calls: estimatedCalls,
      known_cost_usd: knownCostUsd,
      total_usage: this.totalUsage(),
      by_phase: byPhase,
      by_model: byModel,
      by_role: byRole,
      complete: rows.length > 0 && unreconciledCalls === 0,
    }
  }
  complete(): boolean {
    const rows = this.rows()
    return rows.length > 0 && rows.every((row) => row.accounting === 'reconciled'
      && Boolean(row.provider_generation_id)
      && row.source !== 'local_fallback')
  }
}

export function usageDelta(total: PiKernelUsage, previous: PiKernelUsage): PiKernelUsage {
  const cacheReadDelta = Math.max(0, (total.cache_read_tokens ?? 0) - (previous.cache_read_tokens ?? 0))
  const cacheWriteDelta = Math.max(0, (total.cache_write_tokens ?? 0) - (previous.cache_write_tokens ?? 0))
  const hasCost = hasExplicitCost(total) || hasExplicitCost(previous)
  const costDelta = Math.max(0, (total.cost_usd ?? 0) - (previous.cost_usd ?? 0))
  return {
    input_tokens: Math.max(0, total.input_tokens - previous.input_tokens),
    output_tokens: Math.max(0, total.output_tokens - previous.output_tokens),
    reasoning_tokens: Math.max(0, total.reasoning_tokens - previous.reasoning_tokens),
    ...(cacheReadDelta > 0 ? { cache_read_tokens: cacheReadDelta } : {}),
    ...(cacheWriteDelta > 0 ? { cache_write_tokens: cacheWriteDelta } : {}),
    // Provider costs are decimal currency values; normalize binary floating
    // point noise so per-turn accounting is stable and serializable.
    ...(hasCost ? { cost_usd: roundUsd(costDelta) } : {}),
  }
}

export type SpendReservationDecision =
  | { allowed: true; attempt_id: string; reserved_usd: number; remaining_usd: number }
  | { allowed: false; reason: 'budget_exceeded' | 'unpriceable_strict_cap'; remaining_usd: number; message: string }

export type SpendBudgetSnapshot = {
  max_cost_usd?: number
  strict: boolean
  headroom_usd: number
  spent_usd: number
  reserved_usd: number
  remaining_usd?: number
  active_reservations: number
  unpriced_calls: number
}

/**
 * Atomic per-run spend budget supporting conservative sibling reservations,
 * validation/review headroom, settlement refunds, and strict-cap refusal of
 * unpriceable routes.
 */
export class AuthorSpendBudget {
  readonly max_cost_usd?: number
  readonly strict: boolean
  readonly headroom_usd: number
  #spentUsd = 0
  #unpricedCalls = 0
  readonly #settled = new Map<string, number | undefined>()
  readonly #reservations = new Map<string, number>()

  constructor(options: { max_cost_usd?: number; strict?: boolean; headroom_usd?: number } = {}) {
    if (options.max_cost_usd !== undefined && (!Number.isFinite(options.max_cost_usd) || options.max_cost_usd < 0)) {
      throw new Error('Spend budget max_cost_usd must be a finite non-negative number.')
    }
    this.max_cost_usd = options.max_cost_usd === undefined ? undefined : roundUsd(options.max_cost_usd)
    this.strict = options.strict === true
    this.headroom_usd = Math.max(0, roundUsd(options.headroom_usd ?? 0))
  }

  #reservedUsd(): number {
    let sum = 0
    for (const amount of this.#reservations.values()) sum += amount
    return roundUsd(sum)
  }

  #availableForAuthor(): number | undefined {
    if (this.max_cost_usd === undefined) return undefined
    return roundUsd(this.max_cost_usd - this.headroom_usd - this.#spentUsd - this.#reservedUsd())
  }

  reserve(input: { attempt_id: string; ceiling_usd?: number; priceable?: boolean; use_headroom?: boolean }): SpendReservationDecision {
    const remaining = this.#availableForAuthor() ?? Number.POSITIVE_INFINITY
    if (this.max_cost_usd !== undefined && this.strict && (input.priceable !== true || input.ceiling_usd === undefined || !Number.isFinite(input.ceiling_usd) || input.ceiling_usd < 0)) {
      return {
        allowed: false,
        reason: 'unpriceable_strict_cap',
        remaining_usd: Math.max(0, remaining),
        message: 'Strict cost cap paused an unpriceable model route before dispatch.',
      }
    }
    const requested = Math.max(0, roundUsd(input.ceiling_usd ?? 0))
    const pool = this.max_cost_usd === undefined
      ? Number.POSITIVE_INFINITY
      : roundUsd(this.max_cost_usd - (input.use_headroom ? 0 : this.headroom_usd) - this.#spentUsd - this.#reservedUsd())
    if (this.max_cost_usd !== undefined && requested > pool + 1e-12) {
      return {
        allowed: false,
        reason: 'budget_exceeded',
        remaining_usd: Math.max(0, pool),
        message: `Spend budget exceeded (remaining $${Math.max(0, pool).toFixed(4)}, requested reservation $${requested.toFixed(4)}).`,
      }
    }
    const existing = this.#reservations.get(input.attempt_id) ?? 0
    this.#reservations.set(input.attempt_id, roundUsd(existing + requested))
    return {
      allowed: true,
      attempt_id: input.attempt_id,
      reserved_usd: this.#reservations.get(input.attempt_id)!,
      remaining_usd: this.max_cost_usd === undefined ? Number.POSITIVE_INFINITY : Math.max(0, roundUsd(pool - requested)),
    }
  }

  settle(input: { attempt_id: string; actual_cost_usd?: number }): void {
    this.#reservations.delete(input.attempt_id)
    if (typeof input.actual_cost_usd === 'number' && Number.isFinite(input.actual_cost_usd) && input.actual_cost_usd >= 0) {
      this.#spentUsd = roundUsd(this.#spentUsd + input.actual_cost_usd)
    } else {
      this.#unpricedCalls += 1
    }
  }

  cancel(attemptId: string): void {
    this.#reservations.delete(attemptId)
  }

  recordSettled(actualCostUsd: number | undefined, callId?: string): void {
    if (callId) {
      if (this.#settled.has(callId)) {
        const previous = this.#settled.get(callId)
        if (previous === actualCostUsd) return
        if (previous === undefined) this.#unpricedCalls--
        else this.#spentUsd = roundUsd(this.#spentUsd - previous)
      }
      this.#settled.set(callId, actualCostUsd)
    }
    if (typeof actualCostUsd === 'number' && Number.isFinite(actualCostUsd) && actualCostUsd >= 0) {
      this.#spentUsd = roundUsd(this.#spentUsd + actualCostUsd)
    } else {
      this.#unpricedCalls += 1
    }
  }

  exhausted(): boolean {
    if (this.max_cost_usd === undefined) return false
    return (this.#availableForAuthor() ?? 0) <= 0
  }

  snapshot(): SpendBudgetSnapshot {
    const reserved = this.#reservedUsd()
    return {
      ...(this.max_cost_usd === undefined ? {} : { max_cost_usd: this.max_cost_usd }),
      strict: this.strict,
      headroom_usd: this.headroom_usd,
      spent_usd: this.#spentUsd,
      reserved_usd: reserved,
      ...(this.max_cost_usd === undefined ? {} : { remaining_usd: Math.max(0, roundUsd(this.max_cost_usd - this.#spentUsd - reserved)) }),
      active_reservations: this.#reservations.size,
      unpriced_calls: this.#unpricedCalls,
    }
  }
}
