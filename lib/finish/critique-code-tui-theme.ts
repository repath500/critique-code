import { humanizeCritiqueCodeWebError } from './critique-code-errors.ts'
import { renderCritiqueCodeTuiMarkdown, takeCompleteTuiMarkdown } from './critique-code-tui-markdown.ts'
import { clipToWidth, splitToWidth, stripAnsi, terminalWidth } from './critique-code-tui-width.ts'

export const TUI_RESET = '\x1b[0m'
export const TUI_BOLD = '\x1b[1m'
export const TUI_DIM = '\x1b[2m'
export const TUI_ITALIC = '\x1b[3m'
export const TUI_INVERSE = '\x1b[7m'
export const TUI_RED = '\x1b[38;2;255;111;92m'
export const TUI_FG = '\x1b[38;2;234;234;234m'
export const TUI_MUTED = '\x1b[38;2;143;154;170m'
export const TUI_GREEN = '\x1b[38;2;111;219;158m'
export const TUI_CYAN = '\x1b[38;2;102;209;213m'
export const TUI_MAGENTA = '\x1b[38;2;232;121;249m'

export type SettingsMenuRow = {
  value: string
  label: string
  description?: string
}

export function tuiColorEnabled(input?: { tty?: boolean; env?: NodeJS.ProcessEnv }): boolean {
  const env = input?.env ?? process.env
  if (env.NO_COLOR || env.CRITIQUE_CODE_TUI_COLOR === '0') return false
  if (env.FORCE_COLOR || env.CRITIQUE_CODE_TUI_COLOR === '1') return true
  return input?.tty === true
}

export function paint(enabled: boolean, codes: string, text: string): string {
  if (!enabled || !text) return text
  return `${codes}${text}${TUI_RESET}`
}

export function visibleWidth(text: string): number {
  return terminalWidth(text)
}

function padRow(left: string, right: string, innerWidth: number): string {
  const gap = Math.max(1, innerWidth - visibleWidth(left) - visibleWidth(right))
  return `${left}${' '.repeat(gap)}${right}`
}

function clip(text: string, max: number): string {
  return clipToWidth(text, max)
}

export function formatRule(width: number): string {
  return '─'.repeat(Math.max(8, width))
}

export function formatHeader(title: string, meta: string, width: number, color: boolean): string {
  const brand = paint(color, `${TUI_BOLD}${TUI_RED}`, 'CRITIQUECODE')
  const name = paint(color, `${TUI_BOLD}${TUI_FG}`, title.toUpperCase())
  const detail = paint(color, TUI_MUTED, clip(meta, Math.max(8, width - 28)))
  const inner = padRow(`${brand}  ${name}`, detail, width)
  return `┌ ${clip(inner, width - 2)} ┐`
}

export function formatFooter(hints: string, width: number, color: boolean): string {
  const text = paint(color, TUI_MUTED, clip(hints, width - 4))
  return `└ ${padRow(text, '', width - 2)} ┘`
}

export function wrapPlain(text: string, width: number): string[] {
  const max = Math.max(8, width)
  const words = text.trim().length === 0 ? [''] : text.split(/\s+/)
  const lines: string[] = []
  let current = ''
  const pushWord = (word: string) => {
    if (!current) {
      if (visibleWidth(word) <= max) {
        current = word
        return
      }
      const pieces = splitToWidth(word, max)
      current = pieces.pop() ?? ''
      lines.push(...pieces)
      return
    }
    if (visibleWidth(current) + 1 + visibleWidth(word) <= max) {
      current = `${current} ${word}`
      return
    }
    lines.push(current)
    current = ''
    pushWord(word)
  }
  for (const word of words) pushWord(word)
  if (current) lines.push(current)
  return lines.length > 0 ? lines : ['']
}

export type ProgramStatusState = 'working' | 'blocked' | 'done' | 'failed' | 'idle'

/**
 * OSC 7501 Program Status Protocol (Pi 1.1+): terminal hosts track agent
 * state from these sequences. Emits nothing on non-TTY output or when
 * PI_PROGRAM_STATUS=0 opts the host out.
 */
