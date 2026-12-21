import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CRITIQUE_CODE_SITE_ONLINE_MS,
  claimCritiqueCodeSiteOffer,
  createCritiqueCodeOfferCode,
  createCritiqueCodeSiteOffer,
  createMemoryCritiqueCodeSiteStore,
  enqueueCritiqueCodeSiteCommand,
  eventsAfterCritiqueCodeSiteAgent,
  formatCritiqueCodeOfferCode,
  listCritiqueCodeSiteAgents,
  normalizeCritiqueCodeOfferCode,
  registerCritiqueCodeSitePresence,
  syncCritiqueCodeSiteAgent,
} from './critique-code-site-link.ts'

const now = new Date('2026-08-17T22:00:00.000Z')

test('offer codes are eight Crockford characters grouped for typing', () => {
  let i = 0
  const offer = createCritiqueCodeOfferCode(() => {
    const values = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]
    return values[i++] ?? 0
  })
  assert.match(offer.code, /^[2-9A-HJ-NP-TV-Z]{4}-[2-9A-HJ-NP-TV-Z]{4}$/)
  assert.equal(normalizeCritiqueCodeOfferCode('ab cd-efgh'), normalizeCritiqueCodeOfferCode('ABCD-EFGH'))
  assert.equal(formatCritiqueCodeOfferCode('K7M29QWX'), 'K7M2-9QWX')
})

test('website offer is claimed by the same account and then syncs commands back to the laptop', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const created = await createCritiqueCodeSiteOffer({
    store,
    userId: 'user_1',
    now,
    random: () => 0,
    id: 'cag_offer',
  })
  assert.equal(created.command, `critique-code connect ${created.code}`)
  assert.equal(created.agent.status, 'offering')

  const other = await claimCritiqueCodeSiteOffer({
    store,
    userId: 'user_other',
    code: created.code,
    hostname: 'thief',
    repository: 'stolen',
    cwd: '/tmp',
    now,
  })
  assert.equal('error' in other, true)
  if ('error' in other) assert.equal(other.status, 403)

  const claimed = await claimCritiqueCodeSiteOffer({
    store,
    userId: 'user_1',
    code: created.code.toLowerCase(),
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/Users/repath/critique',
    now,
  })
  assert.equal('agentId' in claimed, true)
  if (!('agentToken' in claimed)) return

  const listed = await listCritiqueCodeSiteAgents({ store, userId: 'user_1', now })
  assert.equal(listed[0]?.status, 'online')
  assert.equal(listed[0]?.hostname, 'studio.local')

  const queued = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: claimed.agentId,
    kind: 'prompt',
    payload: { text: 'fix the flaky test' },
    now,
  })
  assert.equal('kind' in queued && queued.kind === 'prompt', true)

  const synced = await syncCritiqueCodeSiteAgent({
    store,
    agentToken: claimed.agentToken,
    events: [{ type: 'assistant_delta', text: 'looking' }],
    snapshot: { busy: true },
    now,
  })
  assert.equal('commands' in synced, true)
  if (!('commands' in synced)) return
  assert.equal(synced.commands.length, 1)
  assert.equal(synced.commands[0]?.payload.text, 'fix the flaky test')

  const again = await syncCritiqueCodeSiteAgent({
    store,
    agentToken: claimed.agentToken,
    events: [],
    now,
  })
  assert.equal('commands' in again && again.commands.length, 0)

  const events = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: claimed.agentId,
    after: 0,
  })
  assert.equal('events' in events && events.events[0]?.type, 'assistant_delta')
})

test('syncCritiqueCodeSiteAgent can dispatch Hark-worthy events without blocking the relay', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const claimed = await claimCritiqueCodeSiteOffer({
    store,
    userId: 'user_1',
    code: (await createCritiqueCodeSiteOffer({ store, userId: 'user_1', now, random: () => 0.5, id: 'cag_hark' })).code,
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    now,
  })
  if (!('agentToken' in claimed)) return

  const dispatched: Array<{ type: string; seq: number }> = []
  await syncCritiqueCodeSiteAgent({
    store,
    agentToken: claimed.agentToken,
    events: [
      { type: 'assistant_delta', text: 'skip me' },
      { type: 'exec_request', purpose: 'critique_run', preview: 'npm test' },
      { type: 'busy', busy: true },
      { type: 'busy', busy: false },
    ],
    now,
    dispatchHark: async ({ events }) => {
      for (const event of events) dispatched.push({ type: event.type, seq: event.seq })
    },
  })

  assert.deepEqual(
    dispatched.map((item) => item.type),
    ['exec_request', 'busy'],
  )
})

