import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AuthorActivityPrinter,
  formatAuthorBanner,
  formatMenuPanel,
  formatProgramStatus,
  formatSelectPanel,
  numberedSelectItems,
  tuiColorEnabled,
  visibleWidth,
} from './critique-code-tui-theme.ts'

test('settings panel uses lazygit-style chrome and numbered rows', () => {
  const panel = formatMenuPanel({
    title: 'settings',
    items: [
      { value: 'keys', label: 'Provider keys', description: 'none stored' },
      { value: 'done', label: 'Done' },
    ],
    color: false,
  })
  assert.match(panel, /CRITIQUECODE/)
  assert.match(panel, / 1  Provider keys/)
  assert.match(panel, / 0  Done/)
  assert.match(panel, /┌/)
  assert.match(panel, /└/)
  assert.match(panel, /none stored/)
})

test('author banner uses a wordmark and the live model', () => {
  const banner = formatAuthorBanner('openrouter/deepseek/deepseek-v4-flash-0731', false)
  assert.match(banner, /CRITIQUE|CODE/)
  assert.match(banner, /openrouter\/deepseek\/deepseek-v4-flash-0731/)
  assert.match(banner, /\/help/)
  assert.match(banner, /\/review/)
  assert.match(banner, /\/status/)
  assert.match(banner, /author agent/)
})

test('number prefixes keep 0 for back/done', () => {
  const items = numberedSelectItems([
    { value: 'keys', label: 'Provider keys' },
    { value: 'back', label: 'Back' },
  ])
  assert.equal(items[0]?.label.startsWith(' 1'), true)
  assert.equal(items[1]?.label.startsWith(' 0'), true)
})

test('author activity collapses thinking and tools into one summary line', () => {
  let out = ''
  const printer = new AuthorActivityPrinter({
    write: (chunk) => { out += chunk },
    color: false,
    tty: false,
  })
  printer.startTurn()
  printer.handle({ type: 'reasoning_delta', text: 'Need a hello export. ' })
  printer.handle({ type: 'tool_started', tool_name: 'critique_write_file', detail: 'hello.ts' })
  printer.handle({ type: 'tool_completed', tool_name: 'critique_write_file', detail: 'hello.ts' })
  printer.handle({ type: 'tool_started', tool_name: 'critique_task', detail: 'explore Find auth' })
  printer.handle({ type: 'tool_completed', tool_name: 'critique_task', detail: 'explore Find auth' })
  printer.handle({ type: 'reasoning_delta', text: 'The file already exists. ' })
  printer.handle({ type: 'tool_started', tool_name: 'critique_read_source', detail: 'hello.ts' })
  printer.handle({ type: 'tool_completed', tool_name: 'critique_read_source', detail: 'hello.ts' })
  printer.handle({ type: 'text_delta', text: 'Created hello.ts' })
  printer.endTurn()
  assert.match(out, /▸/)
  assert.match(out, /write hello\.ts/)
  assert.match(out, /task explore Find auth/)
  assert.match(out, /read hello\.ts/)
  assert.match(out, /Created hello.ts/)
  assert.doesNotMatch(out, /Need a hello export/)
  assert.doesNotMatch(out, /The file already exists/)
  assert.equal((out.match(/\n/g) ?? []).length <= 6, true)
})

test('interactive terminals show progress while keeping private reasoning out of scrollback', () => {
  let out = ''
  const printer = new AuthorActivityPrinter({ write: (chunk) => { out += chunk }, color: false, tty: true })
  printer.startTurn()
  printer.handle({ type: 'reasoning_delta', text: 'Inspecting the session lifecycle.' })
  assert.match(out, /Thinking…/)
  assert.doesNotMatch(out, /Inspecting the session lifecycle/)
  printer.handle({ type: 'tool_started', tool_name: 'critique_read_source', detail: 'auth.ts' })
  printer.handle({ type: 'tool_completed', tool_name: 'critique_read_source', detail: 'auth.ts' })
  printer.endTurn()
  assert.match(out, /read auth.ts/)
  assert.doesNotMatch(out, /critique_read_source/)
})

