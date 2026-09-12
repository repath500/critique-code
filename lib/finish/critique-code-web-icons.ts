import { LOBE_MODEL_ICON_SVGS } from './critique-code-web-lobe-svgs.ts'

export type WebModelProvider =
  | 'anthropic'
  | 'critique'
  | 'deepseek'
  | 'google'
  | 'groq'
  | 'kimi'
  | 'meta'
  | 'minimax'
  | 'mistral'
  | 'nvidia'
  | 'openai'
  | 'qwen'
  | 'xai'
  | 'zai'
  | 'other'

export function webModelProvider(modelId: string): WebModelProvider {
  const id = modelId.toLowerCase()
  if (id.includes('claude') || id.includes('anthropic')) return 'anthropic'
  if (id.includes('deepseek')) return 'deepseek'
  if (id.includes('gemini') || id.includes('gemma') || id.includes('google')) return 'google'
  if (id.includes('groq')) return 'groq'
  if (id.includes('kimi') || id.includes('moonshot')) return 'kimi'
  if (id.includes('llama') || id.includes('meta')) return 'meta'
  if (id.includes('minimax')) return 'minimax'
  if (id.includes('mistral') || id.includes('mixtral') || id.includes('codestral')) return 'mistral'
  if (id.includes('nemotron') || id.includes('nvidia')) return 'nvidia'
  if (id.includes('gpt') || id.includes('openai') || id.includes('o3') || id.includes('o4')) return 'openai'
  if (id.includes('qwen') || id.includes('qwq')) return 'qwen'
  if (id.includes('grok') || id.includes('x-ai') || id.includes('xai')) return 'xai'
  if (id.includes('glm') || id.includes('zhipu') || id.includes('/zai')) return 'zai'
  if (id.includes('critique') || id === 'auto' || id.endsWith('/auto')) return 'critique'
  return 'other'
}

export function webModelIconSvg(modelId: string, size = 16): string {
  const provider = webModelProvider(modelId)
  const svg = LOBE_MODEL_ICON_SVGS[provider] ?? LOBE_MODEL_ICON_SVGS.other
  if (size === 16) return svg
  return svg.replace(/width="16"/, `width="${size}"`).replace(/height="16"/, `height="${size}"`)
}

export function webModelIconMap(): Record<string, string> {
  const map: Record<string, string> = {}
  for (const provider of Object.keys(LOBE_MODEL_ICON_SVGS)) {
    map[provider] = LOBE_MODEL_ICON_SVGS[provider]
  }
  return map
}
