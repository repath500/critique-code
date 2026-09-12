import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { z } from 'zod'

import type { PiProjectedTool } from './pi-check-tool.ts'

export const CRITIQUE_CLI_MISSING_HINT =
  'Critique CLI is not on PATH. Install `@critiquedotsh/cli` (binary `critique`) or set CRITIQUE_CLI to that executable. `/critique` and `critique_cli` spawn the sidecar; they do not replace `/review`.'

const TOOL_COMMANDS = [
  'review', 'finish', 'check', 'quick', 'findings', 'recheck', 'ask', 'checkpoint', 'task',
  'doctor', 'history', 'proof', 'wait', 'models', 'skills', 'help',
] as const

const SLASH_ONLY_COMMANDS = [
  'cloud', 'cyber', 'break', 'stress', 'security', 'performance', 'reliability',
] as const

const BLOCKED_COMMANDS = new Set([
  'integrate', 'init', 'hook', 'login', 'chat', 'ci', 'setup', 'stop', 'sync', 'model',
  'observe', 'verify', 'challenge', 'investigate', 'prove', 'repair', 'complete', 'answer',
  'artifact', 'resume',
])

const APPLY_COMMANDS = new Set<string>([
  'cyber', 'break', 'stress', 'security', 'performance', 'reliability',
])

const SLOW_COMMANDS = new Set<string>([
  'review', 'finish', 'check', 'quick', 'cloud', 'cyber', 'break', 'stress',
  'security', 'performance', 'reliability', 'wait', 'recheck',
])

const VALUE_FLAGS = new Set([
  '--intent', '--accept', '--constraint', '--repair', '--engine', '--model', '--tier',
  '--max-seconds', '--max-cost-cents', '--base', '--env', '--cloud-env', '--focus',
  '--handoff', '--from', '--billing', '--session', '--agent', '--worklog', '--claim',
])

const BARE_FLAGS = new Set([
  '--json', '--events', '--new', '--help', '-h',
])

const argvSchema = z.array(z.string().trim().min(1).max(8_192)).max(64)

export const critiqueCliToolInputSchema = z.object({
  argv: argvSchema.default([]),
  purpose: z.string().trim().min(1).max(2_000),
}).strict()

export const critiqueCliToolInputJsonSchema = {
  type: 'object',
  properties: {
    argv: { type: 'array', maxItems: 64, items: { type: 'string', minLength: 1, maxLength: 8192 } },
    purpose: { type: 'string', minLength: 1, maxLength: 2_000 },
  },
  required: ['purpose'],
  additionalProperties: false,
} as const

export type CritiqueCliToolInput = z.infer<typeof critiqueCliToolInputSchema>

export type CritiqueCliSidecarStatus = 'unavailable' | 'denied' | 'completed' | 'failed'

export type CritiqueCliSidecarResult = {
  status: CritiqueCliSidecarStatus
  binary?: string
  command?: string
  argv: string[]
  preview: string
  exit_code: number | null
  stdout: string
  stderr: string
  result: unknown
  limitation: string
}

export type CritiqueCliPlan =
  | { ok: true; command: string; argv: string[]; timeout_ms: number }
  | { ok: false; limitation: string }

