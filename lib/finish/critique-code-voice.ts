import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { encodePcm16MonoWav } from '../audio/wav.ts'
import { QWEN3_ASR_PUBLIC_MODEL_ID } from '../inference/qwen3-asr.ts'
import {
  critiqueCodeOpenRouterAttributionHeaders,
} from './critique-code-pi-providers.ts'
import {
  inferenceBaseUrl,
  type CritiqueCodeStoredAuth,
} from './critique-code-runtime-config.ts'

export type CritiqueCodeVoiceCaptureResult =
  | { transcript: string }
  | { error: string }

export type CritiqueCodeVoiceCapture = () => Promise<CritiqueCodeVoiceCaptureResult>

export type VoiceTranscriptionTarget = {
  url: string
  headers: Record<string, string>
  model: string
}

const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1'
const MAX_RECORD_MS = 120_000

export function resolveVoiceTranscriptionTarget(input: {
  env?: NodeJS.ProcessEnv
  auth?: CritiqueCodeStoredAuth
}): VoiceTranscriptionTarget | { error: string } {
  const env = input.env ?? process.env
  const critique = env.CRITIQUE_API_KEY?.trim()
    || env.CRITIQUE_INFERENCE_API_KEY?.trim()
    || input.auth?.critique?.key?.trim()
  if (critique) {
    return {
      url: `${inferenceBaseUrl(env)}/audio/transcriptions`,
      headers: {
        Authorization: `Bearer ${critique}`,
        'Content-Type': 'application/json',
      },
      model: QWEN3_ASR_PUBLIC_MODEL_ID,
    }
  }
  const openrouter = env.OPENROUTER_API_KEY?.trim() || input.auth?.openrouter?.key?.trim()
  if (openrouter) {
    return {
      url: `${OPENROUTER_API_BASE}/audio/transcriptions`,
      headers: {
        Authorization: `Bearer ${openrouter}`,
        'Content-Type': 'application/json',
        ...critiqueCodeOpenRouterAttributionHeaders(),
      },
      model: QWEN3_ASR_PUBLIC_MODEL_ID,
    }
  }
  return {
    error: 'Voice needs Critique Inference (/login) or an OpenRouter key (/keys). ASR uses qwen/qwen3-asr-0.6b.',
  }
}

export async function transcribeCritiqueCodeAudio(input: {
  wav: Buffer
  target: VoiceTranscriptionTarget
  fetch?: typeof fetch
}): Promise<CritiqueCodeVoiceCaptureResult> {
  const http = input.fetch ?? fetch
  const response = await http(input.target.url, {
    method: 'POST',
    headers: input.target.headers,
    body: JSON.stringify({
      model: input.target.model,
      input_audio: {
        data: input.wav.toString('base64'),
        format: 'wav',
      },
    }),
  })
  const payload = (await response.json().catch(() => null)) as {
    text?: string
    transcript?: string
    error?: { message?: string } | string
  } | null
  if (!response.ok) {
    const message = typeof payload?.error === 'string'
      ? payload.error
      : payload?.error && typeof payload.error === 'object'
        ? payload.error.message
        : undefined
    return { error: message?.trim() || `Transcription failed (${response.status}).` }
  }
  const transcript = (payload?.text ?? payload?.transcript ?? '').trim()
  if (!transcript) return { error: 'No speech detected.' }
  return { transcript }
}

function waitForEnter(stdin: NodeJS.ReadableStream): Promise<void> {
  return new Promise((resolve) => {
    const onData = (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (text.includes('\n') || text.includes('\r')) {
        stdin.off('data', onData)
        resolve()
      }
    }
    stdin.on('data', onData)
  })
}

function ffmpegInputArgs(): string[] {
  if (process.platform === 'darwin') return ['-f', 'avfoundation', '-i', ':none:0']
  if (process.platform === 'win32') return ['-f', 'dshow', '-i', 'audio=default']
  return ['-f', 'pulse', '-i', 'default']
}

export type VoiceRecorderCandidate = {
  command: string
  args: string[]
  kind: 'ffmpeg' | 'sox'
}

function requireFfmpegStatic(from: string): string | undefined {
  try {
    const required = createRequire(from)
    const bin = required('ffmpeg-static') as string | null
    if (typeof bin === 'string' && bin && existsSync(bin)) return bin
  } catch {
    // optional dependency
  }
  return undefined
}

