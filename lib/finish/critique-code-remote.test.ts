import assert from 'node:assert/strict'
import test from 'node:test'

import {
  assertWebBindHost,
  bindHostForAccess,
  createPairingExchangeStore,
  createPairingRateLimiter,
  createPairingSecret,
  formatRemoteBanner,
  isPairingExpired,
  listLanAddresses,
  originAllowed,
  pairingUrls,
  pinsMatch,
  startOutboundTunnel,
} from './critique-code-remote.ts'

test('loopback access refuses LAN bind; pair access listens on 0.0.0.0', () => {
  assert.equal(bindHostForAccess('loopback'), '127.0.0.1')
  assert.equal(bindHostForAccess('pair'), '0.0.0.0')
  assert.throws(() => assertWebBindHost('0.0.0.0', 'loopback'), /critique-code remote/i)
  assert.doesNotThrow(() => assertWebBindHost('0.0.0.0', 'pair'))
  assert.doesNotThrow(() => assertWebBindHost('127.0.0.1', 'loopback'))
})

test('pairing pin matches spaced or compact input', () => {
  const pairing = createPairingSecret(() => 482_191)
  assert.equal(pairing.pin, '482191')
  assert.equal(pairing.pin_display, '482 191')
  assert.equal(pinsMatch(pairing.pin, '482191'), true)
  assert.equal(pinsMatch(pairing.pin, '482 191'), true)
  assert.equal(pinsMatch(pairing.pin, '000000'), false)
})

test('LAN URLs skip loopback and link-local, and origin checks follow the Host header when paired', () => {
  const addresses = listLanAddresses({
    lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    en0: [
      { address: '192.168.1.12', family: 'IPv4', internal: false },
      { address: '169.254.1.1', family: 'IPv4', internal: false },
    ],
    utun: [{ address: 'fe80::1', family: 'IPv6', internal: false }],
  })
  assert.deepEqual(addresses, [{ name: 'en0', address: '192.168.1.12' }])
  const urls = pairingUrls({ port: 7734, token: 'tok', addresses })
  assert.equal(urls.loopback, 'http://127.0.0.1:7734/?token=tok')
  assert.deepEqual(urls.lan, ['http://192.168.1.12:7734/?token=tok'])

  assert.equal(originAllowed({
    origin: 'http://127.0.0.1:7734',
    host_header: '127.0.0.1:7734',
    port: 7734,
    access: 'loopback',
  }), true)
  assert.equal(originAllowed({
    origin: 'http://192.168.1.12:7734',
    host_header: '127.0.0.1:7734',
    port: 7734,
    access: 'loopback',
  }), false)
  assert.equal(originAllowed({
    origin: 'http://192.168.1.12:7734',
    host_header: '192.168.1.12:7734',
    port: 7734,
    access: 'pair',
  }), true)
  assert.equal(originAllowed({
    origin: 'https://evil.example',
    host_header: '192.168.1.12:7734',
    port: 7734,
    access: 'pair',
  }), false)
  assert.equal(originAllowed({
    origin: undefined,
    host_header: '192.168.1.12:7734',
    port: 7734,
    access: 'pair',
  }), true)
})

test('remote banner prefers Critique Remote URL over LAN copy', () => {
  const text = formatRemoteBanner({
    repository_name: 'app',
    pin_display: '482 191',
    cloud_url: 'https://critique.sh/code',
    urls: {
      loopback: 'http://127.0.0.1:7734/?token=tok',
      lan: ['http://192.168.1.12:7734/?token=tok'],
    },
    portals: ['slack'],
  })
  assert.match(text, /connected to critique remote/i)
  assert.match(text, /https:\/\/critique\.sh\/code/)
  assert.match(text, /scan with your phone camera/i)
  assert.match(text, /[█▀▄]/)
  assert.match(text, /remain on this laptop/i)
  assert.match(text, /482 191/)
})

test('outbound tunnel uses cloudflared https URL and does not claim cloud execution', async () => {
  const started = await startOutboundTunnel({
    port: 7734,
    async run(command, args) {
      assert.equal(command, 'cloudflared')
      assert.ok(args.includes('http://127.0.0.1:7734'))
      return {
        url: 'https://pair.trycloudflare.com',
        async close() {},
      }
    },
  })
  assert.equal('url' in started, true)
  if ('url' in started) assert.equal(started.url, 'https://pair.trycloudflare.com')
})

test('missing tunnel binaries tell you to use Slack or Telegram instead of Critique Cloud', async () => {
  const started = await startOutboundTunnel({
    port: 7734,
    async run(command) {
      throw new Error(`${command} not found`)
    },
  })
  assert.equal('limitation' in started, true)
  if ('limitation' in started) {
    assert.match(started.limitation, /slack\/telegram/i)
    assert.match(started.limitation, /cloudflared/)
  }
})

test('pairing secrets expire and rate limiter blocks repeated failures', () => {
  const start = new Date('2026-12-21T00:00:00.000Z')
  const pairing = createPairingSecret(() => 482_191, start, 5 * 60_000)
  assert.equal(isPairingExpired(pairing, start), false)
  assert.equal(isPairingExpired(pairing, new Date(start.getTime() + 5 * 60_000)), true)

  const limiter = createPairingRateLimiter({ maxAttempts: 2, windowMs: 60_000, lockoutMs: 30_000 })
  assert.equal(limiter.check('10.0.0.1', 0).allowed, true)
  limiter.recordFailure('10.0.0.1', 1_000)
  assert.equal(limiter.check('10.0.0.1', 2_000).allowed, true)
  limiter.recordFailure('10.0.0.1', 3_000)
  assert.equal(limiter.check('10.0.0.1', 4_000).allowed, false)
  assert.equal(limiter.check('10.0.0.1', 34_000).allowed, true)
  limiter.clear('10.0.0.1')
  assert.equal(limiter.check('10.0.0.1', 35_000).allowed, true)
})

test('pairing exchange invitations are single-use, expire, and support per-device revocation', () => {
  const store = createPairingExchangeStore()
  const now = new Date('2026-12-21T00:00:00.000Z')
  const invite = store.createInvitation({ now, ttlMs: 60_000 })
  const redeemed = store.redeemInvitation(invite.code, { label: 'iPhone', now })
  assert.equal(redeemed.ok, true)
  if (!redeemed.ok) return

  // Single use: replay fails.
  const replay = store.redeemInvitation(invite.code, { label: 'Other', now })
  assert.equal(replay.ok, false)

  // Token verifies until revoked.
  assert.equal(store.verifyToken(redeemed.deviceToken, now)?.deviceId, redeemed.deviceId)
  assert.equal(store.revokeDevice(redeemed.deviceId, now), true)
  assert.equal(store.verifyToken(redeemed.deviceToken, now), null)

  // Expired invitation fails with 410.
  const expiredInvite = store.createInvitation({ now, ttlMs: 1_000 })
  const late = store.redeemInvitation(expiredInvite.code, { now: new Date(now.getTime() + 5_000) })
  assert.equal(late.ok === false && late.status === 410, true)
})
