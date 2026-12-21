/**
 * UTF-8 byte-safe clipping utilities. Never splits a UTF-16 surrogate pair or
 * produces invalid UTF-8 bytes at the boundary.
 */
export function clipUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let bytes = 0
  let end = 0
  while (end < text.length) {
    const codePoint = text.codePointAt(end)!
    const charLen = codePoint > 0xffff ? 2 : 1
    const utf8Len = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (bytes + utf8Len > maxBytes) break
    bytes += utf8Len
    end += charLen
  }
  return text.slice(0, end)
}

/**
 * Keeps both the head (original intent/constraints) and tail (latest turns)
 * within `maxBytes`, inserting an explicit omission marker between them.
 */
export function clipHeadTailUtf8(text: string, maxBytes: number, headRatio = 0.25): string {
  if (maxBytes <= 0 || text.length === 0) return ''
  const totalBytes = Buffer.byteLength(text, 'utf8')
  if (totalBytes <= maxBytes) return text
  const marker = `\n[... ${totalBytes - maxBytes} bytes omitted ...]\n`
  const markerBytes = Buffer.byteLength(marker, 'utf8')
  if (maxBytes <= markerBytes + 16) return clipUtf8(text, maxBytes)
  const budget = maxBytes - markerBytes
  const headBudget = Math.max(1, Math.floor(budget * Math.min(0.5, Math.max(0.1, headRatio))))
  const tailBudget = Math.max(1, budget - headBudget)
  const head = clipUtf8(text, headBudget)

  // Walk backward from the end on code-point boundaries for the tail.
  let tailBytes = 0
  let start = text.length
  while (start > head.length) {
    let step = 1
    if (start >= 2) {
      const low = text.charCodeAt(start - 1)
      const high = text.charCodeAt(start - 2)
      if (low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff) step = 2
    }
    const codePoint = text.codePointAt(start - step)!
    const utf8Len = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (tailBytes + utf8Len > tailBudget) break
    tailBytes += utf8Len
    start -= step
  }
  const tail = text.slice(start)
  const omitted = Math.max(0, totalBytes - Buffer.byteLength(head, 'utf8') - Buffer.byteLength(tail, 'utf8'))
  const finalMarker = `\n[... ${omitted} bytes omitted ...]\n`
  const combined = `${head}${finalMarker}${tail}`
  return Buffer.byteLength(combined, 'utf8') <= maxBytes ? combined : clipUtf8(`${head}${marker}${tail}`, maxBytes)
}
