/**
 * Minimal protobuf wire decoder for SCIP indexes (and an encoder used only
 * to build test fixtures). Supports the wire types SCIP uses: varint,
 * 64-bit, length-delimited and 32-bit. Unknown fields are skipped, as a
 * forward-compatible reader should.
 */

export type ProtoField = {
  field: number
  wire: 0 | 1 | 2 | 5
  /** Varint value for wire 0; raw bytes for wire 2; otherwise raw bytes. */
  value: number | Uint8Array
}

function readVarint(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let result = 0
  let shift = 0
  let pos = offset
  for (;;) {
    if (pos >= bytes.length) throw new Error('Truncated protobuf varint.')
    const byte = bytes[pos++]!
    result += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) break
    shift += 7
    if (shift > 63) throw new Error('Protobuf varint is too long.')
  }
  return { value: result, next: pos }
}

export function decodeProtoFields(bytes: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = []
  let pos = 0
  while (pos < bytes.length) {
    const { value: tag, next } = readVarint(bytes, pos)
    pos = next
    const field = Math.floor(tag / 8)
    const wire = (tag % 8) as ProtoField['wire']
    if (field < 1) throw new Error('Invalid protobuf field number 0.')
    if (wire === 0) {
      const { value, next: after } = readVarint(bytes, pos)
      pos = after
      fields.push({ field, wire, value })
    } else if (wire === 1) {
      if (pos + 8 > bytes.length) throw new Error('Truncated protobuf 64-bit field.')
      fields.push({ field, wire, value: bytes.slice(pos, pos + 8) })
      pos += 8
    } else if (wire === 2) {
      const { value: length, next: after } = readVarint(bytes, pos)
      pos = after
      if (length < 0 || pos + length > bytes.length) throw new Error('Truncated protobuf length-delimited field.')
      fields.push({ field, wire, value: bytes.slice(pos, pos + length) })
      pos += length
    } else if (wire === 5) {
      if (pos + 4 > bytes.length) throw new Error('Truncated protobuf 32-bit field.')
      fields.push({ field, wire, value: bytes.slice(pos, pos + 4) })
      pos += 4
    } else {
      throw new Error(`Unsupported protobuf wire type ${wire}.`)
    }
  }
  return fields
}

export function protoString(value: ProtoField['value']): string {
  if (!(value instanceof Uint8Array)) throw new Error('Expected a length-delimited protobuf field.')
  return new TextDecoder().decode(value)
}

export function protoBytes(value: ProtoField['value']): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new Error('Expected a length-delimited protobuf field.')
  return value
}

/** Decode a packed repeated int32 field (and tolerate unpacked varints). */
export function protoPackedInt32s(fields: readonly ProtoField[], fieldNumber: number): number[] {
  const out: number[] = []
  for (const field of fields) {
    if (field.field !== fieldNumber) continue
    if (field.wire === 0 && typeof field.value === 'number') {
      out.push(field.value > 0x7fff_ffff ? field.value - 0x1_0000_0000 : field.value)
    } else if (field.wire === 2 && field.value instanceof Uint8Array) {
      let pos = 0
      while (pos < field.value.length) {
        const { value, next } = readVarint(field.value, pos)
        pos = next
        out.push(value > 0x7fff_ffff ? value - 0x1_0000_0000 : value)
      }
    }
  }
  return out
}

// --- Encoder (test fixtures + internal round-trip checks only) ---

export function encodeVarint(value: number): Uint8Array {
  const bytes: number[] = []
  let remaining = value >>> 0
  do {
    let byte = remaining & 0x7f
    remaining >>>= 7
    if (remaining) byte |= 0x80
    bytes.push(byte)
  } while (remaining)
  return Uint8Array.from(bytes)
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) { out.set(part, offset); offset += part.length }
  return out
}

export function encodeVarintField(field: number, value: number): Uint8Array {
  return concat([encodeVarint(field * 8), encodeVarint(value)])
}

export function encodeBytesField(field: number, bytes: Uint8Array): Uint8Array {
  return concat([encodeVarint(field * 8 + 2), encodeVarint(bytes.length), bytes])
}

export function encodeStringField(field: number, value: string): Uint8Array {
  return encodeBytesField(field, new TextEncoder().encode(value))
}

export function encodePackedInt32Field(field: number, values: readonly number[]): Uint8Array {
  const parts = values.map((value) => encodeVarint(value < 0 ? value + 0x1_0000_0000 : value))
  return encodeBytesField(field, concat(parts))
}
