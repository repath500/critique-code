// Zero-dependency QR Code generator for the /connect phone remote.
//
// Byte mode, error-correction level L, QR versions 1 through 10. This covers
// every realistic remote URL (up to 271 UTF-8 bytes) without pulling a QR
// package into the server bundle. The implementation follows ISO/IEC 18004:
// Reed-Solomon over GF(256) with the 0x11d primitive polynomial, finder /
// timing / alignment patterns, BCH format and version information, zigzag data
// placement, and the eight mask patterns scored with the standard penalties.

const ECC_LEVEL_L = 1
const BYTE_MODE = 0b0100

// Byte-mode payload capacity for ECC L, indexed by version - 1.
const BYTE_CAPACITY = [17, 32, 53, 78, 106, 134, 154, 192, 230, 271]

// Total data codewords for ECC L, indexed by version - 1.
const DATA_CODEWORDS = [19, 34, 55, 80, 108, 136, 156, 194, 232, 274]

// Error-correction codewords per block for ECC L, indexed by version - 1.
const ECC_CODEWORDS = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18]

// Data codewords per block for ECC L, indexed by version - 1. A version with
// two block sizes lists the smaller group first (the reference order used when
// interleaving codewords).
const BLOCK_DATA_COUNTS: readonly (readonly number[])[] = [
  [19],
  [34],
  [55],
  [80],
  [108],
  [68, 68],
  [78, 78],
  [97, 97],
  [116, 116],
  [68, 68, 69, 69],
]

// Alignment-pattern centers, indexed by version - 1.
const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
]

type QrBuild = {
  size: number
  modules: boolean[][]
  isFunction: boolean[][]
}

type FormatCell = {
  row: number
  col: number
  bit: number
}

function gfMul(a: number, b: number): number {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = ((z << 1) ^ ((z >>> 7) * 0x11d)) & 0xff
    if ((b >>> i) & 1) z ^= a
  }
  return z & 0xff
}

function gfPow(base: number, exponent: number): number {
  let result = 1
  for (let i = 0; i < exponent; i++) result = gfMul(result, base)
  return result
}

const generatorCache = new Map<number, number[]>()

function rsGenerator(degree: number): number[] {
  const cached = generatorCache.get(degree)
  if (cached) return cached
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const factor = gfPow(2, i)
    const next = new Array<number>(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], factor)
    }
    poly = next
  }
  generatorCache.set(degree, poly)
  return poly
}

function rsRemainder(data: readonly number[], generator: readonly number[]): number[] {
  const degree = generator.length - 1
  const result = new Array<number>(degree).fill(0)
  for (const byte of data) {
    const factor = byte ^ result[0]
    result.shift()
    result.push(0)
    if (factor === 0) continue
    for (let i = 0; i < degree; i++) {
      result[i] ^= gfMul(generator[i + 1], factor)
    }
  }
  return result
}

function chooseVersion(byteLength: number): number | null {
  for (let version = 1; version <= 10; version++) {
    if (byteLength <= BYTE_CAPACITY[version - 1]) return version
  }
  return null
}

function encodeDataCodewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = []
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }

  push(BYTE_MODE, 4)
  push(bytes.length, version <= 9 ? 8 : 16)
  for (const byte of bytes) push(byte, 8)

  const capacityBits = DATA_CODEWORDS[version - 1] * 8
  const terminator = Math.min(4, capacityBits - bits.length)
  for (let i = 0; i < terminator; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const codewords: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0
    for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j]
    codewords.push(value)
  }

  const padBytes = [0xec, 0x11]
  let padIndex = 0
  while (codewords.length < DATA_CODEWORDS[version - 1]) {
    codewords.push(padBytes[padIndex % 2])
    padIndex++
  }
  return codewords
}

function buildCodewords(data: readonly number[], version: number): number[] {
  const blockCounts = BLOCK_DATA_COUNTS[version - 1]
  const generator = rsGenerator(ECC_CODEWORDS[version - 1])

  const dataBlocks: number[][] = []
  const eccBlocks: number[][] = []
  let offset = 0
  for (const count of blockCounts) {
    const block = data.slice(offset, offset + count)
    offset += count
    dataBlocks.push(block)
    eccBlocks.push(rsRemainder(block, generator))
  }

  const maxData = Math.max(...blockCounts)
  const result: number[] = []
  for (let i = 0; i < maxData; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) result.push(block[i])
    }
  }
  const eccCount = ECC_CODEWORDS[version - 1]
  for (let i = 0; i < eccCount; i++) {
    for (const block of eccBlocks) result.push(block[i])
  }
  return result
}

function createBuild(version: number): QrBuild {
  const size = version * 4 + 17
  return {
    size,
    modules: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
    isFunction: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
  }
}

