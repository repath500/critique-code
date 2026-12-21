import type { PiKernelRole } from './pi-check-tool.ts'

export const CODEMODE_AUTHOR_HINT =
  'Use `codemode` to run a JS script that fans out read-only exploration in one turn, e.g. `await Promise.all([tools.critique_read_source(...), tools.critique_workspace(...)])`, and `models.classify()` for typed decisions. `codemode` only calls registered Critique tools and never grants bash or shell access.'

const OFF_VALUES = new Set(['0', 'false', 'off', 'no'])

export function isCritiqueCodeCodemodeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.CRITIQUE_CODE_CODEMODE
  if (raw === undefined) return true
  return !OFF_VALUES.has(raw.trim().toLowerCase())
}

export function resolvePiCodemodeExtension(input: {
  sdk: Record<string, unknown>
  role: PiKernelRole
  prompt_cache: 'enabled' | 'disabled'
  env?: NodeJS.ProcessEnv
  mode?: 'on' | 'only'
  models?: boolean
}): { enabled: boolean; extensionFactory?: unknown; toolNames: string[] } {
  const off = { enabled: false, toolNames: [] as string[] }
  if (input.role !== 'author' || input.prompt_cache !== 'enabled') return off
  if (!isCritiqueCodeCodemodeEnabled(input.env)) return off
  const create = input.sdk.createCodemodeExtension
  if (typeof create !== 'function') return off
  const extensionFactory = (create as (o: unknown) => unknown)({ mode: input.mode ?? 'on', models: input.models ?? true })
  return { enabled: true, extensionFactory, toolNames: ['codemode'] }
}