export function formatProgramStatus(
  state: ProgramStatusState,
  label?: string,
  options?: { tty?: boolean; env?: NodeJS.ProcessEnv },
): string {
  if (options?.tty === false) return ''
  const env = options?.env ?? process.env
  if (env.PI_PROGRAM_STATUS === '0') return ''
  const safeLabel = (label ?? '').replace(/[\x00-\x1f\x7f-\x9f;]/g, ' ').trim().slice(0, 64)
  return safeLabel ? `\x1b]7501;state=${state};label=${safeLabel}\x07` : `\x1b]7501;state=${state}\x07`
}

export function formatSelectPanel(input: {
  title: string
  items: readonly SettingsMenuRow[]
  selected?: number
  query?: string
  hints?: string
  width?: number
  terminalRows?: number
  maxVisible?: number
  color?: boolean
}): string {
  const color = input.color === true
  const width = Math.max(12, input.width ?? 80)
  const inner = width - 2
  const selected = input.selected
  const query = input.query?.trim()
  const hints = input.hints ?? 'type to filter   ↑↓ move   ⏎ select   esc cancel'
  const hintRows = wrapPlain(hints, inner - 2)
  const indexLabels: string[] = []
  let n = 1
  for (const item of input.items) {
    const isBack = item.value === 'back' || item.value === 'done'
    indexLabels.push(isBack ? '0' : String(n++))
  }
  // Keep the live menu inside one screen, including the final newline.
  // Non-interactive numbered lists still print the complete descriptions.
  if (input.terminalRows && selected !== undefined) {
    const height = Math.max(1, input.terminalRows - 1)
    const total = input.items.length
    const active = input.items[selected]
    const count = Math.max(1, Math.min(input.maxVisible ?? 14, height - 5))
    const start = Math.max(0, Math.min(selected - Math.floor(count / 2), total - count))
    const end = Math.min(total, start + count)
    const lines: string[] = []
    const plain = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    const detail = query ? '  /' + query : '  ' + (active ? selected + 1 : 0) + '/' + total
    if (height >= 2) lines.push(paint(color, TUI_BOLD + TUI_RED, clip((width >= 52 ? '┌ CRITIQUECODE  ' : '┌ ') + plain(input.title) + detail, width)))
    if (start && height >= 6) lines.push(paint(color, TUI_MUTED, '  ↑ ' + start + ' above'))
    for (let index = start; index < end; index++) {
      const row = input.items[index]!
      const command = row.value.startsWith('/') ? row.value + '  ' : ''
      const text = clip((index === selected ? '▸ ' : '  ') + command + plain(row.label), width)
      lines.push(paint(color, index === selected ? TUI_CYAN + TUI_BOLD : '', text))
    }
    if (!total) lines.push('  No matches')
    if (end < total && height >= 6) lines.push(paint(color, TUI_MUTED, '  ↓ ' + (total - end) + ' below'))
    if (active?.description && lines.length + 1 < height) lines.push(paint(color, TUI_MUTED, clip('  ' + plain(active.description), width)))
    if (lines.length < height) lines.push(paint(color, TUI_MUTED, clip('└ ' + hints, width)))
    return lines.join('\n') + '\n'
  }
  const maxItems = Math.max(1, input.maxVisible ?? (selected === undefined ? input.items.length : 16))
  const start = Math.max(0, Math.min((selected ?? 0) - Math.floor(maxItems / 2), input.items.length - maxItems))
  const end = Math.min(input.items.length, start + maxItems)
  const lines = [
    `┌ ${paint(color, `${TUI_BOLD}${TUI_RED}`, 'CRITIQUECODE')}  ${paint(color, `${TUI_BOLD}${TUI_FG}`, input.title.toUpperCase())}`,
    `│`,
  ]
  if (query) {
    lines.push(`│ ${paint(color, TUI_CYAN, `/${query}`)}`)
    lines.push('│')
  }
  if (start > 0) {
    lines.push(`│ ${paint(color, TUI_MUTED, `↑ ${start} above`)}`)
  }
  for (let index = start; index < end; index += 1) {
    const item = input.items[index]!
    const indexLabel = indexLabels[index]!
    const active = selected != null && selected >= 0 && index === selected
    const marker = active ? paint(color, `${TUI_BOLD}${TUI_CYAN}`, '▸') : ' '
    const number = paint(color, active ? `${TUI_BOLD}${TUI_FG}` : TUI_MUTED, indexLabel.padStart(2, ' '))
    const label = paint(color, active ? `${TUI_BOLD}${TUI_FG}` : TUI_FG, item.label)
    lines.push(`│ ${marker} ${number}  ${label}`)
    const description = (item.description ?? '').trim()
    if (!description) {
      lines.push('│')
      continue
    }
    for (const row of wrapPlain(description, inner - 8)) {
      lines.push(`│      ${paint(color, TUI_MUTED, row)}`)
    }
    lines.push('│')
  }
  if (end < input.items.length) {
    lines.push(`│ ${paint(color, TUI_MUTED, `↓ ${input.items.length - end} below`)}`)
  }
  hintRows.forEach((row, index) => {
    const edge = index === 0 ? '└' : ' '
    lines.push(`${edge} ${paint(color, TUI_MUTED, row)}`)
  })
  return `${lines.join('\n')}\n`
}

