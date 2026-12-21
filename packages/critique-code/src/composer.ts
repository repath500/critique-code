import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { Editor, ProcessTerminal, StdinBuffer, TuiMainScreen, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'
import { filterMenuRows } from '../../../lib/finish/critique-code-slash.ts'
import {
  paint, SELECT_LIST_THEME, type SettingsMenuRow, TUI_BOLD, TUI_CYAN, TUI_MUTED, TUI_RED,
} from '../../../lib/finish/critique-code-tui-theme.ts'

type Context = {
  cwd: string
  commands: SettingsMenuRow[]
  status(): { model: string; thread: string; thinking: string; color: boolean; spend?: string }
  steer(message: string): Promise<boolean>
}

const clean = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
const single = (text: string) => clean(text).replace(/\s+/g, ' ')
const up = (rows: number) => rows > 0 ? '\x1b[' + rows + 'A' : ''
const CLEAR = '\r\x1b[2K'

// Only render the editor. Pi's full terminal driver would also own stdout,
// command dispatch and input during CritiqueCode's approval dialogs.
class InlineScreen extends TuiMainScreen {
  redraw?: () => void
  override requestRender() { this.redraw?.() }
  layout(editor: Editor, width: number) {
    const lines = this.resolveFakeCursors(editor.render(width))
    const cursor = this.extractCursorPosition(lines, lines.length)
    return { body: lines.slice(1, -1), row: (cursor?.row ?? 1) - 1, col: cursor?.col ?? 0 }
  }
}

export function createComposer(input: {
  stdin: NodeJS.ReadStream
  stderr: NodeJS.WriteStream
  history: string[]
  save(history: string[]): void
}) {
  const { stdin, stderr, history } = input
  const screen = new InlineScreen(new ProcessTerminal(), true)
  const editor = new Editor(screen, { borderColor: s => s, selectList: SELECT_LIST_THEME })
  editor.focused = true
  for (const entry of [...history].reverse()) editor.addToHistory(clean(entry))
  const buffer = new StdinBuffer({ escapeTimeout: 40 })
  const queue: { text: string; local: boolean }[] = []
  let context: Context | undefined
  let waiting: ((line?: string) => void) | undefined
  let interrupt: (() => void | Promise<void>) | undefined
  let busy = false
  let modal = 0
  let mounted = false
  let closed = false
  let raw = false
  let caret = 0
  let live = ''
  let hint = ''
  let lastCancel = 0
  let frame: NodeJS.Immediate | undefined
  let matches: SettingsMenuRow[] = []
  let selected = 0
  let prefix = ''
  let paths: string[] | undefined
  let loading = false
  let steering = false
  let historyQuery: string | undefined

  const clear = () => '\r' + up(caret) + '\x1b[J'
  const columns = () => Math.max(8, (stderr.columns || 80) - 1)
  function draw() {
    if (!mounted) return
    const width = columns()
    const height = Math.max(1, stderr.rows || 24)
    const status = context?.status()
    const style = (code: string, value: string) => paint(!!status?.color, code, value)
    const muted = (s: string) => style(TUI_MUTED, s)
    const accent = (s: string) => style(TUI_CYAN + TUI_BOLD, s)
    const fit = (s: string) => truncateToWidth(s, width)
    const { body, row, col } = screen.layout(editor, width - 3)
    const lines: string[] = []
    if (live) lines.push(fit(live))
    if (queue.length) lines.push(fit(accent('  ' + queue.length + ' queued') + muted('  ' + single(queue[0]!.text.slice(0, width)))))
    const mode = busy ? 'Working' : 'Ready'
    const thread = status?.thread && status.thread !== 'default' ? '  ·  ' + single(status.thread) : ''
    const spend = status?.spend && width > 50 ? '  ' + status.spend : ''
    const label = truncateToWidth(' ' + accent(mode) + muted('  ' + single(status?.model ?? '') + '  ·  ' + (status?.thinking ?? '') + thread + '  '), Math.max(8, width - visibleWidth(spend)))
    lines.push(fit(label + muted('─'.repeat(Math.max(0, width - visibleWidth(label + spend)))) + accent(spend)))
    const cursor = lines.length + Math.max(0, row)
    body.forEach((s, i) => lines.push((i ? '   ' : style(TUI_BOLD + TUI_RED, ' ❯ ')) + s))
    if (historyQuery !== undefined) lines.push(fit(accent('  History  ') + historyQuery + (matches.length ? '' : muted('  No matches'))))
    const count = Math.max(0, Math.min(5, height - lines.length - 1, matches.length))
    const start = Math.max(0, selected - count + 1)
    for (let i = start; i < start + count; i++) {
      const match = matches[i]!
      const name = single(match.value)
      const description = match.description ? '  ' + single(match.description) : ''
      lines.push(fit((i === selected ? accent(' › ' + name) : '   ' + name) + muted(description)))
    }
    const narrow = width < 42
    const keys = historyQuery !== undefined ? '↑↓ select   Enter edit   Esc close'
      : queue.at(-1)?.local && !editor.getText() ? 'Ctrl+B edit queue   Esc stop'
      : matches.length ? (narrow ? 'Tab fill  ↑↓ move  Esc close' : 'Tab complete   ↑↓ select   Esc close')
      : busy ? (narrow ? 'Enter queue  ^G steer  Esc stop' : 'Enter queue   Ctrl+G steer   Esc stop')
      : narrow ? '/ cmds  @ files  ^R history'
      : '/ commands   @ files   Ctrl+J newline' + (width > 58 ? '   Ctrl+R history' : '') + (width > 82 ? '   /diff   /cost' : '')
    lines.push(fit(muted('   ' + (hint || keys))))
    const offset = Math.max(0, Math.min(cursor, lines.length - height))
    const visible = lines.slice(offset, offset + height)
    const erase = clear()
    caret = cursor - offset
    stderr.write(erase + visible.join('\r\n') + '\r' + up(visible.length - 1 - caret) + '\x1b[' + (col + 3) + 'C')
  }
  function schedule() {
    if (mounted && !frame) frame = setImmediate(() => { frame = undefined; draw() })
  }
  screen.redraw = schedule

  // Keep the spinner and in-progress markdown out of terminal scrollback.
  function write(chunk: string) {
    if (chunk.startsWith(CLEAR)) {
      live = chunk.slice(CLEAR.length)
      schedule()
    } else if (!mounted || chunk.startsWith('\x1b]')) {
      stderr.write(chunk)
    } else {
      stderr.write(clear() + chunk)
      caret = 0
      schedule()
    }
  }

  function searchHistory(query: string) {
    historyQuery = query
    prefix = ''
    selected = 0
    const terms = query.toLowerCase().split(/\s+/)
    matches = [...new Set(history)].filter(entry => {
      const lower = entry.toLowerCase()
      return terms.every(term => lower.includes(term))
    }).slice(0, 40).map(value => ({ value, label: value }))
  }

  function suggest() {
    matches = []
    selected = 0
    const text = editor.getText()
    const { line, col } = editor.getCursor()
    prefix = ''
    const lines = text.split('\n')
    if (!context || line !== lines.length - 1 || lines[line]?.length !== col) return
    if (/^\/\S*$/.test(text)) {
      prefix = text
      matches = filterMenuRows(context.commands, text.slice(1)).slice(0, 40)
      return
    }
    const token = text.match(/(?:^|\s)(@[^\s@]*)$/)?.[1]
    if (!token) return
    prefix = token
    if (!paths && !loading) {
      loading = true
      execFile('git', ['ls-files', '-z'], { cwd: context.cwd, timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (err, output) => {
        paths = err ? [] : output.split('\0').filter(p => p && clean(p) === p && !/[\n\t]/.test(p))
        loading = false
        if (!closed && prefix.startsWith('@')) { suggest(); schedule() }
      })
    }
    const query = token.slice(1).toLowerCase()
    for (const path of paths ?? []) {
      if (!path.toLowerCase().includes(query)) continue
      matches.push({ value: '@' + path, label: path })
      if (matches.length === 40) break
    }
  }

  function detach() {
    if (!mounted) return
    mounted = false
    if (frame) clearImmediate(frame)
    frame = undefined
    stdin.off('data', data)
    stdin.off('end', close)
    stderr.off('resize', schedule)
    process.off('exit', detach)
    stdin.pause()
    stdin.setRawMode(raw)
    buffer.clear()
    stderr.write(clear() + '\x1b[?2004l')
    caret = 0
  }
  function attach() {
    if (closed || modal || mounted) return
    raw = !!stdin.isRaw
    stdin.setRawMode(true)
    mounted = true
    process.once('exit', detach)
    stdin.on('data', data)
    stdin.once('end', close)
    stderr.on('resize', schedule)
    stderr.write('\x1b[?2004h')
    draw()
    stdin.resume()
  }
  function close() {
    closed = true
    detach()
    buffer.destroy()
    waiting?.()
    waiting = undefined
  }
  function deliver(text: string, local: boolean) {
    if (closed) return false
    if (!waiting) {
      queue.push({ text, local })
      schedule()
    } else {
      detach()
      if (local) echo(text)
      waiting(text)
      waiting = undefined
    }
    return true
  }
  function echo(text: string) {
    const preview = /^\/(keys|login)\b/i.test(text) ? text.split(/\s/)[0]! : single(text.slice(0, columns() * 2))
    stderr.write(paint(!!context?.status().color, TUI_BOLD + TUI_RED, ' ❯ ') + truncateToWidth(preview, columns() - 3) + '\n')
  }
  function remember(text: string) {
    if (/^\/(keys|login)\b/i.test(text) || text.length > 8192) return
    editor.addToHistory(text)
    if (history[0] === text) return
    history.unshift(text)
    history.length = Math.min(history.length, 500)
    input.save(history)
  }
  editor.onSubmit = text => {
    if (!text) return
    remember(text)
    deliver(text, true)
  }
  async function steer() {
    const text = editor.getExpandedText().trim()
    if (!text || steering || !context || text.startsWith('/')) return
    steering = true
    const sent = await context.steer(text).catch(() => false)
    steering = false
    if (closed || !busy) return
    if (sent) {
      remember(text)
      if (editor.getExpandedText().trim() === text) editor.setText('')
    }
    hint = sent ? 'Sent to active turn' : 'Steering unavailable · Enter to queue'
    schedule()
  }
  function data(chunk: string | Buffer) { buffer.process(chunk) }
  buffer.on('paste', value => {
    if (!mounted) return
    hint = ''
    if (historyQuery !== undefined) {
      searchHistory(historyQuery + single(value))
      return schedule()
    }
    editor.handleInput('\x1b[200~' + clean(value.replace(/\r\n?/g, '\n')) + '\x1b[201~')
    suggest()
    schedule()
  })
  buffer.on('data', key => {
    if (!mounted) return
    hint = ''
    if (key !== '\x03') lastCancel = 0
    if (historyQuery !== undefined) {
      if (key === '\x1b' || key === '\x03' || key === '\r' || key === '\t') {
        const chosen = matches[selected]
        if (chosen && (key === '\r' || key === '\t')) editor.setText(clean(chosen.value))
        historyQuery = undefined
        matches = []
      } else if (key === '\x1b[A' || key === '\x1b[B' || key === '\x12') {
        if (matches.length) selected = (selected + (key.endsWith('A') ? -1 : 1) + matches.length) % matches.length
      } else if (key === '\x7f' || key === '\b') searchHistory([...historyQuery].slice(0, -1).join(''))
      else if (clean(key) === key && key >= ' ') searchHistory(historyQuery + key)
      return schedule()
    }
    if (key === '\x12') {
      searchHistory('')
      return schedule()
    }
    if (key === '\x03' || key === '\x1b') {
      if (key === '\x1b' && matches.length) { matches = []; prefix = '' }
      else if (busy) {
        hint = 'Stopping…'
        void interrupt?.()
      } else if (editor.getText()) {
        editor.setText('')
        matches = []
      } else if (key === '\x03') {
        if (Date.now() - lastCancel < 1500) return close()
        lastCancel = Date.now()
        hint = 'Press Ctrl+C again to exit'
      }
    } else if (key === '\x04' && !busy && !editor.getText()) return close()
    else if (busy && key === '\x02' && !editor.getText() && queue.at(-1)?.local) {
      editor.setText(queue.pop()!.text)
      suggest()
    } else if (busy && key === '\x07') { void steer() }
    else if (steering && key === '\r') { hint = 'Sending to active turn…' }
    else if (matches.length && (key === '\x1b[A' || key === '\x1b[B')) {
      selected = (selected + (key.endsWith('A') ? -1 : 1) + matches.length) % matches.length
    } else if (key === '\t' && matches.length) {
      const value = matches[selected]!.value
      editor.setText(editor.getExpandedText().slice(0, -prefix.length) + value + ' ')
      matches = []
    } else {
      editor.handleInput(key)
      suggest()
    }
    schedule()
  })
  return {
    configure(value: Context) { context = value },
    write,
    close,
    inject: (text: string) => deliver(text, false),
    onInterrupt(handler: () => void | Promise<void>) { interrupt = handler },
    pause(options?: { interruptible?: boolean }) {
      if (options?.interruptible) { busy = true; attach() }
      else { modal++; detach() }
    },
    resume() {
      if (modal) modal--
      else { busy = false; live = ''; hint = ''; detach() }
      if (busy && !modal) attach()
    },
    async readLine(): Promise<string | undefined> {
      if (closed) return undefined
      if (modal) {
        // Dialog answers must never consume a queued prompt or land in history.
        const rl = createInterface({ input: stdin, output: stderr, terminal: true })
        try {
          return await new Promise(resolve => {
            rl.once('SIGINT', () => resolve(undefined))
            rl.once('close', () => resolve(undefined))
            rl.question(' › ', resolve)
          })
        } finally { rl.close() }
      }
      const next = queue.shift()
      if (next) {
        if (next.local) echo(next.text)
        return next.text
      }
      return new Promise(resolve => { waiting = resolve; attach() })
    },
  }
}
