import { humanizeCritiqueCodeWebError } from './critique-code-web-ui.ts'
import { renderCritiqueCodeTuiMarkdown, takeCompleteTuiMarkdown } from './critique-code-tui-markdown.ts'

export const TUI_RESET = '\x1b[0m'
export const TUI_BOLD = '\x1b[1m'
export const TUI_DIM = '\x1b[2m'
export const TUI_ITALIC = '\x1b[3m'
export const TUI_INVERSE = '\x1b[7m'
export const TUI_RED = '\x1b[38;2;230;25;25m'
export const TUI_FG = '\x1b[38;2;234;234;234m'
export const TUI_MUTED = '\x1b[38;2;142;142;142m'
export const TUI_GREEN = '\x1b[38;2;74;246;38m'
export const TUI_CYAN = '\x1b[38;2;88;196;255m'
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
  return text.replace(/\x1b\[[0-9;]*m/g, '').length
}

function padRow(left: string, right: string, innerWidth: number): string {
  const gap = Math.max(1, innerWidth - visibleWidth(left) - visibleWidth(right))
  return `${left}${' '.repeat(gap)}${right}`
}

function clip(text: string, max: number): string {
  if (max <= 0) return ''
  if (visibleWidth(text) <= max) return text
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '')
  if (plain.length <= max) return plain
  if (max <= 1) return '…'
  return `${plain.slice(0, max - 1)}…`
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
      let rest = word
      while (visibleWidth(rest) > max) {
        lines.push(rest.slice(0, max))
        rest = rest.slice(max)
      }
      current = rest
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

