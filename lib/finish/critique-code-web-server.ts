import { deriveSessionTaskView } from './critique-code-session-view.ts'
import { buildWorkingTreeCapsule } from '../change-capsule/index.ts'
import { approvalSettings, extractCommandPrefix, matchesApprovalPrefix, resolveApprovalPolicy, updateApprovalPolicy } from './critique-code-approval-policy.ts'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { openBrowser } from './platform-primitives.ts'

import { findRepositoryRoot } from '../change-capsule/index.ts'
import type { SpecialistModelIdentity } from '@critique/protocol'
import { beginCritiqueInferenceLogin } from './critique-code-device-login.ts'
import { CritiqueCodeLineHub } from './critique-code-line-hub.ts'
import {
  parseWebPromptImages,
  wrapPromptWithImagePaths,
  writeWebPromptImages,
} from './critique-code-web-images.ts'
import { runLocalCritiqueCodeAuthor } from './critique-code-local-author.ts'
import { resolveOptionalPiDriver, runLocalCritiqueCodeReview } from './critique-code-local-session.ts'
import { parseCritiqueCodeModels } from './critique-code-kernel.ts'
import { DEFAULT_INFERENCE_MODEL, defaultModelForRoute, piModelId, routeForModel, resolveHarnessModels, settingsFromSelection } from './critique-code-model-defaults.ts'
import {
  CRITIQUE_CODE_AGENT_MODES,
  CRITIQUE_CODE_AUTONOMY,
  CRITIQUE_CODE_CREDENTIAL_KINDS,
  critiqueCodeHome,
  loadCritiqueCodeRuntimeConfig,
  preferredCritiqueCodeRoute,
  providerRouteForCredentialKind,
  removeCritiqueCodeCredential,
  saveCritiqueCodeCredential,
  saveCritiqueCodeRuntimeSettings,
  type CritiqueCodeAgentMode,
  type CritiqueCodeAutonomy,
  type CritiqueCodeCredentialKind,
  type CritiqueCodeProviderRoute,
} from './critique-code-runtime-config.ts'
import { modelsForRoute } from './critique-code-settings-tui.ts'
import { defaultCritiqueCodeStoreRoot } from './critique-code-report-store.ts'
import { titleCritiqueCodeSession, heuristicSessionTitle } from './critique-code-session-title.ts'
import { FileSessionOpsStore } from './critique-code-session-ops.ts'
import { FileReviewCheckpointStore } from './critique-code-review-checkpoint.ts'
import { builtinCritiqueCodeSkills, discoverCritiqueCodeSkills } from './critique-code-skills.ts'
import {
  transcribeCritiqueCodeAudio,
  resolveVoiceTranscriptionTarget,
} from './critique-code-voice.ts'
import {
  checkoutGitBranch,
  commitOnBranch,
  grepWorkspace,
  listGitBranches,
  listWorkspaceTree,
  nestWorkspaceEntries,
  readWorkspaceFile,
  revertWorkspacePath,
  suggestedBranchName,
  undoLastCommit,
  workingTreeChanges,
  workingTreeFilePatch,
  writeWorkspaceFile,
} from './critique-code-web-changes.ts'
import { prefixPromptForMode } from './critique-code-web-mode.ts'
import { critiqueCodePairPage, critiqueCodeWebPage, humanizeCritiqueCodeWebError } from './critique-code-web-ui.ts'
import {
  assertWebBindHost,
  bindHostForAccess,
  createPairingRateLimiter,
  createPairingSecret,
  formatRemoteBanner,
  isPairingExpired,
  listLanAddresses,
  originAllowed,
  pairingUrls,
  pinsMatch,
  startOutboundTunnel,
  type CritiqueCodeWebAccess,
} from './critique-code-remote.ts'
import {
  formatPortalOutbound,
  loadCritiqueCodePortals,
  startConfiguredPortals,
  webhookAuthorized,
  type CritiqueCodePortalAdapter,
  type CritiqueCodePortalKind,
} from './critique-code-portals.ts'
import { startCritiqueCodeSiteRelay, type CritiqueCodeSiteRelay } from './critique-code-site-relay.ts'
import { webModelIconMap } from './critique-code-web-icons.ts'
import {
  formatSessionMention,
  parseThinkingLevel,
  type CritiqueCodeThinkingLevel,
} from './critique-code-thinking.ts'
import {
  deriveShipGate,
  NONE_PROMOTED_COPY,
  reviewCardTrust,
  TRUST_LEGEND,
} from './critique-code-web-trust.ts'
import {
  checkpointTimeline,
  compareFindingSets,
  formatReviewCommand,
  reviewHistoryRow,
  REVIEW_DEPTHS,
  REVIEW_LENSES,
  toWorkbenchFinding,
  type WorkbenchFinding,
} from './critique-code-web-workbench.ts'
import {
  commandPaletteItems,
  contextBudgetTokens,
  costBreakdown,
  CREDENTIAL_FIELDS,
  dualModelBadges,
  providerConnections,
  recordApproval,
  settingsRoutes,
  skillPanelRows,
  type ApprovalAuditEntry,
} from './critique-code-web-studio.ts'
import type { AuthorExecDecision, AuthorExecRequest } from './pi-author-exec.ts'
import type { PiKernelDriver, PiKernelEvent } from './pi-session-harness.ts'
import type { CapabilityManifest } from '@critique/protocol'
import type { CheckRequestController } from './pi-check-tool.ts'

const KERNEL_REQUIRED = 'Interactive author requires a live driver and at least one model. Run /login to connect Critique Inference in the browser, or add a BYOK key with /keys. Default is Critique Inference critique/auto. This is not a fake chat.'

function gitBranch(root: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 2_000,
    }).trim() || 'unknown'
  } catch {
    return 'unknown'
  }
}

export type AuthorUiEvent = {
  type:
    | 'note'
    | 'user'
    | 'assistant_delta'
    | 'tool'
    | 'exec_request'
    | 'exec_resolved'
    | 'review'
    | 'busy'
    | 'ended'
    | 'error'
    | 'model'
    | 'session_reset'
    | 'session_load'
    | 'session_list'
    | 'title'
    | 'agent'
    | 'term'
    | 'changes'
    | 'thinking'
    | 'usage'
    | 'gate'
    | 'compare'
    | 'watch'
    | 'interrupt'
    | 'diff'
  text?: string
  name?: string
  detail?: string
  phase?: 'started' | 'completed' | 'failed'
  tool_call_id?: string
  tool_action?: string
  id?: string
  event_id?: number
  session_id?: string
  title?: string
  purpose?: string
  preview?: string
  args_digest?: string
  expires_at?: string
  decision?: AuthorExecDecision
  conclusion?: string
  trust?: string
  busy?: boolean
  reason?: string
  watch?: boolean
  path?: string
  diff?: string
  truncated?: boolean
  sessions?: Array<{ id: string; title: string; created_at: string }>
  events?: AuthorUiEvent[]
  exec_approval?: 'prompt' | 'always'
  agent_mode?: CritiqueCodeAgentMode
  autonomy?: CritiqueCodeAutonomy
  input_tokens?: number
  output_tokens?: number
  reasoning_tokens?: number
  cache_read_tokens?: number
  cache_write_tokens?: number
  duration_ms?: number
  cost_usd?: number
  files?: Array<{ path: string; added: number; deleted: number; untracked?: boolean; kind?: string }>
  added?: number
  deleted?: number
  branch?: string
  findings?: WorkbenchFinding[]
  author_model?: string
  review_model?: string
}

/** Bidirectional bridge: server -> author via push/interrupt/steer. */
export type CritiqueCodeWebAttach = {
  push(line: string): boolean
  interrupt?: () => Promise<void>
  steer?: (text: string) => Promise<boolean>
}

/** Author -> server fan-out for an attached (already running) author. */
export type CritiqueCodeWebBridge = {
  emitKernelEvent(event: PiKernelEvent): void
  emitController(event: Parameters<NonNullable<Parameters<typeof runLocalCritiqueCodeAuthor>[0]['on_controller']>>[0]): void
  emitNote(message: string): void
  setTurnState(busy: boolean): void
  requestExecApproval(request: AuthorExecRequest): Promise<AuthorExecDecision>
}

export type CritiqueCodeWebServer = {
  url: string
  token: string
  access: CritiqueCodeWebAccess
  pin?: string
  lan_urls?: readonly string[]
  tunnel_url?: string
  portals?: readonly CritiqueCodePortalKind[]
  site?: { agentId: string; origin: string; url: string }
  bridge: CritiqueCodeWebBridge
  close(): Promise<void>
}

export type CritiqueCodeWebServerInput = {
  cwd?: string
  env?: NodeJS.ProcessEnv
  host?: string
  port?: number
  open?: boolean
  access?: CritiqueCodeWebAccess
  anywhere?: boolean
  portals?: readonly CritiqueCodePortalKind[]
  site?: boolean | { offerCode?: string; fetch?: typeof fetch }
  attach?: CritiqueCodeWebAttach
  /** Mid-turn steering hook (e.g. Pi's steer()). Falls back to queueing a line. */
  steer?: (text: string) => Promise<boolean> | boolean
  tunnel?: typeof startOutboundTunnel
  stdout: { write(chunk: string): void }
  stderr: { write(chunk: string): void }
  driver?: PiKernelDriver
  review?: typeof runLocalCritiqueCodeReview
  now?: () => Date
  checks?: CheckRequestController
  manifest?: CapabilityManifest
  host_tools?: 'discover' | 'none'
  store_root?: string
  specialist_models?: readonly import('@critique/protocol').SpecialistModelIdentity[]
  author_models?: readonly import('@critique/protocol').SpecialistModelIdentity[]
}

type PendingExec = {
  id: string
  purpose: string
  preview: string
  args_digest: string
  chat_id: string
  expires_at: string
  resolve: (decision: AuthorExecDecision) => void
}

const EXEC_APPROVAL_TTL_MS = 5 * 60_000
const PAIR_SESSION_COOKIE = 'critique_code_pair'

function readCookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    if (part.slice(0, idx).trim() === name) {
      try { return decodeURIComponent(part.slice(idx + 1).trim()) } catch { return undefined }
    }
  }
  return undefined
}

