// Terminal column math for the CritiqueCode TUI.
//
// `string.length` counts UTF-16 code units: CJK takes two columns but counts
// one, emoji ZWJ sequences count up to eleven, and combining marks count when
// they take no space. Boxes, clipping, and wrapping all measure here instead.

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

let segmenter: Intl.Segmenter | undefined
function graphemes(text: string): Iterable<string> {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return Array.from(segmenter.segment(text), (part) => part.segment)
}

const ZERO_WIDTH = /^(?:\p{Mn}|\p{Me}|\p{Cf}|\p{Cc})+$/u
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}️/u

function wideCodePoint(code: number): boolean {
  return (code >= 0x1100 && code <= 0x115f)
    || (code >= 0x2e80 && code <= 0x303e)
    || (code >= 0x3041 && code <= 0x33ff)
    || (code >= 0x3400 && code <= 0x4dbf)
    || (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0xa000 && code <= 0xa4cf)
    || (code >= 0xac00 && code <= 0xd7a3)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xfe30 && code <= 0xfe4f)
    || (code >= 0xff00 && code <= 0xff60)
    || (code >= 0xffe0 && code <= 0xffe6)
    || (code >= 0x20000 && code <= 0x3fffd)
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '')
}

function graphemeWidth(grapheme: string): number {
  if (grapheme.length === 1) {
    const code = grapheme.charCodeAt(0)
    if (code >= 0x20 && code < 0x7f) return 1
  }
  if (ZERO_WIDTH.test(grapheme)) return 0
  if (EMOJI.test(grapheme)) return 2
  return wideCodePoint(grapheme.codePointAt(0) ?? 0) ? 2 : 1
}

/** Columns the text occupies in a terminal, ignoring ANSI styling. */
export function terminalWidth(text: string): number {
  const plain = stripAnsi(text)
  // Fast path: printable ASCII is one column per character.
  if (/^[\x20-\x7e]*$/.test(plain)) return plain.length
  let width = 0
  for (const grapheme of graphemes(plain)) width += graphemeWidth(grapheme)
  return width
}

/**
 * Plain text cut to at most `max` columns, never splitting a grapheme or a
 * surrogate pair. Styling is dropped when the text has to be cut.
 */
export function clipToWidth(text: string, max: number, ellipsis = '…'): string {
  if (max <= 0) return ''
  if (terminalWidth(text) <= max) return text
  const plain = stripAnsi(text)
  const budget = max - terminalWidth(ellipsis)
  if (budget <= 0) return ellipsis.slice(0, max)
  let used = 0
  let out = ''
  for (const grapheme of graphemes(plain)) {
    const width = graphemeWidth(grapheme)
    if (used + width > budget) break
    out += grapheme
    used += width
  }
  return `${out}${ellipsis}`
}

/** Splits a word longer than `max` columns into column-sized pieces. */
export function splitToWidth(text: string, max: number): string[] {
  const pieces: string[] = []
  let current = ''
  let used = 0
  for (const grapheme of graphemes(stripAnsi(text))) {
    const width = graphemeWidth(grapheme)
    if (used + width > max && current) {
      pieces.push(current)
      current = ''
      used = 0
    }
    current += grapheme
    used += width
  }
  if (current) pieces.push(current)
  return pieces
}
