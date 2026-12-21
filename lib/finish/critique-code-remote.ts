import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'

import { renderTerminalQr } from './critique-code-remote-qr.ts'

export const CRITIQUE_CODE_WEB_ACCESS = ['loopback', 'pair'] as const
export type CritiqueCodeWebAccess = (typeof CRITIQUE_CODE_WEB_ACCESS)[number]

export const PAIRING_TTL_MS = 5 * 60_000
export const PAIRING_DEVICE_TTL_MS = 12 * 60 * 60_000

export type CritiqueCodePairing = {
  pin: string
  pin_display: string
  expires_at?: string
}

export type CritiqueCodePairingRateLimiter = {
  check(key: string, nowMs?: number): { allowed: true } | { allowed: false; retryAfterMs: number }
  recordFailure(key: string, nowMs?: number): void
  clear(key: string): void
}

export type CritiqueCodePairedDevice = {
  deviceId: string
  label: string
  tokenHash: string
  createdAt: string
  expiresAt: string
  revokedAt?: string
}

export type CritiqueCodePairingExchangeStore = {
  createInvitation(options?: { ttlMs?: number; now?: Date }): { code: string; expiresAt: string }
  redeemInvitation(code: string, options?: { label?: string; deviceTtlMs?: number; now?: Date }):
    | { ok: true; deviceId: string; deviceToken: string; expiresAt: string }
    | { ok: false; status: number; error: string }
  verifyToken(token: string, now?: Date): CritiqueCodePairedDevice | null
  revokeDevice(deviceId: string, now?: Date): boolean
  listDevices(): Array<Omit<CritiqueCodePairedDevice, 'tokenHash'>>
}

export type CritiqueCodeLanAddress = {
  name: string
  address: string
}

export type CritiqueCodeTunnelHandle = {
  url: string
  close(): Promise<void>
}

export type CritiqueCodeTunnelRunner = (command: string, args: readonly string[]) => Promise<{
  url?: string
  close(): Promise<void>
}>

export function bindHostForAccess(access: CritiqueCodeWebAccess): '127.0.0.1' | '0.0.0.0' {
  return access === 'pair' ? '0.0.0.0' : '127.0.0.1'
}

export function assertWebBindHost(host: string | undefined, access: CritiqueCodeWebAccess = 'loopback'): void {
  const requested = host ?? '127.0.0.1'
  if (access === 'loopback' && requested !== '127.0.0.1' && requested !== 'localhost') {
    throw new Error('CritiqueCode web UI binds only to 127.0.0.1. Use `critique-code remote` for phone pairing.')
  }
  if (access === 'pair' && requested !== '0.0.0.0' && requested !== '127.0.0.1' && requested !== 'localhost') {
    throw new Error('CritiqueCode remote pairing binds 0.0.0.0 or loopback only.')
  }
}

export function createPairingSecret(
  random: (min: number, max: number) => number = randomInt,
  now: Date = new Date(),
  ttlMs: number = PAIRING_TTL_MS,
): CritiqueCodePairing {
  const pin = String(random(100_000, 1_000_000))
  return {
    pin,
    pin_display: `${pin.slice(0, 3)} ${pin.slice(3)}`,
    expires_at: new Date(now.getTime() + ttlMs).toISOString(),
  }
}

export function isPairingExpired(pairing: Pick<CritiqueCodePairing, 'expires_at'>, now: Date = new Date()): boolean {
  if (!pairing.expires_at) return false
  const expiresMs = Date.parse(pairing.expires_at)
  return Number.isFinite(expiresMs) && expiresMs <= now.getTime()
}

export function pinsMatch(expected: string, submitted: string): boolean {
  const left = expected.replace(/\D/g, '')
  const right = submitted.replace(/\D/g, '')
  if (left.length !== 6 || right.length !== 6) return false
  return timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'))
}

export function createPairingRateLimiter(options: {
  maxAttempts?: number
  windowMs?: number
  lockoutMs?: number
} = {}): CritiqueCodePairingRateLimiter {
  const maxAttempts = options.maxAttempts ?? 5
  const windowMs = options.windowMs ?? 60_000
  const lockoutMs = options.lockoutMs ?? 5 * 60_000
  const entries = new Map<string, { failures: number[]; lockedUntil: number }>()

  const prune = (key: string, nowMs: number) => {
    const entry = entries.get(key)
    if (!entry) return undefined
    entry.failures = entry.failures.filter((ts) => nowMs - ts < windowMs)
    if (entry.failures.length === 0 && entry.lockedUntil <= nowMs) {
      entries.delete(key)
      return undefined
    }
    return entry
  }

  return {
    check(key, nowMs = Date.now()) {
      const entry = prune(key, nowMs)
      if (!entry) return { allowed: true }
      if (entry.lockedUntil > nowMs) {
        return { allowed: false, retryAfterMs: entry.lockedUntil - nowMs }
      }
      return { allowed: true }
    },
    recordFailure(key, nowMs = Date.now()) {
      const entry = prune(key, nowMs) ?? { failures: [], lockedUntil: 0 }
      entry.failures.push(nowMs)
      if (entry.failures.length >= maxAttempts) {
        entry.lockedUntil = nowMs + lockoutMs
      }
      entries.set(key, entry)
    },
    clear(key) {
      entries.delete(key)
    },
  }
}

