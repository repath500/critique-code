import { filterMenuRows } from './critique-code-slash.ts'
import {
  formatSelectPanel,
  type SettingsMenuRow,
} from './critique-code-tui-theme.ts'

const HIDE_CURSOR = '\x1b[?25l'
const SHOW_CURSOR = '\x1b[?25h'
const CLEAR_DOWN = '\x1b[J'

export type ArrowSelectStream = {
  isTTY?: boolean
  isRaw?: boolean
  columns?: number
  rows?: number
  setRawMode?(mode: boolean): void
  resume?(): void
  pause?(): void
  on(event: 'data' | 'end' | 'close', listener: (chunk: Buffer | string) => void): unknown
  off?(event: 'data' | 'end' | 'close', listener: (chunk: Buffer | string) => void): unknown
  removeListener?(event: 'data' | 'end' | 'close', listener: (chunk: Buffer | string) => void): unknown
}

export type ConsumeKey = {
  key: 'up' | 'down' | 'enter' | 'esc' | 'digit' | 'ignore' | 'char' | 'backspace'
  digit?: string
  char?: string
  rest: string
}

export async function selectWithArrowKeys(input: {
  stdin: ArrowSelectStream
  write: (chunk: string) => void
  title: string
  items: readonly SettingsMenuRow[]
  color: boolean
  columns?: number
  rows?: number
  escTimeoutMs?: number
}): Promise<string | undefined> {
  if (input.items.length === 0) return undefined
  const streamColumns = (input.stdin as { columns?: number }).columns
  const streamRows = (input.stdin as { rows?: number }).rows
  const columns = input.columns ?? streamColumns
  const width = Number.isFinite(columns) && (columns ?? 0) > 0 ? Math.max(12, columns! - 1) : 80
  const rows = input.rows ?? streamRows ?? process.stderr?.rows
  const terminalRows = Number.isFinite(rows) && (rows ?? 0) > 0 ? Math.floor(rows!) : 24
  const escTimeoutMs = Math.max(10, Math.min(input.escTimeoutMs ?? 40, 250))
  let selected = 0
  let query = ''
  let painted = 0
  let filtered = filterMenuRows(input.items, query)
  let previous = query
  const visible = () => {
    if (previous !== query) {
      previous = query
      filtered = filterMenuRows(input.items, query)
    }
    return filtered
  }
  const render = () => {
    const items = visible()
    if (selected >= items.length) selected = Math.max(0, items.length - 1)
    const panel = formatSelectPanel({
      title: input.title,
      items,
      selected,
      query,
      width,
      terminalRows,
      color: input.color,
    })
    const lines = (panel.match(/\n/g) ?? []).length
    if (painted > 0) input.write(`\x1b[${painted}F${CLEAR_DOWN}`)
    input.write(panel)
    painted = lines
  }

  const stdin = input.stdin
  const wasRaw = stdin.isRaw === true
  stdin.setRawMode?.(true)
  stdin.resume?.()
  input.write(HIDE_CURSOR)
  render()

  return await new Promise<string | undefined>((resolve) => {
    let buf = ''
    let done = false
    let escTimer: ReturnType<typeof setTimeout> | undefined
    const clearEscTimer = () => {
      if (!escTimer) return
      clearTimeout(escTimer)
      escTimer = undefined
    }
    // Restores the terminal on every exit path: a key, stdin ending (EOF,
    // closed pipe), or the process exiting mid-menu. Otherwise the shell is
    // left in raw mode with no cursor.
    const restoreOnExit = () => {
      stdin.setRawMode?.(wasRaw)
      input.write(SHOW_CURSOR)
    }
    const onEnd = () => finish(undefined)
    const finish = (value: string | undefined) => {
      if (done) return
      done = true
      clearEscTimer()
      stdin.off?.('data', onData)
      stdin.removeListener?.('data', onData)
      stdin.off?.('end', onEnd)
      stdin.removeListener?.('end', onEnd)
      stdin.off?.('close', onEnd)
      stdin.removeListener?.('close', onEnd)
      process.off('exit', restoreOnExit)
      if (painted) input.write(`\x1b[${painted}F${CLEAR_DOWN}`)
      restoreOnExit()
      resolve(value)
    }
    const onData = (chunk: Buffer | string) => {
      clearEscTimer()
      buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      while (buf.length > 0 && !done) {
        const parsed = consumeKey(buf, { typeToFilter: true })
        if (!parsed) break
        buf = parsed.rest
        const items = visible()
        if (parsed.key === 'ignore') continue
        if (parsed.key === 'char') {
          query += parsed.char ?? ''
          selected = 0
          render()
          continue
        }
        if (parsed.key === 'backspace') {
          if (!query) continue
          query = query.slice(0, -1)
          selected = 0
          render()
          continue
        }
        if (parsed.key === 'up') {
          if (items.length === 0) continue
          selected = (selected + items.length - 1) % items.length
          render()
          continue
        }
        if (parsed.key === 'down') {
          if (items.length === 0) continue
          selected = (selected + 1) % items.length
          render()
          continue
        }
        if (parsed.key === 'enter') {
          finish(items[selected]?.value)
          return
        }
        if (parsed.key === 'esc') {
          const back = input.items.find((item) => item.value === 'back' || item.value === 'done')
          finish(back?.value)
          return
        }
        if (parsed.key === 'digit') {
          if (parsed.digit === '0' && query.length === 0) {
            finish(input.items.find((item) => item.value === 'back' || item.value === 'done')?.value)
            return
          }
        }
      }
      // A lone Esc (or a truncated CSI/SS3 prefix) never completes in
      // consumeKey, so disambiguate with a short timer: if no more bytes
      // arrive within escTimeoutMs it was a real Esc press, not the start
      // of an arrow-key sequence. The timer stays ref'd so the pending
      // promise always settles; finish()/onData clear it.
      const isIncompleteEscape = buf === '\x1b' || buf === '\x1b[' || buf === '\x1bO'
      if (!done && isIncompleteEscape) {
        escTimer = setTimeout(() => {
          escTimer = undefined
          if (!done && (buf === '\x1b' || buf === '\x1b[' || buf === '\x1bO')) {
            buf = ''
            const back = input.items.find((item) => item.value === 'back' || item.value === 'done')
            finish(back?.value)
          }
        }, escTimeoutMs)
      }
    }
    stdin.on('data', onData)
    stdin.on('end', onEnd)
    stdin.on('close', onEnd)
    process.once('exit', restoreOnExit)
  })
}

