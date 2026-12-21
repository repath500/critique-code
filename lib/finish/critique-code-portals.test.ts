import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  connectedPortalKinds,
  formatPortalOutbound,
  loadCritiqueCodePortals,
  mapPortalInbound,
  parsePortalDecision,
  parseStoredPortals,
  portalAllowed,
  portalsFromEnv,
  saveCritiqueCodePortals,
  slackEventMessage,
  slackInteractiveDecision,
  startSlackPortal,
  startTelegramPortal,
  webhookAuthorized,
} from './critique-code-portals.ts'

test('portal store keeps Slack Socket Mode tokens off the repository', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-portals-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  const path = await saveCritiqueCodePortals({
    env: { CRITIQUE_CODE_HOME: home },
    portals: {
      schema_version: 'critique.code-portals.v1',
      slack: { bot_token: 'xoxb-test', app_token: 'xapp-test', allow: { users: ['U1'] } },
    },
  })
  assert.equal(path, join(home, 'portals.json'))
  const raw = JSON.parse(await readFile(path, 'utf8')) as { slack?: { bot_token?: string } }
  assert.equal(raw.slack?.bot_token, 'xoxb-test')
  const loaded = await loadCritiqueCodePortals({ CRITIQUE_CODE_HOME: home })
  assert.deepEqual(connectedPortalKinds(loaded), ['slack'])
})

test('environment tokens win over the stored portal file', () => {
  const portals = portalsFromEnv({
    SLACK_BOT_TOKEN: 'xoxb-env',
    SLACK_APP_TOKEN: 'xapp-env',
    TELEGRAM_BOT_TOKEN: 'tg-env',
    CRITIQUE_CODE_PORTAL_USERS: 'U9',
  })
  assert.equal(portals.slack?.bot_token, 'xoxb-env')
  assert.equal(portals.telegram?.bot_token, 'tg-env')
  assert.deepEqual(portals.slack?.allow?.users, ['U9'])
})

test('Slack and Telegram inbound maps to author text and ignores bot echoes', () => {
  const slack = mapPortalInbound({
    portal: 'slack',
    text: '<@Ubot> fix the flaky test',
    from: 'U1',
    thread: 'D1',
    bot: false,
  })
  assert.equal('text' in slack, true)
  if ('text' in slack) assert.equal(slack.text, 'fix the flaky test')
  const echo = mapPortalInbound({
    portal: 'slack',
    text: 'already replied',
    from: 'B1',
    bot: true,
  })
  assert.equal('ignored' in echo, true)
})

test('allowlists refuse unknown Slack users', () => {
  assert.equal(portalAllowed({ from: 'U1', allow: { users: ['U1'] } }), true)
  assert.equal(portalAllowed({ from: 'U2', allow: { users: ['U1'] } }), false)
  assert.equal(portalAllowed({ from: 'U2', thread: 'C9', allow: { chats: ['C9'] } }), true)
})

test('Slack socket frames become prompts or exec decisions', () => {
  const message = slackEventMessage({
    type: 'event_callback',
    event: { type: 'message', user: 'U1', text: 'add retries', channel: 'D1' },
  })
  assert.deepEqual(message, { text: 'add retries', from: 'U1', thread: 'D1', bot: false })
  const decision = slackInteractiveDecision({
    payload: {
      user: { id: 'U1' },
      actions: [{ action_id: 'exec_approve', value: 'exec_1' }],
    },
  })
  assert.deepEqual(decision, { id: 'exec_1', decision: 'approve', from: 'U1' })
  assert.equal(parsePortalDecision('always'), 'always')
})

test('Slack adapter pushes chat and honors approve buttons', async () => {
  const pushed: string[] = []
  const approved: Array<{ id: string; decision: string }> = []
  let onFrame: ((frame: { payload?: Record<string, unknown> }) => void | Promise<void>) | undefined
  const adapter = await startSlackPortal({
    credentials: { bot_token: 'xoxb', app_token: 'xapp' },
    host: {
      push(line) { pushed.push(line); return true },
      approve(id, decision) { approved.push({ id, decision }); return true },
      onMessage() {},
    },
    transport: {
      async open() { return { url: 'wss://example/slack' } },
      async connect(_url, handler) {
        onFrame = handler
        return { async close() {} }
      },
      async postMessage() {},
    },
  })
  await adapter.start()
  await onFrame?.({
    payload: { event: { type: 'message', user: 'U1', text: 'ship the login form', channel: 'D1' } },
  })
  await onFrame?.({
    payload: { user: { id: 'U1' }, actions: [{ action_id: 'exec_deny', value: 'run_9' }] },
  })
  assert.deepEqual(pushed, ['ship the login form'])
  assert.deepEqual(approved, [{ id: 'run_9', decision: 'deny' }])
  const replies: Array<Record<string, unknown>> = []
  const posting = await startSlackPortal({
    credentials: { bot_token: 'xoxb', app_token: 'xapp' },
    host: {
      push(line) { pushed.push(line); return true },
      approve() { return true },
      onMessage() {},
    },
    transport: {
      async open() { return { url: 'wss://example/slack' } },
      async connect(_url, handler) {
        onFrame = handler
        return { async close() {} }
      },
      async postMessage(_token, body) { replies.push(body) },
    },
  })
  await posting.start()
  await onFrame?.({
    payload: { event: { type: 'message', user: 'U1', text: 'ping', channel: 'D1' } },
  })
  await posting.reply?.('done on the laptop')
  assert.equal(replies[0]?.channel, 'D1')
  assert.equal(replies[0]?.text, 'done on the laptop')
  await posting.stop()
  await adapter.stop()
})

test('Telegram updates push author text through the same host', async () => {
  const pushed: string[] = []
  const adapter = await startTelegramPortal({
    credentials: { bot_token: 'tg' },
    poll: false,
    host: {
      push(line) { pushed.push(line); return true },
      approve() { return true },
      onMessage() {},
    },
    transport: {
      async getUpdates() {
        return [{
          update_id: 1,
          message: { text: '/review', from: { id: 44 }, chat: { id: 44 } },
        }]
      },
      async sendMessage() {},
    },
  })
  await adapter.start()
  await adapter.tick()
  assert.equal(adapter.kind, 'telegram')
  assert.deepEqual(pushed, ['/review'])
  await adapter.stop()
})

test('webhook secret is an exact header match', () => {
  assert.equal(webhookAuthorized('secret', 'secret'), true)
  assert.equal(webhookAuthorized('secret', 'nope'), false)
})

test('portal outbound copy keeps exec output off Evidence', () => {
  const text = formatPortalOutbound({
    type: 'exec_request',
    id: 'e1',
    purpose: 'install',
    preview: 'npm test',
  })
  assert.match(text, /not Evidence/)
  assert.match(text, /npm test/)
})

test('unknown portal JSON is ignored rather than merged', () => {
  const parsed = parseStoredPortals({ schema_version: 'nope', slack: { bot_token: 'x' } })
  assert.equal(parsed.slack, undefined)
})
