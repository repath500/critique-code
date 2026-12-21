// Pure helpers for the /connect phone remote chat stream.
//
// This module intentionally has no Node-only imports so it can be shared with
// Next.js client components. It turns the raw event rows emitted by the remote
// session into a compact, render-ready feed and formats small bits of chrome.

export type ConnectEventRow = {
  seq: number
  type: string
  payload: Record<string, unknown>
  createdAt?: string
}

export type ConnectToolEntry = {
  name: string
  phase: 'started' | 'completed'
  detail: string
}

export type ConnectFeedItem =
  | { kind: 'user'; key: string; text: string; pending?: boolean }
  | { kind: 'assistant'; key: string; text: string }
  | { kind: 'thinking'; key: string; text: string }
  | { kind: 'tools'; key: string; items: ConnectToolEntry[] }
  | { kind: 'exec'; key: string; type: 'exec_request' | 'exec_resolved'; text: string; decision?: string }
  | { kind: 'diff'; key: string; path?: string; branch?: string; diff: string; truncated?: boolean }
  | { kind: 'review'; key: string; text: string; conclusion?: string }
  | { kind: 'error'; key: string; text: string }
  | { kind: 'status'; key: string; text: string; tone?: 'muted' | 'accent' }

function readString(payload: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = payload[key]
    if (typeof value === 'string') return value
  }
  return ''
}

function optionalString(payload: Record<string, unknown>, keys: readonly string[]): string | undefined {
  const value = readString(payload, keys)
  return value.length > 0 ? value : undefined
}

/**
 * Collapse raw event rows into a render-ready chat feed.
 *
 * - Contiguous `assistant_delta` rows concatenate into one assistant message.
 * - Contiguous `thinking` rows concatenate into one thinking block.
 * - Contiguous `tool` rows group together, folding a started -> completed
 *   transition for the same tool into a single entry.
 * - Optimistic user rows (`seq < 0`) are dropped once the server echoes the
 *   same trimmed text back with a positive sequence number.
 * - Noisy bookkeeping events (gate/changes/usage/model/title/session_list) are
 *   omitted because the header and drawers already surface that state.
 */
