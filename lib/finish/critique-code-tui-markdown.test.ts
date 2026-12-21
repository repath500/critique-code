import assert from 'node:assert/strict'
import test from 'node:test'

import { renderCritiqueCodeTuiMarkdown, takeCompleteTuiMarkdown } from './critique-code-tui-markdown.ts'
import { AuthorActivityPrinter } from './critique-code-tui-theme.ts'

test('TUI markdown strips markers and turns lists into bullets', () => {
  const rendered = renderCritiqueCodeTuiMarkdown(
    "I'm **CritiqueCode**, the author agent.\n\n- 🛠️ **Implementing** new features\n- 🔍 *Exploring* the repo\n",
    false,
  )
  assert.match(rendered, /I'm CritiqueCode, the author agent/)
  assert.doesNotMatch(rendered, /\*\*/)
  assert.match(rendered, /• 🛠️ Implementing new features/)
  assert.match(rendered, /• 🔍 Exploring the repo/)
})

test('TUI markdown draws a box around fenced code', () => {
  const rendered = renderCritiqueCodeTuiMarkdown('```ts\nconst n = 1\n```\n', false)
  assert.match(rendered, /┌─ ts /)
  assert.match(rendered, /│ const n = 1/)
  assert.match(rendered, /└/)
  assert.doesNotMatch(rendered, /```/)
})

test('TUI markdown renders quoted blocks', () => {
  const rendered = renderCritiqueCodeTuiMarkdown('> keep the ship gate\n', false)
  assert.match(rendered, /│ keep the ship gate/)
})

test('takeCompleteTuiMarkdown waits for a closed fence', () => {
  assert.deepEqual(takeCompleteTuiMarkdown('```ts\nconst n = 1\n'), { flush: '', rest: '```ts\nconst n = 1\n' })
  const closed = takeCompleteTuiMarkdown('```ts\nconst n = 1\n```\nnext')
  assert.equal(closed.flush.endsWith('```\n'), true)
  assert.equal(closed.rest, 'next')
})

test('author activity prints markdown instead of raw asterisks', () => {
  let out = ''
  const printer = new AuthorActivityPrinter({
    write: (chunk) => { out += chunk },
    color: false,
    tty: false,
  })
  printer.startTurn()
  printer.handle({ type: 'text_delta', text: "Hey!\n\nI'm **CritiqueCode**.\n- **Implementing** features\n" })
  printer.endTurn()
  assert.match(out, /Hey!/)
  assert.match(out, /I'm CritiqueCode/)
  assert.match(out, /• Implementing features/)
  assert.doesNotMatch(out, /\*\*CritiqueCode\*\*/)
})

test('long fenced code wraps without losing its suffix or executing terminal escapes', () => {
  const rendered = renderCritiqueCodeTuiMarkdown('```ts\n' + 'x'.repeat(36) + 'tail\x1b[2J\n```', false, 24)
  assert.match(rendered, /tail/)
  assert.doesNotMatch(rendered, /…|\x1b/)
  assert.ok(rendered.split('\n').every(row => row.length <= 24))
})