/** Bundled ffmpeg from ffmpeg-static (shipped with @critiquedotsh/harness). */
export function resolveBundledFfmpegPath(from = import.meta.url): string | undefined {
  const seen = new Set<string>()
  const bases = [from]
  try {
    let dir = dirname(fileURLToPath(from))
    for (let i = 0; i < 10; i++) {
      const harnessPkg = join(dir, 'packages/critique-code/package.json')
      const pkg = join(dir, 'package.json')
      if (existsSync(harnessPkg)) bases.push(pathToFileURL(harnessPkg).href)
      if (existsSync(pkg)) {
        try {
          const name = JSON.parse(readFileSync(pkg, 'utf8')).name as string
          if (name === '@critiquedotsh/harness' || name === 'critique') {
            bases.push(pathToFileURL(pkg).href)
          }
        } catch {
          // ignore unreadable package.json
        }
      }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {
    // import.meta.url may be unavailable in some bundles
  }
  for (const base of bases) {
    if (seen.has(base)) continue
    seen.add(base)
    const bin = requireFfmpegStatic(base)
    if (bin) return bin
  }
  return undefined
}

export function listVoiceRecorderCandidates(input?: {
  file: string
  ffmpegPath?: string
}): VoiceRecorderCandidate[] {
  const file = input?.file ?? 'clip.wav'
  const ffmpegArgs = ['-hide_banner', '-y', '-loglevel', 'error', ...ffmpegInputArgs(), '-ac', '1', '-ar', '16000', file]
  const recorders: VoiceRecorderCandidate[] = []
  const bundled = input?.ffmpegPath ?? resolveBundledFfmpegPath()
  if (bundled) recorders.push({ command: bundled, args: ffmpegArgs, kind: 'ffmpeg' })
  recorders.push({ command: 'ffmpeg', args: ffmpegArgs, kind: 'ffmpeg' })
  recorders.push({ command: 'sox', args: ['-q', '-d', '-c', '1', '-r', '16000', '-b', '16', file], kind: 'sox' })
  return recorders
}

export async function recordMicrophoneWav(input: {
  stdin?: NodeJS.ReadableStream
  stderr: { write(chunk: string): void }
  spawn?: typeof spawn
  waitForStop?: () => Promise<void>
}): Promise<{ wav: Buffer } | { error: string }> {
  const run = input.spawn ?? spawn
  const dir = await mkdtemp(join(tmpdir(), 'critique-code-voice-'))
  const file = join(dir, 'clip.wav')
  const stop = input.waitForStop ?? (input.stdin ? () => waitForEnter(input.stdin!) : undefined)
  if (!stop) {
    await rm(dir, { recursive: true, force: true })
    return { error: 'Voice recording needs an interactive terminal. Press Enter to stop.' }
  }

  const trySpawn = (command: string, args: string[]) => new Promise<{ wav: Buffer } | { error: string }>((resolve) => {
    const child = run(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
    const timeout = setTimeout(() => child.kill('SIGINT'), MAX_RECORD_MS)
    let settled = false
    const finish = async (_code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      try {
        const wav = await readFile(file)
        if (wav.length >= 44) {
          resolve({ wav })
          return
        }
      } catch {
        // fall through to the process error
      }
      resolve({ error: stderr.trim() || (_code ? `${command} failed to record audio.` : 'Recording was empty. Check the microphone and try again.') })
    }
    child.on('error', (error) => {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code === 'ENOENT') {
        settled = true
        clearTimeout(timeout)
        resolve({ error: 'ENOENT' })
        return
      }
      void finish(1)
    })
    child.on('spawn', () => {
      void stop().then(() => {
        if (!settled) child.kill('SIGINT')
      })
    })
    child.on('close', (code) => { void finish(code) })
  })

  try {
    input.stderr.write('Listening with Qwen3 ASR. Press Enter to send, or wait for silence.\n')
    for (const recorder of listVoiceRecorderCandidates({ file })) {
      const result = await trySpawn(recorder.command, recorder.args)
      if (!('error' in result) || result.error !== 'ENOENT') return result
    }

    return {
      error: 'Voice recorder is missing. Reinstall @critiquedotsh/harness so the bundled ffmpeg (ffmpeg-static) can record the microphone.',
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export function createCritiqueCodeVoiceCapture(input: {
  env?: NodeJS.ProcessEnv
  auth?: CritiqueCodeStoredAuth
  stdin?: NodeJS.ReadableStream
  stderr: { write(chunk: string): void }
  fetch?: typeof fetch
  record?: () => Promise<{ wav: Buffer } | { error: string }>
}): CritiqueCodeVoiceCapture {
  return async () => {
    const target = resolveVoiceTranscriptionTarget({ env: input.env, auth: input.auth })
    if ('error' in target) return target
    const recorded = input.record
      ? await input.record()
      : await recordMicrophoneWav({
        ...(input.stdin ? { stdin: input.stdin } : {}),
        stderr: input.stderr,
      })
    if ('error' in recorded) return recorded
    input.stderr.write('Transcribing with qwen/qwen3-asr-0.6b…\n')
    return transcribeCritiqueCodeAudio({
      wav: recorded.wav,
      target,
      ...(input.fetch ? { fetch: input.fetch } : {}),
    })
  }
}

/** Tiny silent WAV so tests can exercise the client without a microphone. */
export function silentTestWav(durationSeconds = 0.2): Buffer {
  const samples = Math.max(1, Math.floor(16_000 * durationSeconds))
  return encodePcm16MonoWav(Buffer.alloc(samples * 2))
}