test('presence reuses the same laptop and expired offers disappear from the list', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const first = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    now,
  })
  const second = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    now: new Date(now.getTime() + 1_000),
  })
  assert.equal(first.agentId, second.agentId)
  assert.notEqual(first.agentToken, second.agentToken)

  const stale = await syncCritiqueCodeSiteAgent({
    store,
    agentToken: first.agentToken,
    now: new Date(now.getTime() + 2_000),
  })
  assert.equal('status' in stale && stale.status, 401)

  const created = await createCritiqueCodeSiteOffer({ store, userId: 'user_1', now, id: 'cag_old' })
  const later = new Date(now.getTime() + CRITIQUE_CODE_SITE_ONLINE_MS * 40)
  const listed = await listCritiqueCodeSiteAgents({ store, userId: 'user_1', now: later })
  assert.equal(listed.some((row) => row.id === created.agent.id), false)
})

test('listCritiqueCodeSiteAgents and createCritiqueCodeSiteOffer use store fast paths when provided', async () => {
  const base = createMemoryCritiqueCodeSiteStore()
  const calls: string[] = []
  const store = {
    ...base,
    async listByUser(userId: string) {
      calls.push('listByUser')
      return base.listByUser(userId)
    },
    async listSummariesByUser(userId: string) {
      calls.push('listSummariesByUser')
      return base.listSummariesByUser!(userId)
    },
    async deleteUnclaimedOffersByUser(userId: string) {
      calls.push('deleteUnclaimedOffersByUser')
      return base.deleteUnclaimedOffersByUser!(userId)
    },
    async delete(id: string, userId: string) {
      calls.push('delete')
      return base.delete(id, userId)
    },
  }

  await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'workstation',
    repository: 'critique',
    cwd: '/repo',
    now,
  })
  const firstOffer = await createCritiqueCodeSiteOffer({ store, userId: 'user_1', now, id: 'cag_offer_1' })
  const secondOffer = await createCritiqueCodeSiteOffer({ store, userId: 'user_1', now, id: 'cag_offer_2' })
  const otherUserOffer = await createCritiqueCodeSiteOffer({ store, userId: 'user_2', now, id: 'cag_offer_other' })

  const listedUser1 = await listCritiqueCodeSiteAgents({ store, userId: 'user_1', now })
  const listedUser2 = await listCritiqueCodeSiteAgents({ store, userId: 'user_2', now })

  assert.equal(calls.includes('listByUser'), false)
  assert.equal(calls.includes('delete'), false)
  assert.equal(calls.filter((name) => name === 'deleteUnclaimedOffersByUser').length, 3)
  assert.equal(calls.filter((name) => name === 'listSummariesByUser').length, 2)
  assert.equal(listedUser1.some((agent) => agent.id === firstOffer.agent.id), false)
  assert.equal(listedUser1.some((agent) => agent.id === secondOffer.agent.id), true)
  assert.equal(listedUser1.some((agent) => agent.hostname === 'workstation'), true)
  assert.equal(listedUser2.some((agent) => agent.id === otherUserOffer.agent.id), true)
})

test('eventsAfterCritiqueCodeSiteAgent slices monotonic events accurately and handles non-monotonic fallback', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const registered = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    now,
  })

  await syncCritiqueCodeSiteAgent({
    store,
    agentToken: registered.agentToken,
    events: Array.from({ length: 20 }, (_, i) => ({ type: 'note', index: i + 1 })),
    now,
  })

  const tip = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    after: 20,
  })
  assert.equal('events' in tip, true)
  if ('events' in tip) assert.equal(tip.events.length, 0)

  const mid = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    after: 15,
  })
  assert.equal('events' in mid, true)
  if ('events' in mid) assert.deepEqual(mid.events.map((e) => e.seq), [16, 17, 18, 19, 20])

  const all = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    after: 0,
  })
  assert.equal('events' in all, true)
  if ('events' in all) assert.equal(all.events.length, 20)

  // Non-monotonic legacy/corrupted mailbox still returns every event with seq > after.
  await store.update(registered.agentId, {
    mailbox: {
      nextSeq: 9,
      commands: [],
      events: [
        { seq: 5, type: 'note', payload: {}, createdAt: now.toISOString() },
        { seq: 2, type: 'note', payload: {}, createdAt: now.toISOString() },
        { seq: 8, type: 'note', payload: {}, createdAt: now.toISOString() },
      ],
    },
  })
  const nonMonotonic = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    after: 3,
  })
  assert.equal('events' in nonMonotonic, true)
  if ('events' in nonMonotonic) assert.deepEqual(nonMonotonic.events.map((e) => e.seq), [5, 8])
})

