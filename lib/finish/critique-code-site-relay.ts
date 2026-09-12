import { hostname as osHostname } from 'node:os'
import { basename } from 'node:path'

import { critiqueSiteOrigin } from './critique-code-device-login.ts'
import type { CritiqueCodeSiteCommand } from './critique-code-site-link.ts'

export type CritiqueCodeSiteRelayHost = {
  push(line: string): boolean
  approve(id: string, decision: 'approve' | 'deny' | 'always'): boolean
  interrupt?(): void
  pendingExecId?: () => string | undefined
}

export type CritiqueCodeSiteRelay = {
  agentId: string
  origin: string
  url: string
  close(): Promise<void>
}

export type CritiqueCodeSiteRelayInput = {
  origin?: string
  apiKey: string
  offerCode?: string
  hostname?: string
  repository?: string
  cwd: string
  host: CritiqueCodeSiteRelayHost
  takeEvents: () => readonly Record<string, unknown>[]
  snapshot?: () => unknown
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  intervalMs?: number
  maxIntervalMs?: number
  env?: NodeJS.ProcessEnv
  note?: (message: string) => void
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

export async function startCritiqueCodeSiteRelay(
  input: CritiqueCodeSiteRelayInput,
): Promise<CritiqueCodeSiteRelay | { limitation: string }> {
  const origin = (input.origin ?? critiqueSiteOrigin(input.env)).replace(/\/+$/, '')
  const fetchImpl = input.fetch ?? fetch
  const headers = {
    authorization: `Bearer ${input.apiKey}`,
    'content-type': 'application/json',
  }
  const machine = {
    hostname: input.hostname?.trim() || osHostname() || 'pc',
    repository: input.repository?.trim() || basename(input.cwd),
    cwd: input.cwd,
  }
  const claimed = await postJson(fetchImpl, `${origin}/api/new/v1/code/relay/sessions`, headers, {
    ...machine,
    ...(input.offerCode ? { code: input.offerCode } : {}),
  })
  if (!claimed.ok) {
    return { limitation: claimed.error || 'critique.sh did not accept this PC.' }
  }
  const agentId = String(claimed.body.id ?? claimed.body.agentId ?? '')
  const agentToken = String(claimed.body.agentToken ?? '')
  const browserUrl = String(claimed.body.browser_url ?? `${origin}/connect`)
  if (!agentId || !agentToken) {
    return { limitation: 'critique.sh did not return a machine token.' }
  }
  input.note?.(`Connected to Critique Remote. Open ${browserUrl} · ${machine.hostname} · ${machine.repository}. Kernel stays on this laptop.`)
  const abort = new AbortController()
  const baseInterval = input.intervalMs ?? 800
  const maxInterval = input.maxIntervalMs ?? 30_000
  const loop = (async () => {
    const sleep = input.sleep ?? defaultSleep
    let delay = baseInterval
    while (!abort.signal.aborted) {
      const events = input.takeEvents().map((event) => ({ ...event }))
      const synced = await postJson(
        fetchImpl,
        `${origin}/api/new/v1/code/relay/agent/${agentId}`,
        {
          authorization: `Bearer ${agentToken}`,
          'content-type': 'application/json',
        },
        {
          events,
          snapshot: input.snapshot?.() ?? null,
        },
      )
      if (synced.ok && Array.isArray(synced.body.commands)) {
        delay = baseInterval
        for (const command of synced.body.commands as CritiqueCodeSiteCommand[]) {
          applySiteCommand(input.host, command)
        }
      } else {
        delay = Math.min(delay * 2, maxInterval)
      }
      await sleep(delay)
    }
  })()
  void loop.catch(() => undefined)
  return {
    agentId,
    origin,
    url: browserUrl,
    async close() {
      abort.abort()
    },
  }
}

function applySiteCommand(host: CritiqueCodeSiteRelayHost, command: CritiqueCodeSiteCommand): void {
  if (command.kind === 'prompt') {
    const text = typeof command.payload.text === 'string' ? command.payload.text.trim() : ''
    if (text) host.push(text)
    return
  }
  if (command.kind === 'exec') {
    const id = typeof command.payload.id === 'string' ? command.payload.id : host.pendingExecId?.()
    const decision = command.payload.decision
    if (id && (decision === 'approve' || decision === 'deny' || decision === 'always')) {
      host.approve(id, decision)
    }
    return
  }
  if (command.kind === 'interrupt') host.interrupt?.()
}

async function postJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
    const json = await response.json().catch(() => ({})) as Record<string, unknown>
    if (!response.ok) {
      return { ok: false, error: String(json.error ?? `HTTP ${response.status}`) }
    }
    return { ok: true, body: json }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
