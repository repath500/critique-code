import assert from 'node:assert/strict'
import test from 'node:test'

import { prefixPromptForMode } from './critique-code-web-mode.ts'

test('prefixPromptForMode leaves agent and undefined unchanged', () => {
  assert.equal(prefixPromptForMode('agent', 'Ship the fix'), 'Ship the fix')
  assert.equal(prefixPromptForMode(undefined, 'Ship the fix'), 'Ship the fix')
})

test('prefixPromptForMode routes Ask and Plan to read-only controller commands', () => {
  assert.match(prefixPromptForMode('plan', 'Ship the fix'), /^\/ask Plan only\./)
  assert.match(prefixPromptForMode('ask', 'Ship the fix'), /^\/ask Answer questions only\./)
  assert.match(prefixPromptForMode('debug', 'Ship the fix'), /^Debug systematically\./)
  assert.ok(prefixPromptForMode('plan', 'Ship the fix').endsWith('Ship the fix'))
})
