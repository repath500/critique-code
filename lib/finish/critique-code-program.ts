import { parseArgs } from 'node:util'

import { critiqueDepthSchema, reviewFocusSchema, type CritiqueDepth, type ReviewFocus, type SpecialistModelIdentity } from '@critique/protocol'

import { parseCritiqueCodeModels } from './critique-code-kernel.ts'
import {
  runLocalCritiqueCodeAuthor,
  type CritiqueCodeLocalAuthorResult,
} from './critique-code-local-author.ts'
import {
  formatCritiqueCliSidecarReport,
  runCritiqueCliSidecar,
} from './critique-code-cli-sidecar.ts'
import {
  runLocalCritiqueCodeRepair,
  type CritiqueCodeLocalRepairResult,
} from './critique-code-local-repair.ts'
import {
  discoverLocalCritiqueCodeCapabilities,
  runLocalCritiqueCodeReview,
  type CritiqueCodeLocalReviewResult,
} from './critique-code-local-session.ts'
import type { PiKernelDriver } from './pi-session-harness.ts'
import {
  createInteractiveSettingsUi,
  runCritiqueCodeSettingsSession,
} from './critique-code-settings-tui.ts'
import {
  discoverCritiqueCodeSkills,
  formatCritiqueCodeSkillsList,
  importCritiqueCodeSkills,
} from './critique-code-skills.ts'
import { ensureCritiqueInferenceConnected } from './critique-code-device-login.ts'
import {
  startCritiqueCodeWebServer,
  type CritiqueCodeWebServer,
} from './critique-code-web-server.ts'
import type { CritiqueCodePortalKind } from './critique-code-portals.ts'
import { runHeadlessAuthorFromFiles } from './critique-code-headless-author.ts'

export const CRITIQUE_CODE_EXIT = {
  ok: 0,
  usage: 2,
  kernel_required: 3,
  blocked: 4,
  infrastructure_error: 5,
} as const

export type CritiqueCodeProgramIo = {
  argv: readonly string[]
  cwd: string
  stdout: { write(chunk: string): void }
  stderr: { write(chunk: string): void }
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean }
  env?: NodeJS.ProcessEnv
  review?: typeof runLocalCritiqueCodeReview
  repair?: typeof runLocalCritiqueCodeRepair
  chat?: typeof runLocalCritiqueCodeAuthor
  capabilities?: typeof discoverLocalCritiqueCodeCapabilities
  driver?: PiKernelDriver
  lines?: AsyncIterable<string> | readonly string[]
  web?: typeof startCritiqueCodeWebServer
}

