import { parseArgs } from 'node:util'

import { critiqueDepthSchema, reviewFocusSchema, type CritiqueDepth, type ReviewFocus, type SpecialistModelIdentity } from '@critique/protocol'

import type { runLocalCritiqueCodeAuthor, CritiqueCodeLocalAuthorResult } from './critique-code-local-author.ts'
import type { runLocalCritiqueCodeRepair, CritiqueCodeLocalRepairResult } from './critique-code-local-repair.ts'
import type {
  discoverLocalCritiqueCodeCapabilities,
  runLocalCritiqueCodeReview,
  CritiqueCodeLocalReviewResult,
} from './critique-code-local-session.ts'
import type { PiKernelDriver } from './pi-session-harness.ts'
import type { startCritiqueCodeWebServer, CritiqueCodeWebServer } from './critique-code-web-server.ts'
import type { CritiqueCodePortalKind } from './critique-code-portals.ts'
import type { callCritiqueCodeConnection } from './critique-code-connections.ts'
import { looksLikeWorkReference } from '../connections/references.ts'
import {
  critiqueCodeCommandHelp,
  critiqueCodeCompletionScript,
  critiqueCodeHelpText,
  formatCritiqueCodeUsageError,
} from './critique-code-cli-help.ts'
import type { CritiqueCodeReportFormat, CritiqueCodeSeverity } from './critique-code-cli-report.ts'
import { CRITIQUE_CODE_VERSION } from './critique-code-version.ts'

// Command modules load on demand: `review` never pays for the author session or
// the web UI, and `--help` never pays for the harness. esbuild code-splits each
// of these into its own chunk.
const load = {
  author: () => import('./critique-code-local-author.ts'),
  repair: () => import('./critique-code-local-repair.ts'),
  session: () => import('./critique-code-local-session.ts'),
  sidecar: () => import('./critique-code-cli-sidecar.ts'),
  settings: () => import('./critique-code-settings-tui.ts'),
  skills: () => import('./critique-code-skills.ts'),
  login: () => import('./critique-code-device-login.ts'),
  web: () => import('./critique-code-web-server.ts'),
  headless: () => import('./critique-code-headless-author.ts'),
  connections: () => import('./critique-code-connections.ts'),
  kernel: () => import('./critique-code-kernel.ts'),
  report: () => import('./critique-code-cli-report.ts'),
}

export const CRITIQUE_CODE_EXIT = {
  ok: 0,
  findings: 1,
  usage: 2,
  kernel_required: 3,
  blocked: 4,
  infrastructure_error: 5,
} as const

export type CritiqueCodeProgramIo = {
  argv: readonly string[]
  cwd: string
  stdout: { write(chunk: string): void; isTTY?: boolean; columns?: number }
  stderr: { write(chunk: string): void; isTTY?: boolean }
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean }
  env?: NodeJS.ProcessEnv
  review?: typeof runLocalCritiqueCodeReview
  repair?: typeof runLocalCritiqueCodeRepair
  chat?: typeof runLocalCritiqueCodeAuthor
  capabilities?: typeof discoverLocalCritiqueCodeCapabilities
  connections?: typeof callCritiqueCodeConnection
  driver?: PiKernelDriver
  lines?: AsyncIterable<string> | readonly string[]
  web?: typeof startCritiqueCodeWebServer
}

type ParsedInvocation =
  | { command: 'help'; topic?: string }
  | { command: 'version' }
  | { command: 'completion'; shell?: string }
  | { command: 'usage'; error: string; topic?: string; unknown?: string }
  | { command: 'headless'; task_path: string; result_path: string; cwd?: string }
  | {
      command: 'chat'
      cwd?: string
      intent?: string
      specialist_models?: SpecialistModelIdentity[]
      author_models?: SpecialistModelIdentity[]
      store_root?: string
      voice?: boolean
      fresh?: boolean
    }
  | { command: 'repair'; review_run_id: string; cwd?: string; store_root?: string; specialist_models?: SpecialistModelIdentity[]; format?: CritiqueCodeReportFormat }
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
      format?: CritiqueCodeReportFormat
      fail_on?: CritiqueCodeSeverity
      only?: CritiqueCodeSeverity[]
    }
  | { command: 'capabilities'; cwd?: string; format?: CritiqueCodeReportFormat }
  | { command: 'cache'; action: 'status' | 'clear'; target: 'index' | 'git' | 'all'; format?: CritiqueCodeReportFormat }
  | { command: 'connections'; action: import('./critique-code-connections.ts').ConnectionAction; query?: string; provider?: 'linear' | 'sentry' | 'vercel' | 'slack'; team?: string; repository?: string; destination?: string; body?: string; previewHash?: string; threadTs?: string; channel?: string; issueIdentifier?: string; stateName?: string; yes?: boolean; cwd?: string }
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

