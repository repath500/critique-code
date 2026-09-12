import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { critiqueCodeHome } from './critique-code-runtime-config.ts'

export const CRITIQUE_CODE_PORTAL_KINDS = ['slack', 'telegram', 'discord', 'webhook'] as const
export type CritiqueCodePortalKind = (typeof CRITIQUE_CODE_PORTAL_KINDS)[number]

export const CRITIQUE_CODE_PORTALS_SCHEMA = 'critique.code-portals.v1' as const

export type CritiqueCodePortalAllow = {
  users?: readonly string[]
  chats?: readonly string[]
}

export type CritiqueCodeStoredPortals = {
  schema_version: typeof CRITIQUE_CODE_PORTALS_SCHEMA
  slack?: { bot_token: string; app_token: string; allow?: CritiqueCodePortalAllow }
  telegram?: { bot_token: string; allow?: CritiqueCodePortalAllow }
  discord?: { bot_token: string; allow?: CritiqueCodePortalAllow }
  webhook?: { secret: string }
}

export type CritiqueCodePortalMessage = {
  portal: CritiqueCodePortalKind
  text: string
  from: string
  thread?: string
  reply_id?: string
}

export type CritiqueCodePortalOutbound =
  | { type: 'note'; text: string }
  | { type: 'assistant'; text: string }
  | { type: 'exec_request'; id: string; purpose: string; preview: string }
  | { type: 'ended'; reason?: string }

export type CritiqueCodePortalAdapter = {
  kind: CritiqueCodePortalKind
  start(): Promise<void>
  stop(): Promise<void>
  reply?(text: string): Promise<void>
}