const helpText = `critique-code — CritiqueCode author agent

This is not the Critique CLI (\`critique\`). That sidecar stays on its own
package and binary (\`@critiquedotsh/cli\`). CritiqueCode is \`@critiquedotsh/harness\`.
From a session, \`/critique\` and \`critique_cli\` spawn the installed \`critique\`
binary. That is optional sidecar review, not a substitute for \`/review\`.

Usage:
  pnpm critique-code
  pnpm --filter @critiquedotsh/harness start
  critique-code | critique-code chat [--intent <text>] [--models provider/model,...] [--cwd <dir>] [--store <dir>] [--voice] [--json]
  critique-code author --headless --task <task.json> [--result <result.json>] [--cwd <dir>]
  critique-code web [--port <n>] [--cwd <dir>] [--store <dir>] [--models ...]
  critique-code remote [--lan] [--anywhere] [--slack] [--telegram] [--port <n>] [--cwd <dir>] [--store <dir>] [--models ...]
  critique-code connect [CODE] [--port <n>] [--cwd <dir>]
  critique-code slack [--port <n>] [--cwd <dir>]
  critique-code telegram [--port <n>] [--cwd <dir>]
  critique-code login
  critique-code settings | keys | models
  critique-code review [--depth quick|standard|paranoid] [--focus general,security] [--models provider/model,...] [--base <ref>] [--intent <text>] [--cwd <dir>] [--store <dir>]
  critique-code repair <review-run-id> [--store <dir>] [--cwd <dir>] [--models provider/model,...]
  critique-code critique [sidecar argv...] [--cwd <dir>]
  critique-code capabilities [--cwd <dir>]
  critique-code skills [--cwd <dir>]
  critique-code import-skills [--cwd <dir>]
  critique-code help

Interactive author commands:
  / or /help        Command picker (slash lines are never sent to the model)
  /voice            Talk; Qwen3 ASR transcribes one prompt (bundled ffmpeg)
  /voice on         Keep listening after each reply
  /review [since]   Evidence harness on changes since the last review checkpoint
  /review all       Evidence harness on the current working tree even if unchanged
  /critique         Spawn the Critique CLI sidecar (\`critique review --json\`)
  /review critical  Since-review, then show critical and high findings
  /checkpoint       Snapshot working tree + conversation; /rollback restores
  /status /doctor   Session health and self-diagnostic
  /dismiss          Persist a false-positive so it stays gone
  /watch on         Review on file save
  /repair           Verified repair of promoted findings (not auto-applied chatter)
  /ship             Review, then end if the controller allows
  /remote           Attach critique.sh/connect to this laptop (Critique Remote)
  /connect [CODE]   Attach critique.sh/connect to this laptop
  /slack            Attach Slack Socket Mode to this session
  /telegram         Attach a Telegram bot to this session
  /login            Connect Critique Inference in the browser (no key paste)
  /settings         TUI for provider keys, route, and models
  /models           Pick the author/review model
  /keys             Store OpenAI, OpenRouter, Anthropic, or other BYOK keys
  /skills           Built-in code review plus Claude Code / Codex / Cursor imports
  /done             End after a review
  /exit

Interactive TTY author sessions keep stdout quiet; pass --json for the session envelope.
\`critique-code web\` serves a loopback browser UI on 127.0.0.1. The author kernel still runs in this process.
\`critique-code remote\` attaches Critique Remote: this laptop stays the agent, critique.sh/connect is the remote. Browser sign-in runs in this terminal when needed; on --lan you can also approve from the phone with /login. Use --lan for same-Wi-Fi PIN pairing, --anywhere for your cloudflared/ngrok.
\`critique-code connect [CODE]\` registers this PC on critique.sh/connect. The website is a remote; the kernel stays here.
\`critique-code slack\` / \`critique-code telegram\` open outbound bots so you can DM the agent from those apps. The kernel stays here.
Other commands print JSON on stdout. Live chrome goes to stderr.
Author implements, then the controller forces review + verified repair.
none_promoted is not a correctness proof.
Default route is Critique Inference (critique/auto) after website approval or a crt_ / CRITIQUE_API_KEY.
Connect several BYOK providers with /keys or Settings → Connections, then switch routes without pasting keys again. OpenRouter default is deepseek/deepseek-v4.1-flash.
Direct routes: OpenRouter, Anthropic, OpenAI, Google Gemini, xAI, Groq, DeepSeek, LLM Gateway, Vercel AI Gateway, and custom OpenAI-compatible endpoints.
Environment keys are also detected: OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, GOOGLE_API_KEY, XAI_API_KEY, GROQ_API_KEY, DEEPSEEK_API_KEY, AI_GATEWAY_API_KEY, LLM_GATEWAY_API_KEY, or CUSTOM_OPENAI_API_KEY.
Stored keys live in ~/.critique/code/auth.json, not the repository.
Specialist models may also be set with CRITIQUE_CODE_MODELS or --models (provider:family:model_id or provider/model).
Live Pi uses the open-source Pi coding agent library (@earendil-works/pi-coding-agent)
from earendil-works — the same Pi project as the Pi CLI. CritiqueCode imports that
library instead of spawning \`pi\`. Set CRITIQUE_CODE_PI_DRIVER=off to disable.
If the package is not in this workspace's pnpm store, install it with
\`npm install --prefix packages/critique-code/.vendor\`.
Project REVIEW_GUIDELINES.md is loaded as a review constraint, not as a Pi extension.
Author skills: built-in code-review, plus SKILL.md folders from Claude Code, Codex, Cursor, OpenCode, and ~/.critique/code/skills.
Exit 3 is kernel_required; exit 4 is blocked/partial; exit 5 is infrastructure_error/failed review.
`

