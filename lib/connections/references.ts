import type { WorkReference } from './types.ts'

const LINEAR_ISSUE_KEY = /\b([A-Z][A-Z0-9]{1,7}-\d{1,7})\b/g
const LINEAR_ISSUE_URL =
  /https?:\/\/(?:www\.)?linear\.app\/[^\s)]*?(?:issue|issues)\/([A-Z][A-Z0-9]{1,7}-\d{1,7})(?:\/[^\s)]*)?/gi
const SENTRY_ISSUE_URL =
  /https?:\/\/(?:[a-z0-9-]+\.)?sentry\.io\/(?:organizations\/[^/\s]+\/)?issues\/([A-Za-z0-9]+)(?:\/[^\s)]*)?/gi
const VERCEL_DEPLOYMENT_URL =
  /https?:\/\/vercel\.com\/[^\s)]*?\/(?:deployments|d)\/([A-Za-z0-9_-]+)(?:\/[^\s)]*)?/gi
const VERCEL_DPL_ID = /\b(dpl_[A-Za-z0-9]{8,})\b/g

const STOP_KEYS = new Set([
  'UTF-8',
  'ISO-8601',
  'HTML-5',
  'HTTP-2',
  'TLS-1',
])

function pushUnique(out: WorkReference[], item: WorkReference) {
  if (out.some((existing) => existing.kind === item.kind && existing.identifier === item.identifier)) return
  out.push(item)
}

export function detectWorkReferences(text: string): WorkReference[] {
  const out: WorkReference[] = []
  if (!text.trim()) return out

  for (const match of text.matchAll(LINEAR_ISSUE_URL)) {
    const identifier = match[1]!
    pushUnique(out, {
      kind: 'linear_issue',
      provider: 'linear',
      raw: match[0],
      identifier,
      url: match[0],
    })
  }

  for (const match of text.matchAll(LINEAR_ISSUE_KEY)) {
    const identifier = match[1]!
    if (STOP_KEYS.has(identifier)) continue
    pushUnique(out, {
      kind: 'linear_issue',
      provider: 'linear',
      raw: identifier,
      identifier,
      url: null,
    })
  }

  for (const match of text.matchAll(SENTRY_ISSUE_URL)) {
    pushUnique(out, {
      kind: 'sentry_issue',
      provider: 'sentry',
      raw: match[0],
      identifier: match[1]!,
      url: match[0],
    })
  }

  for (const match of text.matchAll(VERCEL_DEPLOYMENT_URL)) {
    pushUnique(out, {
      kind: 'vercel_deployment',
      provider: 'vercel',
      raw: match[0],
      identifier: match[1]!,
      url: match[0],
    })
  }

  for (const match of text.matchAll(VERCEL_DPL_ID)) {
    pushUnique(out, {
      kind: 'vercel_deployment',
      provider: 'vercel',
      raw: match[1]!,
      identifier: match[1]!,
      url: null,
    })
  }

  return out
}

export function looksLikeWorkReference(value: string): boolean {
  return detectWorkReferences(value).length > 0
}

export function primaryWorkReference(text: string): WorkReference | null {
  return detectWorkReferences(text)[0] ?? null
}