function clip(text: string, max = 32_768): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n…truncated…`
}

function quotePreview(argv: readonly string[]): string {
  return argv.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')
}

export function tokenizeCliArgv(line: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!
    if (quote) {
      if (character === '\\' && quote === '"' && index + 1 < line.length) {
        current += line[index + 1]
        index += 1
        continue
      }
      if (character === quote) {
        quote = undefined
        continue
      }
      current += character
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      continue
    }
    if (/\s/.test(character)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += character
  }
  if (quote) throw new Error('Unclosed quote in Critique CLI arguments.')
  if (current) tokens.push(current)
  return tokens
}

function flagName(token: string): string {
  return token.includes('=') ? token.slice(0, token.indexOf('=')) : token
}

function hasIntent(argv: readonly string[]): boolean {
  if (argv.includes('--intent')) return true
  return argv.some((value, index) => {
    if (value.startsWith('--')) return false
    const previous = argv[index - 1]
    return !previous || !VALUE_FLAGS.has(previous)
  })
}

function includesRepairApply(argv: readonly string[]): boolean {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (token === '--repair=apply') return true
    if (token === '--repair' && argv[index + 1] === 'apply') return true
  }
  return false
}

function includesEngineCloud(argv: readonly string[]): boolean {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (token === '--engine=cloud') return true
    if (token === '--engine' && argv[index + 1] === 'cloud') return true
  }
  return false
}

function timeoutFor(command: string): number {
  return SLOW_COMMANDS.has(command) ? 20 * 60_000 : 120_000
}

export function planCritiqueCliArgv(input: {
  argv: readonly string[]
  default_intent: string
  allow_apply: boolean
}): CritiqueCliPlan {
  let argv = [...input.argv]
  const head = argv[0]?.toLowerCase()
  if (argv.length === 0 || argv[0]?.startsWith('-')) {
    argv = ['review', ...argv]
  } else if (head && BLOCKED_COMMANDS.has(head)) {
    return {
      ok: false,
      limitation: `Critique CLI command \`${head}\` is not allowed from CritiqueCode. Use review, finish, check, findings, recheck, ask, checkpoint, doctor, or /critique help.`,
    }
  } else if (head && !(TOOL_COMMANDS as readonly string[]).includes(head) && !(SLASH_ONLY_COMMANDS as readonly string[]).includes(head)) {
    argv = ['review', ...argv]
  }
  const command = argv[0]!.toLowerCase()
  const rest = argv.slice(1)
  const toolAllowed = (TOOL_COMMANDS as readonly string[]).includes(command)
  const slashAllowed = (SLASH_ONLY_COMMANDS as readonly string[]).includes(command)
  if (!toolAllowed && !slashAllowed) {
    return {
      ok: false,
      limitation: `Critique CLI command \`${command}\` is not allowed from CritiqueCode. Use review, finish, check, findings, recheck, ask, checkpoint, doctor, or /critique help.`,
    }
  }
  if (!input.allow_apply && slashAllowed) {
    return {
      ok: false,
      limitation: `\`${command}\` can apply a verified repair or upload a cloud snapshot. Type \`/critique ${command}\` if you want that. critique_cli cannot.`,
    }
  }
  if (!input.allow_apply && (includesRepairApply(rest) || APPLY_COMMANDS.has(command))) {
    return {
      ok: false,
      limitation: '`--repair apply` is slash-only. Type `/critique finish --repair apply` if the user asked to apply a verified sidecar repair. critique_cli stays at `--repair none` or `--repair pack`.',
    }
  }
  if (!input.allow_apply && (command === 'cloud' || includesEngineCloud(rest))) {
    return {
      ok: false,
      limitation: 'Critique Cloud from CritiqueCode is slash-only (`/critique cloud`). critique_cli does not upload snapshots.',
    }
  }
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]!
    if (!token.startsWith('-')) continue
    const name = flagName(token)
    if (BARE_FLAGS.has(name) || VALUE_FLAGS.has(name)) {
      if (VALUE_FLAGS.has(name) && !token.includes('=') && rest[index + 1]?.startsWith('-')) {
        return { ok: false, limitation: `${name} requires a value.` }
      }
      continue
    }
    return { ok: false, limitation: `Unknown or blocked Critique CLI option ${name}.` }
  }
  const planned = [command, ...rest]
  const needsIntent = command === 'review' || command === 'finish' || command === 'check' || command === 'quick'
    || command === 'ask' || command === 'checkpoint' || command === 'cloud'
    || APPLY_COMMANDS.has(command)
  if (needsIntent && !hasIntent(planned.slice(1))) {
    const intent = input.default_intent.trim() || 'Review the current working tree.'
    planned.push(intent)
  }
  if (!planned.includes('--json') && command !== 'help' && command !== 'models' && command !== 'skills') {
    planned.push('--json')
  }
  return { ok: true, command, argv: planned, timeout_ms: timeoutFor(command) }
}

export function resolveCritiqueCliBinary(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const explicit = env.CRITIQUE_CLI?.trim()
  if (explicit) return explicit
  const pathEnv = env.PATH ?? ''
  const names = process.platform === 'win32' ? ['critique.cmd', 'critique.exe', 'critique'] : ['critique']
  const mode = process.platform === 'win32' ? constants.F_OK : constants.X_OK
  for (const directory of pathEnv.split(delimiter)) {
    if (!directory) continue
    for (const name of names) {
      const candidate = join(directory, name)
      try {
        accessSync(candidate, mode)
        return candidate
      } catch {
        // Try the next PATH entry.
      }
    }
  }
  return undefined
}

function reentryBlocked(env: NodeJS.ProcessEnv): string | undefined {
  if (env.CRITIQUE_CHILD_RUN?.trim()) {
    return 'Nested Critique CLI calls are blocked while CRITIQUE_CHILD_RUN is set.'
  }
  if (env.CRITIQUE_DISABLE_REENTRY === '1') {
    return 'Nested Critique CLI calls are blocked while CRITIQUE_DISABLE_REENTRY=1.'
  }
  return undefined
}

function parseStdout(stdout: string): unknown {
  const trimmed = stdout.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as unknown
      } catch {
        return null
      }
    }
    return null
  }
}

function spawnCaptured(input: {
  binary: string
  argv: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  timeout_ms: number
  on_stderr?: (chunk: string) => void
}): Promise<{ exit_code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(input.binary, input.argv, {
      cwd: input.cwd,
      env: input.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, input.timeout_ms)
    timer.unref()
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 32_768) stdout = (stdout + chunk.toString('utf8')).slice(0, 32_768)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      if (stderr.length < 32_768) stderr = (stderr + text).slice(0, 32_768)
      input.on_stderr?.(text)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ exit_code: code, stdout: clip(stdout), stderr: clip(stderr) })
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({
        exit_code: null,
        stdout: clip(stdout),
        stderr: clip(`${stderr}\n${error instanceof Error ? error.message : String(error)}`),
      })
    })
  })
}