export function buildConnectFeedItems(events: readonly ConnectEventRow[]): ConnectFeedItem[] {
  const items: ConnectFeedItem[] = []

  const lastItem = (): ConnectFeedItem | undefined => items[items.length - 1]

  const pushAssistant = (seq: number, text: string) => {
    const current = lastItem()
    if (current?.kind === 'assistant') {
      current.text += text
      return
    }
    items.push({ kind: 'assistant', key: `assistant:${seq}`, text })
  }

  const pushThinking = (seq: number, text: string) => {
    const current = lastItem()
    if (current?.kind === 'thinking') {
      current.text += text
      return
    }
    items.push({ kind: 'thinking', key: `thinking:${seq}`, text })
  }

  const pushTool = (seq: number, name: string, phase: 'started' | 'completed', detail: string) => {
    const current = lastItem()
    if (current?.kind !== 'tools') {
      items.push({ kind: 'tools', key: `tools:${seq}`, items: [{ name, phase, detail }] })
      return
    }

    const entries = current.items
    if (phase === 'completed') {
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index]
        if (entry.name !== name) continue
        if (entry.phase === 'started') {
          entry.phase = 'completed'
          if (detail) entry.detail = detail
          return
        }
        break
      }
    } else {
      const previous = entries[entries.length - 1]
      if (previous && previous.name === name && previous.phase === 'started') {
        if (detail) previous.detail = detail
        return
      }
    }
    entries.push({ name, phase, detail })
  }

  const pushUser = (seq: number, text: string) => {
    const trimmed = text.trim()
    if (trimmed.length === 0) return

    if (seq < 0) {
      const echoed = items.some(
        (item) => item.kind === 'user' && item.pending !== true && item.text.trim() === trimmed,
      )
      if (echoed) return
      items.push({ kind: 'user', key: `user:${seq}`, text, pending: true })
      return
    }

    for (let index = 0; index < items.length; index++) {
      const item = items[index]
      if (item.kind === 'user' && item.pending === true && item.text.trim() === trimmed) {
        items[index] = { kind: 'user', key: `user:${seq}`, text }
        return
      }
    }
    items.push({ kind: 'user', key: `user:${seq}`, text })
  }

  const pushStatus = (seq: number, text: string, tone: 'muted' | 'accent') => {
    if (text.length === 0) return
    const current = lastItem()
    if (current?.kind === 'status' && current.text === text) return
    items.push({ kind: 'status', key: `status:${seq}`, text, tone })
  }

  for (const event of events) {
    const payload = event.payload ?? {}

    switch (event.type) {
      case 'user': {
        pushUser(event.seq, readString(payload, ['text', 'content', 'message']))
        break
      }
      case 'assistant_delta':
      case 'assistant': {
        pushAssistant(event.seq, readString(payload, ['text', 'delta', 'content']))
        break
      }
      case 'thinking':
      case 'thinking_delta': {
        pushThinking(event.seq, readString(payload, ['text', 'delta', 'content']))
        break
      }
      case 'tool': {
        const name = readString(payload, ['name', 'tool', 'toolName']) || 'tool'
        const phase = payload.phase === 'completed' ? 'completed' : 'started'
        const detail = readString(payload, ['detail', 'summary', 'output', 'input', 'message'])
        pushTool(event.seq, name, phase, detail)
        break
      }
      case 'exec_request':
      case 'exec_resolved': {
        const decision = optionalString(payload, ['decision', 'result'])
        items.push({
          kind: 'exec',
          key: `exec:${event.seq}`,
          type: event.type,
          text: readString(payload, ['command', 'cmd', 'text', 'summary']),
          ...(decision ? { decision } : {}),
        })
        break
      }
      case 'diff': {
        const path = optionalString(payload, ['path', 'file'])
        const branch = optionalString(payload, ['branch'])
        items.push({
          kind: 'diff',
          key: `diff:${event.seq}`,
          diff: readString(payload, ['diff', 'patch', 'text']),
          ...(path ? { path } : {}),
          ...(branch ? { branch } : {}),
          ...(payload.truncated === true ? { truncated: true } : {}),
        })
        break
      }
      case 'review': {
        const conclusion = optionalString(payload, ['conclusion', 'verdict'])
        items.push({
          kind: 'review',
          key: `review:${event.seq}`,
          text: readString(payload, ['text', 'summary', 'review', 'message']),
          ...(conclusion ? { conclusion } : {}),
        })
        break
      }
      case 'error': {
        const text = readString(payload, ['message', 'text', 'error', 'detail']) || 'Something went wrong'
        items.push({ kind: 'error', key: `error:${event.seq}`, text })
        break
      }
      case 'busy': {
        const busy = payload.busy !== false
        const text = readString(payload, ['text', 'message']) || (busy ? 'Working…' : 'Idle')
        pushStatus(event.seq, text, busy ? 'accent' : 'muted')
        break
      }
      case 'interrupt': {
        pushStatus(event.seq, readString(payload, ['text', 'message', 'reason']) || 'Interrupted', 'muted')
        break
      }
      case 'note': {
        pushStatus(event.seq, readString(payload, ['text', 'message', 'note']), 'muted')
        break
      }
      case 'ended': {
        pushStatus(event.seq, readString(payload, ['text', 'message']) || 'Session ended', 'muted')
        break
      }
      default:
        break
    }
  }

  return items
}

/**
 * Format an ISO timestamp as a short, human-readable age.
 */
export function formatRelativeAge(isoTimestamp: string, nowMs: number = Date.now()): string {
  const timestamp = Date.parse(isoTimestamp)
  if (!Number.isFinite(timestamp)) return 'just now'

  const elapsed = nowMs - timestamp
  if (!Number.isFinite(elapsed) || elapsed < 5000) return 'just now'

  const seconds = Math.floor(elapsed / 1000)
  if (seconds < 60) return `${seconds}s ago`

  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`

  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

function formatScaled(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/**
 * Format a token count compactly (for example 850, 12.4k, 1.2M).
 */
export function formatCompactTokens(count: number): string {
  if (!Number.isFinite(count)) return '0'

  const sign = count < 0 ? '-' : ''
  const value = Math.abs(count)

  if (value < 1000) return `${sign}${Math.round(value)}`
  if (value < 1_000_000) return `${sign}${formatScaled(value / 1000)}k`
  return `${sign}${formatScaled(value / 1_000_000)}M`
}
