import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { beginCritiqueInferenceLogin, connectCritiqueInference, ensureCritiqueInferenceConnected, hasAuthorModelCredential } from './critique-code-device-login.ts'
import { loadCritiqueCodeRuntimeConfig } from './critique-code-runtime-config.ts'

test('connectCritiqueInference stores the machine key after website approval', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-login-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  let authorizeCalls = 0
  let tokenCalls = 0
  const notes: string[] = []
  const opened: string[] = []
  const result = await connectCritiqueInference({
    home,
    env: { CRITIQUE_SITE_URL: 'https://critique.sh' },
    io: {
      note: (message) => { notes.push(message) },
      openUrl: (url) => { opened.push(url) },
      sleep: async () => {},
      async fetch(url, init) {
        const href = String(url)
        if (href.endsWith('/device/authorize')) {
          authorizeCalls += 1
          const body = JSON.parse(String(init?.body)) as { client_name?: string }
          assert.equal(body.client_name, 'CritiqueCode')
          return new Response(JSON.stringify({
            device_code: 'd'.repeat(32),
            user_code: 'ABCD-EFGH',
            verification_uri_complete: 'https://critique.sh/device?code=ABCD-EFGH&client=critique-code',
            interval: 1,
            expires_in: 120,
          }), { status: 200 })
        }
        tokenCalls += 1
        return new Response(JSON.stringify({
          status: 'authorized',
          api_key: 'crt_device_login_test_key',
          model: 'deepseek/deepseek-v4-flash',
        }), { status: 200 })
      },
    },
  })
  assert.equal(authorizeCalls, 1)
  assert.equal(tokenCalls, 1)
  assert.equal(result.apiKey, 'crt_device_login_test_key')
  assert.match(opened[0] ?? '', /client=critique-code/)
  assert.match(notes.join('\n'), /ABCD-EFGH/)
  const config = await loadCritiqueCodeRuntimeConfig({ CRITIQUE_CODE_HOME: home })
  assert.equal(config.settings?.route, 'critique-inference')
  assert.equal(config.settings?.author_model.model_id, 'critique/deepseek/deepseek-v4-flash')
  assert.equal(config.credentials[0]?.kind, 'critique')
  assert.equal(config.credentials[0]?.hint.includes('crt_device_login_test_key'), false)
  assert.equal(config.auth.critique?.key, 'crt_device_login_test_key')
  assert.match(notes.join('\n'), /trusted/)
})

test('beginCritiqueInferenceLogin returns the approval URL before polling finishes', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-login-begin-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  let tokenCalls = 0
  const started = await beginCritiqueInferenceLogin({
    home,
    env: { CRITIQUE_SITE_URL: 'https://critique.sh' },
    io: {
      note() {},
      openUrl() {},
      sleep: async () => {
        throw new Error('poll-not-yet')
      },
      async fetch(url, init) {
        const href = String(url)
        if (href.endsWith('/device/authorize')) {
          const body = JSON.parse(String(init?.body)) as { client_name?: string }
          assert.equal(body.client_name, 'CritiqueCode')
          return new Response(JSON.stringify({
            device_code: 'e'.repeat(32),
            user_code: 'WXYZ-UVST',
            verification_uri_complete: 'https://critique.sh/device?code=WXYZ-UVST&client=critique-code',
            interval: 1,
            expires_in: 120,
          }), { status: 200 })
        }
        tokenCalls += 1
        return new Response(JSON.stringify({ status: 'authorization_pending' }), { status: 200 })
      },
    },
  })
  assert.match(started.verificationUri, /WXYZ-UVST/)
  assert.equal(tokenCalls, 0)
  await assert.rejects(() => started.finished, /poll-not-yet/)
})

test('ensureCritiqueInferenceConnected defers when no TTY credentials and defer is set', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-login-defer-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  assert.equal(await hasAuthorModelCredential({ env: { CRITIQUE_CODE_HOME: home } }), false)
  const connected = await ensureCritiqueInferenceConnected({
    env: { CRITIQUE_CODE_HOME: home },
    defer: true,
    io: { note() {} },
  })
  assert.equal(connected, false)
})
