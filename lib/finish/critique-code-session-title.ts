import { DEFAULT_OPENROUTER_MODEL_ID } from './critique-code-model-defaults.ts'
import {
  inferenceBaseUrl,
  loadCritiqueCodeRuntimeConfig,
} from './critique-code-runtime-config.ts'

const TITLE_MODEL = DEFAULT_OPENROUTER_MODEL_ID

export function heuristicSessionTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/^\/[a-z].*$/im, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[`*_#>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return 'New session'
  const words = cleaned.split(' ').slice(0, 8)
  const titled = words
    .map((word, index) => {
      const lower = word.toLowerCase().replace(/[^a-z0-9'+-]/g, '')
      if (!lower) return ''
      if (index > 0 && ['a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'in', 'on'].includes(lower)) return lower
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .filter(Boolean)
    .join(' ')
  return titled.slice(0, 48) || 'New session'
}

function extractTitle(text: string): string | undefined {
  const line = text.split('\n').map((row) => row.trim()).find(Boolean)
  if (!line || line.length > 60) return undefined
  if (/https?:\/\//.test(line) || /[{}<>]/.test(line)) return undefined
  return line.replace(/^["']|["']$/g, '').slice(0, 48)
}

async function completeTitle(input: {
  url: string
  key: string
  model: string
  prompt: string
  fetchImpl: typeof fetch
  headers?: Record<string, string>
}): Promise<string | undefined> {
  const response = await input.fetchImpl(input.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${input.key}`,
      ...input.headers,
    },
    body: JSON.stringify({
      model: input.model,
      max_tokens: 24,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: 'Name this coding chat in 3 to 7 words. Return only the title. No quotes.',
        },
        { role: 'user', content: input.prompt.slice(0, 800) },
      ],
    }),
    signal: AbortSignal.timeout(4_000),
  })
  if (!response.ok) return undefined
  const body = await response.json().catch(() => null) as {
    choices?: Array<{ message?: { content?: string } }>
  } | null
  return extractTitle(body?.choices?.[0]?.message?.content ?? '')
}

/** Cheap Flash title. Falls back to a local heuristic if Inference/OpenRouter is unavailable. */
export async function titleCritiqueCodeSession(input: {
  prompt: string
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
}): Promise<string> {
  const fallback = heuristicSessionTitle(input.prompt)
  const fetchImpl = input.fetch ?? fetch
  const env = input.env ?? process.env
  try {
    const config = await loadCritiqueCodeRuntimeConfig(env)
    const critiqueKey = env.CRITIQUE_API_KEY?.trim() || env.CRITIQUE_INFERENCE_API_KEY?.trim() || config.auth.critique?.key
    if (critiqueKey) {
      const named = await completeTitle({
        url: `${inferenceBaseUrl(env)}/chat/completions`,
        key: critiqueKey,
        model: TITLE_MODEL,
        prompt: input.prompt,
        fetchImpl,
      })
      if (named) return named
    }
    const openrouterKey = env.OPENROUTER_API_KEY?.trim() || config.auth.openrouter?.key
    if (openrouterKey) {
      const named = await completeTitle({
        url: 'https://openrouter.ai/api/v1/chat/completions',
        key: openrouterKey,
        model: TITLE_MODEL,
        prompt: input.prompt,
        fetchImpl,
        headers: {
          'HTTP-Referer': 'https://critique.sh',
          'X-Title': 'critique.sh',
        },
      })
      if (named) return named
    }
  } catch {
    // Heuristic title is enough when the cheap model is offline.
  }
  return fallback
}
