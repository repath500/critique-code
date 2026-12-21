import { clipToWidth, splitToWidth, terminalWidth } from './critique-code-tui-width.ts'

const TUI_RESET = '\x1b[0m'
const TUI_BOLD = '\x1b[1m'
const TUI_DIM = '\x1b[2m'
const TUI_ITALIC = '\x1b[3m'
const TUI_FG = '\x1b[38;2;234;234;234m'
const TUI_MUTED = '\x1b[38;2;142;142;142m'
const TUI_CYAN = '\x1b[38;2;88;196;255m'

function paint(enabled: boolean, codes: string, text: string): string {
  if (!enabled || !text) return text
  return `${codes}${text}${TUI_RESET}`
}

function visibleWidth(text: string): number {
  return terminalWidth(text)
}

const FENCE = (index: number) => `\0FENCE${index}\0`
const SLOT = (index: number) => `\0SLOT${index}\0`

export function renderCritiqueCodeTuiMarkdown(source: string, color: boolean, width = 88): string {
  const text = source.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
  if (!text) return ''
  const fences: string[] = []
  const withFences = text.replace(
    /^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm,
    (_match, lang: string, code: string) => {
      fences.push(renderFence(String(lang).trim().split(/\s+/)[0] ?? '', code.replace(/\n$/, ''), color, width))
      return FENCE(fences.length - 1)
    },
  )
  return renderBlocks(withFences, fences, color, width)
}

function renderFence(lang: string, code: string, color: boolean, width: number): string {
  const inner = Math.max(6, Math.min(width, 120) - 4)
  const label = clipPlain(lang ? ` ${lang} ` : ' code ', inner - 3)
  const top = `┌─${label}${'─'.repeat(Math.max(2, inner - visibleWidth(label) - 1))}┐`
  const bottom = `└${'─'.repeat(inner)}┘`
  const body = code.replace(/\t/g, '    ').split('\n').flatMap(line => splitToWidth(line || ' ', inner - 2)).map((clipped) => {
    return `│ ${clipped}${' '.repeat(Math.max(0, inner - 2 - visibleWidth(clipped)))} │`
  })
  return [paint(color, TUI_MUTED, top), ...body.map((row) => paint(color, TUI_FG, row)), paint(color, TUI_MUTED, bottom)].join('\n')
}

function renderBlocks(source: string, fences: readonly string[], color: boolean, width: number): string {
  const lines = source.split('\n')
  const out: string[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const fence = line.match(/^\0FENCE(\d+)\0$/)
    if (fence) {
      out.push(fences[Number(fence[1])] ?? '')
      index += 1
      continue
    }
    if (!line.trim()) {
      if (out.length > 0 && out.at(-1) !== '') out.push('')
      index += 1
      continue
    }
    const heading = line.match(/^(#{1,6})[ \t]+(.+?)\s*$/)
    if (heading) {
      out.push(paint(color, `${TUI_BOLD}${TUI_FG}`, renderInlinePlain(heading[2] ?? '')))
      index += 1
      continue
    }
    if (/^\s*([-*_]{3,})\s*$/.test(line)) {
      out.push(paint(color, TUI_MUTED, '─'.repeat(Math.min(width, 48))))
      index += 1
      continue
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = []
      while (index < lines.length && /^\s*>/.test(lines[index] ?? '')) {
        quote.push((lines[index] ?? '').replace(/^\s*> ?/, ''))
        index += 1
      }
      for (const row of quote) {
        out.push(`${paint(color, TUI_MUTED, '│')} ${renderInline(row, color, TUI_MUTED)}`)
      }
      continue
    }
    if (isUnorderedItem(line) || isOrderedItem(line)) {
      while (index < lines.length && (isUnorderedItem(lines[index] ?? '') || isOrderedItem(lines[index] ?? ''))) {
        const current = lines[index] ?? ''
        const ordered = current.match(/^(\s*)(\d+)\.\s+(.*)$/)
        const unordered = current.match(/^(\s*)[-*+]\s+(.*)$/)
        if (ordered) {
          out.push(`${ordered[1]}${paint(color, TUI_MUTED, `${ordered[2]}.`)} ${renderInline(ordered[3] ?? '', color)}`)
        } else if (unordered) {
          out.push(`${unordered[1]}${paint(color, TUI_CYAN, '•')} ${renderInline(unordered[2] ?? '', color)}`)
        }
        index += 1
      }
      continue
    }
    out.push(renderInline(line, color))
    index += 1
  }
  while (out.length > 0 && out.at(-1) === '') out.pop()
  return out.join('\n')
}

function isUnorderedItem(line: string): boolean {
  return /^\s*[-*+]\s+\S/.test(line)
}

function isOrderedItem(line: string): boolean {
  return /^\s*\d+\.\s+\S/.test(line)
}

export function renderInline(text: string, color: boolean, base = TUI_FG): string {
  const slots: string[] = []
  const protect = (value: string) => {
    slots.push(value)
    return SLOT(slots.length - 1)
  }
  let value = text
  value = value.replace(/`([^`]+)`/g, (_match, code: string) =>
    protect(paint(color, `${TUI_DIM}${TUI_CYAN}`, code)),
  )
  value = value.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_match, label: string, url: string) =>
    protect(`${paint(color, `${TUI_BOLD}${base}`, label)} ${paint(color, TUI_MUTED, url)}`),
  )
  value = value.replace(/\*\*(.+?)\*\*/g, (_match, inner: string) =>
    protect(paint(color, `${TUI_BOLD}${base}`, inner)),
  )
  value = value.replace(/__(.+?)__/g, (_match, inner: string) =>
    protect(paint(color, `${TUI_BOLD}${base}`, inner)),
  )
  value = value.replace(/~~(.+?)~~/g, (_match, inner: string) =>
    protect(paint(color, TUI_DIM, inner)),
  )
  value = value.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, (_match, inner: string) =>
    protect(paint(color, `${TUI_ITALIC}${base}`, inner)),
  )
  return value.split(/(\0SLOT\d+\0)/).map((part) => {
    const slot = part.match(/^\0SLOT(\d+)\0$/)
    if (slot) return slots[Number(slot[1])] ?? ''
    return paint(color, base, part)
  }).join('')
}

function renderInlinePlain(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '$1')
}

function clipPlain(text: string, max: number): string {
  return clipToWidth(text, max)
}

/** Flush closed fences and complete lines; keep an unfinished line or open fence. */
export function takeCompleteTuiMarkdown(pending: string): { flush: string; rest: string } {
  const openAt = pending.startsWith('```') ? 0 : indexOfOpenFence(pending)
  if (openAt >= 0 && !fenceClosed(pending.slice(openAt))) {
    const prefix = pending.slice(0, openAt)
    const lastNl = prefix.lastIndexOf('\n')
    if (lastNl < 0) return { flush: '', rest: pending }
    return { flush: prefix.slice(0, lastNl + 1), rest: pending.slice(lastNl + 1) }
  }
  const lastNl = pending.lastIndexOf('\n')
  if (lastNl < 0) return { flush: '', rest: pending }
  return { flush: pending.slice(0, lastNl + 1), rest: pending.slice(lastNl + 1) }
}

function indexOfOpenFence(pending: string): number {
  const match = pending.match(/\n```[^\n]*\n/)
  return match && match.index != null ? match.index + 1 : -1
}

function fenceClosed(fromFence: string): boolean {
  return /\n```[ \t]*(?:\n|$)/.test(fromFence.slice(3))
}