export function formatSelectPanel(input: {
  title: string
  items: readonly SettingsMenuRow[]
  selected?: number
  query?: string
  hints?: string
  width?: number
  color?: boolean
}): string {
  const color = input.color === true
  const width = Math.max(48, input.width ?? 80)
  const inner = width - 2
  const selected = input.selected
  const lines = [
    `┌ ${paint(color, `${TUI_BOLD}${TUI_RED}`, 'CRITIQUECODE')}  ${paint(color, `${TUI_BOLD}${TUI_FG}`, input.title.toUpperCase())}`,
    `│`,
  ]
  const query = input.query?.trim()
  if (query) {
    lines.push(`│ ${paint(color, TUI_CYAN, `/${query}`)}`)
    lines.push('│')
  }
  let n = 1
  input.items.forEach((item, index) => {
    const isBack = item.value === 'back' || item.value === 'done'
    const indexLabel = isBack ? '0' : String(n++)
    const active = selected != null && selected >= 0 && index === selected
    const marker = active ? paint(color, `${TUI_BOLD}${TUI_CYAN}`, '▸') : ' '
    const number = paint(color, active ? `${TUI_BOLD}${TUI_FG}` : TUI_MUTED, indexLabel.padStart(2, ' '))
    const label = paint(color, active ? `${TUI_BOLD}${TUI_FG}` : TUI_FG, item.label)
    lines.push(`│ ${marker} ${number}  ${label}`)
    const description = (item.description ?? '').trim()
    if (!description) {
      lines.push('│')
      return
    }
    for (const row of wrapPlain(description, inner - 8)) {
      lines.push(`│      ${paint(color, TUI_MUTED, row)}`)
    }
    lines.push('│')
  })
  const hints = input.hints ?? 'type to filter   ↑↓ move   ⏎ select   esc cancel'
  const hintRows = wrapPlain(hints, inner - 2)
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

export function formatPromptPanel(title: string, color: boolean, width = 72): string {
  const inner = Math.max(40, Math.min(width, 100)) - 2
  return [
    formatHeader(title, 'secret stays local', inner, color),
    `│ ${paint(color, TUI_MUTED, clip('Paste a value. Empty line cancels. Keys are not written to logs.', inner - 2))} │`,
    formatFooter('enter submit  ·  empty cancel', inner, color),
    '',
  ].join('\n')
}

export function formatNote(message: string, color: boolean): string {
  return `${paint(color, TUI_GREEN, '●')} ${paint(color, TUI_FG, message)}\n`
}

export function formatAuthorBanner(model: string, color: boolean, width = 72, layout: 'full' | 'compact' = 'full'): string {
  const inner = Math.max(40, Math.min(width, 120))
  const wordmark = layout === 'compact' || inner < 56
    ? `  ${paintGradient(color, 'CRITIQUECODE')}`
    : CRITIQUE_WORDMARK.map((line) => `  ${paintGradient(color, line)}`).join('\n')
  const modelLine = paint(color, TUI_MUTED, clip(`  ${model}`, inner))
  const commands = paint(color, TUI_MUTED, clip('  /  /help  /review  /critique  /checkpoint  /status  /doctor  /done  /exit', inner))
  const subtitle = `  ${paint(color, `${TUI_BOLD}${TUI_FG}`, 'CODE')}  ${paint(color, TUI_MUTED, 'author agent')}`
  return `${wordmark}\n${subtitle}\n${modelLine}\n${commands}\n\n`
}

export type AuthorLiveEvent = {
  type: 'reasoning_delta' | 'tool_started' | 'tool_completed' | 'text_delta' | 'session_failed'
  text?: string
  tool_name?: string
  tool_call_id?: string
  tool_action?: string
  detail?: string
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

function lerpChannel(from: number, to: number, t: number): number {
  return Math.round(from + (to - from) * t)
}

export function paintGradient(enabled: boolean, text: string): string {
  if (!enabled || !text) return text
  const chars = [...text]
  const last = Math.max(1, chars.length - 1)
  return `${chars.map((character, index) => {
    const t = index / last
    const r = t < 0.5
      ? lerpChannel(230, 88, t * 2)
      : lerpChannel(88, 232, (t - 0.5) * 2)
    const g = t < 0.5
      ? lerpChannel(25, 196, t * 2)
      : lerpChannel(196, 121, (t - 0.5) * 2)
    const b = t < 0.5
      ? lerpChannel(25, 255, t * 2)
      : lerpChannel(255, 249, (t - 0.5) * 2)
    return `\x1b[1m\x1b[38;2;${r};${g};${b}m${character}`
  }).join('')}${TUI_RESET}`
}

const CRITIQUE_WORDMARK = [
  '  ___ ___ ___ _____ ___ ___  _   _ ___',
  ' / __| _ \\_ _|_   _|_ _/ _ \\| | | | __|',
  '| (__|   /| |  | |  | | (_) | |_| | _|',
  ' \\___|_|_\\___| |_| |___\\__\\_\\\\___/|___|',
] as const

export class AuthorActivityPrinter {
  readonly #write: (chunk: string) => void
  readonly #color: boolean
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

  constructor(input: { write: (chunk: string) => void; color: boolean; tty: boolean; columns?: () => number }) {
    this.#write = input.write
    this.#color = input.color
    this.#tty = input.tty
    this.#columns = input.columns ?? (() => 100)
  }

  startTurn(thread = 'default'): void {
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
    this.#spinning = true
    this.#timer = setInterval(() => this.#tick(), 80)
    this.#timer.unref()
    this.#tick()
  }

  handle(event: AuthorLiveEvent): void {
    if (event.type === 'reasoning_delta' && event.text) {
      if (this.#muteIfDump(event.text)) return
      this.#status = 'thinking'
      if (this.#tty) {
        this.#stopSpinner()
        this.#thinking += event.text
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
      this.#live(this.#status)
      return
    }
    if (event.type === 'tool_started') {
      this.#finishThinking()
      this.#status = this.#toolLine(event)
      if (this.#operations.length < 1000) this.#operations.push({ id: event.tool_call_id, name: event.tool_name, label: this.#status, state: 'running' })
      this.#live(this.#status)
      return
    }
    if (event.type === 'tool_completed') {
      const operation = this.#operations.find((item) => item.state === 'running' && (event.tool_call_id ? item.id === event.tool_call_id : item.name === event.tool_name))
      const line = operation?.label ?? this.#toolLine(event)
      if (operation) operation.state = event.error ? 'failed' : 'completed'
      else if (this.#operations.length < 1000) this.#operations.push({ id: event.tool_call_id, name: event.tool_name, label: line, state: event.error ? 'failed' : 'completed' })
      if (this.#trail.at(-1) !== line) this.#trail.push(line)
      this.#status = line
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
      this.#commitTrail()
      this.#write(`${this.#tag(TUI_RED, 'error')} ${humanizeCritiqueCodeWebError(event.error ?? 'session failed')}\n`)
      this.#pendingNewline = false
    }
  }

  endTurn(): void {
    this.#finishThinking()
    this.#commitTrail()
    if (this.#markdown) {
      this.#clearOpenLine()
      const rendered = renderCritiqueCodeTuiMarkdown(this.#markdown, this.#color)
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
  }

  history(thread = 'default'): string {
    const rows = this.#history.filter((entry) => entry.thread === thread)
    return rows.length ? `${rows.map((entry) => entry.text).join('\n\n')}\n` : 'No tool activity yet.\n'
  }

  #finishThinking(): void {
    if (!this.#thinking) return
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
      const rendered = renderCritiqueCodeTuiMarkdown(flush.replace(/\n$/, ''), this.#color)
      if (rendered) this.#write(`${rendered}\n`)
      this.#pendingNewline = false
    }
    if (this.#tty && rest && !rest.startsWith('```')) {
      this.#clearOpenLine()
      this.#write(`\r\x1b[2K${renderCritiqueCodeTuiMarkdown(rest, this.#color)}`)
      this.#openLine = true
      this.#pendingNewline = true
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
    this.#status = label
    if (!this.#spinning) {
      this.#spinning = true
      this.#timer = setInterval(() => this.#tick(), 80)
      this.#timer.unref()
    }
    this.#tick()
  }

  #commitTrail(): void {
    this.#stopSpinner()
    if (this.#committed) return
    this.#committed = true
    const items = this.#trail.length > 0 ? this.#trail : this.#status !== 'working' ? [this.#status] : []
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