test('author activity hides Zod schema dumps instead of streaming them', () => {
  let out = ''
  const printer = new AuthorActivityPrinter({
    write: (chunk) => { out += chunk },
    color: false,
    tty: false,
  })
  printer.startTurn()
  printer.handle({
    type: 'text_delta',
    text: '{"code":"invalid_type","message":"Required","path":["hypotheses",0,"id"]}',
  })
  printer.handle({ type: 'text_delta', text: ',"subject":{"defect_class":"correctness"}' })
  printer.endTurn()
  assert.match(out, /hidden schema dump/)
  assert.doesNotMatch(out, /invalid_type/)
  assert.doesNotMatch(out, /hypotheses/)
})

test('author activity humanizes Inference request-cap 402s', () => {
  let out = ''
  const printer = new AuthorActivityPrinter({
    write: (chunk) => { out += chunk },
    color: false,
    tty: false,
  })
  printer.startTurn()
  printer.handle({
    type: 'session_failed',
    error: 'error 402: {"message":"Daily Inference API request cap reached (1 / 1 requests).","type":"insufficient_quota","param":null,"code":"spend_cap"}',
  })
  printer.endTurn()
  assert.match(out, /error/)
  assert.match(out, /request limit was reached/)
  assert.doesNotMatch(out, /insufficient_quota/)
})

test('NO_COLOR disables TUI paint', () => {
  assert.equal(tuiColorEnabled({ tty: true, env: { NO_COLOR: '1' } }), false)
  assert.equal(tuiColorEnabled({ tty: true, env: { FORCE_COLOR: '1' } }), true)
  assert.equal(tuiColorEnabled({ tty: false, env: {} }), false)
})

test('terminal history pairs concurrent calls, preserves failures and separates messages', () => {
  const printer = new AuthorActivityPrinter({ write: () => {}, color: false, tty: true, columns: () => 40 })
  printer.startTurn()
  printer.handle({ type: 'tool_started', tool_name: 'critique_workspace', tool_action: 'grep', detail: 'first', tool_call_id: 'a' })
  printer.handle({ type: 'tool_started', tool_name: 'critique_workspace', tool_action: 'grep', detail: 'second', tool_call_id: 'b' })
  printer.handle({ type: 'tool_completed', tool_name: 'critique_workspace', tool_call_id: 'b', error: 'failed' })
  printer.handle({ type: 'tool_completed', tool_name: 'critique_workspace', tool_call_id: 'a' })
  printer.endTurn()
  printer.startTurn()
  printer.handle({ type: 'tool_started', tool_name: 'critique_read_source', detail: 'interrupted.ts' })
  printer.endTurn()
  const history = printer.history()
  assert.match(history, /Message 1 · 2 operations/)
  assert.match(history, /grep first · completed/)
  assert.match(history, /grep second · failed/)
  assert.match(history, /Message 2 · 1 operations/)
  assert.match(history, /interrupted.ts · stopped/)
  assert.doesNotMatch(history, /critique_/)
})

test('formatProgramStatus emits OSC 7501 status sequence and sanitizes control bytes', () => {
  assert.equal(formatProgramStatus('working', 'running tests'), '\x1b]7501;state=working;label=running tests\x07')
  assert.equal(formatProgramStatus('idle'), '\x1b]7501;state=idle\x07')
  assert.equal(formatProgramStatus('blocked', 'a;b\x07c'), '\x1b]7501;state=blocked;label=a b c\x07')
  assert.equal(formatProgramStatus('working', 'x', { tty: false }), '')
  assert.equal(formatProgramStatus('working', 'x', { env: { PI_PROGRAM_STATUS: '0' } }), '')
})