export function formatMenuPanel(input: {
  title: string
  items: readonly SettingsMenuRow[]
  hints?: string
  meta?: string
  width?: number
  color?: boolean
}): string {
  return formatSelectPanel({
    title: input.title,
    items: input.items,
    width: input.width,
    color: input.color,
    hints: input.hints ?? 'type a number, then enter   empty line cancels',
  })
}

export function formatPromptPanel(title: string, color: boolean, width = 72, secret = false): string {
  const inner = Math.max(40, Math.min(width, 100)) - 2
  return [
    formatHeader(title, secret ? 'secret' : 'input', inner, color),
    `│ ${paint(color, TUI_MUTED, clip(secret ? 'Enter a secret. Input is masked in interactive terminals.' : 'Type a value or paste it here.', inner - 2))} │`,
    formatFooter('enter submit  ·  empty cancel', inner, color),
    '',
  ].join('\n')
}

export function formatNote(message: string, color: boolean): string {
  return `${paint(color, TUI_GREEN, '●')} ${paint(color, TUI_FG, message)}\n`
}

export function formatAuthorBanner(model: string, color: boolean, width = 72, layout: 'full' | 'compact' = 'full', repo = ''): string {
  const size = Math.max(8, Math.min(120, width - 1))
  const brand = paint(color, TUI_RED + TUI_BOLD, '◈  CRITIQUECODE')
  const muted = (s: string) => paint(color, TUI_MUTED, s)
  const project = repo ? '  /  ' + repo.replace(/[\x00-\x1f\x7f-\x9f]/g, '') : ''
  const lines = [
    '  ' + brand + paint(color, TUI_BOLD, project) + muted('  ·  author agent'),
    '  ' + paint(color, TUI_CYAN, model.replace(/[\x00-\x1f\x7f-\x9f]/g, '')),
  ]
  if (layout === 'full') {
    lines.push(muted(size >= 60
      ? '  /help commands    /review changes    /status session'
      : '  /help   /review   /status'))
  }
  return '\n' + lines.map(line => clip(line, size)).join('\n') + '\n'
}