test('syncCritiqueCodeSiteAgent coalesces assistant/thinking deltas, preserves nested payloads, supports rich commands, and handles graceful disconnect', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const registered = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'macbook.local',
    repository: 'critique',
    cwd: '/repo',
    now,
  })

  await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'steer',
    payload: { text: 'focus on mobile CSS' },
    now,
  })
  await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'diff',
    payload: { path: 'src/app.ts' },
    now,
  })
  await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'model',
    payload: { model: 'deepseek/v4.1' },
    now,
  })

  const synced = await syncCritiqueCodeSiteAgent({
    store,
    agentToken: registered.agentToken,
    events: [
      { type: 'thinking', text: 'Let me ' },
      { type: 'thinking', text: 'check.' },
      { type: 'assistant_delta', text: 'Hello ' },
      { type: 'assistant_delta', text: 'phone!' },
      { type: 'changes', branch: 'main', files: [{ path: 'a.ts', added: 3, deleted: 1, kind: 'modified' }] },
      { type: 'diff', path: 'a.ts', diff: '+const ok = true\n' },
    ],
    snapshot: { busy: false, branch: 'main', changed_count: 1 },
    now,
  })
  assert.equal('commands' in synced, true)
  if (!('commands' in synced)) return
  assert.deepEqual(synced.commands.map((cmd) => cmd.kind), ['steer', 'diff', 'model'])

  const read = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    after: 0,
  })
  assert.equal('events' in read, true)
  if (!('events' in read)) return
  assert.equal(read.events.length, 4)
  assert.equal(read.events[0]?.type, 'thinking')
  assert.equal(read.events[0]?.payload.text, 'Let me check.')
  assert.equal(read.events[1]?.type, 'assistant_delta')
  assert.equal(read.events[1]?.payload.text, 'Hello phone!')
  assert.deepEqual(read.events[2]?.payload.files, [{ path: 'a.ts', added: 3, deleted: 1, kind: 'modified' }])
  assert.equal(read.events[3]?.payload.diff, '+const ok = true\n')

  await syncCritiqueCodeSiteAgent({
    store,
    agentToken: registered.agentToken,
    disconnect: true,
    now,
  })
  const listed = await listCritiqueCodeSiteAgents({ store, userId: 'user_1', now })
  assert.equal(listed[0]?.status, 'offline')
})

test('v2 protocol retains unacked commands and deduplicates retried events on lost response', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const registered = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'laptop',
    repository: 'critique',
    cwd: '/repo',
    now,
  })
  const queued = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'prompt',
    payload: { text: 'test' },
    protocolVersion: 2,
    now,
  })
  assert.equal('id' in queued, true)
  if (!('id' in queued)) return

  const sync = () => syncCritiqueCodeSiteAgent({
    store,
    agentToken: registered.agentToken,
    protocolVersion: 2,
    sessionEpoch: registered.sessionEpoch,
    events: [{ type: 'assistant_delta', text: 'one', eventId: 'ev_lost_1' }],
    now,
  })

  const lost = await sync()
  const retry = await sync()
  assert.equal('commands' in lost && lost.commands.length, 1)
  assert.equal('commands' in retry && retry.commands.length, 1)
  if ('commands' in retry) {
    assert.equal(retry.commands[0]?.id, queued.id)
    assert.deepEqual(retry.duplicateEventIds, ['ev_lost_1'])
    assert.deepEqual(retry.ackedEventIds, ['ev_lost_1'])
  }

  const read = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    after: 0,
  })
  assert.equal('events' in read, true)
  if ('events' in read) {
    assert.deepEqual(read.events.map((e) => [e.seq, e.payload.text]), [[1, 'one']])
  }

  // Host acknowledges the command; subsequent sync no longer redelivers it.
  const acked = await syncCritiqueCodeSiteAgent({
    store,
    agentToken: registered.agentToken,
    protocolVersion: 2,
    sessionEpoch: registered.sessionEpoch,
    commandAcks: [{ id: queued.id, status: 'accepted', payloadDigest: queued.payloadDigest }],
    now,
  })
  assert.equal('commands' in acked && acked.commands.length, 0)
  if ('ackedCommandIds' in acked) {
    assert.deepEqual(acked.ackedCommandIds, [queued.id])
  }

  const statusRead = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    after: 0,
  })
  assert.equal('commandStatuses' in statusRead && statusRead.commandStatuses[queued.id]?.status, 'accepted')
})

