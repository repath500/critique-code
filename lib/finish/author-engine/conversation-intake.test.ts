import assert from 'node:assert/strict'
import test from 'node:test'
import { conversationalReply } from './conversation-intake.ts'

test('social messages do not become implementation requirements', () => {
  assert.match(conversationalReply(' Hi! ')!, /What would you like/)
  assert.equal(conversationalReply('thanks'), 'You’re welcome.')
  for (const request of ['hi, fix the tests', 'hello world implementation', 'thanks, now add login', 'explain authentication']) {
    assert.equal(conversationalReply(request), undefined)
  }
})

test('questions route read-only while mixed implementation requests stay in Build', async () => {
  const { isReadOnlyQuestion } = await import('./conversation-intake.ts')
  assert.equal(isReadOnlyQuestion('Explain what slug.js does and identify an edge case. Do not change files.'), true)
  assert.equal(isReadOnlyQuestion('Explain the bug and fix it.'), false)
  assert.equal(isReadOnlyQuestion('Fix slug.js'), false)
})