export type AuthorLiveEvent = {
  type: 'reasoning_delta' | 'tool_started' | 'tool_completed' | 'text_delta' | 'session_failed'
  text?: string
  tool_name?: string
  tool_call_id?: string
  tool_action?: string
  detail?: string
  duration_ms?: number
  error?: string
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const

const TOOL_LABELS: Record<string, string> = {
  critique_write_file: 'write',
  critique_read_source: 'read',
  critique_check: 'check',
  critique_run: 'run',
  critique_cli: 'cli',
  critique_task: 'task',
  critique_workspace: 'workspace',
}

function toolLabel(name: string | undefined): string {
  const raw = name?.trim() || 'tool'
  return TOOL_LABELS[raw] ?? raw.replace(/^critique_/, '').replaceAll('_', ' ')
}

export class AuthorActivityPrinter {
  readonly #write: (chunk: string) => void
  #color: boolean
  #failed = false
  readonly #tty: boolean
  #spinning = false
  #frame = 0
  #timer: ReturnType<typeof setInterval> | undefined
  #status = 'working'
  #text = false
  #pendingNewline = false
  #mutedDump = false
  #committed = false
  #trail: string[] = []
  #markdown = ''
  #openLine = false
  #startedAt = 0
  #thinking = ''
  #columns: () => number
  #turn = 0
  #operations: Array<{ id?: string; name?: string; label: string; state: 'running' | 'completed' | 'failed' | 'stopped' }> = []
  #history: Array<{ thread: string; text: string }> = []
  #thread = 'default'
  readonly #showThinking: boolean

  constructor(input: {
    write: (chunk: string) => void
    color: boolean
    tty: boolean
    columns?: () => number
    /** Stream raw reasoning into scrollback (default: status only). */
    show_thinking?: boolean
  }) {
    this.#write = input.write
    this.#color = input.color
    this.#tty = input.tty
    this.#columns = input.columns ?? (() => 100)
    this.#showThinking = input.show_thinking ?? process.env.CRITIQUE_CODE_SHOW_THINKING === '1'
  }

  setColor(enabled: boolean) { this.#color = enabled }

  startTurn(thread = 'default'): void {
    this.#failed = false
    this.#thread = thread
    this.#stopSpinner()
    this.#status = 'working'
    this.#turn += 1
    this.#operations = []
    this.#text = false
    this.#pendingNewline = false
    this.#mutedDump = false
    this.#committed = false
    this.#trail = []
    this.#markdown = ''
    this.#thinking = ''
    this.#startedAt = Date.now()
    this.#openLine = false
    if (!this.#tty) return
    if (process.env.PI_PROGRAM_STATUS !== '0') this.#write(formatProgramStatus('working', 'CritiqueCode'))
    this.#spinning = true
    this.#timer = setInterval(() => this.#tick(), 80)
    this.#timer.unref()
    this.#tick()
  }

  handle(event: AuthorLiveEvent): void {
    if (event.type === 'reasoning_delta' && event.text) {
      if (this.#muteIfDump(event.text)) return
      if (this.#tty && !this.#showThinking) {
        this.#live('Thinking…')
        return
      }
      if (this.#tty) {
        this.#stopSpinner()
        this.#thinking += event.text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
        const newline = this.#thinking.lastIndexOf('\n')
        if (newline >= 0) {
          this.#clearOpenLine()
          this.#write(paint(this.#color, TUI_DIM, this.#thinking.slice(0, newline + 1)))
          this.#thinking = this.#thinking.slice(newline + 1)
        }
        if (this.#thinking) {
          this.#write(`\r\x1b[2K${paint(this.#color, TUI_DIM, clip(this.#thinking, this.#width() - 2))}`)
          this.#openLine = true
        }
        return
      }
      this.#live('thinking')
      return
    }
    if (event.type === 'tool_started') {
      this.#finishThinking()
      const label = this.#toolLine(event)
      if (this.#operations.length < 1000) this.#operations.push({ id: event.tool_call_id, name: event.tool_name, label, state: 'running' })
      this.#live(label)
      return
    }
    if (event.type === 'tool_completed') {
      const operation = this.#operations.find((item) => item.state === 'running' && (event.tool_call_id ? item.id === event.tool_call_id : item.name === event.tool_name))
      const baseLine = operation?.label ?? this.#toolLine(event)
      const timing = typeof event.duration_ms === 'number' && event.duration_ms > 0 ? ` (${event.duration_ms}ms)` : ''
      const line = `${baseLine}${timing}`
      if (operation) operation.state = event.error ? 'failed' : 'completed'
      else if (this.#operations.length < 1000) this.#operations.push({ id: event.tool_call_id, name: event.tool_name, label: line, state: event.error ? 'failed' : 'completed' })
      if (this.#trail.at(-1) !== line) this.#trail.push(line)
      this.#status = line
      if (this.#tty && (event.error || /write|patch|check|run|edit|rename/i.test(event.tool_name ?? ''))) {
        this.#stopSpinner()
        this.#clearOpenLine()
        const icon = event.error ? paint(this.#color, TUI_RED, '✗') : paint(this.#color, TUI_GREEN, '✓')
        const suffix = event.error ? ` · ${clip(event.error, 80)}` : ''
        this.#write(`  ${icon} ${paint(this.#color, TUI_MUTED, clip(`${line}${suffix}`, this.#width() - 6))}\n`)
      }
      this.#live(line)
      return
    }
    if (event.type === 'text_delta' && event.text) {
      this.#finishThinking()
      if (this.#muteIfDump(event.text)) return
      this.#commitTrail()
      if (!this.#text) {
        this.#break()
        this.#text = true
      }
      this.#writeMarkdown(event.text)
      return
    }
    if (event.type === 'session_failed') {
      if (this.#failed) return
      this.#clearOpenLine()
      this.#failed = true
      this.#commitTrail()
      this.#write(`${this.#tag(TUI_RED, 'error')} ${humanizeCritiqueCodeWebError(event.error ?? 'session failed', { surface: 'cli' })}\n`)
      this.#pendingNewline = false
      if (this.#tty) this.#write(formatProgramStatus('failed'))
    }
  }

  endTurn(): void {
    this.#finishThinking()
    this.#commitTrail()
    if (this.#markdown) {
      this.#clearOpenLine()
      const rendered = renderCritiqueCodeTuiMarkdown(this.#markdown, this.#color, this.#width())
      if (rendered) this.#write(`${rendered}\n`)
      this.#markdown = ''
      this.#pendingNewline = false
    } else if (this.#pendingNewline || this.#text) {
      this.#write('\n')
      this.#pendingNewline = false
    }
    this.#text = false
    this.#mutedDump = false
    this.#openLine = false
    if (this.#operations.length) {
      for (const operation of this.#operations) if (operation.state === 'running') operation.state = 'stopped'
      this.#history.push({ thread: this.#thread, text: `Message ${this.#turn} · ${this.#operations.length} operations\n${this.#operations.map((item) => `  ${item.state === 'completed' ? '✓' : item.state === 'failed' ? '!' : '○'} ${item.label} · ${item.state}`).join('\n')}` })
      if (this.#history.length > 20) this.#history.shift()
    }
    if (this.#tty && !this.#failed && process.env.PI_PROGRAM_STATUS !== '0') this.#write(formatProgramStatus('done'))
  }

  history(thread = 'default'): string {
    const rows = this.#history.filter((entry) => entry.thread === thread)
    return rows.length ? `${rows.map((entry) => entry.text).join('\n\n')}\n` : 'No tool activity yet.\n'
  }

  #finishThinking(): void {
    if (!this.#thinking) return
    if (this.#tty && !this.#showThinking) {
      // Compact mode never committed reasoning to scrollback; drop it.
      this.#thinking = ''
      return
    }
    this.#clearOpenLine()
    this.#write(`${paint(this.#color, TUI_DIM, this.#thinking)}\n`)
    this.#thinking = ''
  }

  #writeMarkdown(chunk: string): void {
    this.#markdown += chunk
    const { flush, rest } = takeCompleteTuiMarkdown(this.#markdown)
    this.#markdown = rest
    if (flush) {
      this.#clearOpenLine()
      const rendered = renderCritiqueCodeTuiMarkdown(flush.replace(/\n$/, ''), this.#color, this.#width())
      if (rendered) this.#write(`${rendered}\n`)
      this.#pendingNewline = false
    }
    if (this.#tty && rest && !rest.startsWith('```')) {
      const rendered = renderCritiqueCodeTuiMarkdown(rest, this.#color, this.#width())
      const width = this.#width()
      const widestLine = Math.max(0, ...stripAnsi(rendered).split('\n').map((line) => visibleWidth(line)))
      if (widestLine > width) {
        // A live-rewritten line wider than the terminal wraps, and the
        // next `\r\x1b[2K` would clear only its last visual row, leaving
        // ghost lines in scrollback. Flush the tail wrapped instead and
        // start the stream fresh after it.
        this.#clearOpenLine()
        const wrapped = stripAnsi(rendered).split('\n').flatMap((line) => wrapPlain(line, width))
        this.#write(`${wrapped.join('\n')}\n`)
        this.#markdown = ''
        this.#pendingNewline = false
      } else {
        this.#clearOpenLine()
        this.#write(`\r\x1b[2K${rendered}`)
        this.#openLine = true
        this.#pendingNewline = true
      }
    } else if (!this.#tty) {
      this.#pendingNewline = Boolean(rest)
    }
  }

  #clearOpenLine(): void {
    if (!this.#openLine) return
    this.#write('\r\x1b[2K')
    this.#openLine = false
  }

  #toolLine(event: AuthorLiveEvent): string {
    const label = event.tool_action ? toolLabel(event.tool_action) : toolLabel(event.tool_name)
    const target = event.detail?.trim()
    return (target ? `${label} ${target}` : label).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
  }

  #live(label: string): void {
    if (!this.#tty) return
    const repeated = this.#spinning && this.#status === label
    this.#status = label
    if (!this.#spinning) {
      this.#spinning = true
      this.#timer = setInterval(() => this.#tick(), 80)
      this.#timer.unref()
    }
    if (!repeated) this.#tick()
  }

  #commitTrail(): void {
    this.#stopSpinner()
    if (this.#committed) return
    this.#committed = true
    const items = this.#trail.length > 0 ? this.#trail : this.#operations.map(op => op.label)
    if (items.length === 0) return
    const summary = this.#tty && this.#operations.length ? `${this.#operations.length} operations · /logs for history` : clip(items.join(' · '), this.#width() - 4)
    this.#write(`  ${paint(this.#color, `${TUI_BOLD}${TUI_MUTED}`, '▸')} ${paint(this.#color, TUI_MUTED, summary)}\n`)
    this.#pendingNewline = false
  }

  #muteIfDump(text: string): boolean {
    if (this.#mutedDump) return true
    if (!/"code"\s*:\s*"invalid_type"|unrecognized_keys|"path"\s*:\s*\[\s*"hypotheses"|author-review-handoff/.test(text)) {
      return false
    }
    this.#mutedDump = true
    this.#commitTrail()
    this.#write(`${this.#tag(TUI_MUTED, 'json')}  ${paint(this.#color, TUI_MUTED, 'hidden schema dump')}\n`)
    this.#pendingNewline = false
    return true
  }

  #tag(code: string, label: string): string {
    return `  ${paint(this.#color, `${TUI_BOLD}${code}`, label)}`
  }

  #break(): void {
    if (this.#pendingNewline) this.#write('\n')
    this.#pendingNewline = false
  }

  #width(): number {
    const width = this.#columns()
    return Number.isFinite(width) ? Math.max(20, Math.floor(width)) : 100
  }

  #tick(): void {
    if (!this.#spinning) return
    const frame = SPINNER_FRAMES[this.#frame % SPINNER_FRAMES.length]
    this.#frame += 1
    const elapsed = Math.max(0, Math.floor((Date.now() - this.#startedAt) / 1000))
    const timing = elapsed >= 60 ? `${Math.floor(elapsed / 60)}m ${elapsed % 60}s` : `${elapsed}s`
    this.#write(`\r\x1b[2K  ${paint(this.#color, TUI_CYAN, frame)} ${paint(this.#color, TUI_MUTED, clip(this.#status, this.#width() - timing.length - 9))} ${paint(this.#color, TUI_DIM, `· ${timing}`)}`)
  }

  #stopSpinner(): void {
    if (this.#timer) {
      clearInterval(this.#timer)
      this.#timer = undefined
    }
    if (!this.#spinning) return
    this.#spinning = false
    this.#write('\r\x1b[2K')
  }
}

export const SELECT_LIST_THEME = {
  selectedPrefix: (text: string) => `${TUI_INVERSE}${TUI_FG}${text}${TUI_RESET}`,
  selectedText: (text: string) => `${TUI_INVERSE}${TUI_BOLD}${TUI_FG}${text}${TUI_RESET}`,
  description: (text: string) => `${TUI_MUTED}${text}${TUI_RESET}`,
  scrollInfo: (text: string) => `${TUI_MUTED}${text}${TUI_RESET}`,
  noMatch: (text: string) => `${TUI_RED}${text}${TUI_RESET}`,
}

export const SETTINGS_LIST_THEME = {
  label: (text: string, selected: boolean) => (
    selected ? `${TUI_INVERSE}${TUI_BOLD}${TUI_FG}${text}${TUI_RESET}` : `${TUI_FG}${text}${TUI_RESET}`
  ),
  value: (text: string, selected: boolean) => (
    selected ? `${TUI_INVERSE}${TUI_FG}${text}${TUI_RESET}` : `${TUI_MUTED}${text}${TUI_RESET}`
  ),
  description: (text: string) => `${TUI_MUTED}${text}${TUI_RESET}`,
  cursor: `${TUI_RED}▸ ${TUI_RESET}`,
  hint: (text: string) => `${TUI_MUTED}${text}${TUI_RESET}`,
}

export function numberedSelectItems<T extends SettingsMenuRow>(items: readonly T[]): T[] {
  let n = 1
  return items.map((item) => {
    if (item.value === 'back' || item.value === 'done') {
      return { ...item, label: ` 0  ${item.label}` }
    }
    const index = String(n++)
    return { ...item, label: `${index.padStart(2, ' ')}  ${item.label}` }
  })
}