type ParsedInvocation =
  | { command: 'help' }
  | { command: 'usage'; error: string }
  | { command: 'headless'; task_path: string; result_path: string; cwd?: string }
  | {
      command: 'chat'
      cwd?: string
      intent?: string
      specialist_models?: SpecialistModelIdentity[]
      author_models?: SpecialistModelIdentity[]
      store_root?: string
      voice?: boolean
    }
  | { command: 'repair'; review_run_id: string; cwd?: string; store_root?: string; specialist_models?: SpecialistModelIdentity[] }
  | { command: 'cli'; argv: string[]; cwd?: string }
  | {
      command: 'review'
      cwd?: string
      base_ref?: string
      intent?: string
      depth?: CritiqueDepth
      review_focus?: ReviewFocus[]
      specialist_models?: SpecialistModelIdentity[]
      store_root?: string
    }
  | { command: 'capabilities'; cwd?: string }
  | { command: 'skills'; cwd?: string; import?: boolean }
  | { command: 'settings'; start?: 'home' | 'keys' | 'models' | 'login' }
  | {
      command: 'web'
      cwd?: string
      store_root?: string
      specialist_models?: SpecialistModelIdentity[]
      author_models?: SpecialistModelIdentity[]
      port?: number
      access?: 'loopback' | 'pair'
      anywhere?: boolean
      lan?: boolean
      portals?: CritiqueCodePortalKind[]
      site?: boolean | { offerCode?: string }
      surface?: 'connect' | 'remote' | 'slack' | 'telegram'
    }

function firstPositional(argv: readonly string[]): string | undefined {
  const valueFlags = new Set(['--depth', '--base', '--intent', '--cwd', '--store', '--focus', '--models', '--repair', '--port', '--task', '--result'])
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === '--') return argv[index + 1]
    if (valueFlags.has(arg)) {
      index += 1
      continue
    }
    if (arg.startsWith('-')) continue
    return arg
  }
  return undefined
}

function parseCritiquePassthrough(argv: readonly string[]): ParsedInvocation {
  const sidecar: string[] = []
  let cwd: string | undefined
  let seen = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (!seen) {
      if (arg === 'critique') {
        seen = true
        continue
      }
      if (arg === '--cwd' || arg.startsWith('--cwd=')) {
        cwd = arg === '--cwd' ? argv[++index] : arg.slice('--cwd='.length)
        if (!cwd) return { command: 'usage', error: '--cwd requires a directory.' }
        continue
      }
      if (arg === '--store' || arg.startsWith('--store=') || arg === '--json' || arg === '--help' || arg === '-h') {
        if (arg === '--store' || arg.startsWith('--store=')) index += arg === '--store' ? 1 : 0
        continue
      }
      continue
    }
    sidecar.push(arg)
  }
  return { command: 'cli', argv: sidecar, ...(cwd ? { cwd } : {}) }
}

