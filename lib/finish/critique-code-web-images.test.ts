import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseWebPromptImages,
  unwrapPromptImagePaths,
  wrapPromptWithImagePaths,
} from './critique-code-web-images.ts'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhAGAhKMFIQAAAABJRU5ErkJggg=='

test('parseWebPromptImages strips data URLs and rejects empty payloads', () => {
  const parsed = parseWebPromptImages([
    { mimeType: 'image/png', data: `data:image/png;base64,${PNG}`, name: 'shot.png' },
    { mimeType: 'image/gif', data: '' },
  ])
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0]?.mimeType, 'image/png')
  assert.equal(parsed[0]?.data, PNG)
  assert.equal(parsed[0]?.name, 'shot.png')
})

test('wrapPromptWithImagePaths round-trips through unwrapPromptImagePaths', () => {
  const wrapped = wrapPromptWithImagePaths('Look at this.', ['/tmp/a.png', '/tmp/b.jpg'])
  const unpacked = unwrapPromptImagePaths(wrapped)
  assert.equal(unpacked.text, 'Look at this.')
  assert.deepEqual(unpacked.paths, ['/tmp/a.png', '/tmp/b.jpg'])
  assert.deepEqual(unwrapPromptImagePaths('plain'), { text: 'plain', paths: [] })
})