test('select panel windows tall menus within terminalRows and marks scroll position', () => {
  const items = Array.from({ length: 62 }, (_, index) => ({
    value: `/item-${index}`,
    label: `Item ${index}`,
    description: `description ${index}`,
  }))
  const panel = formatSelectPanel({
    title: 'Commands',
    items,
    selected: 40,
    width: 72,
    terminalRows: 20,
    color: false,
  })
  assert.equal((panel.match(/\n/g) ?? []).length <= 20, true, panel)
  assert.match(panel, /Item 40/)
  assert.match(panel, /↑ \d+ above/)
  assert.match(panel, /↓ \d+ below/)
  const capped = formatSelectPanel({
    title: 'Commands',
    items,
    selected: 0,
    width: 72,
    maxVisible: 5,
    color: false,
  })
  assert.match(capped, /Item 4/)
  assert.doesNotMatch(capped, /Item 5\n/)
})

test('thinking stays compact by default and raw only with show_thinking', () => {
  const wall = 'first secret reasoning line that must stay out of scrollback\nsecond reasoning line follows here\nfinal snippet line'
  let compact = ''
  const compactPrinter = new AuthorActivityPrinter({ write: (chunk) => { compact += chunk }, color: false, tty: true })
  compactPrinter.startTurn()
  compactPrinter.handle({ type: 'reasoning_delta', text: wall })
  compactPrinter.handle({ type: 'tool_started', tool_name: 'critique_read_source', detail: 'auth.ts' })
  compactPrinter.endTurn()
  assert.match(compact, /Thinking…/)
  assert.doesNotMatch(compact, /final snippet line/)
  assert.doesNotMatch(compact, /first secret reasoning line/)
  assert.doesNotMatch(compact, /second reasoning line follows here/)

  let raw = ''
  const rawPrinter = new AuthorActivityPrinter({ write: (chunk) => { raw += chunk }, color: false, tty: true, show_thinking: true })
  rawPrinter.startTurn()
  rawPrinter.handle({ type: 'reasoning_delta', text: wall })
  rawPrinter.handle({ type: 'tool_started', tool_name: 'critique_read_source', detail: 'auth.ts' })
  rawPrinter.endTurn()
  assert.match(raw, /first secret reasoning line/)
  assert.match(raw, /second reasoning line follows here/)
})

test('streaming markdown wider than the terminal flushes wrapped instead of ghosting', () => {
  let out = ''
  const printer = new AuthorActivityPrinter({ write: (chunk) => { out += chunk }, color: false, tty: true, columns: () => 20 })
  printer.startTurn()
  printer.handle({ type: 'text_delta', text: 'alpha beta gamma delta epsilon zeta' })
  printer.handle({ type: 'text_delta', text: ' eta' })
  printer.endTurn()
  for (const line of out.split('\n')) {
    const tail = line.slice(line.lastIndexOf('\r') + 1)
    assert.equal(visibleWidth(tail) <= 20, true, JSON.stringify(line))
  }
  assert.match(out, /alpha beta gamma/)
  assert.match(out, /delta epsilon zeta/)
})

test('mutating tools emit a compact single-line summary with duration', () => {
  let out = ''
  const printer = new AuthorActivityPrinter({ write: (chunk) => { out += chunk }, color: false, tty: true })
  printer.startTurn()
  printer.handle({ type: 'tool_started', tool_name: 'critique_patch', detail: 'src/foo.ts' })
  printer.handle({ type: 'tool_completed', tool_name: 'critique_patch', detail: 'src/foo.ts', duration_ms: 12 })
  printer.endTurn()
  assert.match(out, /✓.*patch src\/foo\.ts \(12ms\)/)
})

test('a failed turn never emits a successful terminal status or duplicates an error', () => {
  let out = ''
  const printer = new AuthorActivityPrinter({ write: chunk => { out += chunk }, color: false, tty: true })
  printer.startTurn()
  printer.handle({ type: 'session_failed', error: 'test failure' })
  printer.handle({ type: 'session_failed', error: 'test failure' })
  printer.endTurn()
  assert.equal(out.split('test failure').length, 2)
  assert.doesNotMatch(out, /state=done/)
})
