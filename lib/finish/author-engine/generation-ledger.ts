import { createHash } from 'node:crypto'

import type { PiProviderGeneration, PiKernelUsage } from '../pi-session-harness.ts'

function callId(input: unknown): `picall_${string}` {
  return `picall_${createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 24)}`
}

function addUsage(left: PiKernelUsage, right: PiKernelUsage): PiKernelUsage {
  return {
    input_tokens: left.input_tokens + right.input_tokens,
    output_tokens: left.output_tokens + right.output_tokens,
    reasoning_tokens: left.reasoning_tokens + right.reasoning_tokens,
    cost_usd: (left.cost_usd ?? 0) + (right.cost_usd ?? 0),
  }
}

function hasUsage(usage: PiKernelUsage): boolean {
  return usage.input_tokens > 0 || usage.output_tokens > 0 || usage.reasoning_tokens > 0 || (usage.cost_usd ?? 0) > 0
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
              usage: hasUsage(existing.usage) ? existing.usage : row.usage,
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
          usage: hasUsage(existing.usage) ? existing.usage : row.usage,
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
    return this.rows().reduce<PiKernelUsage>((total, row) => addUsage(total, row.usage), { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cost_usd: 0 })
  }
  complete(): boolean {
    const rows = this.rows()
    return rows.length > 0 && rows.every((row) => row.accounting === 'reconciled'
      && Boolean(row.provider_generation_id)
      && row.source !== 'local_fallback')
  }
}

export function usageDelta(total: PiKernelUsage, previous: PiKernelUsage): PiKernelUsage {
  const costDelta = Math.max(0, (total.cost_usd ?? 0) - (previous.cost_usd ?? 0))
  return {
    input_tokens: Math.max(0, total.input_tokens - previous.input_tokens),
    output_tokens: Math.max(0, total.output_tokens - previous.output_tokens),
    reasoning_tokens: Math.max(0, total.reasoning_tokens - previous.reasoning_tokens),
    // Provider costs are decimal currency values; normalize binary floating
    // point noise so per-turn accounting is stable and serializable.
    cost_usd: Number(costDelta.toFixed(12)),
  }
}
