import assert from 'node:assert/strict'
import test from 'node:test'

import { AuthorSpendBudget, PiProviderGenerationLedger, usageDelta } from './generation-ledger.ts'

const usage = { input_tokens: 10, output_tokens: 5, reasoning_tokens: 1, cost_usd: 0.01 }
const generation = (overrides: Record<string, unknown> = {}) => ({
  session_id: 'pi_test', phase: 'author', provider: 'openai', model: 'openai/gpt-test',
  request_started_at: '2026-09-05T12:00:00.000Z', response_completed_at: '2026-09-05T12:00:01.000Z',
  usage, source: 'provider_response' as const, accounting: 'reconciled' as const, ...overrides,
})

test('generation identity, not equal token values, controls deduplication', () => {
  const ledger = new PiProviderGenerationLedger()
  const first = ledger.record(generation({ provider_generation_id: 'gen-a' }))
  const second = ledger.record(generation({ provider_generation_id: 'gen-b' }))
  assert.notEqual(first.call_id, second.call_id)
  assert.equal(ledger.rows().length, 2)
  assert.equal(ledger.totalUsage().output_tokens, 10)
  ledger.record(generation({ call_id: first.call_id, provider_generation_id: 'gen-a', usage: { ...usage, output_tokens: 99 } }))
  assert.equal(ledger.rows().length, 2)
  assert.equal(ledger.rows().find((row) => row.call_id === first.call_id)?.usage.output_tokens, 5)
  assert.equal(ledger.complete(), true)
})

test('the provider generation identity deduplicates different local transport rows', () => {
  const ledger = new PiProviderGenerationLedger()
  const first = ledger.record(generation({ call_id: 'picall_transport_a', provider_generation_id: 'gen-same' }))
  const duplicate = ledger.record(generation({ call_id: 'picall_transport_b', provider_generation_id: 'gen-same', usage: { ...usage, output_tokens: 99 } }))
  assert.equal(duplicate.call_id, first.call_id)
  assert.equal(ledger.rows().length, 1)
  assert.equal(ledger.totalUsage().output_tokens, 5)
})

test('OpenRouter rows without authoritative generation IDs are unreconciled', () => {
  const ledger = new PiProviderGenerationLedger()
  const row = ledger.record(generation({ provider: 'openrouter', provider_generation_id: undefined }))
  assert.equal(row.accounting, 'unreconciled')
  assert.equal(ledger.complete(), false)
  assert.equal(ledger.rows().length, 1)
})

test('a later provider receipt upgrades the same anonymous transport row', () => {
  const ledger = new PiProviderGenerationLedger()
  const first = ledger.record(generation({
    call_id: 'picall_late_receipt',
    provider: 'openrouter',
    provider_generation_id: undefined,
    source: 'sdk_message',
    accounting: 'unreconciled',
  }))
  const upgraded = ledger.record(generation({
    call_id: first.call_id,
    provider: 'openrouter',
    provider_generation_id: 'gen-late',
    source: 'provider_response',
    accounting: 'reconciled',
  }))
  assert.equal(ledger.rows().length, 1)
  assert.equal(upgraded.call_id, first.call_id)
  assert.equal(upgraded.provider_generation_id, 'gen-late')
  assert.equal(upgraded.accounting, 'reconciled')
  assert.equal(ledger.complete(), true)
})

test('usageDelta reports per-turn deltas and never deduces distinct calls from value equality', () => {
  const previous = { input_tokens: 100, output_tokens: 40, reasoning_tokens: 4, cache_read_tokens: 10, cache_write_tokens: 2, cost_usd: 0.4 }
  const total = { input_tokens: 120, output_tokens: 50, reasoning_tokens: 7, cache_read_tokens: 35, cache_write_tokens: 5, cost_usd: 0.5 }
  assert.deepEqual(usageDelta(total, previous), { input_tokens: 20, output_tokens: 10, reasoning_tokens: 3, cache_read_tokens: 25, cache_write_tokens: 3, cost_usd: 0.1 })
})

