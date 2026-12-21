export const CRITIQUE_CODE_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
] as const

export type CritiqueCodeThinkingLevel = (typeof CRITIQUE_CODE_THINKING_LEVELS)[number]

const THINKING_ALIASES: Record<string, CritiqueCodeThinkingLevel> = {
  off: 'off',
  none: 'off',
  0: 'off',
  minimal: 'minimal',
  min: 'minimal',
  low: 'low',
  medium: 'medium',
  med: 'medium',
  mid: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  'x-high': 'xhigh',
  extra: 'xhigh',
  max: 'xhigh',
}

export function parseThinkingLevel(value: unknown): CritiqueCodeThinkingLevel | undefined {
  if (typeof value !== 'string') return undefined
  return THINKING_ALIASES[value.trim().toLowerCase()]
}

export function thinkingLevelLabel(level: CritiqueCodeThinkingLevel): string {
  if (level === 'off') return 'Off'
  if (level === 'xhigh') return 'Extra high'
  return level.slice(0, 1).toUpperCase() + level.slice(1)
}

/** Hosted /code slider range. Off and minimal stay available on the API and TTY. */
export const HOSTED_REASONING_LEVELS = ['low', 'medium', 'high', 'xhigh'] as const

export type HostedReasoningLevel = (typeof HOSTED_REASONING_LEVELS)[number]

const EXTRA_HIGH_REASONING_PREFIXES = ['openai/', 'anthropic/'] as const

export function hostedReasoningLevelsForModel(modelId: string): readonly HostedReasoningLevel[] {
  const id = modelId.replace(/^openrouter\//, '').trim().toLowerCase()
  if (EXTRA_HIGH_REASONING_PREFIXES.some((prefix) => id.startsWith(prefix))) {
    return HOSTED_REASONING_LEVELS
  }
  return ['low', 'medium', 'high']
}

export function clampThinkingLevelForModel(
  level: CritiqueCodeThinkingLevel,
  modelId: string,
): CritiqueCodeThinkingLevel {
  if (level === 'xhigh' && !hostedReasoningLevelsForModel(modelId).includes('xhigh')) {
    return 'high'
  }
  return level
}

export function clampHostedReasoningLevel(
  level: string | undefined,
  modelId: string,
): HostedReasoningLevel {
  const levels = hostedReasoningLevelsForModel(modelId)
  const parsed = parseThinkingLevel(level)
  if (parsed && (levels as readonly string[]).includes(parsed)) {
    return parsed as HostedReasoningLevel
  }
  if (parsed === 'xhigh') return 'high'
  if (parsed === 'off' || parsed === 'minimal') return 'low'
  return 'medium'
}

function clipTranscript(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `…\n${trimmed.slice(trimmed.length - maxChars)}`
}

export function continueAuthorChat(input: {
  prior: string
  reason: string
  prompt: string
  max_chars?: number
}): string {
  const prior = clipTranscript(input.prior, input.max_chars ?? 24_000)
  if (!prior) return input.prompt
  return [
    `Prior conversation in this session (${input.reason}). You are continuing the same chat. Do not re-ask what was already discussed.`,
    '',
    prior,
    '',
    '---',
    'Continue from that context. The user follows.',
    '',
    input.prompt,
  ].join('\n')
}

export type MentionEvent = {
  type: string
  text?: string
}

export function transcriptFromEvents(
  events: readonly MentionEvent[],
  maxChars = 8_000,
): string {
  const parts: string[] = []
  let assistant = ''
  const flushAssistant = () => {
    if (!assistant) return
    parts.push(`Assistant: ${assistant.trim()}`)
    assistant = ''
  }
  for (const event of events) {
    if (event.type === 'user' && event.text?.trim()) {
      flushAssistant()
      parts.push(`User: ${event.text.trim()}`)
      continue
    }
    if (event.type === 'assistant_delta' && event.text) assistant += event.text
  }
  flushAssistant()
  return clipTranscript(parts.join('\n\n'), maxChars)
}

export function formatSessionMention(input: {
  title: string
  events: readonly MentionEvent[]
  max_chars?: number
}): string {
  const body = transcriptFromEvents(input.events, input.max_chars ?? 8_000)
  if (!body) return `Prior chat "${input.title}" has no transcript yet.`
  return `Prior chat "${input.title}":\n${body}`
}
