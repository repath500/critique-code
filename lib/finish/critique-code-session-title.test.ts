import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { saveCritiqueCodeCredential } from './critique-code-runtime-config.ts'
import { heuristicSessionTitle, titleCritiqueCodeSession } from './critique-code-session-title.ts'

test('heuristic titles turn a messy first prompt into a short label', () => {
  assert.equal(
    heuristicSessionTitle('investigae and fix! why itzf failing even tho singed in and all'),
    'Investigae and Fix Why Itzf Failing Even Tho',
  )
  assert.equal(heuristicSessionTitle('/review all'), 'New session')
})

test('titleCritiqueCodeSession uses DeepSeek V4.1 Flash when Inference answers', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'critique-code-title-'))
  context.after(async () => { await rm(home, { recursive: true, force: true }) })
  await saveCritiqueCodeCredential({ home, kind: 'critique', key: 'crt_title_test' })
  const title = await titleCritiqueCodeSession({
    prompt: 'investigae and fix! why itzf failing even tho singed in and all',
    env: { CRITIQUE_CODE_HOME: home, CRITIQUE_INFERENCE_BASE_URL: 'https://critique.sh/api/v1' },
    async fetch(url, init) {
      assert.match(String(url), /chat\/completions/)
      const body = JSON.parse(String(init?.body)) as { model?: string }
      assert.equal(body.model, 'deepseek/deepseek-v4.1-flash-1214')
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'Login failure investigation' } }],
      }), { status: 200 })
    },
  })
  assert.equal(title, 'Login failure investigation')
})