const VALUE_FLAGS = new Set(['--depth', '--base', '--intent', '--cwd', '--store', '--focus', '--models', '--repair', '--port', '--task', '--result', '--team', '--repository', '--destination', '--body', '--preview-hash', '--thread-ts', '--channel', '--issue', '--state', '--format', '--fail-on', '--only'])

function firstPositional(argv: readonly string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === '--') return argv[index + 1]
    if (VALUE_FLAGS.has(arg)) {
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
        if (!cwd) return { command: 'usage', error: '--cwd requires a directory.', topic: 'critique' }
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

const MODELS_ERROR = 'Models must be a comma-separated provider:family:model_id or provider/model list, or a JSON array.'

/** Only loads the kernel module (and the whole harness behind it) when --models is present. */
async function parseModelsFlag(models: string | undefined): Promise<{ models?: SpecialistModelIdentity[]; error?: string }> {
  if (!models) return {}
  try {
    const { parseCritiqueCodeModels } = await load.kernel()
    const parsed = parseCritiqueCodeModels(models)
    return parsed.length === 0 ? { error: MODELS_ERROR } : { models: parsed }
  } catch {
    return { error: MODELS_ERROR }
  }
}

const SEVERITY_VALUES = ['critical', 'high', 'medium', 'low'] as const
const FORMAT_VALUES = ['text', 'json', 'markdown', 'sarif', 'github', 'agent'] as const

/** Exported for tests and the fast entry path; never loads command modules. */
export function isCritiqueCodeVersionRequest(argv: readonly string[]): boolean {
  return argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v' || argv[0] === 'version')
}

async function parseInvocation(argv: readonly string[]): Promise<ParsedInvocation> {
  if (isCritiqueCodeVersionRequest(argv)) return { command: 'version' }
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
        version: { type: 'boolean', short: 'v' },
        json: { type: 'boolean' },
        format: { type: 'string' },
        'fail-on': { type: 'string' },
        only: { type: 'string' },
        new: { type: 'boolean' },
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
        team: { type: 'string' },
        repository: { type: 'string' },
        destination: { type: 'string' },
        body: { type: 'string' },
        'preview-hash': { type: 'string' },
        'thread-ts': { type: 'string' },
        channel: { type: 'string' },
        issue: { type: 'string' },
        state: { type: 'string' },
        yes: { type: 'boolean' },
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const unknownFlag = /Unknown option '([^']+)'/.exec(message)?.[1]
    return {
      command: 'usage',
      error: unknownFlag ? `Unknown option ${unknownFlag}.` : message,
      ...(firstPositional(argv) ? { topic: firstPositional(argv) } : {}),
    }
  }
  const command = parsed.positionals[0]
  if (parsed.values.version && !command) return { command: 'version' }
  if (command === 'help') {
    return { command: 'help', ...(parsed.positionals[1] ? { topic: parsed.positionals[1] } : {}) }
  }
  if (parsed.values.help) {
    return { command: 'help', ...(command ? { topic: command } : {}) }
  }
  if (command === 'completion') {
    return { command: 'completion', ...(parsed.positionals[1] ? { shell: parsed.positionals[1] } : {}) }
  }
  if (parsed.values.repair && parsed.values.repair !== 'none') {
    return { command: 'usage', error: 'critique-code review is read-only; use `critique-code repair <review-run-id>` for explicit repair.', topic: 'repair' }
  }
  const cwd = stringFlag(parsed.values.cwd)
  const intent = stringFlag(parsed.values.intent)
  const storeRoot = stringFlag(parsed.values.store)
  const models = stringFlag(parsed.values.models)
  const taskPath = stringFlag(parsed.values.task)
  const resultPath = stringFlag(parsed.values.result)
  const formatRaw = parsed.values.json ? 'json' : stringFlag(parsed.values.format)
  if (formatRaw && !(FORMAT_VALUES as readonly string[]).includes(formatRaw)) {
    return { command: 'usage', error: `Format must be ${FORMAT_VALUES.join(', ')}.`, ...(command ? { topic: command } : {}) }
  }
  const format = formatRaw as CritiqueCodeReportFormat | undefined
  if (command === 'headless' || (command === 'author' && parsed.values.headless)) {
    if (!taskPath) return { command: 'usage', error: 'Headless author requires --task <path>.', topic: 'author' }
    return {
      command: 'headless', task_path: taskPath, result_path: resultPath ?? 'critique-author-result.json',
      ...(cwd ? { cwd } : {}),
    }
  }
  if (!command || command === 'chat') {
    const parsedModels = await parseModelsFlag(models)
    if (parsedModels.error) return { command: 'usage', error: parsedModels.error, topic: 'chat' }
    const specialist_models = parsedModels.models
    return {
      command: 'chat',
      ...(cwd ? { cwd } : {}),
      ...(intent ? { intent } : {}),
      ...(specialist_models ? { specialist_models, author_models: specialist_models } : {}),
      ...(storeRoot ? { store_root: storeRoot } : {}),
      ...(parsed.values.voice ? { voice: true } : {}),
      ...(parsed.values.new ? { fresh: true } : {}),
    }
  }
  if (command === 'repair') {
    const reviewRunId = parsed.positionals[1]
    if (!reviewRunId) {
      return { command: 'usage', error: 'critique-code repair requires a stored review run id.', topic: 'repair' }
    }
    if (!/^review_[A-Za-z0-9_-]{1,128}$/.test(reviewRunId)) {
      return { command: 'usage', error: 'Repair run id must be a stored CritiqueCode review identity.', topic: 'repair' }
    }
    const parsedModels = await parseModelsFlag(models)
    if (parsedModels.error) return { command: 'usage', error: parsedModels.error, topic: 'repair' }
    const specialist_models = parsedModels.models
    return {
      command: 'repair',
      review_run_id: reviewRunId,
      ...(cwd ? { cwd } : {}),
      ...(storeRoot ? { store_root: storeRoot } : {}),
      ...(specialist_models ? { specialist_models } : {}),
      ...(format ? { format } : {}),
    }
  }
  if (command === 'review') {
    const depthRaw = stringFlag(parsed.values.depth)
    const depth = depthRaw ? critiqueDepthSchema.safeParse(depthRaw) : undefined
    if (depth && !depth.success) {
      return { command: 'usage', error: 'Depth must be quick, standard, or paranoid.', topic: 'review' }
    }
    const focus = stringFlag(parsed.values.focus)
    let review_focus: ReviewFocus[] | undefined
    if (focus) {
      try {
        review_focus = parseCritiqueCodeFocus(focus)
      } catch {
        return { command: 'usage', error: 'Focus must be a comma-separated list of general, stress, security, performance, reliability.', topic: 'review' }
      }
    }
    const failOnRaw = stringFlag(parsed.values['fail-on'])
    if (failOnRaw && !(SEVERITY_VALUES as readonly string[]).includes(failOnRaw)) {
      return { command: 'usage', error: `--fail-on must be ${SEVERITY_VALUES.join(', ')}.`, topic: 'review' }
    }
    const onlyRaw = stringFlag(parsed.values.only)
    let only: CritiqueCodeSeverity[] | undefined
    if (onlyRaw) {
      try {
        const { parseCritiqueCodeOnlyFilter } = await load.report()
        only = parseCritiqueCodeOnlyFilter(onlyRaw)
      } catch (error) {
        return { command: 'usage', error: error instanceof Error ? error.message : 'Invalid --only filter.', topic: 'review' }
      }
    }
    const parsedModels = await parseModelsFlag(models)
    if (parsedModels.error) return { command: 'usage', error: parsedModels.error, topic: 'review' }
    const specialist_models = parsedModels.models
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
      ...(format ? { format } : {}),
      ...(failOnRaw ? { fail_on: failOnRaw as CritiqueCodeSeverity } : {}),
      ...(only ? { only } : {}),
    }
  }
  if (command === 'capabilities') {
    return { command: 'capabilities', ...(cwd ? { cwd } : {}), ...(format ? { format } : {}) }
  }
  if (command === 'cache') {
    const action = parsed.positionals[1] ?? 'status'
    const target = parsed.positionals[2] ?? 'all'
    if ((action !== 'status' && action !== 'clear') || (target !== 'index' && target !== 'git' && target !== 'all')) {
      return { command: 'usage', error: 'Usage: critique-code cache [status | clear [index|git]]', topic: 'cache' }
    }
    return { command: 'cache', action, target, ...(format ? { format } : {}) }
  }
  if (command === 'connections') {
    const { parseCritiqueCodeConnectionsCommand } = await load.connections()
    const parsedConnections = parseCritiqueCodeConnectionsCommand({
      positionals: parsed.positionals.slice(1),
      team: stringFlag(parsed.values.team),
      repository: stringFlag(parsed.values.repository),
      destination: stringFlag(parsed.values.destination),
      body: stringFlag(parsed.values.body),
      previewHash: stringFlag(parsed.values['preview-hash']),
      threadTs: stringFlag(parsed.values['thread-ts']),
      channel: stringFlag(parsed.values.channel),
      issueIdentifier: stringFlag(parsed.values.issue),
      stateName: stringFlag(parsed.values.state),
      yes: Boolean(parsed.values.yes),
    })
    return { command: 'connections', ...parsedConnections, yes: Boolean(parsed.values.yes), ...(cwd ? { cwd } : {}) }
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
        return { command: 'usage', error: 'Port must be an integer from 0 to 65535. 0 means an ephemeral loopback port.', topic: command }
      }
    }
    const parsedModels = await parseModelsFlag(models)
    if (parsedModels.error) return { command: 'usage', error: parsedModels.error, topic: command }
    const specialist_models = parsedModels.models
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
  if (command && looksLikeWorkReference(parsed.positionals.join(' '))) {
    return {
      command: 'chat',
      intent: parsed.positionals.join(' '),
      ...(cwd ? { cwd } : {}),
    }
  }
  return { command: 'usage', error: `Unknown command ${command}.`, ...(command ? { unknown: command } : {}) }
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

