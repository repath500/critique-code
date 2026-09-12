import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

export type CritiqueCodePromptImage = {
  mimeType: string
  data: string
  name?: string
}

const MARK_START = '<<<critique-code-images>>>'
const MARK_END = '<<<end>>>'
const MAX_IMAGES = 8
const MAX_BYTES = 6 * 1024 * 1024

export function normalizePromptImageMime(value: string): string | undefined {
  const mime = value.trim().toLowerCase()
  if (mime === 'image/jpg') return 'image/jpeg'
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp' || mime === 'image/gif') return mime
  return undefined
}

export function parseWebPromptImages(input: unknown): CritiqueCodePromptImage[] {
  if (!Array.isArray(input)) return []
  const out: CritiqueCodePromptImage[] = []
  for (const row of input.slice(0, MAX_IMAGES)) {
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    const mime = normalizePromptImageMime(String(rec.mimeType ?? rec.mime ?? rec.type ?? ''))
    const data = String(rec.data ?? rec.b64 ?? '').replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '')
    if (!mime || !data) continue
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length === 0 || bytes.length > MAX_BYTES) continue
    out.push({
      mimeType: mime,
      data: bytes.toString('base64'),
      ...(typeof rec.name === 'string' && rec.name.trim() ? { name: rec.name.trim().slice(0, 80) } : {}),
    })
  }
  return out
}

function extForMime(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg'
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/gif') return 'gif'
  return 'png'
}

export async function writeWebPromptImages(input: {
  home: string
  images: readonly CritiqueCodePromptImage[]
}): Promise<string[]> {
  if (input.images.length === 0) return []
  const dir = join(input.home, 'inbox')
  await mkdir(dir, { recursive: true })
  const paths: string[] = []
  for (const image of input.images) {
    const name = `${Date.now()}-${randomBytes(4).toString('hex')}.${extForMime(image.mimeType)}`
    const path = join(dir, name)
    await writeFile(path, Buffer.from(image.data, 'base64'))
    paths.push(path)
  }
  return paths
}

export function wrapPromptWithImagePaths(text: string, paths: readonly string[]): string {
  if (paths.length === 0) return text
  return `${MARK_START}\n${paths.join('\n')}\n${MARK_END}\n${text}`
}

export function unwrapPromptImagePaths(line: string): { text: string; paths: string[] } {
  if (!line.startsWith(MARK_START)) return { text: line, paths: [] }
  const end = line.indexOf(`\n${MARK_END}\n`)
  if (end < 0) return { text: line, paths: [] }
  const block = line.slice(MARK_START.length + 1, end)
  const paths = block.split('\n').map((item) => item.trim()).filter(Boolean)
  const text = line.slice(end + MARK_END.length + 2)
  return { text, paths }
}

export async function loadPromptImagesFromPaths(paths: readonly string[]): Promise<CritiqueCodePromptImage[]> {
  const images: CritiqueCodePromptImage[] = []
  for (const path of paths.slice(0, MAX_IMAGES)) {
    const bytes = await readFile(path)
    if (bytes.length === 0 || bytes.length > MAX_BYTES) continue
    const lower = path.toLowerCase()
    const mime = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : lower.endsWith('.gif')
          ? 'image/gif'
          : 'image/png'
    images.push({ mimeType: mime, data: bytes.toString('base64') })
  }
  return images
}
