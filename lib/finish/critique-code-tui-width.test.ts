import assert from 'node:assert/strict'
import test from 'node:test'

import { clipToWidth, splitToWidth, terminalWidth } from './critique-code-tui-width.ts'

test('terminalWidth counts terminal columns, not UTF-16 units', () => {
  assert.equal(terminalWidth('review'), 6)
  assert.equal(terminalWidth('\x1b[1m\x1b[38;2;230;25;25mCRITIQUE\x1b[0m'), 8)
  assert.equal(terminalWidth('日本語'), 6)
  assert.equal(terminalWidth('한국어'), 6)
  assert.equal(terminalWidth('👍'), 2)
  assert.equal(terminalWidth('👨‍👩‍👧'), 2, 'a ZWJ family is one wide glyph')
  assert.equal(terminalWidth('é'), 1, 'combining accents take no column')
  assert.equal(terminalWidth('✔︎ ok'), 4)
})

test('clipToWidth never splits wide glyphs or surrogate pairs', () => {
  assert.equal(clipToWidth('abcdef', 4), 'abc…')
  assert.equal(clipToWidth('日本語テキスト', 7), '日本語…')
  assert.equal(terminalWidth(clipToWidth('日本語テキスト', 7)), 7)
  assert.equal(clipToWidth('👍👍👍', 4), '👍…')
  assert.equal(clipToWidth('short', 10), 'short')
  assert.equal(clipToWidth('\x1b[2mdim text here\x1b[0m', 6), 'dim t…')
})

test('splitToWidth wraps long words on column boundaries', () => {
  assert.deepEqual(splitToWidth('abcdefgh', 3), ['abc', 'def', 'gh'])
  assert.deepEqual(splitToWidth('日本語テ', 5), ['日本', '語テ'])
})