export function createPairingExchangeStore(): CritiqueCodePairingExchangeStore {
  const invitations = new Map<string, { codeHash: string; expiresAtMs: number; used: boolean }>()
  const devices = new Map<string, CritiqueCodePairedDevice>()
  const tokenIndex = new Map<string, string>()

  const hash = (value: string) => createHash('sha256').update(value).digest('hex')

  return {
    createInvitation(options = {}) {
      const now = options.now ?? new Date()
      const ttlMs = Math.min(options.ttlMs ?? PAIRING_TTL_MS, PAIRING_TTL_MS)
      const code = randomBytes(18).toString('base64url')
      const codeHash = hash(code)
      const expiresAtMs = now.getTime() + ttlMs
      invitations.set(codeHash, { codeHash, expiresAtMs, used: false })
      return { code, expiresAt: new Date(expiresAtMs).toISOString() }
    },
    redeemInvitation(code, options = {}) {
      const now = options.now ?? new Date()
      const trimmed = code.trim()
      if (!trimmed) return { ok: false, status: 400, error: 'Invitation code required.' }
      const codeHash = hash(trimmed)
      const invite = invitations.get(codeHash)
      if (!invite || invite.used) {
        return { ok: false, status: 404, error: 'Invitation is invalid or was already used.' }
      }
      if (invite.expiresAtMs <= now.getTime()) {
        invitations.delete(codeHash)
        return { ok: false, status: 410, error: 'Invitation has expired.' }
      }
      invite.used = true
      invitations.delete(codeHash)
      const deviceId = `dev_${randomBytes(8).toString('hex')}`
      const deviceToken = `ccp_${randomBytes(24).toString('base64url')}`
      const tokenHash = hash(deviceToken)
      const expiresAt = new Date(now.getTime() + (options.deviceTtlMs ?? PAIRING_DEVICE_TTL_MS)).toISOString()
      const device: CritiqueCodePairedDevice = {
        deviceId,
        label: options.label?.trim().slice(0, 80) || 'Paired device',
        tokenHash,
        createdAt: now.toISOString(),
        expiresAt,
      }
      devices.set(deviceId, device)
      tokenIndex.set(tokenHash, deviceId)
      return { ok: true, deviceId, deviceToken, expiresAt }
    },
    verifyToken(token, now = new Date()) {
      if (!token) return null
      const tokenHash = hash(token)
      const deviceId = tokenIndex.get(tokenHash)
      if (!deviceId) return null
      const device = devices.get(deviceId)
      if (!device || device.revokedAt) return null
      const storedBuf = Buffer.from(device.tokenHash, 'hex')
      const givenBuf = Buffer.from(tokenHash, 'hex')
      if (storedBuf.length !== givenBuf.length || !timingSafeEqual(storedBuf, givenBuf)) return null
      if (Date.parse(device.expiresAt) <= now.getTime()) return null
      return { ...device }
    },
    revokeDevice(deviceId, now = new Date()) {
      const device = devices.get(deviceId)
      if (!device || device.revokedAt) return false
      device.revokedAt = now.toISOString()
      tokenIndex.delete(device.tokenHash)
      return true
    },
    listDevices() {
      return [...devices.values()].map(({ tokenHash: _omit, ...rest }) => ({ ...rest }))
    },
  }
}

export function listLanAddresses(
  interfaces: NodeJS.Dict<readonly { address: string; family: string | number; internal: boolean }[]> = networkInterfaces(),
): CritiqueCodeLanAddress[] {
  const rows: CritiqueCodeLanAddress[] = []
  for (const [name, list] of Object.entries(interfaces)) {
    if (!list) continue
    for (const item of list) {
      const family = String(item.family)
      if (item.internal) continue
      if (family !== 'IPv4' && family !== '4') continue
      if (!item.address || item.address.startsWith('169.254.')) continue
      rows.push({ name, address: item.address })
    }
  }
  return rows
}

export function pairingUrls(input: {
  port: number
  token: string
  addresses?: readonly CritiqueCodeLanAddress[]
  tunnel_url?: string
}): { loopback: string; lan: string[]; tunnel?: string } {
  const query = `?token=${encodeURIComponent(input.token)}`
  const lan = (input.addresses ?? listLanAddresses()).map((row) => `http://${row.address}:${input.port}/${query}`)
  return {
    loopback: `http://127.0.0.1:${input.port}/${query}`,
    lan,
    ...(input.tunnel_url ? { tunnel: withToken(input.tunnel_url, input.token) } : {}),
  }
}

export function originAllowed(input: {
  origin: string | undefined
  host_header: string | undefined
  port: number
  access: CritiqueCodeWebAccess
}): boolean {
  if (!input.origin) return true
  let parsed: URL
  try {
    parsed = new URL(input.origin)
  } catch {
    return false
  }
  if (input.access === 'loopback') {
    return parsed.origin === `http://127.0.0.1:${input.port}` || parsed.origin === `http://localhost:${input.port}`
  }
  const host = (input.host_header ?? '').split(',')[0]?.trim().toLowerCase()
  if (!host) return false
  return parsed.host.toLowerCase() === host
}