function reportFormat(io: CritiqueCodeProgramIo, requested: CritiqueCodeReportFormat | undefined): CritiqueCodeReportFormat {
  if (requested) return requested
  if (io.argv.includes('--json')) return 'json'
  return io.stdout.isTTY === true ? 'text' : 'json'
}

function reportColor(io: CritiqueCodeProgramIo): boolean {
  const env = io.env ?? process.env
  if (env.NO_COLOR || env.CRITIQUE_CODE_TUI_COLOR === '0') return false
  if (env.FORCE_COLOR || env.CRITIQUE_CODE_TUI_COLOR === '1') return true
  return io.stdout.isTTY === true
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
  const invocation = await parseInvocation(io.argv)
  if (invocation.command === 'version') {
    io.stdout.write(`${CRITIQUE_CODE_VERSION}\n`)
    return CRITIQUE_CODE_EXIT.ok
  }
  if (invocation.command === 'help') {
    const topic = invocation.topic === 'headless' ? 'author' : invocation.topic
    const focused = topic ? critiqueCodeCommandHelp(topic, CRITIQUE_CODE_VERSION) : undefined
    if (topic && !focused) {
      io.stderr.write(formatCritiqueCodeUsageError(`No help for ${topic}.`, { unknown: topic }))
      return CRITIQUE_CODE_EXIT.usage
    }
    io.stdout.write(focused ?? critiqueCodeHelpText(CRITIQUE_CODE_VERSION))
    return CRITIQUE_CODE_EXIT.ok
  }
  if (invocation.command === 'completion') {
    const script = invocation.shell ? critiqueCodeCompletionScript(invocation.shell) : undefined
    if (!script) {
      io.stderr.write(formatCritiqueCodeUsageError('completion needs a shell: bash, zsh, or fish.', { command: 'completion' }))
      return CRITIQUE_CODE_EXIT.usage
    }
    io.stdout.write(script)
    return CRITIQUE_CODE_EXIT.ok
  }
  if (invocation.command === 'usage') {
    io.stderr.write(formatCritiqueCodeUsageError(invocation.error, {
      ...(invocation.topic ? { command: invocation.topic } : {}),
      ...(invocation.unknown ? { unknown: invocation.unknown } : {}),
    }))
    return CRITIQUE_CODE_EXIT.usage
  }
  try {
    if (invocation.command === 'headless') {
      const { runHeadlessAuthorFromFiles } = await load.headless()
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
      const { createInteractiveSettingsUi, runCritiqueCodeSettingsSession } = await load.settings()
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
        const { ensureCritiqueInferenceConnected } = await load.login()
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
      const started = await (io.web ?? (await load.web()).startCritiqueCodeWebServer)({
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
          process.off('SIGINT', stop)
          process.off('SIGTERM', stop)
          void server.close().finally(resolve)
        }
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
      })
      return CRITIQUE_CODE_EXIT.ok
    }
    if (invocation.command === 'chat') {
      let inject: ((line: string) => boolean) | undefined
      let interruptAuthor: (() => Promise<void>) | undefined
      let steerAuthor: ((prompt: string) => Promise<boolean>) | undefined
      let surface: Awaited<ReturnType<typeof startCritiqueCodeWebServer>> | undefined
      const result = await (io.chat ?? (await load.author()).runLocalCritiqueCodeAuthor)({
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
        ...(invocation.fresh ? { fresh: true } : {}),
        bind_inject: (fn) => { inject = fn },
        bind_interrupt: (abort) => { interruptAuthor = abort },
        bind_steer: (steer) => { steerAuthor = steer },
        // Fan the running TUI author out to any attached web/remote/portal surface.
        on_kernel_event: (event) => { if (surface && 'bridge' in surface) surface.bridge?.emitKernelEvent(event) },
        on_controller: (event) => { if (surface && 'bridge' in surface) surface.bridge?.emitController(event) },
        on_note: (message) => { if (surface && 'bridge' in surface) surface.bridge?.emitNote(message) },
        on_turn_state: (busy) => { if (surface && 'bridge' in surface) surface.bridge?.setTurnState(busy) },
        async on_surface(kind, options) {
          if (surface && 'url' in surface) {
            io.stderr.write(`Already attached at ${surface.url}\n`)
            return
          }
          const lan = kind === 'remote' && options?.lan === true
          const started = await (io.web ?? (await load.web()).startCritiqueCodeWebServer)({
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
            ...(inject ? {
              attach: {
                push: inject,
                interrupt: async () => { await interruptAuthor?.() },
                steer: async (prompt) => Boolean(await steerAuthor?.(prompt)),
              },
            } : {}),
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
    if (invocation.command === 'cache') {
      const admin = await import('./critique-code-local-cache-admin.ts')
      const json = reportFormat(io, invocation.format) === 'json'
      if (invocation.action === 'clear') {
        const cleared = await admin.clearLocalCache(invocation.target, io.env ?? process.env)
        if (json) writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'cache', action: 'clear', ...cleared })
        else io.stdout.write(admin.formatLocalCacheClear(cleared))
        return CRITIQUE_CODE_EXIT.ok
      }
      const status = await admin.localCacheStatus(io.env ?? process.env)
      if (json) writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'cache', action: 'status', ...status })
      else io.stdout.write(admin.formatLocalCacheStatus(status))
      return CRITIQUE_CODE_EXIT.ok
    }
    if (invocation.command === 'capabilities') {
      const discovered = await (io.capabilities ?? (await load.session()).discoverLocalCritiqueCodeCapabilities)({
        cwd: invocation.cwd ?? io.cwd,
      })
      if (reportFormat(io, invocation.format) !== 'json') {
        const { formatCritiqueCodeCapabilitiesText } = await load.report()
        io.stdout.write(formatCritiqueCodeCapabilitiesText(discovered, { color: reportColor(io) }))
        return CRITIQUE_CODE_EXIT.ok
      }
      writeJson(io, {
        schema_version: 'critique.code-cli.v1',
        command: 'capabilities',
        repository_root: discovered.repository_root,
        manifest: discovered.manifest,
      })
      return CRITIQUE_CODE_EXIT.ok
    }
    if (invocation.command === 'connections') {
      const {
        callCritiqueCodeConnection, connectCritiqueCodeProvider, detectGithubRepositoryFullName,
        executeActionForPreview, isConnectionWriteExecute, previewHashFromConnectionResult,
      } = await load.connections()
      const repository = invocation.repository ?? detectGithubRepositoryFullName(invocation.cwd ?? io.cwd)
      if (invocation.action === 'connect') {
        const result = await connectCritiqueCodeProvider({
          provider: invocation.provider ?? 'linear',
          ...(repository ? { repository } : {}),
          env: io.env ?? process.env,
          fetch: undefined,
          note: (message) => io.stderr.write(`${message}\n`),
        })
        writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'connections', ...result })
        return CRITIQUE_CODE_EXIT.ok
      }
      const request = {
        action: invocation.action,
        ...(invocation.query ? { query: invocation.query } : {}),
        ...(invocation.provider ? { provider: invocation.provider } : {}),
        ...(invocation.team ? { team: invocation.team } : {}),
        ...(repository ? { repository } : {}),
        ...(invocation.destination ? { destination: invocation.destination } : {}),
        ...(invocation.body ? { body: invocation.body } : {}),
        ...(invocation.previewHash ? { previewHash: invocation.previewHash } : {}),
        ...(invocation.threadTs ? { threadTs: invocation.threadTs } : {}),
        ...(invocation.channel ? { channel: invocation.channel } : {}),
        ...(invocation.issueIdentifier ? { issueIdentifier: invocation.issueIdentifier } : {}),
        ...(invocation.stateName ? { stateName: invocation.stateName } : {}),
        env: io.env ?? process.env,
      }
      if (isConnectionWriteExecute(invocation.action) && !invocation.yes) {
        io.stderr.write('Pass --yes to execute a connection write. Preview first, then confirm.\n')
        return CRITIQUE_CODE_EXIT.usage
      }
      const result = await (io.connections ?? callCritiqueCodeConnection)(request)
      const executeAction = executeActionForPreview(invocation.action)
      if (executeAction && invocation.yes) {
        const previewHash = invocation.previewHash ?? previewHashFromConnectionResult(result)
        if (!previewHash) {
          io.stderr.write('Preview did not return a hash to execute.\n')
          writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'connections', ...result })
          return CRITIQUE_CODE_EXIT.usage
        }
        const executed = await (io.connections ?? callCritiqueCodeConnection)({
          ...request,
          action: executeAction,
          previewHash,
          ...(typeof (result as { idempotencyKey?: string }).idempotencyKey === 'string'
            ? { idempotencyKey: (result as { idempotencyKey: string }).idempotencyKey }
            : {}),
        })
        writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'connections', ...executed })
        return CRITIQUE_CODE_EXIT.ok
      }
      if (executeAction) {
        const previewHash = previewHashFromConnectionResult(result)
        if (previewHash) io.stderr.write(`Preview hash ${previewHash}. Re-run with --yes --preview-hash ${previewHash} to execute.\n`)
      }
      writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'connections', ...result })
      return CRITIQUE_CODE_EXIT.ok
    }
    if (invocation.command === 'skills') {
      const cwd = invocation.cwd ?? io.cwd
      const env = io.env ?? process.env
      const { discoverCritiqueCodeSkills, formatCritiqueCodeSkillsList, importCritiqueCodeSkills } = await load.skills()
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
      const result = await (io.repair ?? (await load.repair()).runLocalCritiqueCodeRepair)({
        cwd: invocation.cwd ?? io.cwd,
        review_run_id: invocation.review_run_id,
        env: io.env ?? process.env,
        ...(io.driver ? { driver: io.driver } : {}),
        ...(invocation.store_root ? { store_root: invocation.store_root } : {}),
        ...(invocation.specialist_models ? { specialist_models: invocation.specialist_models } : {}),
      })
      const repairFormat = reportFormat(io, invocation.format)
      if (repairFormat !== 'json') {
        const { formatCritiqueCodeRepairMarkdown, formatCritiqueCodeRepairText } = await load.report()
        io.stdout.write(repairFormat === 'markdown'
          ? formatCritiqueCodeRepairMarkdown(result as Parameters<typeof formatCritiqueCodeRepairMarkdown>[0])
          : formatCritiqueCodeRepairText(result as Parameters<typeof formatCritiqueCodeRepairText>[0], { color: reportColor(io) }))
        return exitForRepair(result)
      }
      writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'repair', ...result })
      return exitForRepair(result)
    }
    if (invocation.command === 'cli') {
      const { formatCritiqueCliSidecarReport, runCritiqueCliSidecar } = await load.sidecar()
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
      io.stderr.write(formatCritiqueCodeUsageError('Unknown command.'))
      return CRITIQUE_CODE_EXIT.usage
    }
    const collectedGenerations: Array<import('./pi-session-harness.ts').PiProviderGeneration> = []
    const result = await (io.review ?? (await load.session()).runLocalCritiqueCodeReview)({
      cwd: invocation.cwd ?? io.cwd,
      ...(invocation.base_ref ? { base_ref: invocation.base_ref } : {}),
      ...(invocation.intent ? { intent: invocation.intent } : {}),
      ...(invocation.depth ? { depth: invocation.depth } : {}),
      ...(invocation.review_focus ? { review_focus: invocation.review_focus } : {}),
      ...(invocation.specialist_models ? { specialist_models: invocation.specialist_models } : {}),
      ...(invocation.store_root ? { store_root: invocation.store_root } : {}),
      on_generation: (generation) => { collectedGenerations.push(generation) },
    })
    const format = reportFormat(io, invocation.format)
    if (format !== 'json') {
      const {
        formatCritiqueCodeReviewAgent,
        formatCritiqueCodeReviewGitHub,
        formatCritiqueCodeReviewMarkdown,
        formatCritiqueCodeReviewSarif,
        formatCritiqueCodeReviewText,
      } = await load.report()
      const filterOpts = invocation.only ? { only: invocation.only } : {}
      const usageOpts = collectedGenerations.length > 0 ? { generations: collectedGenerations } : {}
      io.stdout.write(format === 'markdown'
        ? formatCritiqueCodeReviewMarkdown(result, { ...(invocation.fail_on ? { failOn: invocation.fail_on } : {}), ...filterOpts, ...usageOpts })
        : format === 'sarif'
          ? formatCritiqueCodeReviewSarif(result, { ...filterOpts, toolVersion: CRITIQUE_CODE_VERSION })
          : format === 'github'
            ? formatCritiqueCodeReviewGitHub(result, filterOpts)
            : format === 'agent'
              ? formatCritiqueCodeReviewAgent(result, filterOpts)
              : formatCritiqueCodeReviewText(result, {
                  color: reportColor(io),
                  ...(io.stdout.columns ? { width: io.stdout.columns } : {}),
                  ...(invocation.fail_on ? { failOn: invocation.fail_on } : {}),
                  ...filterOpts,
                  ...usageOpts,
                }))
    } else {
      writeJson(io, { schema_version: 'critique.code-cli.v1', command: 'review', ...result })
    }
    const exit = exitFor(result)
    if (exit === CRITIQUE_CODE_EXIT.ok && invocation.fail_on && result.kind === 'outcome') {
      const { findingsAtOrAbove } = await load.report()
      if (findingsAtOrAbove(result.outcome, invocation.fail_on).length > 0) return CRITIQUE_CODE_EXIT.findings
    }
    return exit
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // writeJson is silent for interactive TTY sessions; a crash must still be visible.
    io.stderr.write(`critique-code ${invocation.command} failed: ${message}\n`)
    if ((io.env ?? process.env).CRITIQUE_CODE_DEBUG && error instanceof Error && error.stack) io.stderr.write(`${error.stack}\n`)
    writeJson(io, {
      schema_version: 'critique.code-cli.v1',
      command: invocation.command,
      status: 'infrastructure_error',
      limitation: message,
    })
    return CRITIQUE_CODE_EXIT.infrastructure_error
  }
}

export function parseCritiqueCodeFocus(value: string): ReviewFocus[] {
  return value.split(',').map((item) => reviewFocusSchema.parse(item.trim()))
}
