const SAMPLE_RATE = 16_000

function readChunkId(buffer: Buffer, offset: number) {
  return buffer.toString('ascii', offset, offset + 4)
}

/**
 * Duration of a PCM WAV. Supports standard RIFF fmt/data chunks.
 */
export function wavDurationSeconds(wav: Buffer): number {
  if (wav.length < 44) throw new Error('Audio is too short to be a WAV file.')
  if (readChunkId(wav, 0) !== 'RIFF' || readChunkId(wav, 8) !== 'WAVE') {
    throw new Error('Audio is not a RIFF WAVE file.')
  }
  let offset = 12
  let sampleRate = SAMPLE_RATE
  let channels = 1
  let bitsPerSample = 16
  let dataBytes = 0
  while (offset + 8 <= wav.length) {
    const id = readChunkId(wav, offset)
    const size = wav.readUInt32LE(offset + 4)
    const start = offset + 8
    if (id === 'fmt ' && size >= 16 && start + 16 <= wav.length) {
      channels = wav.readUInt16LE(start + 2)
      sampleRate = wav.readUInt32LE(start + 4)
      bitsPerSample = wav.readUInt16LE(start + 14)
    }
    if (id === 'data') {
      dataBytes = Math.min(size, Math.max(0, wav.length - start))
      break
    }
    offset = start + size + (size % 2)
  }
  if (dataBytes <= 0 || sampleRate <= 0 || channels <= 0 || bitsPerSample <= 0) {
    throw new Error('WAV file is missing PCM data.')
  }
  const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8)
  return dataBytes / bytesPerSecond
}

export function encodePcm16MonoWav(pcm: Buffer, sampleRate = SAMPLE_RATE): Buffer {
  const header = Buffer.alloc(44)
  const dataSize = pcm.length
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataSize, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(dataSize, 40)
  return Buffer.concat([header, pcm])
}