export function formatRemoteBanner(input: {
  repository_name: string
  pin_display?: string
  urls: { loopback: string; lan: string[]; tunnel?: string }
  cloud_url?: string
  portals?: readonly string[]
  qr?: boolean
}): string {
  const lines = [`CritiqueCode Remote · ${input.repository_name}`]
  if (input.cloud_url) {
    lines.push(
      '● Connected to Critique Remote',
      'Open from your phone or any browser:',
      `  ${input.cloud_url}`,
      'Repository and commands remain on this laptop.',
      'Closing CritiqueCode disconnects remote access.',
    )
  } else {
    lines.push('This laptop is the agent. Phone and portals are remotes.')
  }
  const scanUrl = input.cloud_url ?? input.urls.tunnel ?? input.urls.lan[0]
  if (input.qr !== false && scanUrl) {
    const qr = renderTerminalQr(scanUrl, { quietZone: 2, invert: true })
    if (qr) {
      lines.push('Scan with your phone camera:', qr)
    }
  }
  lines.push(`Local:\n  ${input.urls.loopback}`)
  if (input.pin_display) {
    lines.push(`Pairing PIN  ${input.pin_display}`)
    if (input.urls.lan.length > 0) {
      lines.push(`On this Wi-Fi\n  ${input.urls.lan.join('\n  ')}`)
    }
  }
  if (input.urls.tunnel) {
    lines.push(`Tunnel URL:\n  ${input.urls.tunnel}`)
  }
  if (input.portals && input.portals.length > 0) {
    lines.push(`Portals: ${input.portals.join(', ')}. DM the bot from your phone.`)
  }
  if (!input.cloud_url && !input.urls.tunnel) {
    lines.push('Off-Wi-Fi: run `critique-code remote` (sign-in runs here when needed), or pass --anywhere.')
  }
  lines.push('Leave this process running. Sleep or closing the terminal drops remotes.', '')
  return lines.join('\n')
}

function withToken(url: string, token: string): string {
  const parsed = new URL(url)
  parsed.searchParams.set('token', token)
  return parsed.toString()
}

const TUNNEL_URL = /https:\/\/[a-z0-9.-]+\.(trycloudflare\.com|ngrok-free\.app|ngrok\.io|ngrok\.app)/i

export async function startOutboundTunnel(input: {
  port: number
  env?: NodeJS.ProcessEnv
  run?: CritiqueCodeTunnelRunner
}): Promise<CritiqueCodeTunnelHandle | { limitation: string }> {
  const run = input.run ?? spawnTunnel
  const env = input.env ?? process.env
  const local = `http://127.0.0.1:${input.port}`
  const attempts: Array<{ command: string; args: string[] }> = [
    { command: 'cloudflared', args: ['tunnel', '--url', local, '--no-autoupdate'] },
    { command: 'ngrok', args: ['http', String(input.port), '--log', 'stdout'] },
  ]
  const preferred = env.CRITIQUE_CODE_TUNNEL?.trim()
  const ordered = preferred
    ? [...attempts.filter((item) => item.command === preferred), ...attempts.filter((item) => item.command !== preferred)]
    : attempts
  const failures: string[] = []
  for (const attempt of ordered) {
    try {
      const started = await run(attempt.command, attempt.args)
      if (started.url) return { url: started.url, close: started.close }
      await started.close()
      failures.push(`${attempt.command}: no public https URL in output`)
    } catch (error) {
      failures.push(`${attempt.command}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return {
    limitation: `No outbound tunnel. Install cloudflared or ngrok, or use Slack/Telegram (outbound, no inbound port). ${failures.join('; ')}`,
  }
}

function spawnTunnel(command: string, args: readonly string[]): Promise<{
  url?: string
  close(): Promise<void>
}> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess
    try {
      child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      reject(error)
      return
    }
    let settled = false
    let buffer = ''
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
    const clearTimer = () => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle)
        timeoutHandle = undefined
      }
    }
    const finish = (url?: string) => {
      if (settled) return
      settled = true
      clearTimer()
      resolve({
        url,
        async close() {
          if (child.exitCode !== null || child.signalCode) return
          child.kill('SIGTERM')
        },
      })
    }
    const onChunk = (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      const match = buffer.match(TUNNEL_URL)
      if (match?.[0]) finish(match[0])
    }
    child.stdout?.on('data', onChunk)
    child.stderr?.on('data', onChunk)
    child.once('error', (error) => {
      if (!settled) {
        settled = true
        clearTimer()
        reject(error)
      }
    })
    child.once('exit', (code) => {
      if (!settled) {
        settled = true
        clearTimer()
        reject(new Error(`${command} exited ${code ?? 'early'} before publishing a URL.`))
      }
    })
    timeoutHandle = setTimeout(() => {
      if (!settled) finish(undefined)
    }, 8_000)
    if (typeof timeoutHandle.unref === 'function') timeoutHandle.unref()
  })
}
