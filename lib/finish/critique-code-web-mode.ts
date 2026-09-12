import type { CritiqueCodeAgentMode } from './critique-code-runtime-config.ts'

const MODE_PREFIX: Record<Exclude<CritiqueCodeAgentMode, 'agent'>, string> = {
  plan: 'Plan only. Do not edit files or run mutating commands.\n\n',
  ask: 'Answer questions only. Do not edit files or run commands.\n\n',
  debug: 'Debug systematically. Investigate before changing code.\n\n',
}

export function prefixPromptForMode(mode: CritiqueCodeAgentMode | undefined, text: string): string {
  if (!mode || mode === 'agent') return text
  return `${mode === 'ask' || mode === 'plan' ? '/ask ' : ''}${MODE_PREFIX[mode]}${text}`
}
