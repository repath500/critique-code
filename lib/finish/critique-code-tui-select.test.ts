import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { consumeKey, selectWithArrowKeys } from './critique-code-tui-select.ts'
import { formatSelectPanel } from './critique-code-tui-theme.ts'
import { AUTHOR_PALETTE_ITEMS } from './critique-code-author-commands.ts'

test('command panel wraps long descriptions instead of clipping them', () => {
  const panel = formatSelectPanel({
    title: 'Commands',
    items: AUTHOR_PALETTE_ITEMS,
    selected: 0,
    width: 72,
    color: false,
  })
  assert.match(panel, /CRITIQUECODE/)
  assert.match(panel, /▸/)
  assert.match(panel, /Review since/)
  assert.match(panel, /last checkpoint/)
  assert.doesNotMatch(panel, /checkpo\.\.\./)
  assert.match(panel, /↑↓ move/)
  assert.match(panel, /type to filter/)
})

test('consumeKey maps arrows, enter, esc, and digits', () => {
  assert.equal(consumeKey('\x1b[A')?.key, 'up')
  assert.equal(consumeKey('\x1b[B')?.key, 'down')
  assert.equal(consumeKey('\r')?.key, 'enter')
  assert.equal(consumeKey('\x1b')?.key, undefined)
  assert.equal(consumeKey('\x1bx')?.key, 'esc')
  assert.equal(consumeKey('4')?.digit, '4')
  assert.equal(consumeKey('j')?.key, 'down')
  assert.equal(consumeKey('j', { typeToFilter: true })?.key, 'char')
  assert.equal(consumeKey('j', { typeToFilter: true })?.char, 'j')
  assert.equal(consumeKey('\x7f', { typeToFilter: true })?.key, 'backspace')
})

test('arrow select moves with down then enter', async () => {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode() {},
  })
  let out = ''
  const pending = selectWithArrowKeys({
    stdin,
    write: (chunk) => { out += chunk },
    title: 'Commands',
    items: [
      { value: '/help', label: 'Help', description: 'this picker' },
      { value: '/voice', label: 'Voice', description: 'talk once' },
      { value: 'back', label: 'Cancel', description: 'return' },
    ],
    color: false,
    columns: 72,
  })
  await Promise.resolve()
  stdin.write('\x1b[B')
  stdin.write('\r')
  assert.equal(await pending, '/voice')
  assert.match(out, /Help/)
  assert.match(out, /Voice/)
})

function pickerStdin(extra: { rows?: number; columns?: number } = {}) {
  return Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode() {},
    ...extra,
  })
}

const pickerItems = [
  { value: '/help', label: 'Help', description: 'this picker' },
  { value: '/voice', label: 'Voice', description: 'talk once' },
  { value: 'back', label: 'Cancel', description: 'return' },
]

test('a lone Esc cancels the picker after the disambiguation timeout', async () => {
  const stdin = pickerStdin()
  const pending = selectWithArrowKeys({
    stdin,
    write() {},
    title: 'Commands',
    items: pickerItems,
    color: false,
    columns: 72,
  })
  await Promise.resolve()
  stdin.write('\x1b')
  assert.equal(await pending, 'back')
})

test('a split escape sequence still moves the selection cleanly', async () => {
  const stdin = pickerStdin()
  const pending = selectWithArrowKeys({
    stdin,
    write() {},
    title: 'Commands',
    items: pickerItems,
    color: false,
    columns: 72,
  })
  await Promise.resolve()
  stdin.write('\x1b')
  stdin.write('[B')
  stdin.write('\r')
  assert.equal(await pending, '/voice')
})

test('picker panel never exceeds the stream terminal height', async () => {
  const stdin = pickerStdin({ rows: 10, columns: 72 })
  const chunks: string[] = []
  const many = Array.from({ length: 30 }, (_, index) => ({
    value: `/item-${index}`,
    label: `Item ${index}`,
    description: `description for item ${index}`,
  }))
  many.push({ value: 'back', label: 'Cancel', description: 'return' })
  const pending = selectWithArrowKeys({
    stdin,
    write: (chunk) => { chunks.push(chunk) },
    title: 'Commands',
    items: many,
    color: false,
  })
  await Promise.resolve()
  stdin.write('\x1b')
  assert.equal(await pending, 'back')
  const panels = chunks.filter((chunk) => chunk.includes('CRITIQUECODE'))
  assert.equal(panels.length > 0, true)
  for (const panel of panels) {
    assert.equal((panel.match(/\n/g) ?? []).length <= 10, true, panel)
  }
})

test('arrow select type-to-filter jumps to the closest spelling', async () => {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode() {},
  })
  const pending = selectWithArrowKeys({
    stdin,
    write() {},
    title: 'Commands',
    items: [
      { value: '/help', label: 'Help', description: 'this picker' },
      { value: '/review', label: 'Review since', description: 'evidence' },
      { value: '/voice', label: 'Voice', description: 'talk once' },
      { value: 'back', label: 'Cancel', description: 'return' },
    ],
    color: false,
    columns: 72,
  })
  await Promise.resolve()
  stdin.write('reveiw')
  stdin.write('\r')
  assert.equal(await pending, '/review')
})

test('arrow select cancels on lone Esc after timeout and handles split escape arrow sequence', async () => {
  const escStdin = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode() {},
  })
  const pendingEsc = selectWithArrowKeys({
    stdin: escStdin,
    write() {},
    title: 'Commands',
    items: [
      { value: '/help', label: 'Help' },
      { value: 'back', label: 'Cancel' },
    ],
    color: false,
    columns: 72,
    escTimeoutMs: 15,
  })
  await Promise.resolve()
  escStdin.write('\x1b')
  assert.equal(await pendingEsc, 'back')

  const arrowStdin = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode() {},
  })
  const pendingArrow = selectWithArrowKeys({
    stdin: arrowStdin,
    write() {},
    title: 'Commands',
    items: [
      { value: '/help', label: 'Help' },
      { value: '/voice', label: 'Voice' },
      { value: 'back', label: 'Cancel' },
    ],
    color: false,
    columns: 72,
    escTimeoutMs: 50,
  })
  await Promise.resolve()
  arrowStdin.write('\x1b')
  await new Promise((resolve) => setTimeout(resolve, 5))
  arrowStdin.write('[B')
  arrowStdin.write('\r')
  assert.equal(await pendingArrow, '/voice')
})

test('formatSelectPanel paginates tall menus when terminalRows or maxVisible is set', () => {
  const panel = formatSelectPanel({
    title: 'Commands',
    items: AUTHOR_PALETTE_ITEMS,
    selected: 20,
    width: 72,
    terminalRows: 24,
    color: false,
  })
  assert.match(panel, /↑ \d+ (more )?above/)
  assert.match(panel, /↓ \d+ (more )?below/)
})