function parseInvocation(argv: readonly string[]): ParsedInvocation {
  if (firstPositional(argv) === 'critique') {
    return parseCritiquePassthrough(argv)
  }
  let parsed: ReturnType<typeof parseArgs>
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        depth: { type: 'string' },
        base: { type: 'string' },
        intent: { type: 'string' },
        cwd: { type: 'string' },
        store: { type: 'string' },
        focus: { type: 'string' },
        models: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        json: { type: 'boolean' },
        voice: { type: 'boolean' },
        repair: { type: 'string' },
        port: { type: 'string' },
        anywhere: { type: 'boolean' },
        lan: { type: 'boolean' },
        cloud: { type: 'boolean' },
        slack: { type: 'boolean' },
        telegram: { type: 'boolean' },
        pair: { type: 'boolean' },
        site: { type: 'boolean' },
        headless: { type: 'boolean' },
        task: { type: 'string' },
        result: { type: 'string' },
      },
    })
  } catch (error) {
    return { command: 'usage', error: error instanceof Error ? error.message : String(error) }
  }
  if (parsed.values.help || parsed.positionals[0] === 'help') {
    return { command: 'help' }
  }
  if (parsed.values.repair && parsed.values.repair !== 'none') {
    return { command: 'usage', error: 'critique-code review is read-only; use `critique-code repair <review-run-id>` for explicit repair.' }
  }
  const command = parsed.positionals[0]
  const cwd = stringFlag(parsed.values.cwd)
  const intent = stringFlag(parsed.values.intent)
  const storeRoot = stringFlag(parsed.values.store)
  const models = stringFlag(parsed.values.models)
  const taskPath = stringFlag(parsed.values.task)
  const resultPath = stringFlag(parsed.values.result)
  if (command === 'headless' || (command === 'author' && parsed.values.headless)) {
    if (!taskPath) return { command: 'usage', error: 'Headless author requires --task <path>.' }
    return {
      command: 'headless', task_path: taskPath, result_path: resultPath ?? 'critique-author-result.json',
      ...(cwd ? { cwd } : {}),
    }
  }
  if (!command || command === 'chat') {
    let specialist_models: SpecialistModelIdentity[] | undefined
    if (models) {
      try {
        specialist_models = parseCritiqueCodeModels(models)
        if (specialist_models.length === 0) {
          return { command: 'usage', error: 'Models must be a comma-separated provider:family:model_id or provider/model list, or a JSON array.' }
        }
      } catch {
        return { command: 'usage', error: 'Models must be a comma-separated provider:family:model_id or provider/model list, or a JSON array.' }
      }
    }
    return {
      command: 'chat',
      ...(cwd ? { cwd } : {}),
      ...(intent ? { intent } : {}),
      ...(specialist_models ? { specialist_models, author_models: specialist_models } : {}),
      ...(storeRoot ? { store_root: storeRoot } : {}),
      ...(parsed.values.voice ? { voice: true } : {}),
    }
  }
  if (command === 'repair') {
    const reviewRunId = parsed.positionals[1]
    if (!reviewRunId) {
      return { command: 'usage', error: 'critique-code repair requires a stored review run id.' }
    }
    if (!/^review_[A-Za-z0-9_-]{1,128}$/.test(reviewRunId)) {
      return { command: 'usage', error: 'Repair run id must be a stored CritiqueCode review identity.' }
    }
    let specialist_models: SpecialistModelIdentity[] | undefined
    if (models) {
      try {
        specialist_models = parseCritiqueCodeModels(models)
        if (specialist_models.length === 0) {
          return { command: 'usage', error: 'Models must be a comma-separated provider:family:model_id or provider/model list, or a JSON array.' }
        }
      } catch {
        return { command: 'usage', error: 'Models must be a comma-separated provider:family:model_id or provider/model list, or a JSON array.' }
      }
    }
    return {
      command: 'repair',
      review_run_id: reviewRunId,
      ...(cwd ? { cwd } : {}),
      ...(storeRoot ? { store_root: storeRoot } : {}),
      ...(specialist_models ? { specialist_models } : {}),
    }
  }
  if (command === 'review') {
    const depthRaw = stringFlag(parsed.values.depth)
    const depth = depthRaw ? critiqueDepthSchema.safeParse(depthRaw) : undefined
    if (depth && !depth.success) {
      return { command: 'usage', error: 'Depth must be quick, standard, or paranoid.' }
    }
    const focus = stringFlag(parsed.values.focus)
    let review_focus: ReviewFocus[] | undefined
    if (focus) {
      try {
        review_focus = parseCritiqueCodeFocus(focus)
      } catch {
        return { command: 'usage', error: 'Focus must be a comma-separated list of general, stress, security, performance, reliability.' }
      }
    }
    let specialist_models: SpecialistModelIdentity[] | undefined
    if (models) {
      try {
        specialist_models = parseCritiqueCodeModels(models)
        if (specialist_models.length === 0) {
          return { command: 'usage', error: 'Models must be a comma-separated provider:family:model_id or provider/model list, or a JSON array.' }
        }
      } catch {
        return { command: 'usage', error: 'Models must be a comma-separated provider:family:model_id or provider/model list, or a JSON array.' }
      }
    }
    const baseRef = stringFlag(parsed.values.base)
    return {
      command: 'review',
      ...(cwd ? { cwd } : {}),
      ...(baseRef ? { base_ref: baseRef } : {}),
      ...(intent ? { intent } : {}),
      ...(depth?.success ? { depth: depth.data } : {}),
      ...(review_focus ? { review_focus } : {}),
      ...(specialist_models ? { specialist_models } : {}),
      ...(storeRoot ? { store_root: storeRoot } : {}),
    }
  }
  if (command === 'capabilities') {
    return { command: 'capabilities', ...(cwd ? { cwd } : {}) }
  }
  if (command === 'skills') {
    return { command: 'skills', ...(cwd ? { cwd } : {}) }
  }
  if (command === 'import-skills') {
    return { command: 'skills', import: true, ...(cwd ? { cwd } : {}) }
  }
  if (command === 'web' || command === 'remote' || command === 'slack' || command === 'telegram' || command === 'connect') {
    const portRaw = stringFlag(parsed.values.port)
    let port: number | undefined
    if (portRaw) {
      port = Number(portRaw)
      if (!Number.isInteger(port) || port < 0 || port > 65_535) {
        return { command: 'usage', error: 'Port must be an integer from 0 to 65535. 0 means an ephemeral loopback port.' }
      }
    }
    let specialist_models: SpecialistModelIdentity[] | undefined
    if (models) {
      try {
        specialist_models = parseCritiqueCodeModels(models)
        if (specialist_models.length === 0) {
          return { command: 'usage', error: 'Models must be a comma-separated provider:family:model_id or provider/model list, or a JSON array.' }
        }
      } catch {
        return { command: 'usage', error: 'Models must be a comma-separated provider:family:model_id or provider/model list, or a JSON array.' }
      }
    }
    const portals: CritiqueCodePortalKind[] = []
    if (command === 'slack' || parsed.values.slack) portals.push('slack')
    if (command === 'telegram' || parsed.values.telegram) portals.push('telegram')
    const lan = Boolean(parsed.values.lan || parsed.values.pair)
    const access = lan ? 'pair' : 'loopback'
    const offerCode = command === 'connect' ? parsed.positionals[1]?.trim() : undefined
    const wantCloud = command === 'remote'
      ? Boolean(parsed.values.cloud || parsed.values.site || !lan)
      : Boolean(parsed.values.site || parsed.values.cloud)
    const site = command === 'connect'
      ? (offerCode ? { offerCode } : true)
      : wantCloud ? true : undefined
    const surface = command === 'web' ? undefined : command
    return {
      command: 'web',
      access,
      ...(parsed.values.anywhere ? { anywhere: true } : {}),
      ...(portals.length > 0 ? { portals } : {}),
      ...(site ? { site } : {}),
      ...(surface ? { surface } : {}),
      ...(cwd ? { cwd } : {}),
      ...(storeRoot ? { store_root: storeRoot } : {}),
      ...(specialist_models ? { specialist_models, author_models: specialist_models } : {}),
      ...(port !== undefined ? { port } : {}),
    }
  }
  if (command === 'settings' || command === 'models' || command === 'keys' || command === 'login') {
    return {
      command: 'settings',
      start: command === 'keys' ? 'keys' : command === 'models' ? 'models' : command === 'login' ? 'login' : 'home',
    }
  }
  return { command: 'usage', error: `Unknown command ${command}.` }
}