test('enqueue rejects duplicate idempotency key or command id with conflicting payload', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const registered = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'laptop',
    repository: 'critique',
    cwd: '/repo',
    now,
  })
  const first = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'prompt',
    payload: { text: 'first' },
    idempotencyKey: 'idem_1',
    protocolVersion: 2,
    now,
  })
  assert.equal('id' in first, true)
  if (!('id' in first)) return

  const replay = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'prompt',
    payload: { text: 'first' },
    idempotencyKey: 'idem_1',
    protocolVersion: 2,
    now,
  })
  assert.equal('id' in replay && replay.id === first.id, true)

  const conflict = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'prompt',
    payload: { text: 'tampered' },
    idempotencyKey: 'idem_1',
    protocolVersion: 2,
    now,
  })
  assert.equal('error' in conflict && conflict.status === 409, true)

  const idConflict = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    id: first.id,
    kind: 'prompt',
    payload: { text: 'different' },
    protocolVersion: 2,
    now,
  })
  assert.equal('error' in idConflict && idConflict.status === 409, true)
})

test('concurrent sync and enqueue calls are serialized without losing events or commands', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const registered = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'laptop',
    repository: 'critique',
    cwd: '/repo',
    now,
  })

  await Promise.all([
    ...Array.from({ length: 10 }, (_, i) =>
      syncCritiqueCodeSiteAgent({
        store,
        agentToken: registered.agentToken,
        protocolVersion: 2,
        sessionEpoch: registered.sessionEpoch,
        events: [{ type: 'note', text: `ev-${i}`, eventId: `ev_conc_${i}` }],
        now,
      }),
    ),
    ...Array.from({ length: 10 }, (_, i) =>
      enqueueCritiqueCodeSiteCommand({
        store,
        userId: 'user_1',
        agentId: registered.agentId,
        kind: 'prompt',
        payload: { text: `cmd-${i}` },
        protocolVersion: 2,
        now,
      }),
    ),
  ])

  const row = await store.findById(registered.agentId)
  assert.ok(row)
  assert.equal(row!.mailbox.events.length, 10)
  assert.equal(new Set(row!.mailbox.events.map((e) => e.seq)).size, 10)
  assert.equal(row!.mailbox.commands.length, 10)
})

test('bounded command queue rejects overflow with 429 and prunes expired commands', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const registered = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'laptop',
    repository: 'critique',
    cwd: '/repo',
    now,
  })
  for (let i = 0; i < 40; i += 1) {
    const res = await enqueueCritiqueCodeSiteCommand({
      store,
      userId: 'user_1',
      agentId: registered.agentId,
      kind: 'prompt',
      payload: { text: `queued-${i}` },
      ttlMs: 1_000,
      protocolVersion: 2,
      now,
    })
    assert.equal('id' in res, true)
  }

  const overflow = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'prompt',
    payload: { text: 'overflow' },
    protocolVersion: 2,
    now,
  })
  assert.equal('error' in overflow && overflow.status === 429, true)

  // After TTL expires, commands move to expired receipts and new enqueue succeeds.
  const later = new Date(now.getTime() + 5_000)
  const afterExpiry = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'prompt',
    payload: { text: 'fresh' },
    protocolVersion: 2,
    now: later,
  })
  assert.equal('id' in afterExpiry, true)
})

test('stale, mismatched, expired, and remote always approvals are rejected', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const registered = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'laptop',
    repository: 'critique',
    cwd: '/repo',
    snapshot: {
      pending_exec: {
        id: 'exec_live',
        purpose: 'critique_run',
        preview: 'npm test',
        args_digest: 'digest_abc',
        expires_at: new Date(now.getTime() + 60_000).toISOString(),
      },
    },
    now,
  })

  const wrongId = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'exec',
    payload: { id: 'exec_old', decision: 'approve' },
    protocolVersion: 2,
    now,
  })
  assert.equal('error' in wrongId && wrongId.status === 409, true)

  const wrongDigest = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'exec',
    payload: { id: 'exec_live', decision: 'approve', args_digest: 'digest_changed' },
    protocolVersion: 2,
    now,
  })
  assert.equal('error' in wrongDigest && wrongDigest.status === 409, true)

  const alwaysRemote = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'exec',
    payload: { id: 'exec_live', decision: 'always' },
    protocolVersion: 2,
    now,
  })
  assert.equal('error' in alwaysRemote && alwaysRemote.status === 403, true)

  const expiredExec = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'exec',
    payload: { id: 'exec_live', decision: 'approve' },
    protocolVersion: 2,
    now: new Date(now.getTime() + 120_000),
  })
  assert.equal('error' in expiredExec && expiredExec.status === 409, true)

  const valid = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    kind: 'exec',
    payload: { id: 'exec_live', decision: 'approve', args_digest: 'digest_abc' },
    protocolVersion: 2,
    now,
  })
  assert.equal('id' in valid, true)
})