const SIDECAR_LIMITATION = 'Critique CLI sidecar output is not CritiqueCode Evidence. Native promotion stays on /review and /ship.'

export async function runCritiqueCliSidecar(input: {
  cwd: string
  env?: NodeJS.ProcessEnv
  argv: readonly string[]
  default_intent?: string
  allow_apply?: boolean
  timeout_ms?: number
  on_stderr?: (chunk: string) => void
}): Promise<CritiqueCliSidecarResult> {
  const env = input.env ?? process.env
  const blocked = reentryBlocked(env)
  if (blocked) {
    return {
      status: 'denied',
      argv: [...input.argv],
      preview: `critique ${quotePreview(input.argv)}`.trim(),
      exit_code: null,
      stdout: '',
      stderr: '',
      result: null,
      limitation: blocked,
    }
  }
  let planned: CritiqueCliPlan
  try {
    planned = planCritiqueCliArgv({
      argv: input.argv,
      default_intent: input.default_intent?.trim() || 'Review the current working tree.',
      allow_apply: input.allow_apply === true,
    })
  } catch (error) {
    return {
      status: 'denied',
      argv: [...input.argv],
      preview: `critique ${quotePreview(input.argv)}`.trim(),
      exit_code: null,
      stdout: '',
      stderr: '',
      result: null,
      limitation: error instanceof Error ? error.message : String(error),
    }
  }
  if (!planned.ok) {
    return {
      status: 'denied',
      argv: [...input.argv],
      preview: `critique ${quotePreview(input.argv)}`.trim(),
      exit_code: null,
      stdout: '',
      stderr: '',
      result: null,
      limitation: planned.limitation,
    }
  }
  const binary = resolveCritiqueCliBinary(env)
  const preview = `critique ${quotePreview(planned.argv)}`
  if (!binary) {
    return {
      status: 'unavailable',
      command: planned.command,
      argv: planned.argv,
      preview,
      exit_code: null,
      stdout: '',
      stderr: '',
      result: null,
      limitation: CRITIQUE_CLI_MISSING_HINT,
    }
  }
  const ran = await spawnCaptured({
    binary,
    argv: planned.argv,
    cwd: input.cwd,
    env,
    timeout_ms: Math.max(1_000, Math.min(input.timeout_ms ?? planned.timeout_ms, 30 * 60_000)),
    ...(input.on_stderr ? { on_stderr: input.on_stderr } : {}),
  })
  const result = parseStdout(ran.stdout)
  const failed = ran.exit_code !== 0
  return {
    status: failed ? 'failed' : 'completed',
    binary,
    command: planned.command,
    argv: planned.argv,
    preview,
    exit_code: ran.exit_code,
    stdout: ran.stdout,
    stderr: ran.stderr,
    result,
    limitation: SIDECAR_LIMITATION,
  }
}

export function formatCritiqueCliSidecarReport(result: CritiqueCliSidecarResult): string {
  const lines = ['Critique CLI sidecar', `  ${result.preview}`]
  if (result.status === 'unavailable' || result.status === 'denied') {
    lines.push(`  ${result.limitation}`, '')
    return lines.join('\n')
  }
  if (result.exit_code !== null) lines.push(`  exit ${result.exit_code}`)
  const body = result.result && typeof result.result === 'object'
    ? result.result as Record<string, unknown>
    : undefined
  if (typeof body?.outcome === 'string') lines.push(`  outcome ${body.outcome}`)
  if (typeof body?.state === 'string') lines.push(`  state ${body.state}`)
  if (typeof body?.run_id === 'string') lines.push(`  run_id ${body.run_id}`)
  if (typeof body?.summary === 'string' && body.summary.trim()) {
    lines.push(`  ${body.summary.trim().slice(0, 2_000)}`)
  } else if (!body && result.stdout.trim()) {
    lines.push(clip(result.stdout.trim(), 4_000))
  }
  lines.push(`  ${result.limitation}`, '')
  return lines.join('\n')
}

export function createPiCritiqueCliProjectedTool(options: {
  execute: (input: CritiqueCliToolInput) => Promise<CritiqueCliSidecarResult>
}): PiProjectedTool {
  return {
    name: 'critique_cli',
    label: 'Critique CLI sidecar',
    description: [
      'Spawn the installed Critique CLI sidecar (binary `critique`), not the native /review harness.',
      'Allowlisted argv only: review, finish, check, quick, findings, recheck, ask, checkpoint, task, doctor, history, proof, wait, models, skills.',
      'Always JSON. --repair apply, cyber/break, and cloud uploads are slash-only (`/critique`).',
      'Do not call this when CRITIQUE_CHILD_RUN or CRITIQUE_DISABLE_REENTRY is set.',
      'Sidecar JSON is not CritiqueCode Evidence. Prefer /review unless the user asked for Critique CLI.',
    ].join(' '),
    effect: 'check',
    input_schema: critiqueCliToolInputJsonSchema,
    execute: async (raw) => {
      const input = critiqueCliToolInputSchema.parse(raw)
      return options.execute(input)
    },
  }
}