export function consumeKey(buffer: string, options?: { typeToFilter?: boolean }): ConsumeKey | undefined {
  if (buffer.startsWith('\x1b[A') || buffer.startsWith('\x1bOA')) return { key: 'up', rest: buffer.slice(3) }
  if (buffer.startsWith('\x1b[B') || buffer.startsWith('\x1bOB')) return { key: 'down', rest: buffer.slice(3) }
  if (buffer.startsWith('\x1b[C') || buffer.startsWith('\x1b[D')) return buffer.length < 3 ? undefined : { key: 'ignore', rest: buffer.slice(3) }
  if (buffer.startsWith('\x1b[')) return buffer.length < 3 ? undefined : { key: 'ignore', rest: buffer.slice(3) }
  if (buffer === '\x1b') return undefined
  if (buffer.startsWith('\x1b')) return { key: 'esc', rest: buffer.slice(1) }
  const first = buffer[0]
  if (first === '\x10') return { key: 'up', rest: buffer.slice(1) }
  if (first === '\x0e') return { key: 'down', rest: buffer.slice(1) }
  if (first === '\r' || first === '\n') return { key: 'enter', rest: buffer.slice(1) }
  if (first === '\x03') return { key: 'esc', rest: buffer.slice(1) }
  if (first === '\x7f' || first === '\x08') return { key: 'backspace', rest: buffer.slice(1) }
  if (options?.typeToFilter) {
    if (first && first >= ' ' && first <= '~') return { key: 'char', char: first, rest: buffer.slice(1) }
    return { key: 'ignore', rest: buffer.slice(1) }
  }
  if (first === 'k' || first === 'K' || first === 'p') return { key: 'up', rest: buffer.slice(1) }
  if (first === 'j' || first === 'J' || first === 'n') return { key: 'down', rest: buffer.slice(1) }
  if (first && first >= '0' && first <= '9') return { key: 'digit', digit: first, rest: buffer.slice(1) }
  return { key: 'ignore', rest: buffer.slice(1) }
}

export type ArrowSettingsUi = {
  select(title: string, items: readonly SettingsMenuRow[]): Promise<string | undefined>
  prompt(title: string, options?: { secret?: boolean }): Promise<string | undefined>
  note(message: string): void
}

export function tryCreateArrowSettingsUi(input: {
  stdin: ArrowSelectStream
  stderr: { write(chunk: string): void; columns?: number; rows?: number }
  color: boolean
}): ArrowSettingsUi | undefined {
  if (input.stdin.isTTY !== true || typeof input.stdin.setRawMode !== 'function') return undefined
  return {
    async select(title, items) {
      return selectWithArrowKeys({
        stdin: input.stdin,
        write: (chunk) => input.stderr.write(chunk),
        title,
        items,
        color: input.color,
        columns: input.stderr.columns,
        rows: input.stderr.rows ?? (input.stdin as { rows?: number }).rows,
      })
    },
    async prompt() {
      return undefined
    },
    note(message) {
      input.stderr.write(`${message.endsWith('\n') ? message : `${message}\n`}`)
    },
  }
}
