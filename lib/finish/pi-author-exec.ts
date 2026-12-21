import { spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { z } from 'zod'

import type { PiProjectedTool } from './pi-check-tool.ts'

export type AuthorExecDecision = 'approve' | 'deny'

export type AuthorExecRequest = {
  argv: string[]
  cwd: string
  network: boolean
  shell: boolean
  purpose: string
  preview: string
}

export type AuthorExecResult = {
  status: 'denied' | 'completed' | 'failed'
  exit_code: number | null
  cwd: string
  network: boolean
  stdout: string
  stderr: string
  limitation: string
}

const argvSchema = z.array(z.string().trim().min(1).max(8_192)).min(1).max(64)

export const authorExecInputSchema = z.object({
  argv: argvSchema,
  cwd: z.string().trim().max(1_024).optional(),
  network: z.boolean().default(false),
  shell: z.boolean().default(false),
  purpose: z.string().trim().min(1).max(2_000),
}).strict()

export const authorExecInputJsonSchema = {
  type: 'object',
  properties: {
    argv: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string', minLength: 1, maxLength: 8192 } },
    cwd: { type: 'string', maxLength: 1_024 },
    network: { type: 'boolean' },
    shell: { type: 'boolean' },
    purpose: { type: 'string', minLength: 1, maxLength: 2_000 },
  },
  required: ['argv', 'purpose'],
  additionalProperties: false,
} as const

function nested(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

function clip(text: string, max = 32_768): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n…truncated…`
}

const networkCommand = /(?:^|[\s;&|])(?:curl|wget|nc|netcat|ssh|scp|rsync|ftp|telnet)\b|\bgit\s+(?:clone|fetch|pull|push)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:install|add|remove|update|upgrade)\b/i

function safeAuthorEnvironment(): NodeJS.ProcessEnv {
  // An allowlist is safer than trying to recognize every vendor's secret
  // variable. Author commands still get the normal process basics, but no
  // provider credentials or arbitrary application environment is inherited.
  const environment: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV }
  for (const name of [
    'PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'SHELL', 'LANG', 'LC_ALL',
    'TERM', 'COLORTERM', 'NO_COLOR', 'FORCE_COLOR',
    // Non-secret local developer toolchain locations.
    'PNPM_HOME', 'CARGO_HOME', 'RUSTUP_HOME', 'GOPATH', 'GOROOT', 'VIRTUAL_ENV',
    'CONDA_PREFIX', 'NVM_DIR', 'VOLTA_HOME', 'ASDF_DIR', 'MISE_DATA_DIR',
    'HOMEBREW_PREFIX', 'NODE_OPTIONS',
  ]) {
    if (process.env[name] !== undefined) environment[name] = process.env[name]
  }
  return environment
}

function commandText(input: Pick<z.infer<typeof authorExecInputSchema>, 'argv' | 'shell'>): string {
  return input.argv.join(' ')
}

export function previewAuthorExec(input: z.infer<typeof authorExecInputSchema>): string {
  const command = input.shell ? input.argv.join(' ') : input.argv.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')
  const cwd = input.cwd?.trim() || '.'
  return `${command}  (cwd ${cwd}${input.network ? ', network requested' : ''})`
}

export type AuthorExecOutputChunk = { stream: 'stdout' | 'stderr'; text: string }

export class PiAuthorExecProjection {
  readonly #onOutput: ((chunk: AuthorExecOutputChunk) => void) | undefined
  readonly #workspaceRoot: string
  readonly #approve: (request: AuthorExecRequest) => Promise<AuthorExecDecision>
  readonly #timeoutMs: number
  readonly #allowNetwork: boolean

  constructor(options: {
    workspace_root: string
    approve: (request: AuthorExecRequest) => Promise<AuthorExecDecision>
    timeout_ms?: number
    allow_network?: boolean
    on_output?: (chunk: AuthorExecOutputChunk) => void
  }) {
    this.#onOutput = options.on_output
    if (!isAbsolute(options.workspace_root)) throw new Error('Pi author exec workspace root must be absolute.')
    this.#workspaceRoot = options.workspace_root
    this.#approve = options.approve
    this.#timeoutMs = Math.max(1_000, Math.min(options.timeout_ms ?? 120_000, 10 * 60_000))
    this.#allowNetwork = options.allow_network === true
  }

  async execute(rawInput: unknown): Promise<AuthorExecResult> {
    const input = authorExecInputSchema.parse(rawInput)
    const root = await realpath(this.#workspaceRoot)
    const requestedCwd = input.cwd?.trim() && input.cwd.trim() !== '.'
      ? resolve(root, input.cwd.trim())
      : root
    if (!nested(root, requestedCwd)) throw new Error('Pi author exec cwd must stay inside the workspace.')
    const cwd = await realpath(requestedCwd).catch(() => requestedCwd)
    if (!nested(root, cwd)) throw new Error('Pi author exec cwd must stay inside the workspace.')
    const command = commandText(input)
    if (input.network && !this.#allowNetwork) {
      return {
        status: 'denied',
        exit_code: null,
        cwd,
        network: input.network,
        stdout: '',
        stderr: '',
        limitation: 'Networked author runs are disabled by controller policy. Use a named controller-owned check or an explicitly sandboxed runtime.',
      }
    }
    if (!input.network && networkCommand.test(command)) {
      return {
        status: 'denied',
        exit_code: null,
        cwd,
        network: input.network,
        stdout: '',
        stderr: '',
        limitation: 'This command appears to access the network. Set network: true only in a controller policy that enforces network isolation.',
      }
    }
    const preview = previewAuthorExec(input)
    const decision = await this.#approve({
      argv: input.argv,
      cwd,
      network: input.network,
      shell: input.shell,
      purpose: input.purpose,
      preview,
    })
    if (decision !== 'approve') {
      return {
        status: 'denied',
        exit_code: null,
        cwd,
        network: input.network,
        stdout: '',
        stderr: '',
        limitation: 'User denied this run. Output is not Evidence.',
      }
    }
    const ran = await runProcess({
      argv: input.argv,
      cwd,
      shell: input.shell,
      timeoutMs: this.#timeoutMs,
      env: safeAuthorEnvironment(),
      ...(this.#onOutput ? { onOutput: this.#onOutput } : {}),
    })
    return {
      status: ran.exit_code === 0 ? 'completed' : 'failed',
      exit_code: ran.exit_code,
      cwd,
      network: input.network,
      stdout: ran.stdout,
      stderr: ran.stderr,
      limitation: 'Author run output is not Evidence. Named checks remain the proof path.',
    }
  }
}

function runProcess(input: {
  argv: string[]
  cwd: string
  shell: boolean
  timeoutMs: number
  env: NodeJS.ProcessEnv
  onOutput?: (chunk: AuthorExecOutputChunk) => void
}): Promise<{ exit_code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = input.shell
      ? spawn(input.argv.join(' '), {
        cwd: input.cwd,
        shell: true,
        env: input.env,
      })
      : spawn(input.argv[0]!, input.argv.slice(1), {
        cwd: input.cwd,
        env: input.env,
      })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, input.timeoutMs)
    timer.unref()
    const emitOutput = (stream: 'stdout' | 'stderr', text: string) => {
      try { input.onOutput?.({ stream, text }) } catch { /* a failing sink must not break the run */ }
    }
    child.stdout?.on('data', (chunk: Buffer) => { const text = chunk.toString('utf8'); stdout += text; emitOutput('stdout', text) })
    child.stderr?.on('data', (chunk: Buffer) => { const text = chunk.toString('utf8'); stderr += text; emitOutput('stderr', text) })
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

export function createPiAuthorExecProjectedTool(projection: PiAuthorExecProjection): PiProjectedTool {
  return {
    name: 'critique_run',
    label: 'Request user-approved run',
    description: 'Request one workspace command. The user must approve before it runs. argv is the program and arguments. Set shell true only when a shell string is required. cwd must be a repository-relative directory. Networked commands are denied unless a controller explicitly enables an enforced sandbox. Output is not Evidence.',
    // An approved command may mutate files; local-author wraps this projection
    // in the live workspace boundary and reconciles before/after execution.
    effect: 'may_write',
    input_schema: authorExecInputJsonSchema,
    execute: (input) => projection.execute(input),
  }
}