function stringFlag(value: string | boolean | (string | boolean)[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function interactiveCommand(argv: readonly string[]): boolean {
  const command = argv.find((arg) => arg !== '--' && !arg.startsWith('-'))
  return command === undefined || command === 'chat' || command === 'web' || command === 'remote' || command === 'slack' || command === 'telegram' || command === 'connect' || command === 'settings' || command === 'keys' || command === 'models' || command === 'login'
}

function writeJson(io: CritiqueCodeProgramIo, value: unknown): void {
  if (io.stdin?.isTTY === true && !io.argv.includes('--json') && interactiveCommand(io.argv)) return
  io.stdout.write(`${JSON.stringify(value)}\n`)
}

function exitFor(result: CritiqueCodeLocalReviewResult): number {
  if (result.kind === 'kernel_required') return CRITIQUE_CODE_EXIT.kernel_required
  if (result.outcome.status === 'blocked') return CRITIQUE_CODE_EXIT.blocked
  if (result.outcome.report?.status === 'failed') return CRITIQUE_CODE_EXIT.infrastructure_error
  if (result.outcome.report?.status === 'partial') return CRITIQUE_CODE_EXIT.blocked
  return CRITIQUE_CODE_EXIT.ok
}

function exitForRepair(result: CritiqueCodeLocalRepairResult): number {
  if (result.kind === 'kernel_required') return CRITIQUE_CODE_EXIT.kernel_required
  if (result.kind === 'not_found' || result.kind === 'not_reviewed' || result.kind === 'ineligible_findings' || result.kind === 'stale_capsule') {
    return CRITIQUE_CODE_EXIT.blocked
  }
  if ((result.kind === 'no_repairable_findings' || result.kind === 'portfolio') && result.outcome.report?.status === 'failed') {
    return CRITIQUE_CODE_EXIT.infrastructure_error
  }
  if ((result.kind === 'no_repairable_findings' || result.kind === 'portfolio') && result.outcome.report?.status === 'partial') {
    return CRITIQUE_CODE_EXIT.blocked
  }
  return CRITIQUE_CODE_EXIT.ok
}

function exitForAuthor(result: CritiqueCodeLocalAuthorResult): number {
  if (result.kind === 'kernel_required') return CRITIQUE_CODE_EXIT.kernel_required
  if (result.reason === 'blocked'
    || (result.finalization !== undefined && result.finalization !== 'complete')) return CRITIQUE_CODE_EXIT.blocked
  return CRITIQUE_CODE_EXIT.ok
}

/** Argv Interface for the CritiqueCode author agent CLI. */
export async function runCritiqueCodeCli(io: CritiqueCodeProgramIo): Promise<number> {
  const invocation = parseInvocation(io.argv)
  if (invocation.command === 'help') {
    io.stderr.write(helpText)
    return CRITIQUE_CODE_EXIT.ok
  }
  if (invocation.command === 'usage') {
    io.stderr.write(`${invocation.error}\n${helpText}`)
    return CRITIQUE_CODE_EXIT.usage
  }
  try {
    if (invocation.command === 'headless') {
      const artifact = await runHeadlessAuthorFromFiles({
        task_path: invocation.task_path,
        result_path: invocation.result_path,
        ...(invocation.cwd ? { cwd: invocation.cwd } : {}),
        env: io.env ?? process.env,
        ...(io.driver ? { driver: io.driver } : {}),
      })
      writeJson(io, artifact)
      if (artifact.termination === 'complete') return CRITIQUE_CODE_EXIT.ok
      if (artifact.termination === 'blocked' || artifact.termination === 'timeout' || artifact.termination === 'budget' || artifact.termination === 'incomplete') return CRITIQUE_CODE_EXIT.blocked
      return CRITIQUE_CODE_EXIT.infrastructure_error
    }
    if (invocation.command === 'settings') {
      if (!io.stdin) {
        writeJson(io, {
          schema_version: 'critique.code-cli.v1',
          command: 'settings',
          kind: 'kernel_required',
          limitation: 'critique-code settings needs stdin to collect keys and model choices.',
        })
        return CRITIQUE_CODE_EXIT.usage
      }
      const ui = await createInteractiveSettingsUi({
        stdin: io.stdin,
        stderr: io.stderr,
        ...(io.lines ? { lines: io.lines } : {}),
      })
      const config = await runCritiqueCodeSettingsSession({
        ui,
        env: io.env ?? process.env,
        start: invocation.start ?? 'home',
      })
      writeJson(io, {
        schema_version: 'critique.code-cli.v1',
        command: 'settings',
        route: config.settings?.route,
        author_model: config.settings?.author_model,
        credentials: config.credentials,
      })
      return CRITIQUE_CODE_EXIT.ok
    }
    if (invocation.command === 'web') {
      const env = io.env ?? process.env
      const remoteSurface = invocation.access === 'pair' || Boolean(invocation.site) || invocation.surface === 'remote'
      if (remoteSurface && !io.web) {
        const deferLogin = !io.stdin?.isTTY
        try {
          const connected = await ensureCritiqueInferenceConnected({
            env,
            defer: deferLogin,
            io: {
              note: (message) => { io.stderr.write(`${message}\n`) },
            },
          })
          if (!connected && deferLogin) {
            io.stderr.write('No Inference key yet. Open the remote URL and send /login from your phone, or rerun in a terminal to approve in the browser here.\n')
          }
        } catch (error) {
          io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
          return CRITIQUE_CODE_EXIT.kernel_required
        }
      }
      const started = await (io.web ?? startCritiqueCodeWebServer)({
        cwd: invocation.cwd ?? io.cwd,
        env: io.env ?? process.env,
        stdout: io.stdout,
        stderr: io.stderr,
        open: !io.web && invocation.access !== 'pair' && !invocation.site,
        access: invocation.access ?? 'loopback',
        ...(invocation.anywhere ? { anywhere: true } : {}),
        ...(invocation.portals ? { portals: invocation.portals } : {}),
        ...(invocation.site ? { site: invocation.site } : {}),
        ...(io.driver ? { driver: io.driver } : {}),
        ...(io.review ? { review: io.review } : {}),
        ...(invocation.store_root ? { store_root: invocation.store_root } : {}),
        ...(invocation.specialist_models ? { specialist_models: invocation.specialist_models } : {}),
        ...(invocation.author_models ? { author_models: invocation.author_models } : {}),
        ...(invocation.port !== undefined ? { port: invocation.port } : {}),
      })
      if ('kind' in started && started.kind === 'kernel_required') {
        writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'web', ...started })
        io.stderr.write('Interactive author is kernel_required without a live Pi driver.\nnone_promoted is not a correctness proof.\n')
        return CRITIQUE_CODE_EXIT.kernel_required
      }
      const server = started as CritiqueCodeWebServer
      writeJson(io, {
        schema_version: 'critique.code-cli.v1',
        command: invocation.surface ?? (invocation.access === 'pair' ? 'remote' : invocation.portals?.[0] ?? 'web'),
        url: server.url,
        bind: invocation.access === 'pair' ? '0.0.0.0' : '127.0.0.1',
        access: server.access,
        ...(server.pin ? { pin: server.pin } : {}),
        ...(server.lan_urls ? { lan_urls: server.lan_urls } : {}),
        ...(server.tunnel_url ? { tunnel_url: server.tunnel_url } : {}),
        ...(server.portals ? { portals: server.portals } : {}),
        ...(server.site ? { site: server.site } : {}),
      })
      if (io.web) {
        await server.close()
        return CRITIQUE_CODE_EXIT.ok
      }
      await new Promise<void>((resolve) => {
        const stop = () => {
          void server.close().finally(resolve)
        }
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
      })
      return CRITIQUE_CODE_EXIT.ok
    }
    if (invocation.command === 'chat') {
      let inject: ((line: string) => boolean) | undefined
      let surface: Awaited<ReturnType<typeof startCritiqueCodeWebServer>> | undefined
      const result = await (io.chat ?? runLocalCritiqueCodeAuthor)({
        cwd: invocation.cwd ?? io.cwd,
        stdout: io.stdout,
        stderr: io.stderr,
        ...(io.stdin ? { stdin: io.stdin } : {}),
        env: io.env ?? process.env,
        ...(io.driver ? { driver: io.driver } : {}),
        ...(io.lines ? { lines: io.lines } : {}),
        ...(io.review ? { review: io.review } : {}),
        ...(invocation.intent ? { intent: invocation.intent } : {}),
        ...(invocation.specialist_models ? { specialist_models: invocation.specialist_models } : {}),
        ...(invocation.author_models ? { author_models: invocation.author_models } : {}),
        ...(invocation.store_root ? { store_root: invocation.store_root } : {}),
        ...(invocation.voice ? { voice_mode: true } : {}),
        bind_inject: (fn) => { inject = fn },
        async on_surface(kind, options) {
          if (surface && 'url' in surface) {
            io.stderr.write(`Already attached at ${surface.url}\n`)
            return
          }
          const lan = kind === 'remote' && options?.lan === true
          const started = await (io.web ?? startCritiqueCodeWebServer)({
            cwd: invocation.cwd ?? io.cwd,
            env: io.env ?? process.env,
            stdout: io.stdout,
            stderr: io.stderr,
            open: false,
            access: lan ? 'pair' : 'loopback',
            ...(options?.anywhere ? { anywhere: true } : {}),
            ...(kind === 'slack' ? { portals: ['slack'] } : {}),
            ...(kind === 'telegram' ? { portals: ['telegram'] } : {}),
            ...(kind === 'remote' && !lan ? { site: true } : {}),
            ...(kind === 'site' ? { site: options?.offerCode ? { offerCode: options.offerCode } : true } : {}),
            ...(inject ? { attach: { push: inject } } : {}),
            ...(io.driver ? { driver: io.driver } : {}),
            ...(io.review ? { review: io.review } : {}),
            ...(invocation.store_root ? { store_root: invocation.store_root } : {}),
            ...(invocation.specialist_models ? { specialist_models: invocation.specialist_models } : {}),
            ...(invocation.author_models ? { author_models: invocation.author_models } : {}),
          })
          surface = started
          if ('kind' in started && started.kind === 'kernel_required') {
            io.stderr.write(`${started.limitation}\n`)
            return
          }
          if ('url' in started) {
            io.stderr.write(kind === 'remote' && lan
              ? `Phone pairing is up. PIN is in the banner above. Kernel stays on this laptop.\n`
              : kind === 'remote' || kind === 'site'
                ? `Critique Remote is attached at critique.sh/connect. Kernel stays on this laptop.\n`
              : `${kind} is attached. DM the bot. Kernel stays on this laptop.\n`)
          }
        },
      })
      if (surface && 'close' in surface) await surface.close().catch(() => undefined)
      writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'chat', ...result })
      if (result.kind === 'kernel_required') {
        io.stderr.write('Interactive author is kernel_required without a live Pi driver.\nnone_promoted is not a correctness proof.\n')
      }
      return exitForAuthor(result)
    }
    if (invocation.command === 'capabilities') {
      const discovered = await (io.capabilities ?? discoverLocalCritiqueCodeCapabilities)({
        cwd: invocation.cwd ?? io.cwd,
      })
      writeJson(io, {
        schema_version: 'critique.code-cli.v1',
        command: 'capabilities',
        repository_root: discovered.repository_root,
        manifest: discovered.manifest,
      })
      return CRITIQUE_CODE_EXIT.ok
    }
    if (invocation.command === 'skills') {
      const cwd = invocation.cwd ?? io.cwd
      const env = io.env ?? process.env
      if (invocation.import) {
        const result = await importCritiqueCodeSkills({ cwd, env })
        io.stderr.write(`Imported ${result.imported.length} skill(s) into ${result.home}/skills.\n`)
        writeJson(io, {
          schema_version: 'critique.code-cli.v1',
          command: 'import-skills',
          home: result.home,
          imported: result.imported.map((skill) => skill.id),
          skipped: result.skipped,
        })
        return CRITIQUE_CODE_EXIT.ok
      }
      const skills = await discoverCritiqueCodeSkills({ cwd, env })
      io.stderr.write(formatCritiqueCodeSkillsList(skills))
      writeJson(io, {
        schema_version: 'critique.code-cli.v1',
        command: 'skills',
        skills: skills.map((skill) => ({
          id: skill.id,
          source: skill.source,
          description: skill.description,
        })),
      })
      return CRITIQUE_CODE_EXIT.ok
    }
    if (invocation.command === 'repair') {
      const result = await (io.repair ?? runLocalCritiqueCodeRepair)({
        cwd: invocation.cwd ?? io.cwd,
        review_run_id: invocation.review_run_id,
        env: io.env ?? process.env,
        ...(io.driver ? { driver: io.driver } : {}),
        ...(invocation.store_root ? { store_root: invocation.store_root } : {}),
        ...(invocation.specialist_models ? { specialist_models: invocation.specialist_models } : {}),
      })
      writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'repair', ...result })
      return exitForRepair(result)
    }
    if (invocation.command === 'cli') {
      const sidecar = await runCritiqueCliSidecar({
        cwd: invocation.cwd ?? io.cwd,
        env: io.env ?? process.env,
        argv: invocation.argv,
        allow_apply: true,
        on_stderr: (chunk) => { io.stderr.write(chunk) },
      })
      io.stderr.write(formatCritiqueCliSidecarReport(sidecar))
      writeJson(io, {
        schema_version: 'critique.code-cli.v1',
        command: 'critique',
        status: sidecar.status,
        argv: sidecar.argv,
        exit_code: sidecar.exit_code,
        result: sidecar.result,
        limitation: sidecar.limitation,
      })
      if (sidecar.status === 'unavailable') return CRITIQUE_CODE_EXIT.usage
      if (sidecar.status === 'denied') return CRITIQUE_CODE_EXIT.usage
      if (sidecar.exit_code === 0) return CRITIQUE_CODE_EXIT.ok
      if (sidecar.exit_code === 4) return CRITIQUE_CODE_EXIT.blocked
      return CRITIQUE_CODE_EXIT.infrastructure_error
    }
    if (invocation.command !== 'review') {
      io.stderr.write(`Unknown command.\n${helpText}`)
      return CRITIQUE_CODE_EXIT.usage
    }
    const result = await (io.review ?? runLocalCritiqueCodeReview)({
      cwd: invocation.cwd ?? io.cwd,
      ...(invocation.base_ref ? { base_ref: invocation.base_ref } : {}),
      ...(invocation.intent ? { intent: invocation.intent } : {}),
      ...(invocation.depth ? { depth: invocation.depth } : {}),
      ...(invocation.review_focus ? { review_focus: invocation.review_focus } : {}),
      ...(invocation.specialist_models ? { specialist_models: invocation.specialist_models } : {}),
      ...(invocation.store_root ? { store_root: invocation.store_root } : {}),
    })
    writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'review', ...result })
    return exitFor(result)
  } catch (error) {
    writeJson(io, {
      schema_version: 'critique.code-cli.v1',
      command: invocation.command,
      status: 'infrastructure_error',
      limitation: error instanceof Error ? error.message : String(error),
    })
    return CRITIQUE_CODE_EXIT.infrastructure_error
  }
}

export function parseCritiqueCodeFocus(value: string): ReviewFocus[] {
  return value.split(',').map((item) => reviewFocusSchema.parse(item.trim()))
}
