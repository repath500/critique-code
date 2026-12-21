import assert from 'node:assert/strict'
import test from 'node:test'

import { startCritiqueCodeSiteRelay } from './critique-code-site-relay.ts'

test('site relay claims an offer then applies website prompts and exec decisions', async () => {
  const pushed: string[] = []
  const approved: Array<{ id: string; decision: string }> = []
  const calls: Array<{ url: string; body: unknown; auth: string }> = []
  let syncs = 0
  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    offerCode: 'K7M2-9QWX',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    intervalMs: 5,
    host: {
      push(line) { pushed.push(line); return true },
      approve(id, decision) { approved.push({ id, decision }); return true },
    },
    takeEvents: () => syncs === 0 ? [{ type: 'note', text: 'hello' }] : [],
    async sleep() {
      if (syncs >= 1) throw new Error('stop')
    },
    async fetch(url, init) {
      const auth = String((init?.headers as Record<string, string>).authorization ?? '')
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push({ url: String(url), body, auth })
      if (String(url).endsWith('/relay/sessions')) {
        return json({ agentId: 'cag_1', id: 'cag_1', agentToken: 'cca_token', browser_url: 'https://critique.sh/connect' })
      }
      syncs += 1
      return json({
        agentId: 'cag_1',
        commands: [
          { id: 'cmd_1', kind: 'prompt', payload: { text: 'ship the gate' }, createdAt: '2026-08-17T22:00:00.000Z' },
          { id: 'cmd_2', kind: 'exec', payload: { id: 'exec_1', decision: 'approve' }, createdAt: '2026-08-17T22:00:00.000Z' },
        ],
      })
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  assert.equal(relay.url, 'https://critique.sh/connect')
  await new Promise((resolve) => setTimeout(resolve, 20))
  await relay.close()
  assert.equal(calls[0]?.url, 'https://critique.sh/api/new/v1/code/relay/sessions')
  assert.equal(calls[0]?.auth, 'Bearer crt_test')
  assert.equal((calls[0]?.body as { code: string }).code, 'K7M2-9QWX')
  assert.equal(calls[1]?.url, 'https://critique.sh/api/new/v1/code/relay/agent/cag_1')
  assert.equal(calls[1]?.auth, 'Bearer cca_token')
  assert.deepEqual(pushed, ['ship the gate'])
  assert.deepEqual(approved, [{ id: 'exec_1', decision: 'approve' }])
})

test('site relay delivers steer commands to host.steer and adapts poll interval on activity', async () => {
  const steered: string[] = []
  const sleepDelays: number[] = []
  let syncs = 0
  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    offerCode: 'K7M2-9QWX',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    host: {
      push() { return true },
      steer(line) { steered.push(line); return true },
      approve() { return true },
    },
    takeEvents: () => [],
    async sleep(ms) {
      sleepDelays.push(ms)
      if (syncs >= 2) throw new Error('stop')
    },
    async fetch(url) {
      if (String(url).endsWith('/relay/sessions')) {
        return json({ agentId: 'cag_2', id: 'cag_2', agentToken: 'cca_token', browser_url: 'https://critique.sh/connect' })
      }
      syncs += 1
      return json({
        agentId: 'cag_2',
        commands: syncs === 1
          ? [{ id: 'cmd_s1', kind: 'steer', payload: { text: 'focus on auth.ts' }, createdAt: '2026-08-17T22:00:00.000Z' }]
          : [],
      })
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  await new Promise((resolve) => setTimeout(resolve, 25))
  await relay.close()
  assert.deepEqual(steered, ['focus on auth.ts'])
  assert.equal(sleepDelays[0], 250)
  assert.equal(sleepDelays[1], 800)
})

test('site relay polls fast while busy and relaxes to the idle interval', async () => {
  const sleepDelays: number[] = []
  let syncs = 0
  let busy = true
  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    host: {
      push() { return true },
      approve() { return true },
    },
    takeEvents: () => [],
    snapshot: () => ({ busy }),
    async sleep(ms) {
      sleepDelays.push(ms)
      busy = false
      if (syncs >= 2) throw new Error('stop')
    },
    async fetch(url) {
      if (String(url).endsWith('/relay/sessions')) {
        return json({ agentId: 'cag_3', id: 'cag_3', agentToken: 'cca_token', browser_url: 'https://critique.sh/connect' })
      }
      syncs += 1
      return json({ agentId: 'cag_3', commands: [] })
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  await new Promise((resolve) => setTimeout(resolve, 25))
  await relay.close()
  assert.deepEqual(sleepDelays, [250, 800])
})

test('site relay falls back to push when steer is absent or declines', async () => {
  const pushed: string[] = []
  let syncs = 0
  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    host: {
      push(line) { pushed.push(line); return true },
      approve() { return true },
    },
    takeEvents: () => [],
    async sleep() {
      if (syncs >= 1) throw new Error('stop')
    },
    async fetch(url) {
      if (String(url).endsWith('/relay/sessions')) {
        return json({ agentId: 'cag_4', id: 'cag_4', agentToken: 'cca_token', browser_url: 'https://critique.sh/connect' })
      }
      syncs += 1
      return json({
        agentId: 'cag_4',
        commands: [{ id: 'cmd_s2', kind: 'steer', payload: { text: 'steer me' }, createdAt: '2026-08-17T22:00:00.000Z' }],
      })
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  await new Promise((resolve) => setTimeout(resolve, 25))
  await relay.close()
  assert.deepEqual(pushed, ['steer me'])
})

test('site relay pushes when host.steer returns false', async () => {
  const pushed: string[] = []
  const steered: string[] = []
  let syncs = 0
  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    host: {
      push(line) { pushed.push(line); return true },
      steer(line) { steered.push(line); return false },
      approve() { return true },
    },
    takeEvents: () => [],
    async sleep() {
      if (syncs >= 1) throw new Error('stop')
    },
    async fetch(url) {
      if (String(url).endsWith('/relay/sessions')) {
        return json({ agentId: 'cag_5', id: 'cag_5', agentToken: 'cca_token', browser_url: 'https://critique.sh/connect' })
      }
      syncs += 1
      return json({
        agentId: 'cag_5',
        commands: [{ id: 'cmd_s3', kind: 'steer', payload: { text: 'try steer' }, createdAt: '2026-08-17T22:00:00.000Z' }],
      })
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  await new Promise((resolve) => setTimeout(resolve, 25))
  await relay.close()
  assert.deepEqual(steered, ['try steer'])
  assert.deepEqual(pushed, ['try steer'])
})

test('site relay preserves unsent events across transient failure, recovers from 401, dispatches rich commands, and disconnects on close', async () => {
  const diffs: Array<string | undefined> = []
  const models: string[] = []
  const thinking: string[] = []
  let reviews = 0
  let repairs = 0
  let newSessions = 0
  const postedBatches: Array<{ auth: string; body: Record<string, unknown> }> = []
  let sessionRegs = 0
  let syncAttempts = 0
  let emittedOnce = false

  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    intervalMs: 5,
    host: {
      push() { return true },
      approve() { return true },
      requestDiff(path) { diffs.push(path) },
      startReview() { reviews += 1 },
      startRepair() { repairs += 1 },
      setModel(model) { models.push(model) },
      setThinking(level) { thinking.push(level) },
      newSession() { newSessions += 1 },
    },
    takeEvents: () => {
      if (emittedOnce) return []
      emittedOnce = true
      return [
        { type: 'assistant_delta', text: 'part 1 ' },
        { type: 'assistant_delta', text: 'part 2' },
      ]
    },
    async sleep() {
      if (syncAttempts >= 3) throw new Error('stop')
    },
    async fetch(url, init) {
      const auth = String((init?.headers as Record<string, string>).authorization ?? '')
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (String(url).endsWith('/relay/sessions')) {
        sessionRegs += 1
        return json({
          agentId: 'cag_recover',
          id: 'cag_recover',
          agentToken: `cca_token_${sessionRegs}`,
          browser_url: 'https://critique.sh/connect?agent=cag_recover',
        })
      }
      postedBatches.push({ auth, body })
      if (body.disconnect) {
        return json({ agentId: 'cag_recover', commands: [] })
      }
      syncAttempts += 1
      if (syncAttempts === 1) {
        return new Response(JSON.stringify({ error: 'Temporary outage' }), { status: 503 })
      }
      if (syncAttempts === 2) {
        return new Response(JSON.stringify({ error: 'Unauthorized.' }), { status: 401 })
      }
      return json({
        agentId: 'cag_recover',
        commands: [
          { id: 'c1', kind: 'diff', payload: { path: 'src/index.ts' }, createdAt: '2026-08-17T22:00:00.000Z' },
          { id: 'c2', kind: 'review', payload: { depth: 'quick' }, createdAt: '2026-08-17T22:00:00.000Z' },
          { id: 'c3', kind: 'repair', payload: {}, createdAt: '2026-08-17T22:00:00.000Z' },
          { id: 'c4', kind: 'model', payload: { model: 'deepseek/v4.1' }, createdAt: '2026-08-17T22:00:00.000Z' },
          { id: 'c5', kind: 'thinking', payload: { level: 'high' }, createdAt: '2026-08-17T22:00:00.000Z' },
          { id: 'c6', kind: 'new_session', payload: {}, createdAt: '2026-08-17T22:00:00.000Z' },
        ],
      })
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  await new Promise((resolve) => setTimeout(resolve, 40))
  await relay.close()

  assert.equal(sessionRegs, 2)
  const succeeded = postedBatches.find((entry) => entry.auth === 'Bearer cca_token_2' && !entry.body.disconnect)
  assert.ok(succeeded)
  const sentEvents = succeeded!.body.events as Array<{ type: string; text: string }>
  assert.equal(sentEvents.length, 1)
  assert.equal(sentEvents[0]?.text, 'part 1 part 2')
  assert.equal(postedBatches.some((entry) => entry.body.disconnect === true), true)
  assert.deepEqual(diffs, ['src/index.ts'])
  assert.equal(reviews, 1)
  assert.equal(repairs, 1)
  assert.deepEqual(models, ['deepseek/v4.1'])
  assert.deepEqual(thinking, ['high'])
  assert.equal(newSessions, 1)
})

test('v2 site relay recovers from dropped sync response with zero duplicate output or commands', async () => {
  const {
    createMemoryCritiqueCodeSiteStore,
    enqueueCritiqueCodeSiteCommand,
    eventsAfterCritiqueCodeSiteAgent,
    registerCritiqueCodeSitePresence,
    syncCritiqueCodeSiteAgent,
  } = await import('./critique-code-site-link.ts')

  const store = createMemoryCritiqueCodeSiteStore()
  const userId = 'user_v2'
  let agentToken = ''
  let agentId = ''
  let syncCalls = 0
  const pushed: string[] = []
  let emitted = false

  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    intervalMs: 5,
    host: {
      push(line) { pushed.push(line); return true },
      approve() { return true },
    },
    takeEvents: () => {
      if (emitted) return []
      emitted = true
      return [{ type: 'assistant_delta', text: 'one' }]
    },
    async sleep() {
      if (syncCalls >= 4) throw new Error('stop')
    },
    async fetch(url, init) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (String(url).endsWith('/relay/sessions')) {
        const reg = await registerCritiqueCodeSitePresence({
          store,
          userId,
          hostname: 'studio.local',
          repository: 'critique',
          cwd: '/repo',
        })
        agentId = reg.agentId
        agentToken = reg.agentToken
        await enqueueCritiqueCodeSiteCommand({
          store,
          userId,
          agentId,
          kind: 'prompt',
          payload: { text: 'run once' },
          protocolVersion: 2,
        })
        return json({ ...reg, id: reg.agentId, browser_url: 'https://critique.sh/connect' })
      }
      if (body.disconnect) {
        return json({ agentId, commands: [], protocolVersion: 2 })
      }
      syncCalls += 1
      const serverResult = await syncCritiqueCodeSiteAgent({
        store,
        agentToken,
        events: body.events as Record<string, unknown>[] | undefined,
        snapshot: body.snapshot,
        protocolVersion: Number(body.protocolVersion ?? 1),
        sessionEpoch: typeof body.sessionEpoch === 'number' ? body.sessionEpoch : undefined,
        commandAcks: body.commandAcks as never,
        droppedEvents: typeof body.droppedEvents === 'number' ? body.droppedEvents : undefined,
      })
      if (syncCalls === 1) {
        // Simulate server commit succeeded, network response lost before reaching laptop.
        throw new Error('socket hang up')
      }
      return json(serverResult)
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  assert.equal(relay.protocolVersion, 2)
  await new Promise((resolve) => setTimeout(resolve, 60))
  await relay.close()

  assert.deepEqual(pushed, ['run once'])
  const read = await eventsAfterCritiqueCodeSiteAgent({ store, userId, agentId, after: 0 })
  assert.equal('events' in read, true)
  if ('events' in read) {
    assert.deepEqual(read.events.map((e) => [e.seq, e.payload.text]), [[1, 'one']])
    assert.equal(read.pendingCommands, 0)
  }
})

test('v2 site relay rejects missing, stale, and remote always approvals plus privileged slash prompts', async () => {
  const approved: Array<{ id: string; decision: string }> = []
  const pushed: string[] = []
  const acksReceived: Array<{ id: string; status: string; reason?: string }> = []
  let syncs = 0
  let asyncRejects = 0

  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    intervalMs: 5,
    host: {
      push(line) { pushed.push(line); return true },
      pendingExecId: () => 'exec_live',
      pendingExecDigest: () => 'fresh',
      approve(id, decision) { approved.push({ id, decision }); return true },
      async startRepair() {
        asyncRejects += 1
        throw new Error('disk full')
      },
    },
    takeEvents: () => [],
    async sleep() {
      if (syncs >= 3) throw new Error('stop')
    },
    async fetch(url, init) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (String(url).endsWith('/relay/sessions')) {
        return json({ agentId: 'cag_sec', id: 'cag_sec', agentToken: 'cca_sec', sessionEpoch: 2, protocolVersion: 2 })
      }
      if (body.disconnect) return json({ agentId: 'cag_sec', commands: [], protocolVersion: 2 })
      syncs += 1
      const sentAcks = Array.isArray(body.commandAcks)
        ? body.commandAcks as Array<{ id: string; status: string; reason?: string }>
        : []
      acksReceived.push(...sentAcks)
      return json({
        agentId: 'cag_sec',
        protocolVersion: 2,
        sessionEpoch: 2,
        ackedCommandIds: sentAcks.map((a) => a.id),
        commands: syncs === 1
          ? [
              { id: 'c_no_id', kind: 'exec', payload: { decision: 'approve' }, createdAt: '2026-12-21T00:00:00.000Z' },
              { id: 'c_stale', kind: 'exec', payload: { id: 'exec_old', decision: 'approve' }, createdAt: '2026-12-21T00:00:00.000Z' },
              { id: 'c_always', kind: 'exec', payload: { id: 'exec_live', decision: 'always' }, createdAt: '2026-12-21T00:00:00.000Z' },
              { id: 'c_slash', kind: 'prompt', payload: { text: '/approve exec_live' }, createdAt: '2026-12-21T00:00:00.000Z' },
              { id: 'c_epoch', kind: 'prompt', payload: { text: 'old epoch' }, sessionEpoch: 1, createdAt: '2026-12-21T00:00:00.000Z' },
              { id: 'c_expired', kind: 'prompt', payload: { text: 'expired' }, expiresAt: '2020-01-01T00:00:00.000Z', createdAt: '2020-01-01T00:00:00.000Z' },
              { id: 'c_repair', kind: 'repair', payload: {}, createdAt: '2026-12-21T00:00:00.000Z' },
              { id: 'c_alias', kind: 'prompt', payload: { text: '/status+/always-approve' } },
              { id: 'c_wrong', kind: 'exec', payload: { id: 'exec_live', decision: 'approve', args_digest: 'stale' } },
              { id: 'c_good', kind: 'exec', payload: { id: 'exec_live', decision: 'approve', args_digest: 'fresh' }, createdAt: '2026-12-21T00:00:00.000Z' },
            ]
          : [],
      })
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  await new Promise((resolve) => setTimeout(resolve, 60))
  await relay.close()

  assert.deepEqual(approved, [{ id: 'exec_live', decision: 'approve' }])
  assert.deepEqual(pushed, [])
  assert.equal(asyncRejects, 1)

  const byId = new Map<string, Array<{ status: string; reason?: string }>>()
  for (const ack of acksReceived) {
    const list = byId.get(ack.id) ?? []
    list.push({ status: ack.status, ...(ack.reason ? { reason: ack.reason } : {}) })
    byId.set(ack.id, list)
  }
  assert.equal(byId.get('c_no_id')?.[0]?.reason, 'missing_approval_id')
  assert.equal(byId.get('c_stale')?.[0]?.reason, 'stale_approval')
  assert.equal(byId.get('c_always')?.[0]?.reason, 'local_confirmation_required')
  assert.equal(byId.get('c_slash')?.[0]?.reason, 'privileged_slash_command_disallowed')
  assert.equal(byId.get('c_epoch')?.[0]?.reason, 'stale_epoch')
  assert.equal(byId.get('c_expired')?.[0]?.status, 'expired')
  assert.equal(byId.get('c_alias')?.[0]?.status, 'rejected')
  assert.equal(byId.get('c_wrong')?.[0]?.reason, 'approval_digest_mismatch')
  assert.equal(byId.get('c_good')?.[0]?.status, 'completed')
  assert.equal(byId.get('c_repair')?.some((item) => item.status === 'uncertain'), true)
})

test('v2 fenced writer stops without reclaiming a newer session', async () => {
  let registrations = 0
  let syncs = 0
  const notes: string[] = []
  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    intervalMs: 5,
    note: (msg) => notes.push(msg),
    host: {
      push() { return true },
      approve() { return true },
    },
    takeEvents: () => [],
    async sleep() {},
    async fetch(url, init) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (String(url).endsWith('/relay/sessions')) {
        registrations += 1
        return json({ agentId: 'cag_rev', id: 'cag_rev', agentToken: `cca_${registrations}`, sessionEpoch: registrations, protocolVersion: 2 })
      }
      if (body.disconnect) return json({ agentId: 'cag_rev', commands: [] })
      syncs += 1
      if (syncs === 1) {
        return new Response(JSON.stringify({ error: 'Writer fenced', code: 'writer_fenced' }), { status: 409 })
      }
      return new Response(JSON.stringify({ error: 'Credential revoked', code: 'revoked' }), { status: 401 })
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  await new Promise((resolve) => setTimeout(resolve, 60))
  await relay.close()
  assert.equal(registrations, 1)
  assert.equal(syncs, 1)
  assert.equal(notes.some((n) => /revoked/i.test(n)), true)
})

test('v2 site relay respects persisted command journal across restarts and reports buffer overflow', async () => {
  const pushed: string[] = []
  let reportedDropped = 0
  let syncs = 0
  let emitted = false

  const relay = await startCritiqueCodeSiteRelay({
    origin: 'https://critique.sh',
    apiKey: 'crt_test',
    hostname: 'studio.local',
    repository: 'critique',
    cwd: '/repo',
    intervalMs: 5,
    loadCommandJournal: () => [{
      id: 'cmd_already_done',
      status: 'completed',
      updatedAt: '2026-12-21T00:00:00.000Z',
    }],
    host: {
      push(line) { pushed.push(line); return true },
      approve() { return true },
    },
    takeEvents: () => {
      if (emitted) return []
      emitted = true
      return Array.from({ length: 260 }, (_, i) => ({ type: 'note', text: `n${i}` }))
    },
    async sleep() {
      if (syncs >= 2) throw new Error('stop')
    },
    async fetch(url, init) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (String(url).endsWith('/relay/sessions')) {
        return json({ agentId: 'cag_j', id: 'cag_j', agentToken: 'cca_j', sessionEpoch: 1, protocolVersion: 2 })
      }
      if (body.disconnect) return json({ agentId: 'cag_j', commands: [] })
      syncs += 1
      if (typeof body.droppedEvents === 'number') reportedDropped += body.droppedEvents
      return json({
        agentId: 'cag_j',
        protocolVersion: 2,
        sessionEpoch: 1,
        ackedEventIds: ((body.events as Array<{ eventId?: string }>) ?? []).map((e) => e.eventId).filter(Boolean),
        commands: syncs === 1
          ? [{ id: 'cmd_already_done', kind: 'prompt', payload: { text: 'must not replay' }, createdAt: '2026-12-21T00:00:00.000Z' }]
          : [],
      })
    },
  })
  assert.equal('agentId' in relay, true)
  if (!('agentId' in relay)) return
  await new Promise((resolve) => setTimeout(resolve, 40))
  await relay.close()
  assert.deepEqual(pushed, [])
  assert.equal(reportedDropped, 20)
  assert.equal(relay.droppedEvents, 20)
})

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

test('disk journal is written before dispatch and suppresses ambiguous work after host restart', async t => {
  const { mkdtemp, rm, readdir, readFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'cc-relay-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  let attempts = 0
  async function connect() {
    let report!: (status: string) => void
    const receipt = new Promise<string>(resolve => { report = resolve })
    const relay = await startCritiqueCodeSiteRelay({
      origin: 'https://critique.sh', cwd: '/repo', apiKey: 'secret-key', journalDirectory: directory,
      takeEvents: () => [], intervalMs: 1,
      host: {
        push: () => false, approve: () => false,
        startReview() { attempts++; return new Promise(() => {}) },
      },
      async fetch(url, init) {
        const body = JSON.parse(String(init?.body))
        if (String(url).endsWith('/sessions')) return json({ id: 'pc', agentToken: 'cca_local', protocolVersion: 2 })
        const status = body.commandAcks?.[0]?.status
        if (status) report(status)
        return json({
          protocolVersion: 2, ackedCommandIds: status ? ['task'] : [],
          commands: status || body.disconnect ? [] : [{ id: 'task', kind: 'review', payload: { focus: ['private code'] } }],
        })
      },
    })
    if (!('agentId' in relay)) throw new Error(relay.limitation)
    t.after(() => relay.close())
    const status = await receipt
    await relay.close()
    return status
  }
  assert.equal(await connect(), 'started')
  const file = (await readdir(directory)).find(name => name.endsWith('.json'))!
  const content = await readFile(join(directory, file), 'utf8')
  assert.doesNotMatch(content, /private code|secret-key|cca_local/)
  assert.equal(await connect(), 'uncertain')
  assert.equal(attempts, 1)
})

test('journal failure prevents dispatch and records a rejection', async t => {
  let dispatched = false
  let done!: (status: string) => void
  const ack = new Promise<string>(resolve => { done = resolve })
  const relay = await startCritiqueCodeSiteRelay({
    cwd: '/repo', apiKey: 'test', intervalMs: 1,
    host: { push() { dispatched = true; return true }, approve: () => false },
    takeEvents: () => [], saveCommandJournal() { throw new Error('disk full') },
    async fetch(url, init) {
      if (String(url).endsWith('/sessions')) return json({ id: 'pc', agentToken: 'cca_local', protocolVersion: 2 })
      const body = JSON.parse(String(init?.body))
      const status = body.commandAcks?.[0]?.status
      if (status) done(status)
      return json({ protocolVersion: 2, commands: status ? [] : [{ id: 'cmd', kind: 'prompt', payload: { text: 'edit' } }] })
    },
  })
  if (!('agentId' in relay)) throw new Error(relay.limitation)
  t.after(() => relay.close())
  assert.equal(await ack, 'rejected')
  assert.equal(dispatched, false)
})