export async function startCritiqueCodeWebServer(
  input: CritiqueCodeWebServerInput,
): Promise<CritiqueCodeWebServer | { kind: 'kernel_required'; limitation: string }> {
  const access: CritiqueCodeWebAccess = input.access ?? 'loopback'
  assertWebBindHost(input.host, access)
  const bindHost = input.host === '127.0.0.1' || input.host === 'localhost'
    ? '127.0.0.1'
    : bindHostForAccess(access)
  const env = input.env ?? process.env
  const pairing = access === 'pair' ? createPairingSecret(undefined, (input.now ?? (() => new Date()))()) : undefined
  const pairingRateLimiter = access === 'pair' ? createPairingRateLimiter({ maxAttempts: 5, windowMs: 60_000, lockoutMs: 5 * 60_000 }) : undefined
  let portalAdapters: CritiqueCodePortalAdapter[] = []
  let connectedPortals: CritiqueCodePortalKind[] = []
  let tunnelHandle: { url: string; close(): Promise<void> } | undefined
  let siteRelay: CritiqueCodeSiteRelay | undefined
  const siteEvents: Record<string, unknown>[] = []
  let droppedSiteEvents = 0
  const siteEnabled = Boolean(input.site)
  const siteOfferCode = typeof input.site === 'object' ? input.site.offerCode?.trim() : undefined
  const siteFetch = typeof input.site === 'object' ? input.site.fetch : undefined
  let inferenceKey = ''
  let pendingModelChoice: string | undefined
  let model = 'critique/auto'
  let execApproval: 'prompt' | 'always' = 'prompt'
  let agentMode: CritiqueCodeAgentMode = 'agent'
  let autonomy: CritiqueCodeAutonomy = 'ask'
  let thinkingLevel: CritiqueCodeThinkingLevel = 'medium'
  let modelChoices: Array<{
    id: string
    label: string
    inputPrice?: string
    outputPrice?: string
    pricingNote?: string
  }> = []
  let initialReviewModels: string[] = []
  let bootAuthorModels: SpecialistModelIdentity[] = []
  try {
    const config = await loadCritiqueCodeRuntimeConfig(env)
    const allowDeferredAuth = access === 'pair' || siteEnabled
    const resolvedAuthorModels = input.author_models && input.author_models.length > 0
      ? [...input.author_models]
      : await resolveHarnessModels({ role: 'author', env, config })
    bootAuthorModels = resolvedAuthorModels.length > 0
      ? resolvedAuthorModels
      : allowDeferredAuth
        ? [config.settings?.author_model ?? DEFAULT_INFERENCE_MODEL]
        : []
    const driver = input.attach ? true : await resolveOptionalPiDriver({ driver: input.driver, env })
    if (!input.attach && !driver) {
      return { kind: 'kernel_required', limitation: KERNEL_REQUIRED }
    }
    if (!input.attach && bootAuthorModels.length === 0) {
      return { kind: 'kernel_required', limitation: KERNEL_REQUIRED }
    }
    if (bootAuthorModels[0]) model = piModelId(bootAuthorModels[0])
    execApproval = resolveApprovalPolicy(config.settings)
    agentMode = CRITIQUE_CODE_AGENT_MODES.find((item) => item === config.settings?.agent_mode) ?? 'agent'
    autonomy = approvalSettings(execApproval).autonomy
    const route = routeForModel(parseCritiqueCodeModels(model)[0] ?? DEFAULT_INFERENCE_MODEL)
    modelChoices = modelsForRoute(route).map((item) => ({
      id: item.value,
      label: item.label,
      inputPrice: item.inputPrice,
      outputPrice: item.outputPrice,
      pricingNote: item.pricingNote ?? (route === 'critique-inference' ? undefined : 'Billed by provider'),
    }))
    initialReviewModels = (await resolveHarnessModels({ role: 'review', explicit: input.specialist_models, env, config })).map(piModelId)
    if (initialReviewModels.length === 0) initialReviewModels = bootAuthorModels.map(piModelId)
    inferenceKey = env.CRITIQUE_API_KEY?.trim() || env.CRITIQUE_INFERENCE_API_KEY?.trim() || ''
  } catch (error) {
    return { kind: 'kernel_required', limitation: error instanceof Error ? error.message : String(error) }
  }

  const repositoryRoot = await findRepositoryRoot(input.cwd)
  const token = randomBytes(18).toString('base64url')
  const hub = new CritiqueCodeLineHub()
  const pushLine = (line: string) => input.attach?.push(line) ?? hub.push(line)
  let steerAuthor: ((text: string) => Promise<boolean>) | undefined
  const steerLine = async (line: string): Promise<boolean> => {
    const hook = input.steer ?? input.attach?.steer ?? steerAuthor
    if (hook && busy && !ended) {
      try { if (await hook(line)) return true } catch { /* fall back to the queue */ }
    }
    return pushLine(line)
  }
  const clients = new Set<ServerResponse>()
  const execs = new Map<string, PendingExec>()
  let busy = false
  let ended: string | undefined
  const changedPaths: string[] = []
  let cachedTree: {
    branch: string
    files: Array<{ path: string; added: number; deleted: number; kind?: string; untracked?: boolean }>
    added: number
    deleted: number
    at: number
  } | null = null
  const readCachedTree = (force = false) => {
    const nowMs = Date.now()
    if (!force && cachedTree && nowMs - cachedTree.at < 5_000) return cachedTree
    try {
      const tree = workingTreeChanges(repositoryRoot)
      cachedTree = { ...tree, at: nowMs }
      return cachedTree
    } catch {
      return cachedTree ?? { branch: 'unknown', files: [], added: 0, deleted: 0, at: nowMs }
    }
  }
  let lastReviewText = ''
  let lastConclusion: string | undefined
  let lastReviewRunId: string | undefined
  let lastDepth: string | undefined
  let lastFindings: WorkbenchFinding[] = []
  let reviewHistory: ReturnType<typeof reviewHistoryRow>[] = []
  let lastCompare: ReturnType<typeof compareFindingSets> | undefined
  let watchOn = false
  let reviewing = false
  let repairing = false
  let repairedVerified = false
  let implemented = false
  let checking = false
  let completionVerified = false
  let completionOverridden = false
  let completionDigest: string | undefined
  let taskLimitation: string | undefined
  let interruptAuthor: (() => Promise<void>) | undefined = input.attach?.interrupt
  let eventSeq = 0
  const eventLog: Array<{ id: number; event: AuthorUiEvent }> = []
  let approvalLog: ApprovalAuditEntry[] = []
  let sessionPatterns: string[] = []
  let sessionPrefixes: string[] = []
  let termTimeoutMs = 60_000
  let reviewModels: string[] = [...initialReviewModels]
  let pendingExec: Omit<PendingExec, 'resolve'> | undefined
  const storeRoot = input.store_root ?? defaultCritiqueCodeStoreRoot(repositoryRoot)
  const chatsPath = join(storeRoot, 'web-chats.json')
  type WebChat = { id: string; title: string; created_at: string; events: AuthorUiEvent[] }
  let chats: WebChat[] = [{
    id: randomBytes(6).toString('hex'),
    title: 'New session',
    created_at: (input.now ?? (() => new Date()))().toISOString(),
    events: [],
  }]
  let activeId = chats[0]!.id
  try {
    const raw = JSON.parse(await readFile(chatsPath, 'utf8')) as { chats?: WebChat[]; active_id?: string }
    if (Array.isArray(raw.chats) && raw.chats.length > 0) {
      chats = raw.chats.map((chat) => ({
        id: String(chat.id),
        title: String(chat.title || 'Session'),
        created_at: String(chat.created_at || new Date().toISOString()),
        events: Array.isArray(chat.events) ? chat.events.slice(-500) : [],
      }))
      activeId = chats.some((chat) => chat.id === raw.active_id) ? String(raw.active_id) : chats[0]!.id
    }
  } catch {
    // First web session for this repository.
  }

  const sessionSummaries = () => chats.map((chat) => ({ id: chat.id, title: chat.title, created_at: chat.created_at }))
  const activeChat = () => chats.find((chat) => chat.id === activeId) ?? chats[0]!
  const persistChats = () => {
    void mkdir(storeRoot, { recursive: true, mode: 0o700 }).then(() => writeFile(
      chatsPath,
      `${JSON.stringify({ active_id: activeId, chats }, null, 2)}\n`,
      { mode: 0o600 },
    )).catch(() => {})
  }

  const RECORD = new Set(['note', 'user', 'assistant_delta', 'tool', 'review', 'error', 'exec_request', 'exec_resolved', 'agent', 'thinking', 'usage', 'gate', 'compare', 'watch'])
  let portalReply = ''
  const flushPortals = (text: string) => {
    const outbound = text.trim()
    if (!outbound) return
    for (const adapter of portalAdapters) void adapter.reply?.(outbound.slice(0, 3_500))
  }
  const emit = (event: AuthorUiEvent) => {
    eventSeq += 1
    const stamped = { ...event, event_id: eventSeq, session_id: event.session_id ?? activeId }
    eventLog.push({ id: eventSeq, event: stamped })
    if (eventLog.length > 400) eventLog.splice(0, eventLog.length - 400)
    if (RECORD.has(stamped.type)) {
      const chat = activeChat()
      chat.events.push(stamped)
      if (chat.events.length > 500) chat.events.splice(0, chat.events.length - 500)
      persistChats()
    }
    const payload = `id: ${eventSeq}\ndata: ${JSON.stringify(stamped)}\n\n`
    for (const client of clients) client.write(payload)
    if (siteEnabled) {
      siteEvents.push(stamped)
      if (siteEvents.length > 200) {
        const overflow = siteEvents.length - 200
        siteEvents.splice(0, overflow)
        droppedSiteEvents += overflow
      }
    }
    if (stamped.type === 'assistant_delta' && stamped.text) portalReply += stamped.text
    if (stamped.type === 'exec_request' && stamped.id && stamped.preview) {
      flushPortals(formatPortalOutbound({
        type: 'exec_request',
        id: stamped.id,
        purpose: stamped.purpose ?? 'critique_run',
        preview: stamped.preview,
      }))
    }
    if ((stamped.type === 'busy' && stamped.busy === false) || stamped.type === 'ended' || stamped.type === 'error' || stamped.type === 'review') {
      const text = portalReply || stamped.text || ''
      portalReply = ''
      flushPortals(text)
    }
  }

  const currentGate = () => ({
    ...deriveShipGate({
      implemented,
      reviewing,
      repairing,
      conclusion: lastConclusion,
      promoted_count: lastFindings.filter((item) => item.status === 'promoted' || item.status === 'repairing').length,
      repaired_verified: repairedVerified,
      completion_verified: completionVerified,
      completion_overridden: completionOverridden,
    }),
    task: deriveSessionTaskView({ busy, implemented, checking, reviewing, repairing, conclusion: lastConclusion, completion_verified: completionVerified, completion_overridden: completionOverridden, limitation: taskLimitation, promoted_count: lastFindings.length }),
  })

  const emitGate = () => {
    const gate = currentGate()
    emit({
      type: 'gate',
      text: JSON.stringify(gate),
      conclusion: lastConclusion,
      findings: lastFindings,
      author_model: model,
      review_model: reviewModels[0],
      watch: watchOn,
    })
  }

  const emitChanges = () => {
    try {
      const tree = workingTreeChanges(repositoryRoot)
      cachedTree = { ...tree, at: Date.now() }
      implemented = tree.files.length > 0
      if (completionDigest) {
        const expected = completionDigest
        completionVerified = false
        completionOverridden = false
        void buildWorkingTreeCapsule({ repositoryRoot }).then((capsule) => {
          if (completionDigest !== expected) return
          completionVerified = capsule.digest === expected
          if (!completionVerified) completionDigest = undefined
          emitGate()
        }).catch(() => { completionVerified = false; completionOverridden = false; emitGate() })
      }
      changedPaths.splice(0, changedPaths.length, ...tree.files.map((file) => file.path))
      emitGate()
      emit({
        type: 'changes',
        files: tree.files,
        added: tree.added,
        deleted: tree.deleted,
        text: tree.branch,
        branch: tree.branch,
      })
    } catch {
      // Diff pane stays on the last successful snapshot.
    }
  }

  const nameActiveChat = (prompt: string) => {
    const chat = activeChat()
    if (chat.title !== 'New session') return
    chat.title = heuristicSessionTitle(prompt)
    persistChats()
    emit({ type: 'title', id: chat.id, title: chat.title, sessions: sessionSummaries() })
    void titleCritiqueCodeSession({ prompt, env }).then((title) => {
      if (!title || activeChat().id !== chat.id) return
      chat.title = title
      persistChats()
      emit({ type: 'title', id: chat.id, title, sessions: sessionSummaries() })
    }).catch(() => {})
  }

  const updateBusy = (nextBusy: boolean) => {
    busy = nextBusy
    emitGate()
    emit({ type: 'busy', busy })
  }
  // The reader may prefetch the next line while the model is still running.
  // Owned sessions report actual turn boundaries rather than queue emptiness.
  if (input.attach) hub.onState = updateBusy

  const persistRuntime = async (patch?: {
    exec_approval?: 'prompt' | 'always'
    agent_mode?: CritiqueCodeAgentMode
    autonomy?: CritiqueCodeAutonomy
  }) => {
    const config = await loadCritiqueCodeRuntimeConfig(env)
    const parsed = parseCritiqueCodeModels(model)[0]
    const author = parsed
    if (!author) throw new Error('No author model to attach this setting to.')
    const nextApproval = updateApprovalPolicy(execApproval, patch)
    const nextMode = patch?.agent_mode ?? agentMode
    const nextAutonomy = approvalSettings(nextApproval).autonomy
    await saveCritiqueCodeRuntimeSettings({
      home: critiqueCodeHome(env),
      settings: settingsFromSelection({
        route: routeForModel(author),
        author,
        review: reviewModels.flatMap((id) => parseCritiqueCodeModels(id)),
        exec_approval: nextApproval,
        agent_mode: nextMode,
        autonomy: nextAutonomy,
        ...(config.settings?.custom_openai ? { custom_openai: config.settings.custom_openai } : {}),
      }),
    })
    execApproval = nextApproval
    agentMode = nextMode
    autonomy = nextAutonomy
  }

  const activateProviderRoute = async (
    route: CritiqueCodeProviderRoute,
    customOpenAi?: { id: string; name: string; base_url: string },
  ) => {
    const config = await loadCritiqueCodeRuntimeConfig(env)
    const author = defaultModelForRoute(route)
    await saveCritiqueCodeRuntimeSettings({
      home: critiqueCodeHome(env),
      settings: settingsFromSelection({
        route,
        author,
        review: config.settings?.review_models ?? reviewModels.flatMap((id) => parseCritiqueCodeModels(id)),
        exec_approval: execApproval,
        agent_mode: agentMode,
        autonomy,
        ...(customOpenAi || config.settings?.custom_openai
          ? { custom_openai: customOpenAi ?? config.settings!.custom_openai }
          : {}),
      }),
    })
    model = piModelId(author)
    modelChoices = modelsForRoute(route).map((item) => ({
      id: item.value,
      label: item.label,
      inputPrice: item.inputPrice,
      outputPrice: item.outputPrice,
      pricingNote: item.pricingNote ?? 'Billed by provider',
    }))
    emit({ type: 'model', text: model, author_model: model, review_model: reviewModels[0] })
    if (!busy && !ended) {
      pendingModelChoice = model
      pushLine('/models')
    }
  }

  const mapKernel = (event: PiKernelEvent) => {
    if (event.type === 'text_delta' && event.text) {
      emit({ type: 'assistant_delta', text: event.text })
      return
    }
    if (event.type === 'reasoning_delta' && event.text) {
      emit({ type: 'thinking', text: event.text })
      return
    }
    if (event.type === 'usage' && event.usage) {
      emit({
        type: 'usage',
        input_tokens: event.usage.input_tokens,
        output_tokens: event.usage.output_tokens,
        reasoning_tokens: event.usage.reasoning_tokens,
        ...(typeof event.usage.cache_read_tokens === 'number' && event.usage.cache_read_tokens > 0
          ? { cache_read_tokens: event.usage.cache_read_tokens }
          : {}),
        ...(typeof event.usage.cache_write_tokens === 'number' && event.usage.cache_write_tokens > 0
          ? { cache_write_tokens: event.usage.cache_write_tokens }
          : {}),
        cost_usd: event.usage.cost_usd,
      })
      return
    }
    if (event.type === 'tool_started' || event.type === 'tool_completed') {
      if (event.tool_name === 'critique_write_file' && event.detail && event.type === 'tool_completed') {
        if (!changedPaths.includes(event.detail)) changedPaths.push(event.detail)
        emitChanges()
      }
      emit({
        type: 'tool',
        name: event.tool_name,
        tool_call_id: event.tool_call_id,
        tool_action: event.tool_action,
        detail: event.detail,
        ...(typeof event.duration_ms === 'number' ? { duration_ms: event.duration_ms } : {}),
        phase: event.type === 'tool_started' ? 'started' : event.error ? 'failed' : 'completed',
      })
      if (event.tool_name === 'critique_task') {
        emit({
          type: 'agent',
          name: event.tool_name,
          detail: event.detail,
          phase: event.type === 'tool_started' ? 'started' : 'completed',
        })
      }
      return
    }
    if (event.type === 'session_failed') {
      emit({ type: 'error', text: humanizeCritiqueCodeWebError(event.error ?? event.detail ?? 'session failed') })
    }
  }

  const matchesSessionPattern = (preview: string) => sessionPatterns.includes(preview) || matchesApprovalPrefix(preview, sessionPrefixes)

  const approveExec = async (request: AuthorExecRequest): Promise<AuthorExecDecision> => {
    const config = await loadCritiqueCodeRuntimeConfig(env)
    if (resolveApprovalPolicy(config.settings) === 'always' || matchesSessionPattern(request.preview)) {
      approvalLog = recordApproval(approvalLog, {
        decision: 'always',
        preview: request.preview,
        purpose: request.purpose,
        scope: matchesSessionPattern(request.preview) ? 'session' : 'forever',
      }, input.now)
      emit({ type: 'note', text: `Run approved (always). ${request.preview} Output is not Evidence.` })
      return 'approve'
    }
    return new Promise<AuthorExecDecision>((resolve) => {
      const now = (input.now ?? (() => new Date()))()
      const nowMs = now.getTime()
      for (const [existingId, existing] of execs.entries()) {
        if (Date.parse(existing.expires_at) <= nowMs) {
          execs.delete(existingId)
          if (pendingExec?.id === existingId) pendingExec = undefined
          existing.resolve('deny')
        }
      }
      const id = randomBytes(9).toString('hex')
      const expires_at = new Date(nowMs + EXEC_APPROVAL_TTL_MS).toISOString()
      const args_digest = createHash('sha256').update(JSON.stringify({
        id, request, repositoryRoot, activeId, expires_at, agent: siteRelay?.agentId, epoch: siteRelay?.sessionEpoch,
      })).digest('hex')
      const pending: PendingExec = { id, purpose: request.purpose, preview: request.preview, args_digest, chat_id: activeId, expires_at, resolve }
      execs.set(id, pending)
      pendingExec = { id, purpose: request.purpose, preview: request.preview, args_digest, chat_id: activeId, expires_at }
      emit({ type: 'exec_request', id, purpose: request.purpose, preview: request.preview, args_digest, expires_at } as AuthorUiEvent)
    })
  }

  const snapshot = () => {
    const badges = dualModelBadges({ author_model: model, review_models: reviewModels })
    const gate = currentGate()
    return {
    repository_root: repositoryRoot,
    model,
    models: modelChoices,
    review_model: reviewModels[0],
    badges,
    busy,
    changed_paths: [...changedPaths],
    last_review_text: lastReviewText,
    last_conclusion: lastConclusion,
    last_review_trust: reviewCardTrust(lastConclusion ?? lastReviewText),
    none_promoted_copy: NONE_PROMOTED_COPY,
    findings: lastFindings,
    history: reviewHistory,
    compare: lastCompare,
    watch: watchOn,
    gate,
    context_budget: contextBudgetTokens(model),
    sessions: sessionSummaries(),
    active_session_id: activeId,
    approval_patterns: [...sessionPatterns],
    approval_prefixes: [...sessionPrefixes],
    exec_approval: execApproval,
    agent_mode: agentMode,
    autonomy,
    thinking_level: thinkingLevel,
    event_id: eventSeq,
    ...(pendingExec ? { pending_exec: pendingExec } : {}),
    ...(ended ? { ended } : {}),
  }
  }

  const originOk = (req: IncomingMessage, port: number) => originAllowed({
    origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
    host_header: typeof req.headers.host === 'string' ? req.headers.host : undefined,
    port,
    access,
  })

  const tokenOk = (req: IncomingMessage) => {
    const header = req.headers['x-critique-code-token']
    if (typeof header === 'string' && header === token) return true
    const cookieToken = readCookieValue(req.headers.cookie, PAIR_SESSION_COOKIE)
    if (cookieToken && cookieToken === token) return true
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    return url.searchParams.get('token') === token
  }

  const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
    if (chunks.length === 0) return {}
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
      return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
    } catch {
      return {}
    }
  }

  const send = (res: ServerResponse, status: number, body: unknown, contentType = 'application/json; charset=utf-8') => {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    res.writeHead(status, {
      'content-type': contentType,
      'cache-control': 'no-store',
    })
    res.end(text)
  }

  const server = createServer(async (req, res) => {
    const port = listeningPort()
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    const path = url.pathname
    if (req.method === 'GET' && path === '/') {
      if (access === 'pair' && !tokenOk(req)) {
        send(res, 200, critiqueCodePairPage({
          repository_name: basename(repositoryRoot),
          listen: `${bindHost}:${port}`,
        }), 'text/html; charset=utf-8')
        return
      }
      const pageConfig = await loadCritiqueCodeRuntimeConfig(env)
      const html = critiqueCodeWebPage({
        repository_name: basename(repositoryRoot),
        repository_root: repositoryRoot,
        branch: gitBranch(repositoryRoot),
        model,
        models: modelChoices,
        review_model: reviewModels[0] ?? 'unset',
        thinking_level: thinkingLevel,
        icons: webModelIconMap(),
        listen: access === 'pair'
          ? (listLanAddresses()[0] ? `${listLanAddresses()[0]!.address}:${port}` : `0.0.0.0:${port}`)
          : `127.0.0.1:${port}`,
        surface: access === 'pair' ? 'remote' : 'loopback',
        portals: connectedPortals,
        boot: {
          legend: TRUST_LEGEND,
          depths: REVIEW_DEPTHS,
          lenses: REVIEW_LENSES,
          palette: commandPaletteItems({ watch: watchOn, autonomy, voice: false }),
          skills: skillPanelRows(builtinCritiqueCodeSkills()),
          credentials: providerConnections({ credentials: pageConfig.credentials, route: routeForModel(parseCritiqueCodeModels(model)[0] ?? DEFAULT_INFERENCE_MODEL), custom_openai: pageConfig.settings?.custom_openai }),
          routes: settingsRoutes(),
          none_promoted: NONE_PROMOTED_COPY,
        },
      }).replaceAll('__CRITIQUE_CODE_TOKEN__', token)
      send(res, 200, html, 'text/html; charset=utf-8')
      return
    }
    if (req.method === 'POST' && path === '/api/pair') {
      if (access !== 'pair' || !pairing) {
        send(res, 404, { error: 'pairing is off' })
        return
      }
      const now = (input.now ?? (() => new Date()))()
      const clientKey = req.socket.remoteAddress || 'unknown'
      const rateCheck = pairingRateLimiter?.check(clientKey, now.getTime())
      if (rateCheck && !rateCheck.allowed) {
        res.writeHead(429, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'retry-after': String(Math.ceil(rateCheck.retryAfterMs / 1000)),
        })
        res.end(JSON.stringify({ error: 'too many pairing attempts; try again later' }))
        return
      }
      if (isPairingExpired(pairing, now)) {
        send(res, 410, { error: 'pairing pin expired; restart remote pairing' })
        return
      }
      const body = await readJson(req)
      if (!pinsMatch(pairing.pin, String(body.pin ?? ''))) {
        pairingRateLimiter?.recordFailure(clientKey, now.getTime())
        send(res, 401, { error: 'bad pairing pin' })
        return
      }
      pairingRateLimiter?.clear(clientKey)
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'set-cookie': `${PAIR_SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/`,
      })
      res.end(JSON.stringify({ ok: true, token, url: '/' }))
      return
    }
    if (req.method === 'POST' && path === '/api/portal/inbound') {
      const stored = await loadCritiqueCodePortals(env)
      const header = req.headers['x-critique-portal-secret']
      const secret = stored.webhook?.secret
      if (!secret || !webhookAuthorized(secret, typeof header === 'string' ? header : undefined)) {
        send(res, 401, { error: 'unauthorized' })
        return
      }
      const body = await readJson(req)
      const text = String(body.text ?? body.prompt ?? '').trim()
      if (!text) {
        send(res, 400, { error: 'text required' })
        return
      }
      emit({ type: 'user', text })
      const queued = pushLine(text)
      send(res, queued ? 202 : 409, { ok: queued, portal: 'webhook' })
      return
    }
    if (req.method === 'GET' && path === '/api/events') {
      if (!tokenOk(req)) {
        send(res, 401, { error: 'unauthorized' })
        return
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      })
      res.write(`data: ${JSON.stringify({ type: 'busy', busy })}\n\n`)
      const lastId = Number(req.headers['last-event-id'] || url.searchParams.get('lastEventId') || 0)
      if (Number.isFinite(lastId) && lastId > 0) {
        for (const row of eventLog) {
          if (row.id > lastId) res.write(`id: ${row.id}\ndata: ${JSON.stringify(row.event)}\n\n`)
        }
      }
      clients.add(res)
      req.on('close', () => { clients.delete(res) })
      return
    }
    if (!tokenOk(req)) {
      send(res, 401, { error: 'unauthorized' })
      return
    }
    if (!originOk(req, port)) {
      send(res, 403, { error: 'origin refused' })
      return
    }
    if (req.method === 'GET' && path === '/api/snapshot') {
      send(res, 200, { ...snapshot(), events: activeChat().events, ...workingTreeChanges(repositoryRoot) })
      return
    }
    if (req.method === 'GET' && path === '/api/changes') {
      const file = url.searchParams.get('path')?.trim()
      if (file) {
        try {
          send(res, 200, await workingTreeFilePatch(repositoryRoot, file))
        } catch (error) {
          send(res, 400, { error: error instanceof Error ? error.message : String(error) })
        }
        return
      }
      send(res, 200, workingTreeChanges(repositoryRoot))
      return
    }
    if (req.method === 'POST' && path === '/api/terminal') {
      const body = await readJson(req)
      const command = String(body.command ?? body.text ?? '').trim()
      if (!command || command.length > 4_096) {
        send(res, 400, { error: 'command required' })
        return
      }
      if (ended) {
        send(res, 409, { error: 'session ended' })
        return
      }
      const requestedTimeout = Number(body.timeout_ms)
      if (Number.isFinite(requestedTimeout) && requestedTimeout > 0) {
        termTimeoutMs = Math.max(5_000, Math.min(requestedTimeout, 30 * 60_000))
      }
      const background = body.background === true
      emit({ type: 'term', text: `$ ${command}\n` })
      const child = spawn('/bin/sh', ['-c', command], {
        cwd: repositoryRoot,
        env: {
          ...env,
          PATH: env.PATH ?? '/usr/bin:/bin',
          HOME: env.HOME ?? '',
          TERM: 'dumb',
          LANG: env.LANG ?? 'en_US.UTF-8',
        },
        stdio: ['ignore', 'pipe', 'pipe'] as const,
      })
      const onChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        if (text) emit({ type: 'term', text })
      }
      child.stdout.on('data', onChunk)
      child.stderr.on('data', onChunk)
      const timer = background ? undefined : setTimeout(() => child.kill('SIGTERM'), termTimeoutMs)
      child.on('close', (code: number | null) => {
        if (timer) clearTimeout(timer)
        emit({ type: 'term', text: code === 0 ? '' : `\nexit ${code ?? 'killed'}\n` })
        emitChanges()
      })
      send(res, 202, { ok: true })
      return
    }
    if (req.method === 'POST' && path === '/api/sessions') {
      const chat: WebChat = {
        id: randomBytes(6).toString('hex'),
        title: 'New session',
        created_at: (input.now ?? (() => new Date()))().toISOString(),
        events: [],
      }
      chats.unshift(chat)
      activeId = chat.id
      persistChats()
      pushLine(`/new ${chat.id}`)
      emit({ type: 'session_reset', id: chat.id, title: chat.title, sessions: sessionSummaries() })
      send(res, 200, { ok: true, id: chat.id, sessions: sessionSummaries() })
      return
    }
    if (req.method === 'POST' && path === '/api/sessions/fork') {
      const source = activeChat()
      const chat: WebChat = {
        id: randomBytes(6).toString('hex'),
        title: `${source.title === 'New session' ? 'Fork' : source.title} · fork`,
        created_at: (input.now ?? (() => new Date()))().toISOString(),
        events: source.events.map((event) => ({ ...event })),
      }
      chats.unshift(chat)
      activeId = chat.id
      persistChats()
      pushLine(`/fork ${chat.id}`)
      emit({ type: 'session_load', id: chat.id, title: chat.title, events: chat.events, sessions: sessionSummaries() })
      send(res, 200, { ok: true, id: chat.id, sessions: sessionSummaries() })
      return
    }
    if ((req.method === 'DELETE' && path.startsWith('/api/sessions/') && path !== '/api/sessions/delete')
      || (req.method === 'POST' && path === '/api/sessions/delete')) {
      let id: string
      if (req.method === 'DELETE') {
        try { id = decodeURIComponent(path.slice('/api/sessions/'.length)).trim() } catch { id = '' }
      } else {
        id = String((await readJson(req)).id ?? '').trim()
      }
      const index = chats.findIndex((item) => item.id === id)
      if (!id || index < 0) {
        send(res, 404, { error: 'unknown session' })
        return
      }
      chats.splice(index, 1)
      const wasActive = activeId === id
      let created = false
      if (chats.length === 0) {
        chats.push({
          id: randomBytes(6).toString('hex'),
          title: 'New session',
          created_at: (input.now ?? (() => new Date()))().toISOString(),
          events: [],
        })
        created = true
      }
      if (wasActive) activeId = chats[Math.min(index, chats.length - 1)]!.id
      persistChats()
      if (wasActive) {
        const next = activeChat()
        if (!ended) pushLine(created ? `/new ${next.id}` : `/open ${next.id}`)
        emit({ type: 'session_load', id: next.id, title: next.title, events: next.events, sessions: sessionSummaries() })
      } else {
        emit({ type: 'session_list', sessions: sessionSummaries(), id: activeId })
      }
      send(res, 200, { ok: true, deletedId: id, activeId, sessions: sessionSummaries() })
      return
    }
    if (req.method === 'POST' && path === '/api/sessions/select') {
      const body = await readJson(req)
      const id = String(body.id ?? '').trim()
      const chat = chats.find((item) => item.id === id)
      if (!chat) {
        send(res, 404, { error: 'unknown session' })
        return
      }
      activeId = chat.id
      persistChats()
      pushLine(`/open ${chat.id}`)
      emit({ type: 'session_load', id: chat.id, title: chat.title, events: chat.events, sessions: sessionSummaries() })
      send(res, 200, { ok: true, id: chat.id })
      return
    }
    if (req.method === 'POST' && path === '/api/sessions/rename') {
      const body = await readJson(req)
      const id = String(body.id ?? activeId).trim()
      const title = String(body.title ?? '').trim().slice(0, 120)
      const chat = chats.find((item) => item.id === id)
      if (!chat) {
        send(res, 404, { error: 'unknown session' })
        return
      }
      if (!title) {
        send(res, 400, { error: 'title required' })
        return
      }
      chat.title = title
      persistChats()
      if (chat.id === activeId) {
        emit({ type: 'title', title: chat.title, id: chat.id, sessions: sessionSummaries() })
      } else {
        emit({ type: 'session_list', sessions: sessionSummaries(), id: activeId })
      }
      send(res, 200, { ok: true, id: chat.id, title: chat.title, sessions: sessionSummaries() })
      return
    }
    if (req.method === 'GET' && path === '/api/tree') {
      const prefix = url.searchParams.get('prefix')?.trim() ?? ''
      const entries = listWorkspaceTree(repositoryRoot, 2_000, prefix)
      send(res, 200, { entries, tree: nestWorkspaceEntries(entries), truncated: false })
      return
    }
    if (req.method === 'GET' && path === '/api/branches') {
      send(res, 200, listGitBranches(repositoryRoot))
      return
    }
    if (req.method === 'POST' && path === '/api/branch') {
      const body = await readJson(req)
      const name = String(body.name ?? body.branch ?? '').trim()
      const create = body.create === true || body.create_branch === true
      const result = checkoutGitBranch(repositoryRoot, name, create)
      if (result.ok) emitChanges()
      send(res, result.ok ? 200 : 400, { ...result, ...listGitBranches(repositoryRoot) })
      return
    }
    if (req.method === 'GET' && path === '/api/grep') {
      const query = url.searchParams.get('q')?.trim() ?? ''
      send(res, 200, { hits: grepWorkspace(repositoryRoot, query) })
      return
    }
    if (req.method === 'GET' && path === '/api/file') {
      const file = url.searchParams.get('path')?.trim() ?? ''
      try {
        send(res, 200, readWorkspaceFile(repositoryRoot, file))
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (req.method === 'POST' && path === '/api/changes/revert') {
      const body = await readJson(req)
      const file = String(body.path ?? '').trim()
      try {
        revertWorkspacePath(repositoryRoot, file)
        emitChanges()
        send(res, 200, { ok: true })
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (req.method === 'POST' && path === '/api/commit') {
      const body = await readJson(req)
      const message = String(body.message ?? body.text ?? '').trim()
      if (!message) {
        send(res, 400, { error: 'message required' })
        return
      }
      const branch = String(body.branch ?? '').trim()
      const create = body.create === true || body.create_branch === true
      if (create && !branch) {
        send(res, 400, { error: 'branch required' })
        return
      }
      const result = commitOnBranch(repositoryRoot, {
        message,
        ...(branch ? { branch, create } : {}),
      })
      if (result.ok) emitChanges()
      send(res, result.ok ? 200 : 400, result)
      return
    }
    if (req.method === 'POST' && path === '/api/undo') {
      const result = undoLastCommit(repositoryRoot)
      if (result.ok) emitChanges()
      send(res, result.ok ? 200 : 400, result)
      return
    }
    if (req.method === 'POST' && path === '/api/approval-patterns') {
      const body = await readJson(req)
      sessionPatterns = sessionPatterns.filter((pattern) => pattern !== body.remove)
      sessionPrefixes = sessionPrefixes.filter((prefix) => prefix !== body.remove)
      send(res, 200, { ok: true, approval_patterns: [...sessionPatterns], approval_prefixes: [...sessionPrefixes] })
      return
    }
    if (req.method === 'POST' && path === '/api/settings') {
      const body = await readJson(req)
      const mode = body.exec_approval === 'always' ? 'always' : body.exec_approval === 'prompt' ? 'prompt' : undefined
      const nextMode = CRITIQUE_CODE_AGENT_MODES.find((item) => item === body.agent_mode)
      const nextAutonomy = CRITIQUE_CODE_AUTONOMY.find((item) => item === body.autonomy)
      const nextThinking = parseThinkingLevel(body.thinking_level)
      if (access === 'pair' && (mode === 'always' || nextAutonomy === 'auto')) {
        send(res, 403, { error: 'Change persistent permissions on the host.' })
        return
      }
      if (!mode && !nextMode && !nextAutonomy && !nextThinking) {
        send(res, 400, { error: 'settings required' })
        return
      }
      try {
        if (mode || nextMode || nextAutonomy) {
          await persistRuntime({
            ...(mode ? { exec_approval: mode } : {}),
            ...(nextMode ? { agent_mode: nextMode } : {}),
            ...(nextAutonomy ? { autonomy: nextAutonomy } : {}),
          })
        }
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : String(error) })
        return
      }
      if (nextThinking && nextThinking !== thinkingLevel) {
        thinkingLevel = nextThinking
        if (!ended) pushLine(`/thinking ${thinkingLevel}`)
      }
      emit({ type: 'note', text: `Mode ${agentMode} · autonomy ${autonomy} · thinking ${thinkingLevel} · runs ${execApproval === 'always' ? 'always approved' : 'ask first'}.` })
      send(res, 200, { ok: true, exec_approval: execApproval, agent_mode: agentMode, autonomy, thinking_level: thinkingLevel })
      return
    }
    if (req.method === 'POST' && (path === '/api/prompt' || path === '/api/command' || path === '/api/steer')) {
      const body = await readJson(req)
      const images = parseWebPromptImages(body.images)
      const text = String(body.text ?? body.prompt ?? '').trim() || (images.length > 0 ? 'Look at the attached image.' : '')
      if (!text) {
        send(res, 400, { error: 'text required' })
        return
      }
      if (ended) {
        send(res, 409, { error: 'session ended' })
        return
      }
      if (access === 'pair' && text.startsWith('/') && !/^\/(?:review(?: (?:all|since|critical|warnings))?|status|cost|diff|repair|logs|help)$/i.test(text)) {
        send(res, 403, { error: 'Run this command on the host.' })
        return
      }
      let outbound = text
      if (!text.startsWith('/')) {
        const extras: string[] = []
        const refs = Array.isArray(body.refs) ? body.refs : []
        for (const ref of refs.slice(0, 12)) {
          const rel = String(ref ?? '').trim()
          if (!rel) continue
          try {
            const file = readWorkspaceFile(repositoryRoot, rel, 40_000)
            extras.push(`@${file.path}\n\`\`\`\n${file.text}${file.truncated ? '\n…' : ''}\n\`\`\``)
          } catch {
            extras.push(`@${rel} (unreadable)`)
          }
        }
        const mentions = Array.isArray(body.mentions) ? body.mentions : []
        const taggedChats = new Set<string>()
        for (const mention of mentions.slice(0, 8)) {
          const row = mention && typeof mention === 'object' ? mention as Record<string, unknown> : {}
          const id = String(row.id ?? '').trim()
          if (!id || taggedChats.has(id)) continue
          taggedChats.add(id)
          const chat = chats.find((item) => item.id === id)
          if (!chat) continue
          extras.push(formatSessionMention({ title: chat.title, events: chat.events }))
        }
        for (const match of text.matchAll(/@chat:([a-z0-9-]+)/gi)) {
          const id = match[1] ?? ''
          if (!id || taggedChats.has(id)) continue
          taggedChats.add(id)
          const chat = chats.find((item) => item.id === id)
          if (chat) extras.push(formatSessionMention({ title: chat.title, events: chat.events }))
        }
        outbound = prefixPromptForMode(agentMode, extras.length ? `${text}\n\n${extras.join('\n\n')}` : text)
      }
      emit({ type: 'user', text })
      if (!text.startsWith('/')) {
        completionVerified = false
        completionOverridden = false
        completionDigest = undefined
        taskLimitation = undefined
        nameActiveChat(text)
        emitGate()
      }
      const finalLine = images.length > 0 && !text.startsWith('/')
        ? wrapPromptWithImagePaths(
          outbound,
          await writeWebPromptImages({ home: critiqueCodeHome(env), images }),
        )
        : outbound
      const steering = (path === '/api/steer' || body.steer === true) && !text.startsWith('/')
      const queued = steering ? await steerLine(finalLine) : pushLine(finalLine)
      send(res, queued ? 202 : 409, { ok: queued })
      return
    }
    if (req.method === 'POST' && path === '/api/exec') {
      const body = await readJson(req)
      const id = String(body.id ?? '')
      const decision = body.decision === 'always' ? 'always' : body.decision === 'approve' ? 'approve' : 'deny'
      const pending = execs.get(id)
      if (!pending) {
        send(res, 404, { error: 'unknown exec' })
        return
      }
      const nowMs = (input.now ?? (() => new Date()))().getTime()
      if (Date.parse(pending.expires_at) <= nowMs) {
        execs.delete(id)
        if (pendingExec?.id === id) pendingExec = undefined
        pending.resolve('deny')
        emit({ type: 'exec_resolved', id, decision: 'deny' })
        send(res, 410, { error: 'approval request expired' })
        return
      }
      if (decision === 'always' && access === 'pair') {
        send(res, 403, { error: 'Change persistent permissions on the host.' })
        return
      }
      if (pending.chat_id !== activeId || body.args_digest !== pending.args_digest) {
        send(res, 409, { error: 'approval arguments changed' })
        return
      }
      const scope = body.scope === 'session' ? 'session' : body.scope === 'forever' ? 'forever' : 'once'
      execs.delete(id)
      pendingExec = undefined
      approvalLog = recordApproval(approvalLog, {
        decision,
        preview: pending.preview,
        purpose: pending.purpose,
        scope,
      }, input.now)
      if (decision === 'always') {
        if (scope === 'session') {
          const prefix = body.allowPrefix === true ? extractCommandPrefix(pending.preview) : undefined
          if (prefix) {
            if (!sessionPrefixes.includes(prefix)) sessionPrefixes.push(prefix)
          } else if (!sessionPatterns.includes(pending.preview)) sessionPatterns.push(pending.preview)
          pending.resolve('approve')
          emit({ type: 'exec_resolved', id, decision: 'approve' })
          emit({ type: 'note', text: prefix
            ? `Commands starting with \`${prefix}\` are approved for this session. Revoke it in Settings → Approvals. Output is not Evidence.`
            : `This exact command is approved for this session. Revoke it in Settings → Approvals. Output is not Evidence.` })
        } else {
          const config = await loadCritiqueCodeRuntimeConfig(env)
          const parsed = parseCritiqueCodeModels(model)[0]
          const author = parsed
          if (author) {
            await persistRuntime({ exec_approval: 'always', autonomy: 'auto' })
          }
          pending.resolve('approve')
          emit({ type: 'exec_resolved', id, decision: 'approve' })
          emit({ type: 'note', text: 'Always approve is on for critique_run. Output is not Evidence.' })
        }
      } else {
        pending.resolve(decision)
        emit({ type: 'exec_resolved', id, decision })
      }
      send(res, 200, { ok: true, audit: approvalLog.slice(-20) })
      return
    }
    if (req.method === 'POST' && path === '/api/login') {
      try {
        const started = await beginCritiqueInferenceLogin({
          home: critiqueCodeHome(env),
          env,
          io: {
            note: (message) => emit({ type: 'note', text: message }),
          },
        })
        send(res, 202, { ok: true, verification_uri: started.verificationUri })
        void started.finished.then(async () => {
          const config = await loadCritiqueCodeRuntimeConfig(env)
          if (config.settings?.author_model) {
            model = piModelId(config.settings.author_model)
            modelChoices = modelsForRoute(config.settings.route).map((item) => ({
              id: item.value,
              label: item.label,
              inputPrice: item.inputPrice,
              outputPrice: item.outputPrice,
              pricingNote: item.pricingNote ?? (config.settings?.route === 'critique-inference' ? undefined : 'Billed by provider'),
            }))
            emit({ type: 'model', text: model })
          }
          emit({ type: 'note', text: 'Inference is connected. The next prompt uses this key in the current window.' })
        }).catch((error) => {
          const text = error instanceof Error ? error.message : String(error)
          emit({ type: 'error', text: humanizeCritiqueCodeWebError(text) })
        })
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        emit({ type: 'error', text: humanizeCritiqueCodeWebError(text) })
        send(res, 400, { error: humanizeCritiqueCodeWebError(text) })
      }
      return
    }
    if (req.method === 'GET' && path === '/api/models') {
      send(res, 200, {
        model,
        models: modelChoices,
        review_model: reviewModels[0],
        badges: dualModelBadges({ author_model: model, review_models: reviewModels }),
      })
      return
    }
    if (req.method === 'POST' && path === '/api/model') {
      const body = await readJson(req)
      const id = String(body.id ?? body.model ?? '').trim()
      const parsed = parseCritiqueCodeModels(id)[0]
      if (!parsed) {
        send(res, 400, { error: 'Unknown model.' })
        return
      }
      const config = await loadCritiqueCodeRuntimeConfig(env)
      const route = routeForModel(parsed)
      await saveCritiqueCodeRuntimeSettings({
        home: critiqueCodeHome(env),
        settings: settingsFromSelection({
          route,
          author: parsed,
          review: reviewModels.flatMap((id) => parseCritiqueCodeModels(id)),
          exec_approval: execApproval,
          agent_mode: agentMode,
          autonomy,
          ...(config.settings?.custom_openai ? { custom_openai: config.settings.custom_openai } : {}),
        }),
      })
      model = piModelId(parsed)
      emit({ type: 'model', text: model, author_model: model, review_model: reviewModels[0] })
      emit({ type: 'note', text: `Using ${model}. This chat continues with that model.` })
      if (!busy && !ended) {
        pendingModelChoice = id
        pushLine('/models')
      }
      send(res, 200, { ok: true, model, badges: dualModelBadges({ author_model: model, review_models: reviewModels }) })
      return
    }
    if (req.method === 'POST' && path === '/api/review-model') {
      const body = await readJson(req)
      const id = String(body.id ?? body.model ?? '').trim()
      const parsed = parseCritiqueCodeModels(id)[0]
      if (!parsed) {
        send(res, 400, { error: 'Unknown review model.' })
        return
      }
      const config = await loadCritiqueCodeRuntimeConfig(env)
      const author = parseCritiqueCodeModels(model)[0]
      if (!author) {
        send(res, 400, { error: 'No author model.' })
        return
      }
      await saveCritiqueCodeRuntimeSettings({
        home: critiqueCodeHome(env),
        settings: settingsFromSelection({
          route: routeForModel(author),
          author,
          review: [parsed],
          exec_approval: execApproval,
          agent_mode: agentMode,
          autonomy,
          ...(config.settings?.custom_openai ? { custom_openai: config.settings.custom_openai } : {}),
        }),
      })
      reviewModels = [piModelId(parsed)]
      emit({ type: 'model', text: model, author_model: model, review_model: reviewModels[0] })
      send(res, 200, { ok: true, badges: dualModelBadges({ author_model: model, review_models: reviewModels }) })
      return
    }
    if (req.method === 'GET' && path === '/api/studio') {
      const ops = new FileSessionOpsStore(storeRoot)
      await ops.load()
      const cursor = await new FileReviewCheckpointStore(storeRoot).load()
      const skills = await discoverCritiqueCodeSkills({ cwd: repositoryRoot, env })
      const runtimeConfig = await loadCritiqueCodeRuntimeConfig(env)
      const suppressed = new Set(ops.state().suppressions.map((item) => item.fingerprint))
      const chatUsage = activeChat().events
        .filter((event) => event.type === 'usage')
        .map((event) => ({
          at: new Date().toISOString(),
          source: 'author' as const,
          model: model,
          input_tokens: Number(event.input_tokens || 0),
          output_tokens: Number(event.output_tokens || 0),
          cost_usd: event.cost_usd,
        }))
      send(res, 200, {
        ...snapshot(),
        badges: dualModelBadges({ author_model: model, review_models: reviewModels }),
        palette: commandPaletteItems({ watch: watchOn, autonomy, voice: false }),
        skills: skillPanelRows(skills),
        costs: costBreakdown([...ops.state().costs, ...chatUsage]),
        audit: approvalLog,
        timeline: checkpointTimeline({
          cursor: cursor ? {
            review_run_id: cursor.review_run_id,
            created_at: cursor.created_at,
            conclusion: cursor.conclusion,
          } : null,
          snapshots: ops.state().snapshots,
          runs: reviewHistory.map((row) => ({
            review_run_id: row.review_run_id,
            completed_at: row.at,
            conclusion: row.conclusion,
            promoted: row.promoted,
            depth: row.depth,
          })),
        }),
        credentials: providerConnections({ credentials: runtimeConfig.credentials, route: routeForModel(parseCritiqueCodeModels(model)[0] ?? DEFAULT_INFERENCE_MODEL), custom_openai: runtimeConfig.settings?.custom_openai }),
        routes: settingsRoutes(),
        suppressed: [...suppressed],
        review_command: formatReviewCommand({ mode: 'since' }),
      })
      return
    }
    if (req.method === 'POST' && path === '/api/interrupt') {
      emit({ type: 'interrupt', text: 'Stopping the author turn.' })
      await interruptAuthor?.()
      send(res, 202, { ok: true })
      return
    }
    if (req.method === 'POST' && path === '/api/import') {
      const body = await readJson(req)
      const rel = String(body.path ?? '').trim()
      const contents = String(body.contents ?? '')
      if (!rel || contents.length > 1_000_000) {
        send(res, 400, { error: 'path and contents required (max 1MB).' })
        return
      }
      try {
        const written = writeWorkspaceFile(repositoryRoot, rel, contents)
        emit({ type: 'note', text: `Imported ${written.path} into the working tree.` })
        emitChanges()
        send(res, 200, written)
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (req.method === 'POST' && path === '/api/keys') {
      const body = await readJson(req)
      const kind = CRITIQUE_CODE_CREDENTIAL_KINDS.find((item) => item === body.kind)
      const key = String(body.key ?? '').trim()
      if (!kind || !key) {
        send(res, 400, { error: 'kind and key required.' })
        return
      }
      try {
        const home = critiqueCodeHome(env)
        let before = await loadCritiqueCodeRuntimeConfig(env)
        let customOpenAi = before.settings?.custom_openai
        if (kind === 'custom-openai') {
          const baseUrl = String(body.base_url ?? '').trim().replace(/\/+$/, '')
          const name = String(body.name ?? '').trim() || 'Custom OpenAI'
          let parsedUrl: URL
          try { parsedUrl = new URL(baseUrl) } catch { throw new Error('Enter a valid OpenAI-compatible base URL.') }
          if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
            throw new Error('The custom endpoint must use http:// or https://.')
          }
          customOpenAi = { id: 'custom-openai', name, base_url: baseUrl }
        }
        await saveCritiqueCodeCredential({ home, kind: kind as CritiqueCodeCredentialKind, key })
        try {
          const driverModule = await import('./earendil-pi-driver.ts')
          await driverModule.refreshCritiqueCodePiRuntimeAuth(env)
        } catch { /* best-effort: a restart still picks the key up */ }
        const route = providerRouteForCredentialKind(kind as CritiqueCodeCredentialKind)
        if (route && body.activate !== false) {
          await activateProviderRoute(route, customOpenAi)
          before = await loadCritiqueCodeRuntimeConfig(env)
        } else {
          before = await loadCritiqueCodeRuntimeConfig(env)
        }
        emit({ type: 'note', text: `Connected ${kind}. The key stays on this machine.` })
        send(res, 200, {
          ok: true,
          model,
          models: modelChoices,
          credentials: providerConnections({ credentials: before.credentials, route: routeForModel(parseCritiqueCodeModels(model)[0] ?? DEFAULT_INFERENCE_MODEL), custom_openai: before.settings?.custom_openai }),
        })
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (req.method === 'POST' && path === '/api/provider') {
      const body = await readJson(req)
      const route = String(body.route ?? '').trim() as CritiqueCodeProviderRoute
      const config = await loadCritiqueCodeRuntimeConfig(env)
      if (!config.credentials.some((item) => providerRouteForCredentialKind(item.kind) === route)) {
        send(res, 409, { error: 'Connect this provider before using it.' })
        return
      }
      try {
        await activateProviderRoute(route)
        const next = await loadCritiqueCodeRuntimeConfig(env)
        send(res, 200, {
          ok: true,
          model,
          models: modelChoices,
          credentials: providerConnections({ credentials: next.credentials, route: routeForModel(parseCritiqueCodeModels(model)[0] ?? DEFAULT_INFERENCE_MODEL), custom_openai: next.settings?.custom_openai }),
        })
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (req.method === 'POST' && path === '/api/keys/remove') {
      const body = await readJson(req)
      const kind = CRITIQUE_CODE_CREDENTIAL_KINDS.find((item) => item === body.kind)
      if (!kind) {
        send(res, 400, { error: 'provider required.' })
        return
      }
      try {
        const config = await loadCritiqueCodeRuntimeConfig(env)
        const credential = config.credentials.find((item) => item.kind === kind)
        if (credential?.source === 'environment') {
          send(res, 409, { error: `Remove ${CREDENTIAL_FIELDS.find((item) => item.kind === kind)?.env ?? 'the provider variable'} from the environment to disconnect it.` })
          return
        }
        await removeCritiqueCodeCredential({ home: critiqueCodeHome(env), kind, auth: config.auth, env })
        let next = await loadCritiqueCodeRuntimeConfig(env)
        if (config.settings?.route === providerRouteForCredentialKind(kind)) {
          const fallback = preferredCritiqueCodeRoute(next.credentials)
          if (fallback) {
            await activateProviderRoute(fallback)
            next = await loadCritiqueCodeRuntimeConfig(env)
          }
        }
        emit({ type: 'note', text: `Disconnected ${kind}.` })
        send(res, 200, {
          ok: true,
          credentials: providerConnections({ credentials: next.credentials, route: routeForModel(parseCritiqueCodeModels(model)[0] ?? DEFAULT_INFERENCE_MODEL), custom_openai: next.settings?.custom_openai }),
        })
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (req.method === 'POST' && path === '/api/voice') {
      const body = await readJson(req)
      const b64 = String(body.wav_b64 ?? body.audio ?? '').trim()
      if (!b64) {
        send(res, 400, { error: 'wav_b64 required' })
        return
      }
      const config = await loadCritiqueCodeRuntimeConfig(env)
      const target = resolveVoiceTranscriptionTarget({ env, auth: config.auth })
      if ('error' in target) {
        send(res, 400, { error: target.error })
        return
      }
      try {
        const wav = Buffer.from(b64, 'base64')
        const result = await transcribeCritiqueCodeAudio({ wav, target })
        if ('error' in result) {
          send(res, 400, { error: result.error })
          return
        }
        send(res, 200, { transcript: result.transcript })
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (req.method === 'GET' && path === '/api/commit-preview') {
      const tree = workingTreeChanges(repositoryRoot)
      implemented = tree.files.length > 0
      if (completionDigest) {
        const expected = completionDigest
        completionVerified = false
        completionOverridden = false
        void buildWorkingTreeCapsule({ repositoryRoot }).then((capsule) => {
          if (completionDigest !== expected) return
          completionVerified = capsule.digest === expected
          if (!completionVerified) completionDigest = undefined
          emitGate()
        }).catch(() => { completionVerified = false; completionOverridden = false; emitGate() })
      }
      changedPaths.splice(0, changedPaths.length, ...tree.files.map((file) => file.path))
      emitGate()
      const conclusion = lastConclusion ?? ''
      const message = [
        lastFindings.length ? `fix: ${lastFindings[0]?.claim.slice(0, 72)}` : 'wip: working tree',
        '',
        conclusion === 'none_promoted' ? NONE_PROMOTED_COPY : conclusion,
        lastReviewRunId ? `Review ${lastReviewRunId}` : '',
      ].filter(Boolean).join('\n')
      send(res, 200, {
        message,
        files: tree.files,
        branch: tree.branch,
        suggested_branch: suggestedBranchName(tree.files),
        pr_body: lastReviewText,
      })
      return
    }
    send(res, 404, { error: 'not found' })
  })

  let portValue = 0
  const listeningPort = () => portValue

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(input.port ?? 0, bindHost, () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('CritiqueCode web UI failed to bind.'))
        return
      }
      portValue = address.port
      resolve()
    })
  })

  const url = `http://127.0.0.1:${portValue}`
  const lan = access === 'pair' ? listLanAddresses() : []
  let urls = pairingUrls({ port: portValue, token, addresses: lan })
  const portalHost = {
    push(line: string) {
      if (!line.startsWith('/')) {
        nameActiveChat(line)
        emit({ type: 'user', text: line })
      }
      return pushLine(line)
    },
    async steer(line: string) {
      if (!line.startsWith('/')) {
        nameActiveChat(line)
        emit({ type: 'user', text: line })
      }
      return await steerLine(line)
    },
    approve(id: string, decision: 'approve' | 'deny' | 'always') {
      const pending = execs.get(id)
      if (!pending || pending.chat_id !== activeId) return false
      if (Date.parse(pending.expires_at) <= (input.now ?? (() => new Date()))().getTime()) {
        execs.delete(id)
        if (pendingExec?.id === id) pendingExec = undefined
        pending.resolve('deny')
        emit({ type: 'exec_resolved', id, decision: 'deny' })
        return false
      }
      execs.delete(id)
      pendingExec = undefined
      const resolved: AuthorExecDecision = decision === 'deny' ? 'deny' : 'approve'
      pending.resolve(resolved)
      emit({ type: 'exec_resolved', id, decision: resolved })
      if (decision === 'always') {
        void persistRuntime({ exec_approval: 'always', autonomy: 'auto' })
        emit({ type: 'note', text: 'Always approve is on for critique_run. Output is not Evidence.' })
      }
      return true
    },
    interrupt() {
      emit({ type: 'interrupt', text: 'Stopping the author turn.' })
      void interruptAuthor?.()
    },
    async requestDiff(filePath?: string) {
      const tree = readCachedTree(true)
      const DIFF_CAP = 22_000
      try {
        if (filePath) {
          const patch = await workingTreeFilePatch(repositoryRoot, filePath)
          const raw = patch.patch || '(No diff for this file.)'
          const truncated = raw.length > DIFF_CAP
          emit({
            type: 'diff',
            path: patch.path,
            branch: tree.branch,
            diff: truncated ? `${raw.slice(0, DIFF_CAP)}\n… (diff truncated)` : raw,
            truncated,
          })
          return
        }
        if (tree.files.length === 0) {
          emit({
            type: 'diff',
            branch: tree.branch,
            diff: 'Working tree is clean — no uncommitted changes.',
            truncated: false,
          })
          return
        }
        const chunks: string[] = []
        let total = 0
        let truncated = false
        for (const file of tree.files.slice(0, 12)) {
          const patch = await workingTreeFilePatch(repositoryRoot, file.path)
          if (!patch.patch) continue
          const block = `### ${file.path} (+${file.added} -${file.deleted})\n${patch.patch}`
          if (total + block.length > DIFF_CAP) {
            chunks.push(block.slice(0, Math.max(0, DIFF_CAP - total)))
            truncated = true
            break
          }
          chunks.push(block)
          total += block.length + 2
        }
        if (tree.files.length > 12) truncated = true
        emit({
          type: 'diff',
          branch: tree.branch,
          diff: chunks.join('\n\n') || '(No textual diff available.)',
          truncated,
        })
      } catch (error) {
        emit({ type: 'error', text: error instanceof Error ? error.message : 'Could not read diff.' })
      }
    },
    startReview(options?: { depth?: string; focus?: string[]; base_ref?: string }) {
      const depth = REVIEW_DEPTHS.find((item) => item === options?.depth) ?? 'standard'
      const cmd = formatReviewCommand({
        depth,
        ...(options?.focus && options.focus.length > 0 ? { focus: options.focus } : {}),
        ...(options?.base_ref ? { base_ref: options.base_ref } : {}),
      })
      emit({ type: 'note', text: `Starting remote review (${cmd})…` })
      pushLine(cmd)
    },
    startRepair() {
      emit({ type: 'note', text: 'Starting remote repair…' })
      pushLine('/repair')
    },
    async setModel(id: string) {
      const parsed = parseCritiqueCodeModels(id)[0]
      if (!parsed) {
        emit({ type: 'error', text: `Unknown model: ${id}` })
        return
      }
      try {
        const config = await loadCritiqueCodeRuntimeConfig(env)
        const route = routeForModel(parsed)
        await saveCritiqueCodeRuntimeSettings({
          home: critiqueCodeHome(env),
          settings: settingsFromSelection({
            route,
            author: parsed,
            review: reviewModels.flatMap((entry) => parseCritiqueCodeModels(entry)),
            exec_approval: execApproval,
            agent_mode: agentMode,
            autonomy,
            ...(config.settings?.custom_openai ? { custom_openai: config.settings.custom_openai } : {}),
          }),
        })
        model = piModelId(parsed)
        emit({ type: 'model', text: model, author_model: model, review_model: reviewModels[0] })
        emit({ type: 'note', text: `Switched author model to ${model}.` })
        if (!busy && !ended) {
          pendingModelChoice = id
          pushLine('/models')
        }
      } catch (error) {
        emit({ type: 'error', text: error instanceof Error ? error.message : 'Could not switch model.' })
      }
    },
    setThinking(level: string) {
      const next = parseThinkingLevel(level)
      if (!next) return
      thinkingLevel = next
      if (!ended) pushLine(`/thinking ${thinkingLevel}`)
      emit({ type: 'note', text: `Thinking level set to ${thinkingLevel}.` })
    },
    newSession() {
      if (ended) return
      const chat: WebChat = {
        id: randomBytes(6).toString('hex'),
        title: 'New session',
        created_at: (input.now ?? (() => new Date()))().toISOString(),
        events: [],
      }
      chats.unshift(chat)
      activeId = chat.id
      persistChats()
      emit({ type: 'session_reset', id: chat.id, title: chat.title, sessions: sessionSummaries() })
      emit({ type: 'note', text: 'Started a fresh session.' })
      pushLine(`/new ${chat.id}`)
    },
    pendingExecId: () => pendingExec?.id,
    pendingExecDigest: () => pendingExec?.args_digest,
    onMessage(message: { portal: string; from: string }) {
      emit({ type: 'note', text: `${message.portal} · ${message.from}` })
    },
  }
  if ((input.portals && input.portals.length > 0) || access === 'pair') {
    const startedPortals = await startConfiguredPortals({
      env,
      host: portalHost,
      ...(input.portals ? { kinds: input.portals } : {}),
    })
    portalAdapters = startedPortals.adapters
    connectedPortals = startedPortals.kinds
    if (startedPortals.limitation && input.portals && input.portals.length > 0) {
      input.stderr.write(`${startedPortals.limitation}\n`)
    }
  }
  if (input.anywhere) {
    const tunnel = await (input.tunnel ?? startOutboundTunnel)({ port: portValue, env })
    if ('url' in tunnel) {
      tunnelHandle = tunnel
      urls = pairingUrls({ port: portValue, token, addresses: lan, tunnel_url: tunnel.url })
    } else {
      input.stderr.write(`${tunnel.limitation}\n`)
    }
  }
  if (siteEnabled) {
    if (!inferenceKey) {
      input.stderr.write('Website connect needs critique-code login (or CRITIQUE_API_KEY). Kernel stays on this laptop.\n')
    } else {
      const startedSite = await startCritiqueCodeSiteRelay({
        env,
        apiKey: inferenceKey,
        ...(siteOfferCode ? { offerCode: siteOfferCode } : {}),
        ...(siteFetch ? { fetch: siteFetch } : {}),
        cwd: repositoryRoot,
        repository: basename(repositoryRoot),
        host: portalHost,
        journalDirectory: join(storeRoot, 'relay'),
        takeEvents: () => siteEvents.splice(0, siteEvents.length),
        takeDroppedEvents: () => {
          const count = droppedSiteEvents
          droppedSiteEvents = 0
          return count
        },
        snapshot: () => {
          const tree = readCachedTree()
          const gate = currentGate()
          return {
            busy,
            model,
            review_model: reviewModels[0] ?? null,
            thinking_level: thinkingLevel,
            autonomy,
            branch: tree.branch,
            session_title: activeChat().title,
            changed_count: tree.files.length,
            added: tree.added,
            deleted: tree.deleted,
            changed_files: tree.files.slice(0, 40).map((file) => ({
              path: file.path,
              added: file.added,
              deleted: file.deleted,
              kind: file.kind ?? 'modified',
            })),
            models: modelChoices.slice(0, 24).map((choice) => ({
              id: choice.id,
              label: choice.label,
            })),
            gate: {
              current: gate.current,
              shippable: gate.shippable,
              conclusion: lastConclusion ?? null,
              promoted_count: lastFindings.filter((item) => item.status === 'promoted' || item.status === 'repairing').length,
            },
            pending_exec: pendingExec
              ? {
                  id: pendingExec.id,
                  preview: pendingExec.preview,
                  purpose: pendingExec.purpose,
                  args_digest: pendingExec.args_digest,
                  expires_at: pendingExec.expires_at,
                }
              : null,
          }
        },
        note: (message) => input.stderr.write(`${message}\n`),
      })
      if ('limitation' in startedSite) input.stderr.write(`${startedSite.limitation}\n`)
      else siteRelay = startedSite
    }
  }
  if (access === 'pair' || siteRelay) {
    input.stderr.write(formatRemoteBanner({
      repository_name: basename(repositoryRoot),
      ...(pairing ? { pin_display: pairing.pin_display } : {}),
      urls: {
        loopback: urls.loopback,
        lan: urls.lan,
        ...(urls.tunnel ? { tunnel: urls.tunnel } : {}),
      },
      ...(siteRelay ? { cloud_url: siteRelay.url } : {}),
      portals: connectedPortals,
    }))
  } else {
    input.stderr.write(`CritiqueCode web UI ${url}\nLoopback only. The author session stays in this process.\n`)
  }

  const onController = (event: Parameters<NonNullable<Parameters<typeof runLocalCritiqueCodeAuthor>[0]['on_controller']>>[0]) => {
      if (event.type === 'lifecycle') {
        if (event.checking !== undefined) checking = event.checking
        if (event.completion_verified !== undefined) completionVerified = event.completion_verified
        if (event.completion_basis !== undefined) completionOverridden = event.completion_basis === 'user_override'
        if (event.workspace_digest && (event.completion_verified || event.completion_basis === 'user_override')) completionDigest = event.workspace_digest
        if (event.completion_verified === false && event.completion_basis !== 'user_override') {
          completionDigest = undefined
          completionOverridden = false
        }
        if (event.limitation) taskLimitation = event.limitation
        emitGate()
        return
      }
      if (event.type === 'watch') {
        watchOn = event.watch === true
        emit({ type: 'watch', watch: watchOn })
        emitGate()
        return
      }
      if (event.type === 'repair') {
        repairing = event.repairing === true
        if (event.repaired_verified) repairedVerified = true
        emitGate()
        return
      }
      if (event.type === 'compare' && event.compare) {
        const leftFindings = (event.compare.left_findings ?? []).map((finding) => toWorkbenchFinding({
          finding,
          review_run_id: event.compare?.left_run_id ?? 'review_compare_left',
        }))
        const rightFindings = (event.compare.right_findings ?? []).map((finding) => toWorkbenchFinding({
          finding,
          review_run_id: event.compare?.right_run_id ?? 'review_compare_right',
        }))
        lastCompare = compareFindingSets(
          { model: event.compare.left_model, review_run_id: event.compare.left_run_id, findings: leftFindings },
          { model: event.compare.right_model, review_run_id: event.compare.right_run_id, findings: rightFindings },
        )
        emit({ type: 'compare', text: `${event.compare.left_model} vs ${event.compare.right_model}` })
        return
      }
      if (event.type === 'review') {
        reviewing = event.reviewing === true
        if (event.conclusion) lastConclusion = event.conclusion
        if (event.review_run_id) lastReviewRunId = event.review_run_id
        if (event.depth) lastDepth = event.depth
        if (event.findings) {
          lastFindings = event.findings.map((finding) => toWorkbenchFinding({
            finding,
            review_run_id: event.review_run_id ?? lastReviewRunId ?? 'review_unknown',
          }))
        }
        if (event.review_run_id && event.conclusion && !event.reviewing) {
          reviewHistory = [
            ...reviewHistory.filter((row) => row.review_run_id !== event.review_run_id),
            reviewHistoryRow({
              review_run_id: event.review_run_id,
              conclusion: event.conclusion,
              findings: event.findings,
              completed_at: (input.now ?? (() => new Date()))().toISOString(),
              ...(event.depth ? { depth: event.depth } : {}),
              ...(event.model ? { model: event.model } : {}),
            }),
          ]
        }
        const trust = reviewCardTrust(event.conclusion ?? lastReviewText)
        emit({
          type: 'review',
          text: lastReviewText || event.conclusion,
          conclusion: event.conclusion,
          trust,
          findings: lastFindings,
        })
        emitGate()
      }
    }

  const bridge: CritiqueCodeWebBridge = {
    emitKernelEvent: mapKernel,
    emitController: onController,
    emitNote(message) { emit({ type: 'note', text: message }) },
    setTurnState: updateBusy,
    requestExecApproval: approveExec,
  }

  const session = input.attach
    ? Promise.resolve(undefined)
    : runLocalCritiqueCodeAuthor({
    cwd: repositoryRoot,
    env,
    stdout: input.stdout,
    stderr: {
      write(chunk: string) {
        input.stderr.write(chunk)
        const text = chunk.trim()
        if (!text) return
        if (/evidence harness|Repair Portfolio|none_promoted|not a correctness proof|transcript is withheld/i.test(text)) {
          lastReviewText = text.slice(0, 4_000)
          emit({ type: 'review', text: lastReviewText })
        }
      },
    },
    lines: hub,
    driver: input.driver,
    ...(input.review ? { review: input.review } : {}),
    ...(input.now ? { now: input.now } : {}),
    ...(input.checks ? { checks: input.checks } : {}),
    ...(input.manifest ? { manifest: input.manifest } : {}),
    host_tools: input.host_tools ?? 'discover',
    ...(input.store_root ? { store_root: input.store_root } : {}),
    ...(input.specialist_models ? { specialist_models: input.specialist_models } : {}),
    ...(input.author_models
      ? { author_models: input.author_models }
      : bootAuthorModels.length > 0 ? { author_models: bootAuthorModels } : {}),
    get_review_models: () => reviewModels.flatMap((id) => parseCritiqueCodeModels(id)),
    approve_exec: approveExec,
    bind_interrupt: (abort) => { interruptAuthor = abort },
    bind_steer: (steer) => { steerAuthor = steer },
    on_controller: onController,
    on_kernel_event: mapKernel,
    on_turn_state: updateBusy,
    on_note(message) { emit({ type: 'note', text: message }) },
    settings_ui: {
      async select(_title, items) {
        if (pendingModelChoice) {
          const choice = pendingModelChoice
          pendingModelChoice = undefined
          if (items.some((item) => item.value === choice)) return choice
        }
        return 'back'
      },
      async prompt() { return undefined },
      note(message) { emit({ type: 'note', text: message }) },
    },
  }).then((result) => {
    ended = result.kind === 'kernel_required' ? 'kernel_required' : result.reason
    emit({ type: 'ended', reason: ended })
    hub.close()
    return result
  }).catch(() => {
    ended = 'error'
    emit({ type: 'ended', reason: 'error' })
    hub.close()
  })

  if (siteRelay?.url && input.open !== false) {
    if (!openBrowser(siteRelay.url)) {
      input.stderr.write(`Open ${siteRelay.url} in your browser to control this laptop.\n`)
    }
  } else if (input.open !== false && access === 'loopback') {
    // Best effort; the user can paste the loopback URL.
    openBrowser(url)
  }

  return {
    url: urls.tunnel ?? urls.lan[0] ?? url,
    token,
    access,
    ...(pairing ? { pin: pairing.pin } : {}),
    ...(urls.lan.length > 0 ? { lan_urls: urls.lan } : {}),
    ...(urls.tunnel ? { tunnel_url: urls.tunnel } : {}),
    ...(connectedPortals.length > 0 ? { portals: connectedPortals } : {}),
    ...(siteRelay ? { site: { agentId: siteRelay.agentId, origin: siteRelay.origin, url: siteRelay.url } } : {}),
    bridge,
    async close() {
      hub.close()
      for (const adapter of portalAdapters) await adapter.stop().catch(() => undefined)
      await siteRelay?.close().catch(() => undefined)
      await tunnelHandle?.close().catch(() => undefined)
      for (const pending of execs.values()) pending.resolve('deny')
      execs.clear()
      for (const client of clients) client.end()
      clients.clear()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => { error ? reject(error) : resolve() })
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
      })
      await session.catch(() => undefined)
    },
  }
}
