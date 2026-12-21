import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  CODEMODE_AUTHOR_HINT,
  isCritiqueCodeCodemodeEnabled,
  resolvePiCodemodeExtension,
} from './pi-codemode-policy.ts'

const roles = ['critic', 'specialist', 'adjudicator', 'repairer', 'verifier'] as const

function fakeSdk() {
  const calls: unknown[] = []
  return { calls, sdk: { createCodemodeExtension: (o: unknown) => { calls.push(o); return () => {} } } }
}

test('env flag defaults on and honors opt-outs', () => {
  assert.equal(isCritiqueCodeCodemodeEnabled({}), true)
  for (const v of ['0', 'false', 'off', 'no', 'OFF', ' False ']) {
    assert.equal(isCritiqueCodeCodemodeEnabled({ CRITIQUE_CODE_CODEMODE: v }), false, v)
  }
  assert.equal(isCritiqueCodeCodemodeEnabled({ CRITIQUE_CODE_CODEMODE: '1' }), true)
})

test('enabled for cached author with defaults', () => {
  const { sdk, calls } = fakeSdk()
  const r = resolvePiCodemodeExtension({ sdk, role: 'author', prompt_cache: 'enabled', env: {} })
  assert.equal(r.enabled, true)
  assert.equal(typeof r.extensionFactory, 'function')
  assert.deepEqual(r.toolNames, ['codemode'])
  assert.deepEqual(calls, [{ mode: 'on', models: true }])
})

test('passes mode and models overrides', () => {
  const { sdk, calls } = fakeSdk()
  resolvePiCodemodeExtension({ sdk, role: 'author', prompt_cache: 'enabled', env: {}, mode: 'only', models: false })
  assert.deepEqual(calls, [{ mode: 'only', models: false }])
})

test('fails closed for every review role', () => {
  for (const role of roles) {
    const { sdk, calls } = fakeSdk()
    const r = resolvePiCodemodeExtension({ sdk, role, prompt_cache: 'enabled', env: {} })
    assert.deepEqual(r, { enabled: false, toolNames: [] }, role)
    assert.equal(calls.length, 0)
  }
})

test('fails closed for cache-isolated author', () => {
  const { sdk, calls } = fakeSdk()
  const r = resolvePiCodemodeExtension({ sdk, role: 'author', prompt_cache: 'disabled', env: {} })
  assert.equal(r.enabled, false)
  assert.equal(calls.length, 0)
})

test('opt-out env disables', () => {
  const { sdk } = fakeSdk()
  const r = resolvePiCodemodeExtension({ sdk, role: 'author', prompt_cache: 'enabled', env: { CRITIQUE_CODE_CODEMODE: '0' } })
  assert.equal(r.enabled, false)
})

test('degrades gracefully when SDK lacks createCodemodeExtension', () => {
  for (const sdk of [{}, { createCodemodeExtension: 'nope' }]) {
    const r = resolvePiCodemodeExtension({ sdk, role: 'author', prompt_cache: 'enabled', env: {} })
    assert.deepEqual(r, { enabled: false, toolNames: [] })
  }
})

test('author hint mentions key tools and no shell grant', () => {
  assert.match(CODEMODE_AUTHOR_HINT, /codemode/)
  assert.match(CODEMODE_AUTHOR_HINT, /critique_read_source/)
  assert.match(CODEMODE_AUTHOR_HINT, /critique_workspace/)
  assert.match(CODEMODE_AUTHOR_HINT, /Promise\.all/)
  assert.match(CODEMODE_AUTHOR_HINT, /models\.classify/)
  assert.match(CODEMODE_AUTHOR_HINT, /never grants bash/)
})

const VENDOR_ENTRY = join(dirname(fileURLToPath(import.meta.url)), '../../packages/critique-code/.vendor/node_modules/@earendil-works/pi-coding-agent/dist/index.js')

test('live vendor Pi 1.10.0 createCodemodeExtension smoke', { skip: !existsSync(VENDOR_ENTRY) }, async () => {
  const sdk = (await import(pathToFileURL(VENDOR_ENTRY).href)) as unknown as Record<string, unknown>
  const r = resolvePiCodemodeExtension({ sdk, role: 'author', prompt_cache: 'enabled', env: {} })
  assert.equal(r.enabled, true)
  assert.equal(typeof r.extensionFactory, 'function')
  const off = resolvePiCodemodeExtension({ sdk, role: 'critic', prompt_cache: 'enabled', env: {} })
  assert.equal(off.enabled, false)
})