function setFunction(build: QrBuild, row: number, col: number, dark: boolean) {
  if (row < 0 || row >= build.size || col < 0 || col >= build.size) return
  build.modules[row][col] = dark
  build.isFunction[row][col] = true
}

function drawFinder(build: QrBuild, top: number, left: number) {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const row = top + dr
      const col = left + dc
      if (row < 0 || row >= build.size || col < 0 || col >= build.size) continue
      const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
      const ring = inFinder && (dr === 0 || dr === 6 || dc === 0 || dc === 6)
      const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
      setFunction(build, row, col, ring || core)
    }
  }
}

function drawAlignment(build: QrBuild, version: number) {
  const centers = ALIGNMENT_CENTERS[version - 1]
  for (const centerRow of centers) {
    for (const centerCol of centers) {
      if (build.isFunction[centerRow][centerCol]) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFunction(build, centerRow + dr, centerCol + dc, dark)
        }
      }
    }
  }
}

function drawTiming(build: QrBuild) {
  for (let i = 8; i < build.size - 8; i++) {
    const dark = i % 2 === 0
    if (!build.isFunction[6][i]) setFunction(build, 6, i, dark)
    if (!build.isFunction[i][6]) setFunction(build, i, 6, dark)
  }
}

function drawVersionBits(build: QrBuild, version: number) {
  if (version < 7) return
  let remainder = version
  for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25)
  const bits = (version << 12) | remainder
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1
    const a = build.size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    setFunction(build, b, a, dark)
    setFunction(build, a, b, dark)
  }
}

function formatCells(size: number): FormatCell[] {
  const cells: FormatCell[] = []
  for (let i = 0; i <= 5; i++) cells.push({ row: i, col: 8, bit: i })
  cells.push({ row: 7, col: 8, bit: 6 })
  cells.push({ row: 8, col: 8, bit: 7 })
  cells.push({ row: 8, col: 7, bit: 8 })
  for (let i = 9; i < 15; i++) cells.push({ row: 8, col: 14 - i, bit: i })
  for (let i = 0; i < 8; i++) cells.push({ row: 8, col: size - 1 - i, bit: i })
  for (let i = 8; i < 15; i++) cells.push({ row: size - 15 + i, col: 8, bit: i })
  return cells
}

function reserveFormatAreas(build: QrBuild) {
  for (const cell of formatCells(build.size)) {
    build.isFunction[cell.row][cell.col] = true
    build.modules[cell.row][cell.col] = false
  }
  setFunction(build, build.size - 8, 8, true)
}

function formatBits(mask: number): number {
  const data = (ECC_LEVEL_L << 3) | mask
  let remainder = data
  for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537)
  return ((data << 10) | remainder) ^ 0x5412
}

function writeFormatBits(modules: boolean[][], size: number, mask: number) {
  const bits = formatBits(mask)
  for (const cell of formatCells(size)) {
    modules[cell.row][cell.col] = ((bits >>> cell.bit) & 1) === 1
  }
  modules[size - 8][8] = true
}

function placeData(build: QrBuild, codewords: readonly number[]) {
  const { size } = build
  const totalBits = codewords.length * 8
  let bitIndex = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let offset = 0; offset < 2; offset++) {
        const col = right - offset
        const upward = ((right + 1) & 2) === 0
        const row = upward ? size - 1 - vert : vert
        if (build.isFunction[row][col]) continue
        let dark = false
        if (bitIndex < totalBits) {
          dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1
        }
        build.modules[row][col] = dark
        bitIndex++
      }
    }
  }
}

function maskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0
    case 1:
      return row % 2 === 0
    case 2:
      return col % 3 === 0
    case 3:
      return (row + col) % 3 === 0
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
    default:
      return false
  }
}

function applyMask(
  modules: readonly boolean[][],
  isFunction: readonly boolean[][],
  size: number,
  mask: number,
): boolean[][] {
  const next = modules.map((row) => row.slice())
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!isFunction[row][col] && maskBit(mask, row, col)) {
        next[row][col] = !next[row][col]
      }
    }
  }
  return next
}