test('re-register increments sessionEpoch, fences stale writers, and expires prior approvals', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const first = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'laptop',
    repository: 'critique',
    cwd: '/repo',
    snapshot: { pending_exec: { id: 'exec_1', purpose: 'run', preview: 'ls', args_digest: 'digest_ls' } },
    now,
  })
  const queuedExec = await enqueueCritiqueCodeSiteCommand({
    store,
    userId: 'user_1',
    agentId: first.agentId,
    kind: 'exec',
    payload: { id: 'exec_1', decision: 'approve', args_digest: 'digest_ls' },
    protocolVersion: 2,
    now,
  })
  assert.equal('id' in queuedExec, true)
  if (!('id' in queuedExec)) return

  const second = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'laptop',
    repository: 'critique',
    cwd: '/repo',
    now: new Date(now.getTime() + 1_000),
  })
  assert.equal(second.sessionEpoch, first.sessionEpoch + 1)

  const fenced = await syncCritiqueCodeSiteAgent({
    store,
    agentToken: second.agentToken,
    protocolVersion: 2,
    sessionEpoch: first.sessionEpoch,
    now: new Date(now.getTime() + 2_000),
  })
  assert.equal('error' in fenced && fenced.status === 409 && fenced.code === 'writer_fenced', true)

  const read = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: second.agentId,
    after: 0,
  })
  assert.equal('commandStatuses' in read && read.commandStatuses[queuedExec.id]?.status, 'expired')
})

test('eventsAfter reports gap when cursor predates retained window and tracks droppedEvents', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const registered = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'laptop',
    repository: 'critique',
    cwd: '/repo',
    now,
  })
  for (let batch = 0; batch < 6; batch += 1) {
    await syncCritiqueCodeSiteAgent({
      store,
      agentToken: registered.agentToken,
      protocolVersion: 2,
      sessionEpoch: registered.sessionEpoch,
      droppedEvents: batch === 0 ? 5 : 0,
      events: Array.from({ length: 80 }, (_, i) => ({
        type: 'note',
        text: `b${batch}-${i}`,
        eventId: `ev_gap_${batch}_${i}`,
      })),
      now,
    })
  }
  const read = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    after: 10,
  })
  assert.equal('gap' in read, true)
  if ('gap' in read) {
    assert.equal(read.gap, true)
    assert.equal(read.oldestSeq, 81)
    assert.equal(read.droppedEvents, 5)
    assert.equal(read.events.length, 400)
  }
})

test('coalesceIncomingSiteEvents does not merge distinct eventIds', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const registered = await registerCritiqueCodeSitePresence({
    store,
    userId: 'user_1',
    hostname: 'laptop',
    repository: 'critique',
    cwd: '/repo',
    now,
  })
  await syncCritiqueCodeSiteAgent({
    store,
    agentToken: registered.agentToken,
    protocolVersion: 2,
    sessionEpoch: registered.sessionEpoch,
    events: [
      { type: 'assistant_delta', text: 'a', eventId: 'ev_a' },
      { type: 'assistant_delta', text: 'b', eventId: 'ev_b' },
    ],
    now,
  })
  const read = await eventsAfterCritiqueCodeSiteAgent({
    store,
    userId: 'user_1',
    agentId: registered.agentId,
    after: 0,
  })
  assert.equal('events' in read && read.events.length, 2)
})

test('approvals require v2, a live pending request, and the displayed digest', async () => {
  const store = createMemoryCritiqueCodeSiteStore()
  const host = await registerCritiqueCodeSitePresence({
    store, userId: 'owner', hostname: 'pc', repository: 'sample', cwd: '/repo', now,
    snapshot: { pending_exec: { id: 'one', args_digest: 'bound' } },
  })
  const approve = (protocolVersion?: number, args_digest?: string) => enqueueCritiqueCodeSiteCommand({
    store, agentId: host.agentId, userId: 'owner', kind: 'exec',
    payload: { id: 'one', decision: 'approve', args_digest }, protocolVersion, now,
  })
  for (const result of [await approve(undefined, 'bound'), await approve(1, 'bound'), await approve(2)]) {
    assert.ok('error' in result)
  }
  await syncCritiqueCodeSiteAgent({ store, agentToken: host.agentToken, snapshot: {}, protocolVersion: 2, now })
  assert.ok('error' in await approve(2, 'bound'))
})