export type CritiqueCodePortalHost = {
  push(line: string): boolean
  approve(id: string, decision: 'approve' | 'deny' | 'always'): boolean
  pendingExecId?: () => string | undefined
  onMessage(message: CritiqueCodePortalMessage): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseAllow(value: unknown): CritiqueCodePortalAllow | undefined {
  if (!isRecord(value)) return undefined
  const users = Array.isArray(value.users) ? value.users.map((item) => String(item).trim()).filter(Boolean) : []
  const chats = Array.isArray(value.chats) ? value.chats.map((item) => String(item).trim()).filter(Boolean) : []
  if (users.length === 0 && chats.length === 0) return undefined
  return {
    ...(users.length ? { users } : {}),
    ...(chats.length ? { chats } : {}),
  }
}

export function parseStoredPortals(value: unknown): CritiqueCodeStoredPortals {
  if (!isRecord(value) || value.schema_version !== CRITIQUE_CODE_PORTALS_SCHEMA) {
    return { schema_version: CRITIQUE_CODE_PORTALS_SCHEMA }
  }
  const slack = isRecord(value.slack)
    && typeof value.slack.bot_token === 'string'
    && typeof value.slack.app_token === 'string'
    ? {
      bot_token: value.slack.bot_token.trim(),
      app_token: value.slack.app_token.trim(),
      ...(parseAllow(value.slack.allow) ? { allow: parseAllow(value.slack.allow) } : {}),
    }
    : undefined
  const telegram = isRecord(value.telegram) && typeof value.telegram.bot_token === 'string'
    ? {
      bot_token: value.telegram.bot_token.trim(),
      ...(parseAllow(value.telegram.allow) ? { allow: parseAllow(value.telegram.allow) } : {}),
    }
    : undefined
  const discord = isRecord(value.discord) && typeof value.discord.bot_token === 'string'
    ? {
      bot_token: value.discord.bot_token.trim(),
      ...(parseAllow(value.discord.allow) ? { allow: parseAllow(value.discord.allow) } : {}),
    }
    : undefined
  const webhook = isRecord(value.webhook) && typeof value.webhook.secret === 'string'
    ? { secret: value.webhook.secret.trim() }
    : undefined
  return {
    schema_version: CRITIQUE_CODE_PORTALS_SCHEMA,
    ...(slack?.bot_token && slack.app_token ? { slack } : {}),
    ...(telegram?.bot_token ? { telegram } : {}),
    ...(discord?.bot_token ? { discord } : {}),
    ...(webhook?.secret ? { webhook } : {}),
  }
}

export function portalsFromEnv(env: NodeJS.ProcessEnv = process.env): CritiqueCodeStoredPortals {
  const slackBot = env.SLACK_BOT_TOKEN?.trim()
  const slackApp = env.SLACK_APP_TOKEN?.trim()
  const telegram = env.TELEGRAM_BOT_TOKEN?.trim()
  const discord = env.DISCORD_BOT_TOKEN?.trim()
  const webhook = env.CRITIQUE_CODE_PORTAL_SECRET?.trim()
  const allowUsers = env.CRITIQUE_CODE_PORTAL_USERS?.split(',').map((item) => item.trim()).filter(Boolean)
  const allowChats = env.CRITIQUE_CODE_PORTAL_CHATS?.split(',').map((item) => item.trim()).filter(Boolean)
  const allow = (allowUsers && allowUsers.length) || (allowChats && allowChats.length)
    ? {
      ...(allowUsers && allowUsers.length ? { users: allowUsers } : {}),
      ...(allowChats && allowChats.length ? { chats: allowChats } : {}),
    }
    : undefined
  return parseStoredPortals({
    schema_version: CRITIQUE_CODE_PORTALS_SCHEMA,
    ...(slackBot && slackApp ? { slack: { bot_token: slackBot, app_token: slackApp, ...(allow ? { allow } : {}) } } : {}),
    ...(telegram ? { telegram: { bot_token: telegram, ...(allow ? { allow } : {}) } } : {}),
    ...(discord ? { discord: { bot_token: discord, ...(allow ? { allow } : {}) } } : {}),
    ...(webhook ? { webhook: { secret: webhook } } : {}),
  })
}

export async function loadCritiqueCodePortals(env: NodeJS.ProcessEnv = process.env): Promise<CritiqueCodeStoredPortals> {
  const fromEnv = portalsFromEnv(env)
  const home = critiqueCodeHome(env)
  try {
    const raw = JSON.parse(await readFile(join(home, 'portals.json'), 'utf8')) as unknown
    const stored = parseStoredPortals(raw)
    return {
      schema_version: CRITIQUE_CODE_PORTALS_SCHEMA,
      slack: fromEnv.slack ?? stored.slack,
      telegram: fromEnv.telegram ?? stored.telegram,
      discord: fromEnv.discord ?? stored.discord,
      webhook: fromEnv.webhook ?? stored.webhook,
    }
  } catch {
    return fromEnv
  }
}

export async function saveCritiqueCodePortals(input: {
  env?: NodeJS.ProcessEnv
  portals: CritiqueCodeStoredPortals
}): Promise<string> {
  const home = critiqueCodeHome(input.env)
  await mkdir(home, { recursive: true, mode: 0o700 })
  const path = join(home, 'portals.json')
  await writeFile(path, `${JSON.stringify(parseStoredPortals(input.portals), null, 2)}\n`, { mode: 0o600 })
  return path
}

export function portalAllowed(input: {
  from: string
  thread?: string
  allow?: CritiqueCodePortalAllow
}): boolean {
  const users = input.allow?.users ?? []
  const chats = input.allow?.chats ?? []
  if (users.length === 0 && chats.length === 0) return true
  if (users.includes(input.from)) return true
  if (input.thread && chats.includes(input.thread)) return true
  return false
}

export function inboundPortalText(text: string): string {
  return text
    .replace(/<@[^>]+>/g, '')
    .replace(/^\/critique(?:code)?\s+/i, '')
    .trim()
}

export function mapPortalInbound(input: {
  portal: CritiqueCodePortalKind
  text: string
  from: string
  thread?: string
  bot?: boolean
}): CritiqueCodePortalMessage | { ignored: string } {
  if (input.bot) return { ignored: 'bot echo' }
  const text = inboundPortalText(input.text)
  if (!text) return { ignored: 'empty' }
  return {
    portal: input.portal,
    text,
    from: input.from,
    ...(input.thread ? { thread: input.thread } : {}),
  }
}

export function formatPortalOutbound(event: CritiqueCodePortalOutbound): string {
  if (event.type === 'assistant') return event.text
  if (event.type === 'note') return event.text
  if (event.type === 'ended') return `Session ended${event.reason ? ` (${event.reason})` : ''}. The laptop process stopped.`
  return `Approve a workspace run on the laptop?\n${event.purpose}\n\`${event.preview}\`\nOutput is not Evidence. Reply approve / deny / always, or use the buttons.`
}

export function parsePortalDecision(text: string): 'approve' | 'deny' | 'always' | undefined {
  const lower = inboundPortalText(text).toLowerCase()
  if (lower === 'approve' || lower === 'yes' || lower === 'y') return 'approve'
  if (lower === 'deny' || lower === 'no' || lower === 'n') return 'deny'
  if (lower === 'always' || lower === 'always approve') return 'always'
  return undefined
}

export function connectedPortalKinds(portals: CritiqueCodeStoredPortals): CritiqueCodePortalKind[] {
  const kinds: CritiqueCodePortalKind[] = []
  if (portals.slack) kinds.push('slack')
  if (portals.telegram) kinds.push('telegram')
  if (portals.discord) kinds.push('discord')
  if (portals.webhook) kinds.push('webhook')
  return kinds
}

export type SlackSocketTransport = {
  open(appToken: string): Promise<{ url: string }>
  connect(url: string, onFrame: (frame: SlackSocketFrame) => void | Promise<void>): Promise<{ close(): Promise<void> }>
  postMessage(botToken: string, body: Record<string, unknown>): Promise<void>
}

export type SlackSocketFrame = {
  envelope_id?: string
  type?: string
  payload?: Record<string, unknown>
}

const SLACK_API = 'https://slack.com/api'

export function slackEventMessage(payload: Record<string, unknown> | undefined): {
  text: string
  from: string
  thread: string
  bot: boolean
} | undefined {
  const event = isRecord(payload?.event) ? payload.event : payload
  if (!isRecord(event)) return undefined
  if (event.type !== 'message' && event.type !== 'app_mention') return undefined
  if (typeof event.text !== 'string' || typeof event.user !== 'string' || typeof event.channel !== 'string') return undefined
  if (event.subtype === 'bot_message') return undefined
  return {
    text: event.text,
    from: event.user,
    thread: event.channel,
    bot: typeof event.bot_id === 'string',
  }
}

export function slackInteractiveDecision(payload: Record<string, unknown> | undefined): {
  id: string
  decision: 'approve' | 'deny' | 'always'
  from: string
} | undefined {
  const inner = isRecord(payload?.payload)
    ? payload.payload
    : typeof payload?.payload === 'string'
      ? safeJson(payload.payload)
      : payload
  if (!isRecord(inner)) return undefined
  const user = isRecord(inner.user) && typeof inner.user.id === 'string' ? inner.user.id : ''
  const actions = Array.isArray(inner.actions) ? inner.actions : []
  const action = actions.find((item) => isRecord(item) && typeof item.action_id === 'string') as Record<string, unknown> | undefined
  if (!action || !user) return undefined
  const id = String(action.value ?? '')
  if (!id) return undefined
  if (action.action_id === 'exec_approve') return { id, decision: 'approve', from: user }
  if (action.action_id === 'exec_deny') return { id, decision: 'deny', from: user }
  if (action.action_id === 'exec_always') return { id, decision: 'always', from: user }
  return undefined
}

function safeJson(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(text) as unknown
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function slackExecBlocks(event: Extract<CritiqueCodePortalOutbound, { type: 'exec_request' }>): unknown[] {
  return [
    {
      type: 'section',
      text: { type: 'mrkdwn', text: formatPortalOutbound(event) },
    },
    {
      type: 'actions',
      elements: [
        { type: 'button', text: { type: 'plain_text', text: 'Approve' }, action_id: 'exec_approve', value: event.id, style: 'primary' },
        { type: 'button', text: { type: 'plain_text', text: 'Deny' }, action_id: 'exec_deny', value: event.id, style: 'danger' },
        { type: 'button', text: { type: 'plain_text', text: 'Always' }, action_id: 'exec_always', value: event.id },
      ],
    },
  ]
}

export async function startSlackPortal(input: {
  credentials: NonNullable<CritiqueCodeStoredPortals['slack']>
  host: CritiqueCodePortalHost
  transport?: SlackSocketTransport
}): Promise<CritiqueCodePortalAdapter> {
  const transport = input.transport ?? defaultSlackTransport()
  let socket: { close(): Promise<void> } | undefined
  let lastThread: string | undefined
  const handle = async (frame: SlackSocketFrame) => {
    const interactive = slackInteractiveDecision(frame.payload)
    if (interactive && portalAllowed({ from: interactive.from, allow: input.credentials.allow })) {
      input.host.approve(interactive.id, interactive.decision)
      return
    }
    const message = slackEventMessage(frame.payload)
    if (!message) return
    const mapped = mapPortalInbound({ portal: 'slack', ...message })
    if ('ignored' in mapped) return
    if (!portalAllowed({ from: mapped.from, thread: mapped.thread, allow: input.credentials.allow })) return
    lastThread = mapped.thread
    const decision = parsePortalDecision(mapped.text)
    if (decision) {
      const last = input.host.pendingExecId?.()
      if (last) input.host.approve(last, decision)
      return
    }
    input.host.onMessage(mapped)
    input.host.push(mapped.text)
  }
  return {
    kind: 'slack',
    async start() {
      const opened = await transport.open(input.credentials.app_token)
      socket = await transport.connect(opened.url, handle)
    },
    async stop() {
      await socket?.close()
    },
    async reply(text: string) {
      if (!lastThread || !text.trim()) return
      await transport.postMessage(input.credentials.bot_token, { channel: lastThread, text: text.slice(0, 3_500) })
    },
  }
}

export async function publishPortalEvent(input: {
  event: CritiqueCodePortalOutbound
  slack?: { bot_token: string; channel: string; post: SlackSocketTransport['postMessage'] }
}): Promise<void> {
  if (!input.slack) return
  const body: Record<string, unknown> = {
    channel: input.slack.channel,
    text: formatPortalOutbound(input.event),
  }
  if (input.event.type === 'exec_request') body.blocks = slackExecBlocks(input.event)
  await input.slack.post(input.slack.bot_token, body)
}

function defaultSlackTransport(): SlackSocketTransport {
  return {
    async open(appToken) {
      const response = await fetch(`${SLACK_API}/apps.connections.open`, {
        method: 'POST',
        headers: { authorization: `Bearer ${appToken}` },
      })
      const body = await response.json() as { ok?: boolean; url?: string; error?: string }
      if (!body.ok || !body.url) throw new Error(body.error ?? 'Slack Socket Mode did not return a URL.')
      return { url: body.url }
    },
    async connect(url, onFrame) {
      const socket = new WebSocket(url)
      socket.addEventListener('message', (event) => {
        const raw = typeof event.data === 'string' ? event.data : ''
        const frame = safeJson(raw) as SlackSocketFrame | undefined
        if (!frame) return
        if (frame.envelope_id) {
          socket.send(JSON.stringify({ envelope_id: frame.envelope_id }))
        }
        void onFrame(frame)
      })
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve(), { once: true })
        socket.addEventListener('error', () => reject(new Error('Slack Socket Mode websocket failed.')), { once: true })
      })
      return {
        async close() {
          socket.close()
        },
      }
    },
    async postMessage(botToken, body) {
      const response = await fetch(`${SLACK_API}/chat.postMessage`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${botToken}`,
          'content-type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(body),
      })
      const result = await response.json() as { ok?: boolean; error?: string }
      if (!result.ok) throw new Error(result.error ?? 'Slack chat.postMessage failed.')
    },
  }
}

export type TelegramTransport = {
  getUpdates(token: string, offset: number): Promise<readonly TelegramUpdate[]>
  sendMessage(token: string, chatId: string, text: string): Promise<void>
}

export type TelegramUpdate = {
  update_id: number
  message?: { text?: string; from?: { id?: number }; chat?: { id?: number } }
  callback_query?: { data?: string; from?: { id?: number }; message?: { chat?: { id?: number } } }
}

export function consumeTelegramUpdates(input: {
  updates: readonly TelegramUpdate[]
  credentials: NonNullable<CritiqueCodeStoredPortals['telegram']>
  host: CritiqueCodePortalHost
}): number {
  let offset = 0
  for (const update of input.updates) {
    offset = update.update_id + 1
    const callback = update.callback_query
    if (callback?.data && callback.from?.id) {
      const [decision, id] = callback.data.split(':', 2)
      if ((decision === 'approve' || decision === 'deny' || decision === 'always') && id) {
        if (portalAllowed({ from: String(callback.from.id), allow: input.credentials.allow })) {
          input.host.approve(id, decision)
        }
      }
      continue
    }
    const message = update.message
    if (!message?.text || !message.from?.id || !message.chat?.id) continue
    const mapped = mapPortalInbound({
      portal: 'telegram',
      text: message.text,
      from: String(message.from.id),
      thread: String(message.chat.id),
      bot: false,
    })
    if ('ignored' in mapped) continue
    if (!portalAllowed({ from: mapped.from, thread: mapped.thread, allow: input.credentials.allow })) continue
    const decision = parsePortalDecision(mapped.text)
    if (decision) {
      const last = input.host.pendingExecId?.()
      if (last) input.host.approve(last, decision)
      continue
    }
    input.host.onMessage(mapped)
    input.host.push(mapped.text)
  }
  return offset
}

export async function startTelegramPortal(input: {
  credentials: NonNullable<CritiqueCodeStoredPortals['telegram']>
  host: CritiqueCodePortalHost
  transport?: TelegramTransport
  poll?: boolean
}): Promise<CritiqueCodePortalAdapter & { tick(): Promise<void> }> {
  const transport = input.transport ?? defaultTelegramTransport()
  let stopped = false
  let offset = 0
  let lastThread: string | undefined
  const host: CritiqueCodePortalHost = {
    ...input.host,
    onMessage(message) {
      lastThread = message.thread
      input.host.onMessage(message)
    },
  }
  const tick = async () => {
    const updates = await transport.getUpdates(input.credentials.bot_token, offset)
    offset = Math.max(offset, consumeTelegramUpdates({
      updates,
      credentials: input.credentials,
      host,
    }))
  }
  return {
    kind: 'telegram',
    async start() {
      if (input.poll === false) return
      const loop = async () => {
        while (!stopped) {
          try {
            await tick()
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 2_000))
          }
        }
      }
      void loop()
    },
    async stop() {
      stopped = true
    },
    async reply(text: string) {
      if (!lastThread || !text.trim()) return
      await transport.sendMessage(input.credentials.bot_token, lastThread, text.slice(0, 3_500))
    },
    tick,
  }
}

function defaultTelegramTransport(): TelegramTransport {
  return {
    async getUpdates(token, offset) {
      const url = new URL(`https://api.telegram.org/bot${token}/getUpdates`)
      url.searchParams.set('offset', String(offset))
      url.searchParams.set('timeout', '20')
      const response = await fetch(url)
      const body = await response.json() as { ok?: boolean; result?: TelegramUpdate[] }
      return body.result ?? []
    },
    async sendMessage(token, chatId, text) {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
      })
    },
  }
}

