import { randomInt } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'

export const CRITIQUE_CODE_WEB_ACCESS = ['loopback', 'pair'] as const
export type CritiqueCodeWebAccess = (typeof CRITIQUE_CODE_WEB_ACCESS)[number]

export type CritiqueCodePairing = {
  pin: string
  pin_display: string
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

export function createPairingSecret(random = randomInt): CritiqueCodePairing {
  const pin = String(random(100_000, 1_000_000))
  return {
    pin,
    pin_display: `${pin.slice(0, 3)} ${pin.slice(3)}`,
  }
}

export function pinsMatch(expected: string, submitted: string): boolean {
  const left = expected.replace(/\D/g, '')
  const right = submitted.replace(/\D/g, '')
  return left.length === 6 && left === right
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
}): string {
  const lines = [`CritiqueCode Remote · ${input.repository_name}`]
  if (input.cloud_url) {
    lines.push(
      '● Connected to Critique Remote',
      'Open from any device:',
      `  ${input.cloud_url}`,
      'Repository and commands remain on this laptop.',
      'Closing CritiqueCode disconnects remote access.',
    )
  } else {
    lines.push('This laptop is the agent. Phone and portals are remotes.')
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
    const finish = (url?: string) => {
      if (settled) return
      settled = true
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
        reject(error)
      }
    })
    child.once('exit', (code) => {
      if (!settled) {
        settled = true
        reject(new Error(`${command} exited ${code ?? 'early'} before publishing a URL.`))
      }
    })
    setTimeout(() => {
      if (!settled) finish(undefined)
    }, 8_000)
  })
}