function penalty(modules: readonly boolean[][], size: number): number {
  let score = 0

  for (let row = 0; row < size; row++) {
    let run = 1
    for (let col = 1; col < size; col++) {
      if (modules[row][col] === modules[row][col - 1]) {
        run++
      } else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    if (run >= 5) score += 3 + (run - 5)
  }

  for (let col = 0; col < size; col++) {
    let run = 1
    for (let row = 1; row < size; row++) {
      if (modules[row][col] === modules[row - 1][col]) {
        run++
      } else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    if (run >= 5) score += 3 + (run - 5)
  }

  for (let row = 0; row < size - 1; row++) {
    for (let col = 0; col < size - 1; col++) {
      const color = modules[row][col]
      if (
        color === modules[row][col + 1] &&
        color === modules[row + 1][col] &&
        color === modules[row + 1][col + 1]
      ) {
        score += 3
      }
    }
  }

  const finderPattern = [true, false, true, true, true, false, true, false, false, false, false]
  const finderPatternReversed = [false, false, false, false, true, false, true, true, true, false, true]
  for (let row = 0; row < size; row++) {
    for (let col = 0; col <= size - 11; col++) {
      let forward = true
      let backward = true
      for (let k = 0; k < 11; k++) {
        const value = modules[row][col + k]
        if (value !== finderPattern[k]) forward = false
        if (value !== finderPatternReversed[k]) backward = false
      }
      if (forward) score += 40
      if (backward) score += 40
    }
  }
  for (let col = 0; col < size; col++) {
    for (let row = 0; row <= size - 11; row++) {
      let forward = true
      let backward = true
      for (let k = 0; k < 11; k++) {
        const value = modules[row + k][col]
        if (value !== finderPattern[k]) forward = false
        if (value !== finderPatternReversed[k]) backward = false
      }
      if (forward) score += 40
      if (backward) score += 40
    }
  }

  let dark = 0
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) if (modules[row][col]) dark++
  }
  const total = size * size
  const percent = (dark * 100) / total
  score += Math.floor(Math.abs(percent - 50) / 5) * 10

  return score
}

function chooseBestMask(build: QrBuild): boolean[][] {
  const { size } = build
  let bestScore = Number.POSITIVE_INFINITY
  let bestModules: boolean[][] = build.modules
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMask(build.modules, build.isFunction, size, mask)
    writeFormatBits(candidate, size, mask)
    const score = penalty(candidate, size)
    if (score < bestScore) {
      bestScore = score
      bestModules = candidate
    }
  }
  return bestModules
}

/**
 * Encode `text` as a QR Code matrix (Byte mode, ECC level L, versions 1-10).
 *
 * Returns a square matrix where `true` marks a dark module and `false` a light
 * module, or `null` when the input is empty or exceeds the version 10 capacity
 * of 271 UTF-8 bytes.
 */
export function encodeQrMatrix(text: string): boolean[][] | null {
  if (text.length === 0) return null
  const bytes = new TextEncoder().encode(text)
  if (bytes.length === 0) return null
  const version = chooseVersion(bytes.length)
  if (version === null) return null

  const data = encodeDataCodewords(bytes, version)
  const codewords = buildCodewords(data, version)

  const build = createBuild(version)
  drawFinder(build, 0, 0)
  drawFinder(build, 0, build.size - 7)
  drawFinder(build, build.size - 7, 0)
  drawAlignment(build, version)
  drawTiming(build)
  drawVersionBits(build, version)
  reserveFormatAreas(build)
  placeData(build, codewords)

  return chooseBestMask(build)
}

function moduleAt(
  matrix: readonly boolean[][],
  quietZone: number,
  row: number,
  col: number,
  size: number,
): boolean {
  const matrixRow = row - quietZone
  const matrixCol = col - quietZone
  if (matrixRow < 0 || matrixRow >= size || matrixCol < 0 || matrixCol >= size) return false
  return matrix[matrixRow][matrixCol]
}

/**
 * Render a QR Code for a terminal using Unicode half-block characters so two
 * module rows fit on each terminal line.
 *
 * By default the code is inverted for dark terminals: light modules (including
 * the quiet zone) are drawn with the foreground block characters, and dark
 * modules fall through to the dark terminal background. Pass `invert: false`
 * for light terminals.
 */
export function renderTerminalQr(
  text: string,
  options: { quietZone?: number; invert?: boolean } = {},
): string | null {
  const matrix = encodeQrMatrix(text)
  if (!matrix) return null

  const quietZone = Math.max(0, Math.floor(options.quietZone ?? 2))
  const invert = options.invert ?? true
  const size = matrix.length
  const paddedHeight = size + quietZone * 2
  const width = size + quietZone * 2

  const lines: string[] = []
  for (let row = 0; row < paddedHeight; row += 2) {
    let line = ''
    for (let col = 0; col < width; col++) {
      const topDark = moduleAt(matrix, quietZone, row, col, size)
      const bottomDark = moduleAt(matrix, quietZone, row + 1, col, size)
      const top = invert ? !topDark : topDark
      const bottom = invert ? !bottomDark : bottomDark
      if (top && bottom) line += '█'
      else if (top) line += '▀'
      else if (bottom) line += '▄'
      else line += ' '
    }
    lines.push(line)
  }
  return lines.join('\n')
}