export function webhookAuthorized(secret: string, header: string | undefined): boolean {
  return Boolean(secret) && header === secret
}

export async function startConfiguredPortals(input: {
  env?: NodeJS.ProcessEnv
  host: CritiqueCodePortalHost
  kinds?: readonly CritiqueCodePortalKind[]
}): Promise<{ adapters: CritiqueCodePortalAdapter[]; kinds: CritiqueCodePortalKind[]; limitation?: string }> {
  const stored = await loadCritiqueCodePortals(input.env)
  const wanted = new Set(input.kinds && input.kinds.length > 0 ? input.kinds : connectedPortalKinds(stored))
  const adapters: CritiqueCodePortalAdapter[] = []
  const kinds: CritiqueCodePortalKind[] = []
  const missing: string[] = []
  if (wanted.has('slack')) {
    if (!stored.slack) missing.push('Slack (SLACK_BOT_TOKEN + SLACK_APP_TOKEN, Socket Mode)')
    else {
      const adapter = await startSlackPortal({ credentials: stored.slack, host: input.host })
      await adapter.start()
      adapters.push(adapter)
      kinds.push('slack')
    }
  }
  if (wanted.has('telegram')) {
    if (!stored.telegram) missing.push('Telegram (TELEGRAM_BOT_TOKEN)')
    else {
      const adapter = await startTelegramPortal({ credentials: stored.telegram, host: input.host })
      await adapter.start()
      adapters.push(adapter)
      kinds.push('telegram')
    }
  }
  if (wanted.has('discord') && !stored.discord && !stored.webhook) {
    missing.push('Discord bot token, or a webhook secret for other portals')
  }
  if (wanted.has('webhook') && stored.webhook) kinds.push('webhook')
  return {
    adapters,
    kinds,
    ...(missing.length > 0
      ? { limitation: `Portal credentials missing: ${missing.join('; ')}. Stored in ~/.critique/code/portals.json.` }
      : {}),
  }
}
