import assert from 'node:assert/strict'
import test from 'node:test'

import { encodeQrMatrix, renderTerminalQr } from './critique-code-remote-qr.ts'

const BYTE_CAPACITY = [17, 32, 53, 78, 106, 134, 154, 192, 230, 271]

function expectedVersion(text: string): number {
  const length = new TextEncoder().encode(text).length
  for (let version = 1; version <= 10; version++) {
    if (length <= BYTE_CAPACITY[version - 1]) return version
  }
  throw new Error('input exceeds version 10 capacity')
}

function matrixFor(text: string): boolean[][] {
  const matrix = encodeQrMatrix(text)
  assert.ok(matrix, `expected a matrix for ${JSON.stringify(text.slice(0, 32))}`)
  return matrix
}

function assertFinder(matrix: boolean[][], top: number, left: number) {
  for (let dr = 0; dr < 7; dr++) {
    for (let dc = 0; dc < 7; dc++) {
      const onRing = dr === 0 || dr === 6 || dc === 0 || dc === 6
      const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
      assert.equal(
        matrix[top + dr][left + dc],
        onRing || inCore,
        `finder module at (${top + dr}, ${left + dc})`,
      )
    }
  }
}

function assertSeparator(matrix: boolean[][], row: number, col: number) {
  assert.equal(matrix[row][col], false, `separator module at (${row}, ${col}) should be light`)
}

test('short and long URLs use the expected QR version dimensions', () => {
  const cases = [
    'https://critique.sh/connect',
    'https://critique.sh/connect?agent=cag_1234567890abcdef',
    'http://192.168.1.42:7734/?token=abcdefghijklmnopqrstuv',
  ]

  for (const text of cases) {
    const matrix = matrixFor(text)
    const version = expectedVersion(text)
    const expectedSize = 21 + (version - 1) * 4
    assert.equal(matrix.length, expectedSize, `size for ${text}`)
    assert.equal((matrix.length - 21) % 4, 0)
    for (const row of matrix) assert.equal(row.length, expectedSize)
  }

  assert.equal(matrixFor('https://critique.sh/connect').length, 25)
  assert.equal(matrixFor('https://critique.sh/connect?agent=cag_1234567890abcdef').length, 33)
  assert.equal(matrixFor('http://192.168.1.42:7734/?token=abcdefghijklmnopqrstuv').length, 33)
})

test('finder patterns and separators occupy the three corners', () => {
  const matrix = matrixFor('https://critique.sh/connect')
  const size = matrix.length

  assertFinder(matrix, 0, 0)
  assertFinder(matrix, 0, size - 7)
  assertFinder(matrix, size - 7, 0)

  for (let i = 0; i < 8; i++) {
    assertSeparator(matrix, 7, i)
    assertSeparator(matrix, i, 7)
    assertSeparator(matrix, 7, size - 1 - i)
    assertSeparator(matrix, i, size - 8)
    assertSeparator(matrix, size - 8, i)
    assertSeparator(matrix, size - 1 - i, 7)
  }
})

test('timing patterns alternate between dark and light on row and column six', () => {
  const matrix = matrixFor('https://critique.sh/connect')
  const size = matrix.length
  for (let i = 8; i < size - 8; i++) {
    assert.equal(matrix[6][i], i % 2 === 0, `timing row at column ${i}`)
    assert.equal(matrix[i][6], i % 2 === 0, `timing column at row ${i}`)
  }
})

test('versions seven through ten include version information blocks', () => {
  const matrix = matrixFor('a'.repeat(150))
  assert.equal(matrix.length, 45)
  // Version info copy one lives in the top-right 3x6 block and copy two in the
  // bottom-left 6x3 block; the blocks are not all light.
  let topRightDark = 0
  for (let row = 0; row < 6; row++) {
    for (let col = matrix.length - 11; col < matrix.length - 8; col++) {
      if (matrix[row][col]) topRightDark++
    }
  }
  assert.ok(topRightDark > 0 && topRightDark < 18)
})

test('encoding is deterministic', () => {
  const text = 'https://critique.sh/connect?agent=cag_1234567890abcdef'
  assert.deepEqual(encodeQrMatrix(text), encodeQrMatrix(text))
})

test('empty and oversized inputs return null', () => {
  assert.equal(encodeQrMatrix(''), null)
  assert.equal(encodeQrMatrix('a'.repeat(272)), null)
  // 136 two-byte characters encode to 272 UTF-8 bytes; 135 encode to 270.
  assert.equal(encodeQrMatrix('é'.repeat(136)), null)
  assert.ok(encodeQrMatrix('é'.repeat(135)))
})

test('the version ten boundary accepts 271 bytes and rejects 272', () => {
  const atLimit = encodeQrMatrix('a'.repeat(271))
  assert.ok(atLimit)
  assert.equal(atLimit.length, 57)
  assert.equal(encodeQrMatrix('a'.repeat(272)), null)
})

test('terminal rendering emits half-block lines with a consistent width', () => {
  const text = 'https://critique.sh/connect'
  const matrix = matrixFor(text)
  const output = renderTerminalQr(text)
  assert.ok(output)

  const lines = output.split('\n')
  const expectedWidth = matrix.length + 4
  assert.ok(lines.length > 1)
  for (const line of lines) {
    assert.equal([...line].length, expectedWidth)
    for (const char of line) {
      assert.ok(char === '█' || char === '▀' || char === '▄' || char === ' ', `unexpected char ${JSON.stringify(char)}`)
    }
  }
})

test('terminal rendering inverts for dark terminals by default and honours invert: false', () => {
  const text = 'https://critique.sh/connect'

  const inverted = renderTerminalQr(text)
  assert.ok(inverted)
  const invertedFirstLine = inverted.split('\n')[0]
  assert.ok([...invertedFirstLine].every((char) => char === '█'), 'quiet zone should be filled when inverted')

  const plain = renderTerminalQr(text, { invert: false })
  assert.ok(plain)
  const plainFirstLine = plain.split('\n')[0]
  assert.ok([...plainFirstLine].every((char) => char === ' '), 'quiet zone should be blank without inversion')
})

test('terminal rendering honours a custom quiet zone and returns null for empty input', () => {
  const text = 'https://critique.sh/connect'
  const matrix = matrixFor(text)

  const tight = renderTerminalQr(text, { quietZone: 0 })
  assert.ok(tight)
  assert.equal([...tight.split('\n')[0]].length, matrix.length)

  const wide = renderTerminalQr(text, { quietZone: 4 })
  assert.ok(wide)
  assert.equal([...wide.split('\n')[0]].length, matrix.length + 8)

  assert.equal(renderTerminalQr(''), null)
})