test('ledger preserves cache counts, separates unpriced calls from known subtotal, and keeps equal anonymous calls distinct', () => {
  const ledger = new PiProviderGenerationLedger()
  ledger.record(generation({
    provider: 'anthropic',
    provider_generation_id: 'gen-cache-only',
    usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cache_read_tokens: 100, cache_write_tokens: 5, cost_status: 'unknown' },
  }))
  ledger.record(generation({
    provider: 'openai',
    provider_generation_id: undefined,
    accounting: 'unreconciled',
    usage: { input_tokens: 10, output_tokens: 5, reasoning_tokens: 0, cache_read_tokens: 20, cost_usd: 0.02 },
  }))
  ledger.record(generation({
    provider: 'openai',
    provider_generation_id: undefined,
    accounting: 'unreconciled',
    usage: { input_tokens: 10, output_tokens: 5, reasoning_tokens: 0, cache_read_tokens: 20, cost_status: 'unknown' },
  }))
  const total = ledger.totalUsage()
  assert.equal(total.input_tokens, 20)
  assert.equal(total.output_tokens, 10)
  assert.equal(total.cache_read_tokens, 140)
  assert.equal(total.cache_write_tokens, 5)
  assert.equal(total.cost_usd, 0.02)
  const summary = ledger.summary()
  assert.equal(summary.total_calls, 3)
  assert.equal(summary.known_cost_usd, 0.02)
  assert.equal(summary.unpriced_calls, 2)
  assert.equal(summary.unreconciled_calls, 2)
  assert.equal(summary.complete, false)
})

test('ledger returns undefined cost_usd when every call is unpriced', () => {
  const ledger = new PiProviderGenerationLedger()
  ledger.record(generation({
    provider: 'local',
    provider_generation_id: 'gen-unpriced',
    usage: { input_tokens: 10, output_tokens: 2, reasoning_tokens: 0, cache_read_tokens: 100, cache_write_tokens: 5, cost_status: 'unknown' },
  }))
  const total = ledger.totalUsage()
  assert.equal(total.cost_usd, undefined)
  assert.equal(total.cache_read_tokens, 100)
  assert.equal(total.cache_write_tokens, 5)
})

test('AuthorSpendBudget enforces atomic sibling reservations, headroom, refunds, and strict unpriceable pause', () => {
  const budget = new AuthorSpendBudget({ max_cost_usd: 0.5, headroom_usd: 0.1, strict: true })
  const first = budget.reserve({ attempt_id: 'a1', ceiling_usd: 0.25, priceable: true })
  assert.equal(first.allowed, true)
  const contending = budget.reserve({ attempt_id: 'a2', ceiling_usd: 0.25, priceable: true })
  assert.equal(contending.allowed, false)
  if (!contending.allowed) assert.equal(contending.reason, 'budget_exceeded')
  const unpriceable = budget.reserve({ attempt_id: 'a3', ceiling_usd: 0.05, priceable: false })
  assert.equal(unpriceable.allowed, false)
  if (!unpriceable.allowed) assert.equal(unpriceable.reason, 'unpriceable_strict_cap')
  budget.settle({ attempt_id: 'a1', actual_cost_usd: 0.08 })
  const reviewReserve = budget.reserve({ attempt_id: 'rev1', ceiling_usd: 0.12, priceable: true, use_headroom: true })
  assert.equal(reviewReserve.allowed, true)
  budget.cancel('rev1')
  assert.equal(budget.snapshot().spent_usd, 0.08)
  assert.equal(budget.snapshot().reserved_usd, 0)
  assert.equal(budget.snapshot().remaining_usd, 0.42)
})

test('late prices replace the unpriced entry and duplicate receipts spend once', () => {
  const ledger = new PiProviderGenerationLedger()
  const budget = new AuthorSpendBudget({ max_cost_usd: 0.4 })
  const unpriced = ledger.record(generation({
    call_id: 'picall_price', provider_generation_id: undefined, accounting: 'unreconciled',
    usage: { input_tokens: 11, output_tokens: 2, reasoning_tokens: 0, cost_status: 'unknown' },
  }))
  budget.recordSettled(unpriced.usage.cost_usd, unpriced.call_id)
  for (const id of ['picall_price', 'picall_duplicate'] as const) {
    const row = ledger.record(generation({
      call_id: id, provider_generation_id: 'gen-price', accounting: 'reconciled',
      usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cost_usd: 0.25 },
    }))
    budget.recordSettled(row.usage.cost_usd, row.call_id)
  }
  assert.equal(ledger.totalUsage().input_tokens, 11)
  assert.equal(ledger.summary().known_cost_usd, 0.25)
  assert.equal(budget.snapshot().unpriced_calls, 0)
  assert.equal(budget.snapshot().remaining_usd, 0.15)
})
