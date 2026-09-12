import { execFileSync } from 'node:child_process'
import { githubPrRunner, loadPrReport, formatPrQueue, formatPrStats, preparePrAuthorTask, computePrMetrics, type PrRun } from './critique-code-pr-stats.ts'
import { createHash, randomBytes } from 'node:crypto'
import { conversationalReply, isReadOnlyQuestion } from './author-engine/conversation-intake.ts'
import { LatestWork } from './author-engine/latest-work.ts'
import { safeRepoPath } from './critique-code-web-changes.ts'
import { watch, type FSWatcher } from 'node:fs'
import { lstat, mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'

import {
  type AuthorDoneDecision,
  type AuthorExpectedEffect,
  type AuthorReviewHandoff,
  type AuthorSessionRecord,
  type CapabilityManifest,
  type CheckRequest,
  type SpecialistModelIdentity,
  type StateRef,
} from '@critique/protocol'

import { buildWorkingTreeCapsule, findRepositoryRoot, type ChangeCapsule } from '../change-capsule/index.ts'
import { createCapsuleStateRef } from './handoff.ts'
import { DifferentialCheckController } from './differential-check-controller.ts'
import { CritiqueCodeAuthorCoordinator } from './critique-code-author-coordinator.ts'
import {
  applyFilesToAuthorWorkspace,
  materializeRepairCandidateFiles,
  selectVerifiedRepairCandidate,
} from './critique-code-author-apply.ts'
import {
  openLocalCritiqueCodeChecks,
  resolveOptionalPiDriver,
  runLocalCritiqueCodeReview,
  type CritiqueCodeLocalReviewInput,
  type CritiqueCodeLocalReviewResult,
} from './critique-code-local-session.ts'
import { runLocalCritiqueCodeRepair } from './critique-code-local-repair.ts'
import { defaultCritiqueCodeStoreRoot, FileAppliedRepairStore } from './critique-code-report-store.ts'
import {
  checkpointFromOutcome,
  FileReviewCheckpointStore,
  formatAuthorReviewStatus,
  type AuthorReviewMode,
} from './critique-code-review-checkpoint.ts'
import { patternSecretEgress } from './critique-code-kernel.ts'
import { EvidenceRegistry } from './evidence-registry.ts'
import { FileCritiqueSessionStore } from './file-session-store.ts'
import {
  loadPromptImagesFromPaths,
  unwrapPromptImagePaths,
} from './critique-code-web-images.ts'
import { piModelId, resolveHarnessModels, settingsFromSelection } from './critique-code-model-defaults.ts'
import {
  loadCritiqueCodeRuntimeConfig,
  saveCritiqueCodeRuntimeSettings,
  type CritiqueCodeStoredAuth,
} from './critique-code-runtime-config.ts'
import {
  createLineSettingsUi,
  runCritiqueCodeSettingsSession,
  type CritiqueCodeSettingsUi,
} from './critique-code-settings-tui.ts'
import { tryCreateArrowSettingsUi } from './critique-code-tui-select.ts'
import {
  AUTHOR_PALETTE_ITEMS,
  formatAuthorHelp,
  parseAuthorCommand,
  type AuthorCommand,
  type AuthorReviewSeverity,
} from './critique-code-author-commands.ts'
import {
  closestSlashMatch,
  formatSkillPrompt,
  formatUnknownCommand,
  matchSlashSkill,
  slashCatalog,
} from './critique-code-slash.ts'
import {
  continueAuthorChat,
  thinkingLevelLabel,
  type CritiqueCodeThinkingLevel,
} from './critique-code-thinking.ts'
import {
  compactWithheld,
  FileSessionOpsStore,
  findingFingerprint,
  formatContextReport,
  formatCostLedger,
  formatDoctorReport,
  formatExplainFinding,
  formatSessionExport,
  formatStatusReport,
  type AuthorReviewPersistenceStatus,
  type AuthorGoalContract,
  type AuthorSessionLifecycle,
  type AuthorSessionSnapshot,
} from './critique-code-session-ops.ts'
import {
  checkoutGitBranch,
  commitMessageFromReview,
  commitWorkspace,
  createWorkingTreeSnapshot,
  grepWorkspace,
  listGitBranches,
  popWorkingTreeStash,
  pushAndOpenPullRequest,
  restoreWorkingTreeSnapshot,
  stashWorkingTree,
  workingTreeChanges,
} from './critique-code-web-changes.ts'
import {
  discoverCritiqueCodeSkills,
  formatCritiqueCodeSkillsList,
  renderCritiqueCodeSkillCatalog,
  stageCritiqueCodeSkills,
} from './critique-code-skills.ts'
import { createCritiqueCodeVoiceCapture, type CritiqueCodeVoiceCapture } from './critique-code-voice.ts'
import { AuthorActivityPrinter, formatAuthorBanner, type AuthorLiveEvent, tuiColorEnabled } from './critique-code-tui-theme.ts'
import {
  PiAuthorWriteProjection,
  createPiAuthorPatchProjectedTool,
  createPiAuthorWriteProjectedTool,
  relativeCasWritePathSchema,
  type PiAuthorWriteResult,
} from './pi-cas-write.ts'
import { buildAuthorRepositoryMap, renderAuthorRepositoryMap, type AuthorRepositoryMap } from './author-engine/repository-map.ts'
import { AuthorRepositoryContextBuilder, renderAuthorRepositoryContext, type AuthorRepositoryContext } from './author-engine/repository-context.ts'
import { bindRequirementProof } from './author-engine/proof-binder.ts'
import { authorRequirementEvidenceId, recordAuthorRequirementEvidence } from './author-engine/evidence-bridge.ts'
import { AuthorWorkspaceBoundary, workspacePathDelta, type AuthorMutationSource, type AuthorWorkspaceObservation, type AuthorWorkspaceState } from './author-engine/workspace-state.ts'
import { AuthorMutationController } from './author-engine/mutation-controller.ts'
import { buildAuthorContext, renderAuthorContext } from './author-engine/context-broker.ts'
import { PiProviderGenerationLedger } from './author-engine/generation-ledger.ts'
import { AuthorCheckpointController } from './author-engine/checkpoint-controller.ts'
import { createPiAuthorPlanProjectedTool, assessAuthorPlanMutation, type AuthorPlanRecord, type PlanRiskSignal } from './author-engine/plan-controller.ts'
import { executeAuthorValidationSchedule, renderValidationSchedule, scheduleAuthorValidation, type AuthorValidationExecution, type AuthorValidationSchedule, type AuthorValidationStep } from './author-engine/validation-scheduler.ts'
import { createAuthorCycleState, recordAuthorCycle, type AuthorCycleState } from './author-engine/cycle-budget.ts'
import { phaseObjective } from './author-engine/phase-machine.ts'
import { createPiStructuredExpressionProjectedTool, createPiStructuredInsertMemberProjectedTool, createPiStructuredRenameProjectedTool, applyStructuredPreview, type StructuredEditFile } from './author-engine/structured-edit.ts'
import { PiAuthorExecProjection, createPiAuthorExecProjectedTool, type AuthorExecDecision, type AuthorExecRequest } from './pi-author-exec.ts'
import {
  createPiCritiqueCliProjectedTool,
  formatCritiqueCliSidecarReport,
  runCritiqueCliSidecar,
} from './critique-code-cli-sidecar.ts'
import {
  PiCheckToolProjection,
  createPiCheckProjectedTool,
  type CheckRequestController,
  type CheckRequestOutcome,
  type PiCheckLedgerEntry,
  type PiProjectedTool,
} from './pi-check-tool.ts'
import {
  PiAuthorSessionProvider,
  buildPiAuthorSystemPrompt,
  buildPiSubagentSystemPrompt,
  type PiKernelDriver,
  type PiKernelEvent,
  type PiProviderGeneration,
} from './pi-session-harness.ts'
import {
  AUTHOR_TASK_TIMEOUT_MS,
  AuthorTaskGate,
  PiAuthorTaskProjection,
  SerialLock,
  authorSubagentSessionId,
  clipAuthorTaskReport,
  createPiAuthorTaskProjectedTool,
  isAuthorSubagentSession,
  isExploreSubagentSession,
  type AuthorTaskResult,
} from './pi-author-task.ts'
import { PiSourceToolProjection, PortableSourceReadAdapter, createPiSourceProjectedTool } from './pi-source-tool.ts'
import { CritiqueCodeWorkspaceMemory } from './critique-code-workspace-memory.ts'
import { createPiWorkspaceProjectedTool, PiWorkspaceToolProjection } from './critique-code-workspace-tool.ts'
import { createEphemeralWorktreePool } from './worktree-pool.ts'
import type { GitWorktreePoolProvider } from './worktree-pool.ts'

const KERNEL_REQUIRED = 'Interactive author requires a live driver and at least one model. Run /login to connect Critique Inference in the browser, or add a BYOK key with /keys. Default is Critique Inference critique/auto. This is not a fake chat.'
const AUTHOR_CHECK_LIMITATION = 'Author check output is not Evidence.'
const GOAL_AUTONOMY_DELAY_MS = 250
const GOAL_COMPACTION_TURNS = 8
const GOAL_NO_PROGRESS_LIMIT = 12
const GOAL_COMPACTED_CARRYOVER_MAX_CHARS = 24_000
const GOAL_AUTONOMOUS_PROMPT = 'Continue the active goal. Choose the next smallest useful checkpoint, execute it, validate what you changed, and continue. If progress now requires user direction or an external change, explain the exact blocker instead of claiming completion.'

export type CritiqueCodeLocalAuthorInput = {
  cwd?: string
  env?: NodeJS.ProcessEnv
  now?: () => Date
  driver?: PiKernelDriver
  specialist_models?: readonly SpecialistModelIdentity[]
  author_models?: readonly SpecialistModelIdentity[]
  intent?: string
  acceptance_criteria?: readonly string[]
  constraints?: readonly string[]
  expected_effect?: AuthorExpectedEffect
  write_budget?: { max_writes: number; max_creates: number }
  pr_run?: PrRun
  review?: typeof runLocalCritiqueCodeReview
  lines?: AsyncIterable<string> | readonly string[]
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean }
  stdout: { write(chunk: string): void }
  stderr: { write(chunk: string): void }
  agent_root?: string
  store_root?: string
  host_tools?: 'discover' | 'none'
  timeout_ms?: number
  /** Optional wall-clock budget for the complete author session. Omit for an
   * interactive goal that should continue until it completes, pauses, or is
   * genuinely blocked. */
  total_timeout_ms?: number
  cycle_budget?: Partial<AuthorCycleState['budget']>
  /** Run controller-generated focused/regression checks before finalization.
   * Interactive sessions leave this opt-in while headless runs enable it. */
  scheduled_validation?: boolean
  /** Optional controller-owned before/after adapter used for regression tiers.
   * A missing adapter keeps the schedule explicit but marks differential
   * attribution unavailable; it never invents a clean baseline. */
  differential?: (request: CheckRequest, step: AuthorValidationStep) => Promise<{
    status: 'compared' | 'inconclusive'
    regressions?: readonly string[]
    limitations?: readonly string[]
  }>
  checks?: CheckRequestController
  manifest?: CapabilityManifest
  settings_ui?: CritiqueCodeSettingsUi
  voice?: CritiqueCodeVoiceCapture
  voice_mode?: boolean
  approve_exec?: (request: AuthorExecRequest) => Promise<AuthorExecDecision>
  on_kernel_event?: (event: PiKernelEvent) => void
  get_review_models?: () => readonly SpecialistModelIdentity[]
  on_turn_state?: (busy: boolean) => void
  on_note?: (message: string) => void
  bind_interrupt?: (abort: () => Promise<void>) => void
  bind_inject?: (inject: (line: string) => boolean) => void
  on_surface?: (kind: 'remote' | 'slack' | 'telegram' | 'site', options?: { anywhere?: boolean; lan?: boolean; offerCode?: string }) => Promise<void>
  on_controller?: (event: {
    type: 'review' | 'repair' | 'compare' | 'watch' | 'lifecycle'
    checking?: boolean
    completion_verified?: boolean
    completion_basis?: NonNullable<AuthorDoneDecision['completion_basis']>
    workspace_digest?: string
    limitation?: string
    reviewing?: boolean
    repairing?: boolean
    conclusion?: string
    review_run_id?: string
    depth?: string
    model?: string
    findings?: readonly import('@critique/protocol').CritiqueCodeFinding[]
    repaired_verified?: boolean
    watch?: boolean
    compare?: {
      left_model: string
      right_model: string
      left_run_id?: string
      right_run_id?: string
      left_findings?: readonly import('@critique/protocol').CritiqueCodeFinding[]
      right_findings?: readonly import('@critique/protocol').CritiqueCodeFinding[]
    }
  }) => void
}

export type CritiqueCodeLocalAuthorResult =
  | { kind: 'kernel_required'; limitation: string }
  | {
      kind: 'session_ended'
      reason: 'eof' | 'done' | 'blocked' | 'exit'
      finalization: 'complete' | 'blocked' | 'incomplete' | 'stale'
      completion_basis?: NonNullable<AuthorDoneDecision['completion_basis']>
      cycle_state?: AuthorCycleState
      limitation?: string
      session?: AuthorSessionRecord
      last_review?: CritiqueCodeLocalReviewResult
      reviews?: unknown[]
      last_handoff?: AuthorReviewHandoff
      last_done?: AuthorDoneDecision
      plan?: AuthorPlanRecord
      risk_signals?: PlanRiskSignal[]
      checks?: PiCheckLedgerEntry[]
      repairs?: unknown[]
      generations?: PiProviderGeneration[]
      validation_schedule?: AuthorValidationSchedule
      scheduled_validations?: AuthorValidationExecution[]
      evidence_registry?: ReturnType<EvidenceRegistry['snapshot']>
      regressions?: unknown[]
      validation_limitations?: string[]
    }

type AuthorPersistOptions = {
  lifecycle?: AuthorSessionLifecycle
  working_tree_digest?: `sha256:${string}`
  refresh_tree?: boolean
}

class AuthorCheckController implements CheckRequestController {
  readonly #inner: CheckRequestController
  readonly #getState?: () => StateRef | undefined
  readonly #beforeExecute?: () => void | Promise<void>
  readonly #workspaceRoot?: string

  constructor(inner: CheckRequestController, options: {
    getState?: () => StateRef | undefined
    beforeExecute?: () => void | Promise<void>
    workspace_root?: string
  } = {}) {
    this.#inner = inner
    this.#getState = options.getState
    this.#beforeExecute = options.beforeExecute
    this.#workspaceRoot = options.workspace_root
  }

  forWorkspace(input: { state: StateRef; workspace_root?: string }): CheckRequestController {
    return new AuthorCheckController(
      this.#inner.forWorkspace?.(input) ?? this.#inner,
      {
        getState: () => input.state,
        workspace_root: input.workspace_root ?? this.#workspaceRoot,
      },
    )
  }

  async execute(request: CheckRequest): Promise<CheckRequestOutcome> {
    await this.#beforeExecute?.()
    const state = this.#getState?.()
    const controller = state && this.#inner.forWorkspace
      ? this.#inner.forWorkspace({ state, ...(this.#workspaceRoot ? { workspace_root: this.#workspaceRoot } : {}) })
      : this.#inner
    const outcome = await controller.execute(request)
    const eligible = outcome.assessment.evidence_eligible
      && outcome.assessment.binding === 'valid'
      && outcome.proof_semantics !== 'context_only'
      && outcome.proof_semantics !== 'diagnostic_findings'
    return {
      ...outcome,
      assessment: {
        ...outcome.assessment,
        evidence_eligible: eligible,
        maximum_strength: eligible ? outcome.assessment.maximum_strength : 'E0_ASSERTION',
        limitations: eligible ? outcome.assessment.limitations : [
          ...outcome.assessment.limitations,
          AUTHOR_CHECK_LIMITATION,
        ].slice(0, 20),
      },
    }
  }
}

function authorCommand(
  line: string,
  aliases: Record<string, string> = {},
  skillList: ReadonlyArray<{ id: string; name: string }> = [],
): AuthorCommand | undefined {
  const command = parseAuthorCommand(line, aliases)
  if (command?.kind === 'unsupported') {
    const skill = matchSlashSkill(line, skillList)
    if (skill) return { kind: 'skill', id: skill.id }
  }
  return command
}

function commandPickerRows(skillList: ReadonlyArray<{
  id: string
  name: string
  description: string
  source: string
}>) {
  return [
    ...slashCatalog({
      commands: AUTHOR_PALETTE_ITEMS.filter((item) => item.value !== 'back'),
      skills: skillList,
    }).map((item) => ({
      value: item.value,
      label: item.label,
      description: item.kind === 'skill'
        ? `Skill · ${item.hint ?? 'skill'}. ${item.description}`
        : item.description,
    })),
    { value: 'back', label: 'Cancel', description: 'Return to the prompt' },
  ]
}

async function settingsUiForAuthor(input: {
  settings_ui?: CritiqueCodeSettingsUi
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?(mode: boolean): void }
  stderr: { write(chunk: string): void; columns?: number }
  readLine: () => Promise<string | undefined>
}): Promise<CritiqueCodeSettingsUi> {
  if (input.settings_ui) return input.settings_ui
  const line = createLineSettingsUi({
    write: (chunk) => input.stderr.write(chunk),
    readLine: input.readLine,
    color: tuiColorEnabled({ tty: input.stdin?.isTTY === true }),
  })
  if (input.stdin?.isTTY) {
    const arrows = tryCreateArrowSettingsUi({
      stdin: input.stdin,
      stderr: input.stderr,
      color: tuiColorEnabled({ tty: true }),
    })
    if (arrows) {
      return {
        select: (title, items) => arrows.select(title, items),
        prompt: line.prompt,
        note: line.note,
      }
    }
  }
  return line
}

function authorModelId(model: SpecialistModelIdentity): string {
  return piModelId(model)
}

type AuthorLineReader = {
  readLine(): Promise<string | undefined>
  pause(): void
  resume(): void
  close(): void
  inject(line: string): boolean
}

function createAuthorLineReader(input: {
  lines?: AsyncIterable<string> | readonly string[]
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean }
  stderr: { write(chunk: string): void }
  color: boolean
}): AuthorLineReader {
  const lines = input.lines
  if (Array.isArray(lines)) {
    const rows = lines
    let index = 0
    return {
      async readLine() {
        if (index >= rows.length) return undefined
        return rows[index++]
      },
      pause() {},
      resume() {},
      close() {},
      inject() { return false },
    }
  }
  if (lines != null && !Array.isArray(lines)) {
    const iterator = (lines as AsyncIterable<string>)[Symbol.asyncIterator]()
    const queued: string[] = []
    let waiting: ((line: string | undefined) => void) | undefined
    let closed = false
    void (async () => {
      try {
        for (;;) {
          const next = await iterator.next()
          if (next.done) break
          if (waiting) {
            const resolve = waiting
            waiting = undefined
            resolve(next.value)
          } else {
            queued.push(next.value)
          }
        }
      } finally {
        closed = true
        waiting?.(undefined)
        waiting = undefined
      }
    })()
    return {
      async readLine() {
        if (queued.length > 0) return queued.shift()
        if (closed) return undefined
        return new Promise((resolve) => { waiting = resolve })
      },
      pause() {},
      resume() {},
      close() {
        closed = true
        waiting?.(undefined)
        waiting = undefined
      },
      inject(line: string) {
        if (closed) return false
        if (waiting) {
          const resolve = waiting
          waiting = undefined
          resolve(line)
        } else {
          queued.push(line)
        }
        return true
      },
    }
  }
  if (!input.stdin) {
    return { async readLine() { return undefined }, pause() {}, resume() {}, close() {}, inject() { return false } }
  }
  const tty = input.stdin.isTTY === true
  const output = tty ? input.stderr as NodeJS.WritableStream : undefined
  const rl = createInterface({
    input: input.stdin,
    ...(output ? { output, terminal: true } : {}),
    prompt: tty ? `${paintPrompt(input.color)} ` : '',
    crlfDelay: Infinity,
  })
  const queued: string[] = []
  let waiting: ((line: string | undefined) => void) | undefined
  let closed = false
  rl.on('line', (line) => {
    if (waiting) {
      const resolve = waiting
      waiting = undefined
      resolve(line)
      return
    }
    queued.push(line)
  })
  rl.on('close', () => {
    closed = true
    waiting?.(undefined)
    waiting = undefined
  })
  if (tty) rl.prompt()
  return {
    async readLine() {
      if (queued.length > 0) return queued.shift()
      if (closed) return undefined
      return new Promise((resolve) => { waiting = resolve })
    },
    pause() { rl.pause() },
    resume() {
      rl.resume()
      if (tty) rl.prompt()
    },
    close() { rl.close() },
    inject(line: string) {
      if (closed) return false
      if (waiting) {
        const resolve = waiting
        waiting = undefined
        resolve(line)
        return true
      }
      queued.push(line)
      return true
    },
  }
}

function paintPrompt(color: boolean): string {
  return color ? `\x1b[1m\x1b[38;2;88;196;255m>\x1b[0m` : '>'
}

type AuthorUndoEntry = { path: string; previous: string | null }

function containedInWorkspace(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

async function readAuthorUndoContent(workspaceRoot: string, path: string): Promise<string | null> {
  if (!relativeCasWritePathSchema.safeParse(path).success) return null
  try {
    const root = await realpath(workspaceRoot)
    const parent = await realpath(dirname(resolve(root, path)))
    if (!containedInWorkspace(root, parent)) return null
    const target = resolve(parent, path.split(/[\\/]/).at(-1)!)
    if (!containedInWorkspace(root, target)) return null
    const metadata = await lstat(target)
    if (metadata.isSymbolicLink() || !metadata.isFile()) return null
    return await readFile(target, 'utf8')
  } catch {
    return null
  }
}

function wrapAuthorWrite(
  inner: PiProjectedTool,
  onWrite: (result: PiAuthorWriteResult, undo: AuthorUndoEntry) => void,
  workspaceRoot: string,
  checkpoint?: AuthorCheckpointController,
  beforeMutation?: (path: string) => void | Promise<void>,
  afterMutation?: (source?: AuthorMutationSource) => AuthorWorkspaceObservation | undefined | Promise<AuthorWorkspaceObservation | undefined>,
  onBatchCommitted?: (batchId: string) => void,
): PiProjectedTool {
  return {
    ...inner,
    async execute(input: unknown) {
      const path = typeof input === 'object' && input !== null && 'path' in input && typeof input.path === 'string'
        ? input.path
        : ''
      let previous: string | null = null
      if (path) {
        await beforeMutation?.(path)
        previous = await readAuthorUndoContent(workspaceRoot, path)
      }
      const batchId = `batch_${createHash('sha256').update(`${path}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 24)}` as `batch_${string}`
      if (checkpoint && path) await checkpoint.open(batchId, [path])
      let reconciled: import('./author-engine/workspace-state.ts').AuthorWorkspaceObservation | undefined
      // The final observation must preserve whether a rejected write was
      // restored by the controller.  Otherwise the live boundary would log
      // the inverse as another accepted author write and the mutation ledger
      // would overstate the author's net attempt.
      let reconciliationSource: AuthorMutationSource = 'author_write'
      try {
        const result = await inner.execute(input) as PiAuthorWriteResult
        if (checkpoint && path) await checkpoint.recordAfter(batchId)
        reconciled = await afterMutation?.('author_write')
        // A successful CAS call that writes identical bytes is a no-op, not
        // an author mutation. Keep the budget/effect ledger truthful and let
        // the live boundary's no-op observation remain the only record.
        if (reconciled?.changed !== false) onWrite(result, { path: result.path || path, previous })
        if (checkpoint && path) {
          checkpoint.commit(batchId)
          if (reconciled?.changed !== false) onBatchCommitted?.(batchId)
        }
        return result
      } catch (error) {
        // A controller-owned CAS/structured batch may have changed the file
        // before reporting an error (for example, a later post-write guard
        // rejected it). Reject that batch automatically, but only through the
        // checkpoint's exact after-digest CAS check. A concurrent/user edit
        // therefore becomes a visible conflict instead of being overwritten.
        if (checkpoint && path) {
          try {
            const batch = checkpoint.batch(batchId)
            if (batch?.status === 'open') {
              await checkpoint.recordAfter(batchId)
              reconciliationSource = 'rollback'
              await checkpoint.rollback(batchId)
              // The rollback itself is a state transition. Force the final
              // boundary reconciliation even when the failed operation had
              // already produced an observation before onWrite rejected it.
              reconciled = undefined
            }
          } catch (rollbackError) {
            const original = error instanceof Error ? error.message : String(error)
            const rollback = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
            throw new Error(`${original} Automatic controller rollback stopped: ${rollback}`)
          }
        }
        throw error
      } finally {
        // A command can fail after a partial filesystem write. Reconcile even
        // on rejection so the live boundary, proof ledger, and checkpoint
        // state cannot silently diverge.
        if (!reconciled) await afterMutation?.(reconciliationSource)
      }
    },
  }
}

function wrapWorkspaceMutationTool(
  inner: PiProjectedTool,
  boundary: () => AuthorWorkspaceBoundary | undefined,
  source: 'author_exec' | 'sidecar_apply' | 'undo' | 'rollback' | 'candidate_apply',
  beforeMutation?: () => void | Promise<void>,
  options?: {
    checkpoint?: AuthorCheckpointController
    on_observation?: (observation: import('./author-engine/workspace-state.ts').AuthorWorkspaceObservation, batch_id: string) => void | Promise<void>
    on_batch_committed?: (batch_id: string) => void
  },
): PiProjectedTool {
  return {
    ...inner,
    async execute(input: unknown) {
      await beforeMutation?.()
      const live = boundary()
      if (!live) return inner.execute(input)
      const batchId = `batch_${createHash('sha256').update(`${source}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 24)}` as `batch_${string}`
      let opened = false
      if (options?.checkpoint) {
        await options.checkpoint.openWorkspace(batchId)
        opened = true
      }
      try {
        const observed = await live.observe(source, () => inner.execute(input))
        if (opened && options?.checkpoint && observed.observation.changed) {
          await options.checkpoint.includeCreatedPaths(batchId, observed.observation.changed_paths)
          await options.checkpoint.recordAfter(batchId)
        }
        if (observed.observation.changed) await options?.on_observation?.(observed.observation, batchId)
        if (opened && options?.checkpoint) {
          options.checkpoint.commit(batchId)
          if (observed.observation.changed) options.on_batch_committed?.(batchId)
        }
        return observed.result
      } catch (error) {
        if (opened && options?.checkpoint) {
          try {
            const batch = options.checkpoint.batch(batchId)
            if (batch?.status === 'open') {
              await options.checkpoint.includeCreatedPaths(batchId, live.state()?.changed_paths ?? [])
              await options.checkpoint.recordAfter(batchId)
              if (batch.entries.length > 0) {
                await options.checkpoint.rollback(batchId)
                await live.reconcile('rollback')
              }
            }
          } catch (rollbackError) {
            const original = error instanceof Error ? error.message : String(error)
            const rollback = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
            throw new Error(`${original} Automatic controller rollback stopped: ${rollback}`)
          }
        }
        throw error
      }
    },
  }
}

/** Route command-level Git operations through the same live boundary as Pi
 * tools. A branch switch, commit, or stash can change the observed tree and
 * therefore must invalidate proof/review state just like a file write. */
async function observeWorkspaceMutation<T>(
  boundary: AuthorWorkspaceBoundary | undefined,
  source: AuthorMutationSource,
  operation: () => T | Promise<T>,
): Promise<T> {
  if (!boundary) return operation()
  return (await boundary.observe(source, () => Promise.resolve().then(operation))).result
}

function liveSourceState(state: StateRef): StateRef {
  return {
    ...state,
    relevant_file_digests: { ...state.relevant_file_digests },
  }
}

/** Rebind the Check Runtime state to the boundary's latest capture.  The
 * environment/tool policy remains the manifest state; only repository tree
 * and per-path digests move with the live workspace. */
function checkStateForWorkspace(base: StateRef, workspace: AuthorWorkspaceState): StateRef {
  const relevant = Object.fromEntries(
    Object.entries(workspace.path_digests ?? {})
      .filter((entry): entry is [string, `sha256:${string}`] => entry[1] !== null),
  )
  return {
    ...base,
    tree_digest: workspace.digest,
    candidate_sha: workspace.candidate_sha,
    relevant_file_digests: relevant,
    observed_at: workspace.captured_at,
  }
}

function authorResumePrompt(snapshot: AuthorSessionSnapshot): string {
  const task = snapshot.author_session.task
  const lines = [
    'This author session was resumed after a process restart.',
    'The prior author transcript was intentionally not persisted. Continue from this durable task contract and the current repository state.',
    `Task: ${task.intent}`,
    task.acceptance_criteria.length > 0 ? `Acceptance criteria: ${task.acceptance_criteria.join(' | ')}` : undefined,
    task.constraints.length > 0 ? `Constraints: ${task.constraints.join(' | ')}` : undefined,
    `Changed paths recorded before restart: ${snapshot.author_session.changed_paths.join(', ') || '(none)'}`,
    `Durable lifecycle: ${snapshot.lifecycle}`,
    snapshot.goal ? `Goal (${snapshot.goal.status}): ${snapshot.goal.objective}` : undefined,
    snapshot.last_review
      ? `Last review: ${snapshot.last_review.run_id} (${snapshot.last_review.status})`
      : 'Last review: none',
    snapshot.repair_pending ? 'A repair or follow-up review is still pending.' : undefined,
  ]
  return lines.filter((line): line is string => Boolean(line)).join('\n')
}

function formatGoalContext(goal: AuthorGoalContract | undefined): string | undefined {
  if (!goal || goal.status !== 'active') return undefined
  return [
    'Active CritiqueCode goal (controller-owned):',
    goal.objective,
    'Work toward this objective in scoped checkpoints. Do not claim completion yourself: completion requires /done and a clean native /review for the current workspace.',
  ].join('\n')
}

function isValidAuthorReview(
  result: CritiqueCodeLocalReviewResult | undefined,
): result is Extract<CritiqueCodeLocalReviewResult, { kind: 'outcome' }> {
  return result?.kind === 'outcome'
    && (result.outcome.status === 'deterministic_complete'
      || (result.outcome.status === 'reviewed'
        && (result.outcome.report?.status === undefined || result.outcome.report.status === 'complete')))
}

function authorReviewPersistenceStatus(
  result: CritiqueCodeLocalReviewResult,
): AuthorReviewPersistenceStatus {
  if (result.kind !== 'outcome') return 'kernel_required'
  if (result.outcome.status === 'deterministic_complete') return 'deterministic_complete'
  if (result.outcome.report?.status === 'failed') return 'failed'
  if (result.outcome.report?.status === 'partial') return 'blocked'
  return 'reviewed'
}

async function loadReleasedFile(
  repositoryRoot: string,
  name: string,
  maxChars: number,
): Promise<string | undefined> {
  try {
    const text = (await readFile(join(repositoryRoot, name), 'utf8')).trim()
    if (!text) return undefined
    const release = await patternSecretEgress().release({ kind: 'model_prompt', content: text.slice(0, maxChars) })
    return release.content
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code !== 'ENOENT') throw error
    return undefined
  }
}

async function loadAuthorInstructions(repositoryRoot: string): Promise<string | undefined> {
  for (const name of ['AGENTS.md', 'CRITIQUE.md', 'CLAUDE.md'] as const) {
    const content = await loadReleasedFile(repositoryRoot, name, 32_768)
    if (content) return content
  }
  return undefined
}

async function loadReviewGuidelines(repositoryRoot: string): Promise<string | undefined> {
  const prefix = 'Project REVIEW_GUIDELINES.md: '
  const content = await loadReleasedFile(repositoryRoot, 'REVIEW_GUIDELINES.md', 2_000 - prefix.length)
  return content ? `${prefix}${content}` : undefined
}

/**
 * Interactive author composition Module. Writes go to the user's repository
 * through CAS. Named checks are not Evidence. Review is always
 * `runLocalCritiqueCodeReview` with the author transcript withheld.
 */
export async function runLocalCritiqueCodeAuthor(
  input: CritiqueCodeLocalAuthorInput,
): Promise<CritiqueCodeLocalAuthorResult> {
  const now = input.now ?? (() => new Date())
  const env = input.env ?? process.env
  let specialistModels: SpecialistModelIdentity[]
  let authorModels: SpecialistModelIdentity[]
  let storedAuth: CritiqueCodeStoredAuth = {}
  try {
    const config = await loadCritiqueCodeRuntimeConfig(env)
    storedAuth = config.auth
    specialistModels = input.specialist_models && input.specialist_models.length > 0
      ? [...input.specialist_models]
      : await resolveHarnessModels({ role: 'review', env, config })
    authorModels = input.author_models && input.author_models.length > 0
      ? [...input.author_models]
      : await resolveHarnessModels({ role: 'author', env, config })
  } catch (error) {
    return { kind: 'kernel_required', limitation: error instanceof Error ? error.message : String(error) }
  }
  let implementer = authorModels.length > 0 ? authorModels : specialistModels
  let reviewModels = specialistModels.length > 0 ? specialistModels : implementer
  const color = tuiColorEnabled({ tty: Boolean(input.stdin?.isTTY || (input.stderr as { isTTY?: boolean }).isTTY) })
  const reader = createAuthorLineReader({
    ...(input.lines ? { lines: input.lines } : {}),
    ...(input.stdin ? { stdin: input.stdin } : {}),
    stderr: input.stderr,
    color,
  })
  input.bind_inject?.((line) => reader.inject(line))
  const readLine = () => reader.readLine()
  if (implementer.length === 0 && (input.settings_ui || input.stdin?.isTTY)) {
    await runCritiqueCodeSettingsSession({
      ui: await settingsUiForAuthor({
        ...(input.settings_ui ? { settings_ui: input.settings_ui } : {}),
        ...(input.stdin ? { stdin: input.stdin } : {}),
        stderr: input.stderr,
        readLine,
      }),
      env,
      start: 'home',
    })
    const config = await loadCritiqueCodeRuntimeConfig(env)
    authorModels = await resolveHarnessModels({ role: 'author', env, config })
    specialistModels = await resolveHarnessModels({ role: 'review', env, config })
    implementer = authorModels.length > 0 ? authorModels : specialistModels
    reviewModels = specialistModels.length > 0 ? specialistModels : implementer
  }
  const driver = await resolveOptionalPiDriver({ driver: input.driver, env })
  if (implementer.length === 0 || !driver) {
    reader.close()
    return { kind: 'kernel_required', limitation: KERNEL_REQUIRED }
  }

  const repositoryRoot = await findRepositoryRoot(input.cwd)
  // The live boundary below is the sole authoritative baseline capture. The
  // capsule used for repository intelligence/differential checks is extracted
  // from that same epoch after the controller is initialized.
  let initialWorkspaceState: ChangeCapsule | undefined
  // Keep the Change Capsule used by repository intelligence/differential
  // checks separate from the live workspace state owned by the mutation
  // boundary.  They have different interfaces and are intentionally not
  // interchangeable: a capsule carries repository metadata, while the live
  // state carries per-path digests and mutation sequencing.
  let initialAuthorWorkspaceState: AuthorWorkspaceState | undefined
  const opened = input.checks && input.manifest
    ? undefined
    : await openLocalCritiqueCodeChecks({
      cwd: repositoryRoot,
      now,
      host_tools: input.host_tools ?? 'discover',
      env,
    })
  const manifest = input.manifest ?? opened?.checks.manifest
  const checkController = input.checks ?? opened?.controller
  if (!manifest || !checkController) {
    reader.close()
    return { kind: 'kernel_required', limitation: 'CritiqueCode could not establish a capability manifest and Check Runtime controller for the author workspace.' }
  }
  // Preparation stays outside author runtime and never executes repository
  // code. The map is built after the boundary baseline below so navigation
  // metadata is at least labeled against the same initial workspace epoch.
  let repositoryMap: AuthorRepositoryMap | undefined
  const repositoryContextBuilder = new AuthorRepositoryContextBuilder({ max_files: 1_000 })
  let repositoryContext: AuthorRepositoryContext | undefined
  const state = liveSourceState(manifest.repository_state)
  let workspaceBoundary: AuthorWorkspaceBoundary | undefined
  const netAuthorMutationPaths = (after: AuthorWorkspaceState): string[] | undefined => {
    const initial = workspaceBoundary?.initialState()
    return initial ? workspacePathDelta(initial, after) : undefined
  }
  // The wrapper rebinds real Check Runtime requests to the latest workspace
  // capture.  Injected fake controllers remain untouched (they simply do not
  // implement the optional `forWorkspace` seam).
  const checks = new AuthorCheckController(checkController, {
    getState: () => {
      const current = workspaceBoundary?.state()
      return current ? checkStateForWorkspace(state, current) : undefined
    },
    beforeExecute: async () => {
      await workspaceBoundary?.reconcile('external')
    },
    workspace_root: repositoryRoot,
  })
  // Differential validation is deliberately lazy.  Interactive callers may
  // inject a fake/controller-owned check adapter (as tests and embedders do),
  // while the real local runtime can construct two disposable worktrees from
  // the immutable start capsule and the current capsule.  This keeps a green
  // candidate-only check from being mistaken for a regression proof.
  const canUseDefaultDifferential = !input.differential && !input.checks && Boolean(opened)
  let differentialPool: GitWorktreePoolProvider | undefined
  let differentialPoolPromise: Promise<GitWorktreePoolProvider> | undefined
  const defaultDifferential = canUseDefaultDifferential
    ? async (request: CheckRequest, _step: AuthorValidationStep): Promise<{
        status: 'compared' | 'inconclusive'
        regressions?: readonly string[]
        limitations?: readonly string[]
      }> => {
        if (!initialWorkspaceState) {
          return {
            status: 'inconclusive',
            limitations: ['The initial workspace capsule was unavailable; differential attribution cannot be established.'],
          }
        }
        const candidateCapsule = await buildWorkingTreeCapsule({ repositoryRoot })
        if (candidateCapsule.digest === initialWorkspaceState.digest) {
          return {
            status: 'inconclusive',
            limitations: ['The candidate workspace is identical to the task-start workspace; no before/after differential can be computed.'],
          }
        }
        differentialPoolPromise ??= createEphemeralWorktreePool().then((pool) => {
          differentialPool = pool
          return pool
        })
        const pool = await differentialPoolPromise
        const baselineLease = await pool.allocate({ source_repository: repositoryRoot, capsule: initialWorkspaceState, purpose: 'deterministic' })
        let candidateLease: Awaited<ReturnType<GitWorktreePoolProvider['allocate']>> | undefined
        try {
          candidateLease = await pool.allocate({ source_repository: repositoryRoot, capsule: candidateCapsule, purpose: 'deterministic' })
        } catch (error) {
          await baselineLease.release()
          throw error
        }
        try {
          const [baselineOpened, candidateOpened] = await Promise.all([
            openLocalCritiqueCodeChecks({ cwd: baselineLease.root, now, host_tools: input.host_tools ?? 'discover', env }),
            openLocalCritiqueCodeChecks({ cwd: candidateLease.root, now, host_tools: input.host_tools ?? 'discover', env }),
          ])
          // Each isolated checkout has its own capsule identity. Bind to the
          // states captured by the controllers that actually execute each side.
          const baselineState = baselineOpened.checks.manifest.repository_state
          const candidateState = candidateOpened.checks.manifest.repository_state
          const differential = new DifferentialCheckController({
            baseline: baselineOpened.controller,
            candidate: candidateOpened.controller,
            now,
          })
          const record = await differential.compare({
            request,
            baseline_state: baselineState,
            candidate_state: candidateState,
          })
          const regressions = record.deltas
            .filter((delta) => delta.disposition === 'introduced' || delta.disposition === 'worsened')
            .map((delta) => `${delta.disposition}: ${delta.candidate?.message ?? delta.fingerprint}`)
          return {
            status: record.status,
            ...(regressions.length > 0 ? { regressions } : {}),
            ...(record.limitations.length > 0 ? { limitations: record.limitations } : {}),
          }
        } finally {
          await Promise.all([baselineLease.release(), candidateLease.release()])
        }
      }
    : undefined
  const storeRoot = input.store_root ?? defaultCritiqueCodeStoreRoot(repositoryRoot)
  const authorEvidenceSessionId = `ses_author_${createHash('sha256').update(repositoryRoot).digest('hex').slice(0, 24)}`
  const authorEvidenceStore = new FileCritiqueSessionStore({
    rootDirectory: join(storeRoot, 'evidence'),
    sessionId: authorEvidenceSessionId,
  })
  const authorEvidenceRegistry = await EvidenceRegistry.open({
    sessionId: authorEvidenceSessionId,
    state,
    store: authorEvidenceStore,
  })
  const sessionOps = new FileSessionOpsStore(storeRoot)
  await sessionOps.load()
  let resumeCandidate = input.intent?.trim()
    ? undefined
    : sessionOps.latestAuthorSession(repositoryRoot)
  let staleResume: { snapshot: AuthorSessionSnapshot; reason: string } | undefined
  if (resumeCandidate) {
    let staleReason: string | undefined
    if (resumeCandidate.repository_root !== repositoryRoot) {
      staleReason = 'The stored author session belongs to a different repository root.'
    } else if (resumeCandidate.author_session.writes_used > 0 && resumeCandidate.author_session.changed_paths.length === 0) {
      staleReason = 'The stored author session has writes but no changed paths.'
    } else if (resumeCandidate.author_session.creates_used > resumeCandidate.author_session.writes_used) {
      staleReason = 'The stored author session has more creates than writes.'
    } else {
      try {
        const currentCapsule = await buildWorkingTreeCapsule({ repositoryRoot })
        if (currentCapsule.digest !== resumeCandidate.working_tree_digest) {
          staleReason = 'The repository changed after the stored author session was last saved.'
        }
      } catch (error) {
        staleReason = `The stored author session could not be matched to the current repository: ${error instanceof Error ? error.message : String(error)}`
      }
    }
    if (staleReason) {
      const stale = {
        ...resumeCandidate,
        lifecycle: 'stale' as const,
        updated_at: now().toISOString(),
      }
      await sessionOps.saveAuthorSession(stale)
      staleResume = { snapshot: stale, reason: staleReason }
      resumeCandidate = undefined
      input.stderr.write(`Stored author session ${stale.thread_id} is stale/incomplete: ${staleReason}\nStarting a fresh session is available with /new or a new prompt.\n`)
    }
  }
  // A non-interactive empty stream has no opportunity to choose `/new`; keep
  // its machine-readable stale result explicit. Interactive/stdin and any
  // supplied lines continue so a fresh prompt or `/new` can recover.
  if (staleResume && Array.isArray(input.lines) && input.lines.length === 0) {
    reader.close()
    return {
      kind: 'session_ended',
      reason: 'eof',
      finalization: 'stale',
      limitation: staleResume.reason,
      session: staleResume.snapshot.author_session,
      ...(staleResume.snapshot.handoff ? { last_handoff: staleResume.snapshot.handoff } : {}),
    }
  }
  const workspaceMemory = new CritiqueCodeWorkspaceMemory(join(storeRoot, 'workspace-memory.json'))
  await workspaceMemory.load()
  const agentRoot = input.agent_root ?? join(tmpdir(), 'critique-code-pi-agent')
  if (!isAbsolute(agentRoot)) {
    reader.close()
    return { kind: 'kernel_required', limitation: 'Pi agent root must be an absolute controller-owned directory.' }
  }
  if (!input.agent_root) await mkdir(agentRoot, { recursive: true })

  const conversationIdSeed = `pi_${createHash('sha256').update(repositoryRoot).digest('hex').slice(0, 24)}`
  const review = input.review ?? runLocalCritiqueCodeReview
  const checkpoints = new FileReviewCheckpointStore(storeRoot)
  const generationLedger = new PiProviderGenerationLedger()
  const recordGeneration = async (generation: PiProviderGeneration, source: 'author' | 'review' | 'repair' = 'review') => {
    const row = generationLedger.record(generation)
    await sessionOps.recordCost({
      at: row.response_completed_at,
      source,
      model: row.model,
      input_tokens: row.usage.input_tokens,
      output_tokens: row.usage.output_tokens,
      ...(row.usage.cost_usd === undefined ? {} : { cost_usd: row.usage.cost_usd }),
      call_id: row.call_id,
      ...(row.provider_generation_id ? { provider_generation_id: row.provider_generation_id } : {}),
      accounting: row.accounting,
      phase: row.phase,
    })
  }
  const reviewGuidelines = await loadReviewGuidelines(repositoryRoot)
  const undoStack: AuthorUndoEntry[] = []
  const toolLogs: string[] = []
  let restoringCoordinatorStart = Boolean(resumeCandidate)
  const coordinatorNow = () => {
    if (restoringCoordinatorStart && resumeCandidate) return new Date(resumeCandidate.author_session.task.created_at)
    return now()
  }
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: resumeCandidate?.author_session.conversation_id ?? conversationIdSeed,
    now: coordinatorNow,
    applied: new FileAppliedRepairStore(storeRoot),
    require_validation: true,
    capture_workspace: async () => {
      await workspaceBoundary?.reconcile('external')
      const capsule = workspaceBoundary?.capsule()
      if (capsule) return capsule
      return buildWorkingTreeCapsule({ repositoryRoot })
    },
    review: (request: CritiqueCodeLocalReviewInput = {}) => review({
      cwd: repositoryRoot,
      intent: request.intent,
      acceptance_criteria: request.acceptance_criteria,
      constraints: [
        ...(request.constraints ?? []),
        ...(sessionOps.state().review_paths.length > 0
          ? [`Review only these paths: ${sessionOps.state().review_paths.join(', ')}`]
          : []),
        ...(sessionOps.state().suppressions.length > 0
          ? [`Do not re-promote these dismissed findings: ${sessionOps.state().suppressions.map((item) => `${item.fingerprint} (${item.reason})`).join('; ')}`]
          : []),
      ],
      env,
      driver,
      store_root: storeRoot,
      host_tools: input.host_tools ?? 'discover',
      specialist_models: request.specialist_models ?? input.get_review_models?.() ?? reviewModels,
      ...(request.expected_capsule_digest ? { expected_capsule_digest: request.expected_capsule_digest } : {}),
      ...(request.on_generation ? { on_generation: request.on_generation } : {}),
    }),
  })
  let repositoryContextRefresh: Promise<void> = Promise.resolve()
  const repositoryRefreshQueue = new LatestWork<`sha256:${string}`>(async (digest) => {
      try {
        const capsule = await buildWorkingTreeCapsule({ repositoryRoot })
        if (capsule.digest !== digest) return
        repositoryContext = await repositoryContextBuilder.build({
          repository_root: repositoryRoot,
          capsule,
          manifest,
          intent: input.intent ?? coordinator.session().task.intent,
          max_results: 100,
        })
      } catch {
        // Existing path map remains the safe fallback when incremental context fails.
      }
  })
  const refreshRepositoryContext = (digest: `sha256:${string}`) => {
    repositoryContextRefresh = repositoryRefreshQueue.schedule(digest)
    return repositoryContextRefresh
  }
  let mutationController: AuthorMutationController | undefined
  workspaceBoundary = new AuthorWorkspaceBoundary({
    repository_root: repositoryRoot,
    now,
    on_observation: async (observation) => {
      coordinator.recordExternalMutation(observation, observation.source === 'external'
        ? undefined
        : { author_mutation_paths: netAuthorMutationPaths(observation.after) })
      if (mutationController) {
        await mutationController.recordMutation({
          source: observation.source,
          before: observation.before,
          after: observation.after,
          requested_paths: observation.changed_paths,
          disposition: observation.source === 'rollback' || observation.source === 'undo' ? 'reverted' : undefined,
        })
      }
      // A planned CAS write is the expected state transition. Rebind the
      // plan to its new live digest after the write callback below; unrelated
      // workspace changes (or write-capable tools without an accepted plan)
      // stale the plan and require an explicit replan.
      if (acceptedPlan && observation.source !== 'author_write' && acceptedPlan.workspace_digest !== observation.after.digest) {
        acceptedPlan = { ...acceptedPlan, status: 'stale' }
      }
      void refreshRepositoryContext(observation.after.digest)
      reviewFresh = false
      if (persistenceLastReview) persistenceLastReview = { ...persistenceLastReview, status: 'stale' }
      persistenceLifecycle = 'review_pending'
      scheduleAuthorPersistence({ refresh_tree: false, working_tree_digest: observation.after.digest })
    },
  })
  const initialBoundaryState = await workspaceBoundary.initialize()
  authorEvidenceRegistry.observeState(checkStateForWorkspace(state, initialBoundaryState))
  // Preparation (manifest/indexing) happened before this point. The boundary
  // capture is now the sole task baseline; all later compiler, proof,
  // differential, review, and artifact records use this exact epoch.
  initialAuthorWorkspaceState = initialBoundaryState
  initialWorkspaceState = workspaceBoundary.initialCapsule()
  repositoryMap = await buildAuthorRepositoryMap({
    workspace_root: repositoryRoot,
    manifest,
    task_intent: input.intent,
  }).catch(() => undefined)
  if (initialWorkspaceState) {
    repositoryContext = await repositoryContextBuilder.build({
      repository_root: repositoryRoot,
      capsule: initialWorkspaceState,
      manifest,
      intent: input.intent ?? 'Review the current working tree.',
      max_results: 100,
    }).catch(() => undefined)
  }
  mutationController = new AuthorMutationController({
    initial_state: initialBoundaryState,
    now,
    on_mutation: (record) => {
      coordinator.recordMutationRecord(record)
    },
  })
  const checkpointController = new AuthorCheckpointController({ workspace_root: repositoryRoot, now })
  // Committed controller batches remain CAS-reversible until a validation
  // window accepts them. This lets differential regressions reject the latest
  // attempt without touching pre-existing or concurrent user edits.
  const committedControllerBatches: string[] = []
  let acceptedPlan: AuthorPlanRecord | undefined
  // Headless runs are deterministic/replayable entry points, so they require
  // an explicit model/controller plan before the first mutation. Interactive
  // legacy callers can opt into the same policy with
  // CRITIQUE_CODE_REQUIRE_PLAN=1 while they migrate existing prompts.
  const enforceAuthorPlan = input.scheduled_validation === true || env.CRITIQUE_CODE_REQUIRE_PLAN === '1'
  const requireAuthorPlan = () => {
    if (enforceAuthorPlan && !acceptedPlan) throw new Error('An accepted critique_plan is required before author mutations.')
  }
  const planRiskSignals: PlanRiskSignal[] = []
  const authorCheckEntries: PiCheckLedgerEntry[] = []
  const repairRecords: unknown[] = []
  let validationSchedule: AuthorValidationSchedule | undefined
  const scheduledValidationEntries: AuthorValidationExecution[] = []
  const differentialRegressions: unknown[] = []
  const validationLimitations: string[] = []
  let cycleState = createAuthorCycleState(input.cycle_budget, resumeCandidate?.cycle_state)
  const consumeCycle = (event: Parameters<typeof recordAuthorCycle>[1]) => {
    const result = recordAuthorCycle(cycleState, event)
    cycleState = result.state
    if (!result.allowed) {
      persistenceLifecycle = 'blocked'
      throw new Error(result.limitation ?? 'Task-wide cycle budget is exhausted.')
    }
  }

  const activity = new AuthorActivityPrinter({
    write: (chunk) => input.stderr.write(chunk),
    columns: () => Number((input.stderr as { columns?: number }).columns) || 100,
    color,
    tty: Boolean(input.stdin?.isTTY || (input.stderr as { isTTY?: boolean }).isTTY),
  })
  const columns = Number((input.stderr as { columns?: number }).columns)
  let colorOn = sessionOps.state().color && color
  input.stderr.write(formatAuthorBanner(
    piModelId(implementer[0]!),
    colorOn,
    Number.isFinite(columns) && columns > 0 ? columns : 72,
    sessionOps.state().layout,
  ))

  if (opened && !input.checks) {
    const readiness = `Checks: ${manifest.available_capabilities.join(', ') || 'none'}. Local portable checks provide diagnostics; isolated verification is unavailable, so passing commands alone cannot complete the proof gate.`
    input.stderr.write(`${readiness}\n`)
  }

  const instruction = await loadAuthorInstructions(repositoryRoot)
  const skills = await discoverCritiqueCodeSkills({ cwd: repositoryRoot, env })
  await stageCritiqueCodeSkills({ agent_root: agentRoot, skills })
  const skillCatalog = renderCritiqueCodeSkillCatalog(skills)
  const childConversations = new Set<string>()
  const readOnlyConversations = new Set<string>()
  let taskGate = new AuthorTaskGate()
  let workerSequence = 0
  const investigationProgress = new Set<string>()
  const execLock = new SerialLock()
  const cliLock = new SerialLock()
  const authorPersistenceLock = new SerialLock()
  const authorEventCursors = new Map<string, number>()
  let scheduleAuthorPersistence: (options?: AuthorPersistOptions) => void = () => undefined
  const sidecarIntent = () => input.intent?.trim() || 'Review the current working tree.'
  const spawnSidecar = (argv: readonly string[], allowApply: boolean) => cliLock.run(() => runCritiqueCliSidecar({
    cwd: repositoryRoot,
    env,
    argv,
    allow_apply: allowApply,
    default_intent: sidecarIntent(),
    on_stderr: (chunk) => { input.stderr.write(chunk) },
  }))
  const authorModel = authorModelId(implementer[0]!)
  const readOnlySessionIds = new Set<string>()
  let answeredReadOnly = false
  const authors = new PiAuthorSessionProvider({
    driver,
    agent_root: agentRoot,
    resolve_workspace: () => ({ root: repositoryRoot }),
    skill_catalog: skillCatalog,
    ...(instruction ? { instruction } : {}),
    on_event: ({ conversation_id, event }) => {
      const nested = childConversations.has(conversation_id)
      if (nested && (event.type === 'text_delta' || event.type === 'reasoning_delta')) return
      // Render read-only turns from their final output. Some providers emit
      // exploratory text before the answer, including source-tool retry text.
      if (readOnlyConversations.has(conversation_id) && event.type === 'text_delta') return
      input.on_kernel_event?.(event)
      if (event.type === 'tool_completed' && event.detail
        && /read_source|workspace|task/.test(event.tool_name ?? '') && investigationProgress.size < 1000) {
        investigationProgress.add(`${event.tool_name}:${event.detail}`)
      }
      if (
        event.type === 'reasoning_delta'
        || event.type === 'tool_started'
        || event.type === 'tool_completed'
        || event.type === 'text_delta'
        ||         event.type === 'session_failed'
      ) {
        activity.handle(event as AuthorLiveEvent)
      }
      if (event.type === 'tool_started' || event.type === 'tool_completed') {
        const stamp = now().toISOString()
        toolLogs.push(`${stamp} ${event.type} ${event.tool_name ?? ''} ${event.detail ?? ''}`.trim())
        if (toolLogs.length > 200) toolLogs.shift()
      }
    },
    tools: ({ session_id }) => {
      const nested = isAuthorSubagentSession(session_id)
      const source = createPiSourceProjectedTool(new PiSourceToolProjection({
        role: 'author',
        workspace_root: repositoryRoot,
        get_state: () => {
          const current = workspaceBoundary?.state()
          return current ? checkStateForWorkspace(state, current) : state
        },
        adapter: new PortableSourceReadAdapter(),
        egress: patternSecretEgress(),
      }))
      if (readOnlySessionIds.has(session_id)) return [source]
      const session = coordinator.session()
      const check = createPiCheckProjectedTool(new PiCheckToolProjection({
        session_id,
        role: 'author',
        manifest,
        controller: checks,
        now,
        on_entry: async (entry) => {
          authorCheckEntries.push(structuredClone(entry))
          if (authorCheckEntries.length > 200) authorCheckEntries.shift()
          const response = entry.response
          const requestedIds = entry.request.target.contract_ids
          // A single-requirement task has an unambiguous binding, so a normal
          // focused check is not lost merely because the model omitted the ID.
          // Multi-requirement tasks must bind explicitly to prevent one broad
          // green check from falsely verifying unrelated behavior.
          const requirementIds = requestedIds.length > 0
            ? requestedIds
            : coordinator.requirements().length === 1 ? [coordinator.requirements()[0]!.id] : []
          if (!response || requirementIds.length === 0) return
          const live = workspaceBoundary
            ? await workspaceBoundary.reconcile('external')
            : undefined
          const workspaceDigest = (live?.after.digest
            ?? coordinator.session().current_workspace_digest
            ?? response.workspace_digest) as `sha256:${string}`
          const explicit = requestedIds.length > 0
          for (const requirementId of requirementIds) {
            const requirement = coordinator.requirements().find((candidate) => candidate.id === requirementId)
            if (!requirement) continue
            const task = coordinator.session().task
            const resolvedCheck = entry.outcome?.resolved_check
            const evidenceId = resolvedCheck
              ? authorRequirementEvidenceId({
                  task,
                  requirement,
                  request: entry.request,
                  check: resolvedCheck,
                  result: entry.outcome!.result,
                })
              : undefined
            const binding = bindRequirementProof({
              requirement,
              request: entry.request,
              response,
              workspace_digest: workspaceDigest,
              binding_basis: explicit ? 'explicit_contract_target' : 'single_requirement_default',
              ...(evidenceId ? { evidence_id: evidenceId, task_revision: task.revision } : {}),
              ...(repositoryContext?.intelligence ? { intelligence: repositoryContext.intelligence } : {}),
              now,
            })
            if (binding.sufficient && resolvedCheck && entry.outcome) {
              authorEvidenceRegistry.transaction(() => {
                authorEvidenceRegistry.observeState(entry.outcome!.result.state)
                const promoted = recordAuthorRequirementEvidence({
                  registry: authorEvidenceRegistry,
                  task,
                  requirement,
                  request: entry.request,
                  response,
                  validation: binding.record,
                  check: resolvedCheck,
                  result: entry.outcome!.result,
                  observations: entry.outcome!.observations,
                  implementation: {
                    paths: coordinator.session().author_mutation_paths,
                    symbols: requirement.symbols,
                  },
                  now,
                })
                coordinator.recordValidation({ requirement_ids: [requirementId], assessment: promoted.validation })
              })
            } else {
              coordinator.recordValidation({
                requirement_ids: [requirementId], assessment: binding.record,
                failure: binding.record.binding_reasons.join(' ') || `Check ${response.check_id} did not produce eligible controller-bound evidence.`,
              })
            }
          }
        },
      }))
      const workspace = createPiWorkspaceProjectedTool(new PiWorkspaceToolProjection({
        workspace_root: repositoryRoot,
        memory: workspaceMemory,
        explore: isExploreSubagentSession(session_id),
      }))
      const planTool = createPiAuthorPlanProjectedTool({
        getRequirements: () => coordinator.requirements(),
        getWorkspaceDigest: () => coordinator.session().current_workspace_digest as `sha256:${string}` | undefined,
        onAccepted: (plan) => {
          acceptedPlan = plan
          const phase = coordinator.session().phase
          if (phase === 'EXPLORE') {
            coordinator.transitionPhaseChecked('exploration_complete', {
              explicit_requirements: coordinator.requirements().length,
              mapped_requirements: plan.requirement_steps.reduce((count, step) => count + step.requirement_ids.length, 0),
              accepted_plan: false,
              mutation_observed: coordinator.session().author_mutation_paths.length > 0,
              already_satisfied: false,
              all_requirements_validated: false,
              regression_clear: true,
              review_complete: false,
              blocking_findings: 0,
              repair_verified: false,
              workspace_current: Boolean(coordinator.session().current_workspace_digest),
            }, 'The author submitted a complete plan after exploration.')
          }
          if (coordinator.session().phase === 'PLAN' || coordinator.session().phase === 'REPLAN') {
            coordinator.transitionPhaseChecked('plan_accepted', {
              explicit_requirements: coordinator.requirements().length,
              mapped_requirements: plan.requirement_steps.reduce((count, step) => count + step.requirement_ids.length, 0),
              accepted_plan: plan.status === 'accepted',
              mutation_observed: coordinator.session().author_mutation_paths.length > 0,
              already_satisfied: false,
              all_requirements_validated: false,
              regression_clear: true,
              review_complete: false,
              blocking_findings: 0,
              repair_verified: false,
              workspace_current: Boolean(coordinator.session().current_workspace_digest),
            }, `Accepted plan ${plan.plan_id}.`)
          }
        },
        now,
      })
      const alreadySatisfiedTool: PiProjectedTool = {
        name: 'critique_mark_already_satisfied',
        label: 'Prove task was already satisfied',
        description: 'Ask the controller to record an already-satisfied outcome. This never accepts a model assertion: the live initial digest, zero author mutations, and fresh qualifying proof for every explicit requirement are checked first.',
        effect: 'read',
        input_schema: {
          type: 'object',
          properties: {
            proof_check_ids: { type: 'array', items: { type: 'string' }, maxItems: 100 },
          },
          additionalProperties: false,
        },
        async execute(raw: unknown) {
          await workspaceBoundary?.reconcile('external')
          const value = raw && typeof raw === 'object' ? raw as { proof_check_ids?: unknown } : {}
          const proofCheckIds = Array.isArray(value.proof_check_ids)
            ? value.proof_check_ids.filter((item): item is string => typeof item === 'string')
            : undefined
          const current = coordinator.session()
          const digest = current.current_workspace_digest as `sha256:${string}` | undefined
          if (!digest) throw new Error('Cannot prove already-satisfied before the controller captures a live workspace digest.')
          const session = coordinator.recordAlreadySatisfied({
            workspace_digest: digest,
            requirement_ids: current.requirements.map((requirement) => requirement.id),
            ...(proofCheckIds ? { proof_check_ids: proofCheckIds } : {}),
          })
          await persistAuthorState({ refresh_tree: false, working_tree_digest: digest })
          return {
            disposition: session.effect_resolution,
            workspace_digest: digest,
            requirements: session.requirements.map((requirement) => ({ id: requirement.id, status: requirement.status })),
          }
        },
      }
      const readOnlyCompleteTool: PiProjectedTool = {
        name: 'critique_mark_read_only',
        label: 'Record no-mutation completion',
        description: 'Record that a read-only or mutation-optional task completed without an author mutation. The controller rejects this for mutation-required work and checks the live digest.',
        effect: 'read',
        input_schema: { type: 'object', properties: {}, additionalProperties: false },
        async execute() {
          await workspaceBoundary?.reconcile('external')
          const digest = coordinator.session().current_workspace_digest as `sha256:${string}` | undefined
          if (!digest) throw new Error('Cannot record no-mutation completion before a live workspace capture.')
          const session = coordinator.recordReadOnlyCompleted({ workspace_digest: digest })
          await persistAuthorState({ refresh_tree: false, working_tree_digest: digest })
          return { disposition: session.effect_resolution, workspace_digest: digest }
        },
      }
      if (isExploreSubagentSession(session_id)) return [source, check, workspace]
      const mutations = new PiAuthorWriteProjection({
        workspace_root: repositoryRoot,
        max_writes: session.write_scope.max_writes,
        max_bytes_per_write: session.write_scope.max_bytes_per_write,
      })
      const onWrite = (result: PiAuthorWriteResult, undo: AuthorUndoEntry) => {
        const currentWorkspace = workspaceBoundary?.state()
        coordinator.recordWrite({
          path: result.path,
          operation: result.operation,
          ...(currentWorkspace ? { author_mutation_paths: netAuthorMutationPaths(currentWorkspace) } : {}),
        })
        if (acceptedPlan) {
          const currentDigest = (coordinator.session().current_workspace_digest ?? initialAuthorWorkspaceState?.digest ?? state.tree_digest) as `sha256:${string}`
          const risks = assessAuthorPlanMutation({
            // `planGuard` checked the pre-write digest. A successful planned
            // write advances the live state, so assess its scope against a
            // rebound copy instead of manufacturing a plan-stale signal for
            // the very mutation the plan authorized.
            plan: acceptedPlan.workspace_digest === currentDigest
              ? acceptedPlan
              : { ...acceptedPlan, workspace_digest: currentDigest },
            workspace_digest: currentDigest,
            requested_paths: [result.path],
            actual_paths: [result.path],
            deleted_paths: result.operation === 'delete' ? [result.path] : [],
          })
          for (const risk of risks) {
            planRiskSignals.push(structuredClone(risk))
            if (planRiskSignals.length > 200) planRiskSignals.shift()
            if (risk.response !== 'observe' || risk.severity === 'high' || risk.severity === 'critical') toolLogs.push(`${now().toISOString()} PLAN_RISK ${risk.code} ${risk.reason}`)
            // A critical blast-radius violation is a controller rejection,
            // not advice for the model.  Throwing after the live observation
            // lets wrapAuthorWrite's exact-digest checkpoint rollback the
            // batch, while preserving the attempted paths in the audit log.
            if (risk.response === 'reject') throw new Error(`Plan rejected mutation: ${risk.reason}`)
          }
          acceptedPlan = { ...acceptedPlan, workspace_digest: currentDigest, status: 'accepted' }
        }
        resumedRuntimeTouched = true
        reviewFresh = false
        if (persistenceLastReview) {
          persistenceLastReview = { ...persistenceLastReview, status: 'stale' }
        }
        persistenceLifecycle = coordinator.session().review_required ? 'review_pending' : 'active'
        if (result.resulting_digest) {
          state.relevant_file_digests[result.path] = result.resulting_digest
        } else {
          delete state.relevant_file_digests[result.path]
        }
        if (undo.path) undoStack.push(undo)
        scheduleAuthorPersistence({ refresh_tree: true })
      }
      const planGuard = async (path: string) => {
        requireAuthorPlan()
        if (!acceptedPlan) return
        const currentDigest = coordinator.session().current_workspace_digest as `sha256:${string}` | undefined
        if (!currentDigest) throw new Error('Accepted plan cannot be used before the live workspace digest is captured.')
        const risks = assessAuthorPlanMutation({
          plan: acceptedPlan,
          workspace_digest: currentDigest,
          requested_paths: [path],
          actual_paths: [path],
        })
        for (const risk of risks) {
          planRiskSignals.push(structuredClone(risk))
          if (planRiskSignals.length > 200) planRiskSignals.shift()
        }
        const blocking = risks.find((risk) => risk.response === 'reject' || risk.response === 'replan')
        if (blocking) throw new Error(`Plan guard ${blocking.code}: ${blocking.reason}`)
      }
      const write = wrapAuthorWrite(
        createPiAuthorWriteProjectedTool(mutations), onWrite, repositoryRoot, checkpointController, planGuard,
        (source) => workspaceBoundary?.reconcile(source ?? 'author_write'),
        (batchId) => { committedControllerBatches.push(batchId) },
      )
      const patch = wrapAuthorWrite(
        createPiAuthorPatchProjectedTool(mutations), onWrite, repositoryRoot, checkpointController, planGuard,
        (source) => workspaceBoundary?.reconcile(source ?? 'author_write'),
        (batchId) => { committedControllerBatches.push(batchId) },
      )
      const structured = createPiStructuredRenameProjectedTool({
        loadFiles: async (paths): Promise<StructuredEditFile[]> => Promise.all(paths.map(async (path) => {
          const safe = relativeCasWritePathSchema.parse(path)
          const content = await readFile(resolve(repositoryRoot, safe), 'utf8')
          return {
            path: safe,
            content,
            digest: `sha256:${createHash('sha256').update(content).digest('hex')}` as `sha256:${string}`,
          }
        })),
        getWorkspaceDigest: () => coordinator.session().current_workspace_digest as `sha256:${string}` | undefined,
        onApply: async (preview) => {
          await applyStructuredPreview({
            preview,
            write: async (file) => write.execute({
              path: file.path,
              operation: 'replace',
              expected_digest: preview.precondition_digests[file.path],
              content: file.content,
            }).then(() => undefined),
            rollback: async (before) => write.execute({
              path: before.path,
              operation: 'replace',
              expected_digest: before.digest,
              content: before.content,
            }).then(() => undefined),
          })
        },
      })
      const structuredInsertMember = createPiStructuredInsertMemberProjectedTool({
        loadFile: async (path): Promise<StructuredEditFile> => {
          const safe = relativeCasWritePathSchema.parse(path)
          const content = await readFile(resolve(repositoryRoot, safe), 'utf8')
          return {
            path: safe,
            content,
            digest: `sha256:${createHash('sha256').update(content).digest('hex')}` as `sha256:${string}`,
          }
        },
        getWorkspaceDigest: () => coordinator.session().current_workspace_digest as `sha256:${string}` | undefined,
        onApply: async (preview) => {
          await applyStructuredPreview({
            preview,
            write: async (file) => write.execute({
              path: file.path,
              operation: 'replace',
              expected_digest: preview.precondition_digests[file.path],
              content: file.content,
            }).then(() => undefined),
            rollback: async (before) => write.execute({
              path: before.path,
              operation: 'replace',
              expected_digest: before.digest,
              content: before.content,
            }).then(() => undefined),
          })
        },
      })
      const structuredExpression = createPiStructuredExpressionProjectedTool({
        loadFile: async (path): Promise<StructuredEditFile> => {
          const safe = relativeCasWritePathSchema.parse(path)
          const content = await readFile(resolve(repositoryRoot, safe), 'utf8')
          return {
            path: safe,
            content,
            digest: `sha256:${createHash('sha256').update(content).digest('hex')}` as `sha256:${string}`,
          }
        },
        getWorkspaceDigest: () => coordinator.session().current_workspace_digest as `sha256:${string}` | undefined,
        onApply: async (preview) => {
          await applyStructuredPreview({
            preview,
            write: async (file) => write.execute({
              path: file.path,
              operation: 'replace',
              expected_digest: preview.precondition_digests[file.path],
              content: file.content,
            }).then(() => undefined),
            rollback: async (before) => write.execute({
              path: before.path,
              operation: 'replace',
              expected_digest: before.digest,
              content: before.content,
            }).then(() => undefined),
          })
        },
      })
      const onObservedCommandMutation = async (observation: AuthorWorkspaceObservation, _batchId: string) => {
        // Commands do not declare a write set. Attribute each real path delta
        // to the author ledger, then run the same plan/risk policy used by CAS
        // writes. If policy rejects, the enclosing transactional wrapper rolls
        // the complete command batch back before returning an error.
        const netPaths = netAuthorMutationPaths(observation.after)
        for (const path of observation.changed_paths) {
          const beforeDigest = observation.before.path_digests?.[path]
          const afterDigest = observation.after.path_digests?.[path]
          coordinator.recordWrite({
            path,
            operation: beforeDigest === undefined || beforeDigest === null ? 'create' : afterDigest === null ? 'delete' : 'replace',
            ...(netPaths === undefined ? {} : { author_mutation_paths: netPaths }),
          })
          if (afterDigest === undefined || afterDigest === null) delete state.relevant_file_digests[path]
          else state.relevant_file_digests[path] = afterDigest
        }
        if (!acceptedPlan) return
        const currentDigest = observation.after.digest
        const risks = assessAuthorPlanMutation({
          plan: acceptedPlan.workspace_digest === currentDigest ? acceptedPlan : { ...acceptedPlan, workspace_digest: currentDigest },
          workspace_digest: currentDigest,
          requested_paths: observation.changed_paths,
          actual_paths: observation.changed_paths,
          deleted_paths: observation.changed_paths.filter((path) => observation.after.path_digests?.[path] === null),
        })
        for (const risk of risks) {
          planRiskSignals.push(structuredClone(risk))
          if (planRiskSignals.length > 200) planRiskSignals.shift()
          if (risk.response !== 'observe' || risk.severity === 'high' || risk.severity === 'critical') {
            toolLogs.push(`${now().toISOString()} PLAN_RISK ${risk.code} ${risk.reason}`)
          }
          if (risk.response === 'reject') throw new Error(`Plan rejected command mutation: ${risk.reason}`)
        }
        acceptedPlan = { ...acceptedPlan, workspace_digest: currentDigest, status: 'accepted' }
      }
      const run = wrapWorkspaceMutationTool(createPiAuthorExecProjectedTool(new PiAuthorExecProjection({
        workspace_root: repositoryRoot,
        approve: (request) => execLock.run(async () => {
          const live = await loadCritiqueCodeRuntimeConfig(env)
          if (live.settings?.exec_approval === 'always') return 'approve'
          if (input.approve_exec) return input.approve_exec(request)
          const ui = await settingsUiForAuthor({
            ...(input.settings_ui ? { settings_ui: input.settings_ui } : {}),
            ...(input.stdin ? { stdin: input.stdin } : {}),
            stderr: input.stderr,
            readLine,
          })
          reader.pause()
          try {
            ui.note(request.purpose)
            ui.note(request.preview)
            const choice = await ui.select('Approve this run?', [
              { value: 'approve', label: 'Approve', description: request.preview },
              { value: 'always', label: 'Always approve', description: 'Save this preference. Future critique_run calls skip the prompt.' },
              { value: 'deny', label: 'Deny', description: 'The command does not run' },
            ])
            if (choice === 'always') {
              await persistExecApproval('always')
              return 'approve'
            }
            return choice === 'approve' ? 'approve' : 'deny'
          } finally {
            reader.resume()
          }
        }),
      })), () => workspaceBoundary, 'author_exec', requireAuthorPlan, {
        checkpoint: checkpointController,
        on_observation: onObservedCommandMutation,
        on_batch_committed: (batchId) => { committedControllerBatches.push(batchId) },
      })
      // Planning is controller-owned and read-only, so it is always exposed.
      // Keeping it behind an opt-in flag let normal sessions bypass the scope
      // contract entirely and made blast-radius checks advisory by accident.
      const optionalPlan = [planTool, alreadySatisfiedTool, readOnlyCompleteTool]
      const optionalStructured = env.CRITIQUE_CODE_STRUCTURED_EDITS === '1' ? [structured, structuredInsertMember, structuredExpression] : []
      if (nested) return [write, patch, source, check, run, workspace, ...optionalPlan, ...optionalStructured]
      const goalControl: PiProjectedTool[] = goal?.status === 'active'
        ? [{
          name: 'critique_goal',
          label: 'Request goal finalization',
          description: 'Request controller validation and native review for the active goal. This does not mark the goal complete; only the controller can do that after qualifying evidence.',
          effect: 'check',
          input_schema: {
            type: 'object',
            properties: { action: { type: 'string', enum: ['request_finish'] } },
            required: ['action'],
            additionalProperties: false,
          },
          async execute(raw: unknown) {
            if (!raw || typeof raw !== 'object' || (raw as Record<string, unknown>).action !== 'request_finish') {
              throw new Error('critique_goal only accepts action: request_finish.')
            }
            goalFinishRequested = true
            return { status: 'finalization_queued', message: 'The controller will validate and review the current workspace.' }
          },
        }]
        : []
      return [
        write,
        patch,
        source,
        check,
        run,
        workspace,
        ...optionalPlan,
        ...optionalStructured,
        ...goalControl,
        createPiCritiqueCliProjectedTool({
          execute: (request) => spawnSidecar(request.argv, false),
        }),
        createPiAuthorTaskProjectedTool(new PiAuthorTaskProjection(async (task): Promise<AuthorTaskResult> => {
          const workerGate = taskGate
          let acquired = false
          let childId: string | undefined
          try {
            await workerGate.acquire()
            const sequence = ++workerSequence
            acquired = true
            workerGate.assertCanStart()
            const childSessionId = authorSubagentSessionId(session_id, sequence, task.agent)
            const created = await authors.create({
              session_id: childSessionId,
              model: authorModel,
              workspace_id: 'author_workspace',
              require_write: task.agent !== 'explore',
              system_prompt: buildPiSubagentSystemPrompt(task.agent, instruction, skillCatalog),
            })
            childId = created.id
            childConversations.add(created.id)
            const turn = await authors.prompt({
              conversation_id: created.id,
              prompt: [task.description, task.prompt, ...(task.acceptance_criteria?.length ? [`Acceptance criteria:\n${task.acceptance_criteria.map((item) => `- ${item}`).join('\n')}`] : []), ...(task.integration_context ? [`Integration context:\n${task.integration_context}`] : [])].join('\n\n'),
              timeout_ms: AUTHOR_TASK_TIMEOUT_MS,
            })
            return {
              status: turn.stop_reason === 'complete' ? 'completed' : 'failed',
              agent: task.agent,
              description: task.description,
              report: clipAuthorTaskReport(turn.output),
              stop_reason: turn.stop_reason,
              limitation: 'Worker output is not Evidence. Independent review stays on /review.',
            }
          } finally {
            if (childId) await authors.close(childId)
            if (acquired) workerGate.release()
          }
        })),
      ]
    },
  })
  let prRequest: AbortController | undefined
  input.bind_interrupt?.(async () => {
    prRequest?.abort()
    taskGate.cancelPending()
    await authors.abortAll()
    taskGate = new AuthorTaskGate()
  })

  let conversationId: string | undefined
  let kernelConversationId: string | undefined = resumeCandidate?.kernel_conversation_id
  let authorKernelSeq = 0
  let activeThread = resumeCandidate?.thread_id ?? 'default'
  const threads = new Map<string, string | undefined>()
  const withheldByThread = new Map<string, string>()
  const intentByThread = new Map<string, string>()
  let started = false
  let withheld = ''
  let threadIntent = resumeCandidate?.author_session.task.intent ?? ''
  let carryover = resumeCandidate ? authorResumePrompt(resumeCandidate) : ''
  let carryoverReason = resumeCandidate ? 'restored durable task metadata' : ''
  let thinkingLevel: CritiqueCodeThinkingLevel = 'medium'
  let lastReview: CritiqueCodeLocalReviewResult | undefined
  const reviewHistory: CritiqueCodeLocalReviewResult[] = []
  let lastHandoff: AuthorReviewHandoff | undefined = resumeCandidate?.handoff
  let lastDone: AuthorDoneDecision | undefined
  let reason: 'eof' | 'done' | 'blocked' | 'exit' = 'eof'
  let finalization: 'complete' | 'blocked' | 'incomplete' | 'stale' = 'incomplete'
  let finalizationLimitation: string | undefined
  let persistenceLifecycle: AuthorSessionLifecycle = resumeCandidate?.lifecycle ?? 'active'
  let goal: AuthorGoalContract | undefined = resumeCandidate?.goal
  let goalFinishRequested = false
  let goalTimer: ReturnType<typeof setTimeout> | undefined
  let persistenceLastReview = resumeCandidate?.last_review
  let workingTreeDigest = resumeCandidate?.working_tree_digest
  let lastReviewedCapsuleDigest = resumeCandidate?.last_review?.capsule_digest
  let reviewFresh = Boolean(
    resumeCandidate?.last_review?.status !== 'stale'
      && resumeCandidate?.last_review?.status !== 'blocked'
      && resumeCandidate?.last_review?.status !== 'kernel_required'
      && resumeCandidate?.last_review?.capsule_digest
      && resumeCandidate.last_review.capsule_digest === resumeCandidate.working_tree_digest,
  )
  let resumedRuntimeTouched = false
  let persistenceFailure: string | undefined
  const injected: string[] = []
  const say = (text: string) => {
    const chunk = text.endsWith('\n') ? text : `${text}\n`
    input.stderr.write(chunk)
    const trimmed = chunk.replace(/\u001b\[[0-9;]*m/g, '').trim()
    if (trimmed) input.on_note?.(trimmed.slice(0, 12_000))
  }
  const cancelGoalAutonomy = () => {
    if (goalTimer) clearTimeout(goalTimer)
    goalTimer = undefined
  }
  const scheduleGoalTurn = () => {
    if (!started || goal?.status !== 'active' || goalTimer) return
    goalTimer = setTimeout(() => {
      goalTimer = undefined
      if (goal?.status === 'active') reader.inject(GOAL_AUTONOMOUS_PROMPT)
    }, GOAL_AUTONOMY_DELAY_MS)
  }
  const timeoutMs = Math.max(1_000, Math.min(input.timeout_ms ?? 10 * 60_000, 30 * 60_000))
  const totalTimeoutMs = input.total_timeout_ms === undefined
    ? undefined
    : Math.max(1_000, input.total_timeout_ms)
  const totalDeadline = totalTimeoutMs === undefined ? undefined : Date.now() + totalTimeoutMs
  let totalTimedOut = false
  const voiceCapture = input.voice ?? createCritiqueCodeVoiceCapture({
    env,
    auth: storedAuth,
    ...(input.stdin ? { stdin: input.stdin } : {}),
    stderr: input.stderr,
  })
  let voiceMode = input.voice_mode === true
  let listenNow = voiceMode
  let watchOn = false
  let reviewing = false
  let watcher: FSWatcher | undefined

  const captureVoiceLine = async (): Promise<string | undefined> => {
    reader.pause()
    const stdin = input.stdin
    if (stdin && 'resume' in stdin && typeof stdin.resume === 'function') stdin.resume()
    try {
      const captured = await voiceCapture()
      if ('error' in captured) {
        input.stderr.write(`${captured.error}\n`)
        voiceMode = false
        return undefined
      }
      const transcript = captured.transcript.trim()
      if (!transcript) {
        input.stderr.write('No speech. Back to keyboard.\n')
        voiceMode = false
        return undefined
      }
      input.stderr.write(`you: ${transcript}\n`)
      return transcript
    } finally {
      reader.resume()
    }
  }

  const takeLine = async (): Promise<string | undefined> => {
    if (totalDeadline !== undefined && Date.now() >= totalDeadline) {
      totalTimedOut = true
      return undefined
    }
    if (injected.length > 0) return injected.shift()
    if (listenNow) {
      listenNow = false
      const spoken = await captureVoiceLine()
      if (spoken !== undefined) return spoken
    }
    return readLine()
  }

  const ensureStarted = (intent: string) => {
    if (!started) {
      if (resumeCandidate) {
        // Resume the schema-bound controller record as-is.  Replaying a count
        // of historical writes cannot reconstruct their exact state and used
        // to make proof invalidation forgeable; restore instead preserves the
        // durable ledger and compares it with the freshly captured boundary.
        coordinator.restore({
          session: resumeCandidate.author_session,
          evidence_registry: authorEvidenceRegistry.snapshot(),
          ...(workspaceBoundary?.state()?.digest
            ? { current_workspace_digest: workspaceBoundary.state()!.digest as `sha256:${string}` }
            : {}),
          ...(workspaceBoundary?.state()?.changed_paths
            ? { current_workspace_changed_paths: workspaceBoundary.state()!.changed_paths }
            : {}),
        })
        restoringCoordinatorStart = false
        if (resumeCandidate.author_session.review_required || resumeCandidate.lifecycle === 'review_pending') {
          const replayed = coordinator.requestReview('user_review', {
            capsule_digest: (resumeCandidate.handoff?.capsule_digest as `sha256:${string}` | undefined)
              ?? resumeCandidate.working_tree_digest,
          })
          lastHandoff = resumeCandidate.handoff ?? replayed
        }
      } else {
        coordinator.start({
          intent,
          acceptance_criteria: input.acceptance_criteria,
          constraints: [
          ...(input.constraints ?? []),
          ...(reviewGuidelines ? [reviewGuidelines] : []),
        ],
          ...(input.write_budget ? { write_budget: input.write_budget } : {}),
          ...(input.expected_effect ? { expected_effect: input.expected_effect } : {}),
          ...(initialAuthorWorkspaceState ? { workspace_digest: initialAuthorWorkspaceState.digest } : {}),
          ...(initialAuthorWorkspaceState ? { workspace_changed_paths: initialAuthorWorkspaceState.changed_paths } : {}),
        })
        restoringCoordinatorStart = false
      }
      if (coordinator.session().phase === 'INTAKE') {
        coordinator.transitionPhaseChecked('intake_complete', {
          explicit_requirements: coordinator.requirements().length,
          mapped_requirements: coordinator.requirements().length,
          accepted_plan: false,
          mutation_observed: coordinator.session().author_mutation_paths.length > 0,
          already_satisfied: false,
          all_requirements_validated: false,
          regression_clear: true,
          review_complete: false,
          blocking_findings: 0,
          repair_verified: false,
          workspace_current: Boolean(coordinator.session().current_workspace_digest),
        }, 'Task contract compiled with explicit requirements.')
      }
      started = true
    }
    if (!threadIntent) threadIntent = intent
  }

  const stopWatch = () => {
    watcher?.close()
    watcher = undefined
    watchOn = false
    input.on_controller?.({ type: 'watch', watch: false })
  }

  const startWatch = () => {
    if (watchOn) return
    watchOn = true
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      watcher = watch(repositoryRoot, { recursive: true }, (_event, filename) => {
        const name = String(filename ?? '')
        if (!name || name.includes('.critique') || name.includes('node_modules') || name.includes('.git')) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          if (!watchOn || reviewing) return
          injected.push('/review since')
        }, 800)
      })
      say('Watch on. File saves queue /review since.\n')
      input.on_controller?.({ type: 'watch', watch: true })
    } catch (error) {
      watchOn = false
      input.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    }
  }

  const persistExecApproval = async (mode: 'always' | 'prompt') => {
    const config = await loadCritiqueCodeRuntimeConfig(env)
    const author = implementer[0]
    if (!author) return
    await saveCritiqueCodeRuntimeSettings({
      home: config.home,
      settings: settingsFromSelection({
        route: config.settings?.route ?? 'critique-inference',
        author: config.settings?.author_model ?? author,
        review: config.settings?.review_models ?? [author],
        exec_approval: mode,
        ...(config.settings?.custom_openai ? { custom_openai: config.settings.custom_openai } : {}),
      }),
    })
  }

  const dropAuthorSession = async () => {
    if (!conversationId) return
    await authors.close(conversationId)
    authorEventCursors.delete(conversationId)
    threads.set(activeThread, undefined)
    conversationId = undefined
    kernelConversationId = undefined
  }

  const resetAuthorSessionForPhase = async (reason: string) => {
    if (conversationId) await authors.close(conversationId)
    if (conversationId) authorEventCursors.delete(conversationId)
    threads.set(activeThread, undefined)
    conversationId = undefined
    kernelConversationId = undefined
    // The context broker packet replaces raw model history at controller
    // phase boundaries. `withheld` remains a UI/export log only.
    carryover = ''
    carryoverReason = reason
  }

  const rememberCarryover = (reason: string) => {
    const prior = withheld.trim()
    const intent = threadIntent.trim()
    const transcript = !intent || prior.includes(intent) ? prior : `${intent}\n${prior}`.trim()
    if (!transcript) return
    carryover = transcript
    carryoverReason = reason
  }

  const switchThread = (id: string, fresh: boolean) => {
    if (conversationId) threads.set(activeThread, conversationId)
    withheldByThread.set(activeThread, withheld)
    intentByThread.set(activeThread, threadIntent)
    activeThread = id
    if (fresh) {
      threads.set(id, undefined)
      conversationId = undefined
      kernelConversationId = undefined
      withheld = ''
      threadIntent = ''
      carryover = ''
      carryoverReason = ''
      withheldByThread.set(id, '')
      intentByThread.set(id, '')
      return
    }
    conversationId = threads.get(id)
    kernelConversationId = conversationId
    if (conversationId && !authorEventCursors.has(conversationId)) authorEventCursors.set(conversationId, 0)
    withheld = withheldByThread.get(id) ?? ''
    threadIntent = intentByThread.get(id) ?? ''
    carryover = ''
    carryoverReason = ''
  }

  const ensureSession = async () => {
    if (conversationId) return
    // A mutation can queue an incremental Repository Intelligence rebuild.
    // Do not open a new phase session against the previous graph snapshot.
    await repositoryContextRefresh
    const session = coordinator.session()
    const validationSchedule = scheduleAuthorValidation({
      requirements: session.requirements,
      manifest,
      ...(repositoryContext ? { repository: repositoryContext } : {}),
      ...(acceptedPlan ? { plan: acceptedPlan } : {}),
      changed_paths: session.author_mutation_paths,
      high_risk: Boolean(acceptedPlan?.sensitive_surfaces.length),
      failed_attempts: session.requirements.filter((requirement) => requirement.status === 'failed').length,
    })
    const contextPacket = repositoryContext
      ? (() => {
        const contextDigest = (session.current_workspace_digest
          ?? session.initial_workspace_digest
          ?? repositoryContext!.workspace_digest) as `sha256:${string}`
        return renderAuthorContext(buildAuthorContext({
          session,
          repository: repositoryContext!,
          objective: threadIntent || coordinator.session().task.intent,
          ...(acceptedPlan ? { plan: acceptedPlan } : {}),
          diff_summary: { files: session.changed_paths.length },
          regression_state: {
            introduced: differentialRegressions.map(String),
            inconclusive: validationLimitations,
          },
          failed_attempts: scheduledValidationEntries
            .filter((entry) => Boolean(entry.error) || Boolean(entry.differential?.regressions.length))
            .map((entry) => ({
              attempt_id: entry.step.step_id,
              reason: entry.error ?? entry.differential?.regressions.join('; ') ?? 'Controller validation attempt was rejected.',
              changed_paths: [...session.author_mutation_paths],
              workspace_digest: contextDigest,
              ...(entry.differential?.regressions.length ? { regression_ids: [...entry.differential.regressions] } : {}),
            })),
          known_facts: [
            ...(acceptedPlan ? [{
              fact: `Accepted plan ${acceptedPlan.plan_id} is bound to ${acceptedPlan.workspace_digest}.`,
              provenance: 'controller' as const,
              source_ids: [acceptedPlan.plan_id],
              workspace_digest: contextDigest,
            }] : []),
            ...(session.author_mutation_paths.length > 0 ? [{
              fact: `Controller observed author mutations in: ${session.author_mutation_paths.join(', ')}.`,
              provenance: 'controller' as const,
              source_ids: session.mutation_records.map((record) => record.mutation_id).slice(-20),
              workspace_digest: contextDigest,
            }] : []),
          ],
        }))
      })()
      : undefined
    authorKernelSeq += 1
    const created = await authors.create({
      session_id: `${coordinator.session().author_session_id}_${activeThread}_${authorKernelSeq}`,
      model: authorModelId(implementer[0]!),
      workspace_id: 'author_workspace',
      thinking_level: thinkingLevel,
      system_prompt: [
        buildPiAuthorSystemPrompt(instruction, skillCatalog),
        `AUTHOR PHASE: ${session.phase}\nPHASE OBJECTIVE: ${phaseObjective(session.phase)}`,
        repositoryMap ? renderAuthorRepositoryMap(repositoryMap) : undefined,
        repositoryContext ? renderAuthorRepositoryContext(repositoryContext) : undefined,
        contextPacket,
        renderValidationSchedule(validationSchedule),
        coordinator.requirementPrompt(),
        'For multi-stage work, record discoveries, decisions, failed experiments and milestone progress with critique_workspace memory_remember. Include source_paths for claims about code. Record the next concrete action before moving phases; these notes carry author context across restarts but never count as verification.',
        await workspaceMemory.context((path) => readFile(safeRepoPath(repositoryRoot, path))),
      ].filter(Boolean).join('\n\n'),
    })
    conversationId = created.id
    kernelConversationId = created.id
    authorEventCursors.set(created.id, 0)
    threads.set(activeThread, created.id)
  }

  const sessionForPersistence = (): AuthorSessionRecord => {
    const runtime = coordinator.session()
    if (!resumeCandidate) return runtime
    const stored = resumeCandidate.author_session
    const preserveStoredStatus = !resumedRuntimeTouched && runtime.status === 'authoring'
    return {
      ...runtime,
      ...(!runtime.last_review_run_id && stored.last_review_run_id
        ? { last_review_run_id: stored.last_review_run_id }
        : {}),
      ...(!runtime.last_repair_run_id && stored.last_repair_run_id
        ? { last_repair_run_id: stored.last_repair_run_id }
        : {}),
      ...(!runtime.user_override && stored.user_override
        ? { user_override: stored.user_override }
        : {}),
      review_required: preserveStoredStatus ? stored.review_required : runtime.review_required,
      status: preserveStoredStatus ? stored.status : runtime.status,
      limitations: [...new Set([...stored.limitations, ...runtime.limitations])].slice(0, 100),
    }
  }

  const noteWithheld = (text: string) => {
    const intent = threadIntent
    if (text && text !== intent && !intent.includes(text)) withheld += `${text}\n`
  }

  const suppressedSet = () => new Set(sessionOps.state().suppressions.map((item) => item.fingerprint))

  const lastFindings = () => {
    if (lastReview?.kind !== 'outcome') return []
    return lastReview.outcome.report?.findings ?? []
  }

  const pickUi = async () => settingsUiForAuthor({
    ...(input.settings_ui ? { settings_ui: input.settings_ui } : {}),
    ...(input.stdin ? { stdin: input.stdin } : {}),
    stderr: input.stderr,
    readLine,
  })

  const emitReviewController = (extra?: { reviewing?: boolean }) => {
    const report = lastReview?.kind === 'outcome' ? lastReview.outcome.report : undefined
    input.on_controller?.({
      type: 'review',
      reviewing: extra?.reviewing ?? reviewing,
      conclusion: report?.conclusion,
      review_run_id: report?.review_run_id,
      depth: report?.depth,
      findings: report?.findings,
    })
  }

  const persistAuthorState = (options: AuthorPersistOptions = {}): Promise<void> => authorPersistenceLock.run(async () => {
    if (!started) return
    if (options.lifecycle) persistenceLifecycle = options.lifecycle
    let digest = options.working_tree_digest ?? workingTreeDigest
    if (options.refresh_tree || !digest) {
      try {
        // Once initialized, the live boundary owns the current capsule. Do
        // not create a second unsynchronised capture merely to persist a
        // digest; every mutation and external observation has already passed
        // through that boundary.
        digest = workspaceBoundary?.capsule()?.digest
          ?? (await buildWorkingTreeCapsule({ repositoryRoot })).digest
      } catch (error) {
        persistenceFailure = error instanceof Error ? error.message : String(error)
        digest ??= state.tree_digest as `sha256:${string}`
      }
    }
    if (!digest) {
      persistenceFailure = persistenceFailure ?? 'The current repository state could not be fingerprinted.'
      return
    }
    workingTreeDigest = digest
    const session = sessionForPersistence()
    const snapshot: AuthorSessionSnapshot = {
      schema_version: 'critique.code-author-session.v1',
      thread_id: activeThread,
      repository_root: repositoryRoot,
      author_session: session,
      ...(kernelConversationId ? { kernel_conversation_id: kernelConversationId } : {}),
      summary: 'Prior author transcript was not persisted. Resume from the task contract, review metadata, and current repository state.',
      working_tree_digest: digest,
      ...(lastHandoff ? { handoff: lastHandoff } : {}),
      ...(persistenceLastReview ? { last_review: persistenceLastReview } : {}),
      repair_pending: persistenceLifecycle === 'repair_pending'
        || session.review_required
        || session.status === 'repairing',
      lifecycle: persistenceLifecycle,
      ...(goal ? { goal } : {}),
      cycle_state: cycleState,
      updated_at: now().toISOString(),
    }
    await authorEvidenceRegistry.persist(authorEvidenceStore)
    await sessionOps.saveAuthorSession(snapshot)
    persistenceFailure = undefined
  }).catch((error: unknown) => {
    persistenceFailure = error instanceof Error ? error.message : String(error)
  })
  scheduleAuthorPersistence = (options = {}) => {
    void persistAuthorState(options)
  }

  const runReviewGate = async (
    gate: 'write_budget' | 'user_review' | 'user_done',
    mode: AuthorReviewMode = 'all',
    severity: AuthorReviewSeverity = 'all',
  ) => {
    if (resumeCandidate) resumedRuntimeTouched = true
    reviewing = true
    emitReviewController({ reviewing: true })
    try {
      await workspaceBoundary?.reconcile('external')
      await repositoryContextRefresh
      const capsule = workspaceBoundary?.capsule()
        ?? await buildWorkingTreeCapsule({ repositoryRoot })
      workingTreeDigest = capsule.digest
      if (mode === 'since' && gate === 'user_review') {
        const matching = await checkpoints.matches(capsule.digest)
        if (matching) {
          reviewFresh = true
          lastReviewedCapsuleDigest = capsule.digest
          input.stderr.write(formatAuthorReviewStatus({
            result: lastReview,
            checkpoint: matching,
            skipped: true,
            severity,
            suppressed: suppressedSet(),
          }))
          await persistAuthorState({ working_tree_digest: capsule.digest })
          return
        }
      }
      const reviewBudget = recordAuthorCycle(cycleState, { kind: 'review' })
      cycleState = reviewBudget.state
      if (!reviewBudget.allowed) {
        persistenceLifecycle = 'blocked'
        finalizationLimitation = reviewBudget.limitation
        reviewFresh = false
        lastReviewedCapsuleDigest = undefined
        lastReview = undefined
        input.on_controller?.({ type: 'lifecycle', completion_verified: false, limitation: reviewBudget.limitation })
        say(`${reviewBudget.limitation}\n`)
        await persistAuthorState({ lifecycle: 'blocked', working_tree_digest: capsule.digest })
        return
      }
      const handoff = coordinator.requestReview(gate, { capsule_digest: capsule.digest })
      lastHandoff = handoff
      reviewFresh = false
      persistenceLifecycle = 'review_pending'
      await persistAuthorState({ lifecycle: 'review_pending', working_tree_digest: capsule.digest })
      input.stderr.write('Running the evidence harness. Author transcript is withheld from specialists.\n')
      const gated = await coordinator.runReview({
        cwd: repositoryRoot,
        transcript: withheld,
        handoff,
        on_generation: (generation) => recordGeneration(generation, 'review'),
      })
      lastHandoff = gated.handoff
      lastReview = gated.result
      reviewHistory.push(structuredClone(gated.result))
      if (reviewHistory.length > 100) reviewHistory.shift()
      persistenceLastReview = {
        run_id: gated.result.kind === 'outcome'
          ? gated.result.outcome.route.review_run_id
          : gated.result.route.review_run_id,
        status: authorReviewPersistenceStatus(gated.result),
        capsule_digest: capsule.digest,
      }
      lastReviewedCapsuleDigest = isValidAuthorReview(gated.result) ? capsule.digest : undefined
      reviewFresh = isValidAuthorReview(gated.result)
      const completeReview = isValidAuthorReview(gated.result)
      if (gated.result.kind === 'outcome' && completeReview) {
        persistenceLifecycle = gated.result.outcome.report?.findings.length ? 'repair_pending' : 'active'
        const saved = checkpointFromOutcome({
          outcome: gated.result.outcome,
          capsule_digest: capsule.digest,
          changed_paths: coordinator.session().changed_paths,
          created_at: now().toISOString(),
        })
        await persistAuthorState({
          lifecycle: persistenceLifecycle,
          working_tree_digest: capsule.digest,
        })
        await checkpoints.save(saved)
        input.stderr.write(formatAuthorReviewStatus({
          result: gated.result,
          checkpoint: saved,
          severity,
          suppressed: suppressedSet(),
        }))
      } else if (gated.result.kind === 'outcome') {
        // Partial and failed reports are durable status, not reusable review
        // checkpoints. A later `/review since` must run the harness again.
        persistenceLifecycle = 'review_pending'
        await persistAuthorState({
          lifecycle: 'review_pending',
          working_tree_digest: capsule.digest,
        })
        input.stderr.write(formatAuthorReviewStatus({ result: gated.result, severity, suppressed: suppressedSet() }))
      } else {
        persistenceLifecycle = 'review_pending'
        await persistAuthorState({
          lifecycle: 'review_pending',
          working_tree_digest: capsule.digest,
        })
        input.stderr.write(formatAuthorReviewStatus({ result: gated.result, severity, suppressed: suppressedSet() }))
      }
      await resetAuthorSessionForPhase(`controller phase reset after ${gate}`)
    } finally {
      reviewing = false
      emitReviewController({ reviewing: false })
    }
  }

  const runScheduledValidationGate = async (): Promise<boolean> => {
    if (!input.scheduled_validation) return true
    input.on_controller?.({ type: 'lifecycle', checking: true })
    const regressionStart = differentialRegressions.length
    try {
      await workspaceBoundary?.reconcile('external')
      await repositoryContextRefresh
      const session = coordinator.session()
      const digest = session.current_workspace_digest
      if (!digest) throw new Error('Scheduled validation requires a live workspace digest.')
      validationSchedule = scheduleAuthorValidation({
        requirements: session.requirements,
        manifest,
        ...(repositoryContext ? { repository: repositoryContext } : {}),
        ...(acceptedPlan ? { plan: acceptedPlan } : {}),
        changed_paths: session.author_mutation_paths,
        high_risk: Boolean(acceptedPlan?.sensitive_surfaces.length),
        failed_attempts: session.requirements.filter((requirement) => requirement.status === 'failed').length,
      })
      const execution = await executeAuthorValidationSchedule({
        schedule: validationSchedule,
        requirements: session.requirements,
        workspace_digest: digest as `sha256:${string}`,
        task: session.task,
        controller: checks,
        ...(input.differential ? { differential: input.differential } : defaultDifferential ? { differential: defaultDifferential } : {}),
        ...(repositoryContext?.intelligence ? { intelligence: repositoryContext.intelligence } : {}),
        now,
      })
      scheduledValidationEntries.push(...execution.entries)
      validationLimitations.push(...execution.limitations)
      for (const entry of execution.entries) {
        if (entry.differential?.regressions.length) differentialRegressions.push(...entry.differential.regressions)
      }
      if (scheduledValidationEntries.length > 200) scheduledValidationEntries.splice(0, scheduledValidationEntries.length - 200)
      for (const entry of execution.entries) {
        for (const binding of entry.bindings) {
          if (!binding.record.requirement_id) continue
          const requirement = session.requirements.find((candidate) => candidate.id === binding.record.requirement_id)
          if (binding.sufficient && requirement && entry.response && entry.outcome?.resolved_check) {
            authorEvidenceRegistry.transaction(() => {
              authorEvidenceRegistry.observeState(entry.outcome!.result.state)
              const promoted = recordAuthorRequirementEvidence({
                registry: authorEvidenceRegistry,
                task: session.task,
                requirement,
                request: entry.request,
                response: entry.response!,
                validation: binding.record,
                check: entry.outcome!.resolved_check!,
                result: entry.outcome!.result,
                observations: entry.outcome!.observations,
                implementation: { paths: session.author_mutation_paths, symbols: requirement.symbols },
                now,
              })
              coordinator.recordValidation({ requirement_ids: [binding.record.requirement_id!], assessment: promoted.validation })
            })
          } else {
            coordinator.recordValidation({
              requirement_ids: [binding.record.requirement_id],
              assessment: binding.record,
              failure: binding.record.binding_reasons.join(' ') || 'Scheduled validation was not semantically qualifying.',
            })
          }
        }
      }
      if (execution.required_failures.length > 0) {
        throw new Error(`Scheduled validation failed: ${execution.required_failures.join(', ')}`)
      }
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const introducedRegression = differentialRegressions.length > regressionStart
      validationLimitations.push(`Candidate changes retained for repair; completion is blocked until validation passes: ${message}`)
      if (coordinator.session().phase === 'VALIDATE') {
        coordinator.transitionPhase('validation_failed', introducedRegression
          ? 'Differential validation found a regression. Repair the retained candidate and rerun validation.'
          : 'Controller validation did not provide complete qualifying evidence; replan is required.')
      }
      toolLogs.push(`${now().toISOString()} SCHEDULED_VALIDATION_FAILED ${message}`)
      return false
    } finally {
      input.on_controller?.({ type: 'lifecycle', checking: false })
    }
  }

  const promptReadOnly = async (prompt: string, images?: ReadonlyArray<{ type: 'image'; data: string; mimeType: string }>) => {
    const id = `readonly_${randomBytes(12).toString('hex')}`
    readOnlySessionIds.add(id)
    let readonlyConversation: string | undefined
    reader.pause()
    activity.startTurn(activeThread)
    try {
      let files = ''
      try { files = execFileSync('git', ['ls-files'], { cwd: repositoryRoot, encoding: 'utf8', maxBuffer: 2_000_000 }).slice(0, 24_000) } catch { /* Source reads remain available. */ }
      const created = await authors.create({
        session_id: id, model: authorModelId(implementer[0]!), workspace_id: 'author_workspace',
        fresh: true, require_write: false, thinking_level: thinkingLevel,
        system_prompt: `Answer the user's question or develop their requested plan using source evidence. This is a read-only conversation: only source reads are available. Do not claim edits, tests, review completion, or verification. Answer once and stop.\n\nRepository files:\n${files}`,
      })
      readonlyConversation = created.id
      readOnlyConversations.add(created.id)
      const remaining = totalDeadline === undefined ? timeoutMs : Math.min(timeoutMs, totalDeadline - Date.now())
      if (remaining <= 0) throw new Error('Author total timeout exceeded.')
      const turn = await authors.prompt({ conversation_id: created.id, prompt, timeout_ms: remaining, ...(images?.length ? { images } : {}) })
      for (const generation of turn.generations ?? (turn.generation ? [turn.generation] : [])) await recordGeneration(generation, 'author')
      const output = typeof turn.output === 'string' ? turn.output : JSON.stringify(turn.output)
      if (turn.stop_reason !== 'complete') {
        if (!turn.events.some((event) => event.type === 'session_failed')) input.on_kernel_event?.({ type: 'session_failed', at: now().toISOString(), error: output || `Question stopped: ${turn.stop_reason}` })
      } else {
        answeredReadOnly = true
        activity.handle({ type: 'text_delta', text: output })
        input.on_kernel_event?.({ type: 'text_delta', at: now().toISOString(), text: output })
      }
    } catch (error) {
      input.on_kernel_event?.({ type: 'session_failed', at: now().toISOString(), error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (readonlyConversation) {
        readOnlyConversations.delete(readonlyConversation)
        await authors.close(readonlyConversation)
      }
      readOnlySessionIds.delete(id)
      activity.endTurn()
      reader.resume()
    }
  }

  const promptAuthor = async (prompt: string, images?: ReadonlyArray<{ type: 'image'; data: string; mimeType: string }>) => {
    const autonomousGoalTurn = prompt === GOAL_AUTONOMOUS_PROMPT && goal?.status === 'active'
    const progressBefore = autonomousGoalTurn
      ? JSON.stringify({
        phase: coordinator.session().phase,
        digest: coordinator.session().current_workspace_digest,
        paths: coordinator.session().author_mutation_paths,
        requirements: coordinator.session().requirements.map((requirement) => [requirement.id, requirement.status]),
        investigation: investigationProgress.size,
      })
      : undefined
    if (input.scheduled_validation && coordinator.session().task.expected_effect !== 'read_only') {
      const readiness = scheduleAuthorValidation({ requirements: coordinator.session().requirements, manifest, changed_paths: [] })
      const unavailable = readiness.unavailable_obligations.filter((item) => item.required)
      if (unavailable.length > 0) {
        const message = `Checks need setup before implementation. ${unavailable.map((item) => item.reason).join(' ')} Configure a repository test script or managed check runner, then restart this task.`
        if (!validationLimitations.includes(message)) validationLimitations.push(message)
        finalizationLimitation = message
        input.on_controller?.({ type: 'lifecycle', completion_verified: false, limitation: message })
        say(`${message}\n`)
        return
      }
    }
    await ensureSession()
    const phaseBefore = coordinator.session().phase
    await persistAuthorState({ refresh_tree: true })
    noteWithheld(prompt)
    reader.pause()
    activity.startTurn(activeThread)
    const goalContext = formatGoalContext(goal)
    const goalPrompt = goalContext ? `${goalContext}\n\nUser request:\n${prompt}` : prompt
    const outbound = carryover
      ? continueAuthorChat({
        prior: carryover,
        reason: carryoverReason || `continuing with ${authorModelId(implementer[0]!)}`,
        prompt: goalPrompt,
      })
      : goalPrompt
    if (carryover) {
      carryover = ''
      carryoverReason = ''
    }
    const eventConversationId = conversationId!
    const eventCursor = authorEventCursors.get(eventConversationId) ?? 0
    try {
      if (totalDeadline !== undefined && Date.now() >= totalDeadline) {
        totalTimedOut = true
        throw new Error('Author total timeout exceeded.')
      }
      const remainingTimeout = totalDeadline === undefined
        ? timeoutMs
        : Math.max(1_000, Math.min(timeoutMs, totalDeadline - Date.now()))
      consumeCycle({ kind: 'author_turn' })
      const turn = await authors.prompt({
        conversation_id: eventConversationId,
        prompt: outbound,
        timeout_ms: remainingTimeout,
        ...(images && images.length > 0 ? { images } : {}),
      })
      const fallbackGeneration: PiProviderGeneration = {
        call_id: `picall_${createHash('sha256').update(`${eventConversationId}:${now().toISOString()}:${authorKernelSeq}`).digest('hex').slice(0, 24)}` as `picall_${string}`,
        session_id: eventConversationId,
        phase: coordinator.session().phase,
        provider: authorModelId(implementer[0]!).split('/')[0] ?? 'unknown',
        model: authorModelId(implementer[0]!),
        request_started_at: now().toISOString(),
        response_completed_at: now().toISOString(),
        usage: turn.usage,
        source: 'local_fallback',
        accounting: 'unreconciled',
      }
      const generations = turn.generations?.length ? turn.generations : [turn.generation ?? fallbackGeneration]
      for (const generation of generations) {
        await recordGeneration(generation, 'author')
      }
      const output = typeof turn.output === 'string' ? turn.output : JSON.stringify(turn.output)
      noteWithheld(output)
      const allEvents = turn.events ?? []
      const events = allEvents.length >= eventCursor ? allEvents.slice(eventCursor) : allEvents
      authorEventCursors.set(eventConversationId, allEvents.length)
      const streamed = events.some((event) => event.type === 'text_delta' && event.text)
      if (output && !streamed && turn.stop_reason !== 'error') {
        const delta = { type: 'text_delta' as const, at: now().toISOString(), text: output }
        activity.handle({ type: 'text_delta', text: output })
        input.on_kernel_event?.(delta)
      }
      if (turn.usage && !events.some((event) => event.type === 'usage')) {
        input.on_kernel_event?.({ type: 'usage', at: now().toISOString(), usage: turn.usage })
      }
      if (turn.stop_reason === 'error') {
        if (!events.some((event) => event.type === 'session_failed')) input.on_kernel_event?.({
          type: 'session_failed',
          at: now().toISOString(),
          error: output || 'The model stopped with an error.',
        })
        await dropAuthorSession()
      }
      await workspaceBoundary?.reconcile('external')
      await repositoryContextRefresh
      if (coordinator.session().review_required) {
        await runReviewGate('write_budget')
      }
      const phaseAfter = coordinator.session().phase
      if (phaseAfter !== phaseBefore) {
        // A phase transition is a context boundary.  The next author turn
        // receives a compact controller packet (plan, proofs, regressions,
        // and live paths) instead of an ever-growing Pi transcript.
        // Entering IMPLEMENT is intentionally kept in the same conversation:
        // the plan acceptance is the hand-off into the first edit and the
        // model still needs its immediate implementation response.  Validation
        // and later correctness phases always receive a fresh packet.
        if (['PLAN', 'VALIDATE', 'REPLAN', 'REVIEW', 'REPAIR', 'FINAL_VERIFY'].includes(phaseAfter)) {
          await resetAuthorSessionForPhase(`controller phase changed ${phaseBefore} → ${phaseAfter}`)
        }
      }
      if (autonomousGoalTurn && goal?.status === 'active') {
        const progressAfter = JSON.stringify({
          phase: coordinator.session().phase,
          digest: coordinator.session().current_workspace_digest,
          paths: coordinator.session().author_mutation_paths,
          requirements: coordinator.session().requirements.map((requirement) => [requirement.id, requirement.status]),
          investigation: investigationProgress.size,
        })
        const autonomousTurns = (goal.autonomous_turns ?? 0) + 1
        const noProgressTurns = progressAfter === progressBefore ? (goal.no_progress_turns ?? 0) + 1 : 0
        goal = {
          ...goal,
          autonomous_turns: autonomousTurns,
          no_progress_turns: noProgressTurns,
          updated_at: now().toISOString(),
        }
        if (noProgressTurns >= GOAL_NO_PROGRESS_LIMIT) {
          goal = { ...goal, status: 'blocked', updated_at: now().toISOString() }
          persistenceLifecycle = 'blocked'
          say(`Goal blocked after ${noProgressTurns} consecutive turns without controller-observed progress. Use /goal edit or /goal resume after providing the missing direction.\n`)
        } else {
          if (autonomousTurns % GOAL_COMPACTION_TURNS === 0) {
            const compacted = compactWithheld(withheld, 12)
            const compactedTail = compacted.text.length > GOAL_COMPACTED_CARRYOVER_MAX_CHARS
              ? compacted.text.slice(-GOAL_COMPACTED_CARRYOVER_MAX_CHARS)
              : compacted.text
            withheld = compacted.text.length > GOAL_COMPACTED_CARRYOVER_MAX_CHARS
              ? `[compacted goal carryover; retained final ${GOAL_COMPACTED_CARRYOVER_MAX_CHARS} characters]\n${compactedTail}`
              : compactedTail
            await resetAuthorSessionForPhase('goal context compacted after bounded autonomous checkpoints')
            carryover = withheld
            carryoverReason = 'resuming the durable goal after context compaction'
            goal = { ...goal, last_compacted_at: now().toISOString(), updated_at: now().toISOString() }
          }
          await persistAuthorState({ refresh_tree: true })
          scheduleGoalTurn()
        }
      }
      if (goalFinishRequested && goal?.status === 'active') {
        goalFinishRequested = false
        cancelGoalAutonomy()
        reader.inject('/done')
        say('Goal requested final verification. Running controller validation and native review next.\n')
      }
      await persistAuthorState({ refresh_tree: true })
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      if (totalDeadline !== undefined && Date.now() >= totalDeadline) totalTimedOut = true
      if (cycleState.stop_reason) finalizationLimitation = text
      input.stderr.write(`${text.endsWith('\n') ? text : `${text}\n`}`)
      input.on_kernel_event?.({
        type: 'session_failed',
        at: now().toISOString(),
        error: text,
      })
      await dropAuthorSession()
      await persistAuthorState({ refresh_tree: true })
    } finally {
      activity.endTurn()
      reader.resume()
    }
  }

  const repairCurrentFindings = async (): Promise<boolean> => {
    try {
        const reviewId = coordinator.session().last_review_run_id
        if (!reviewId) {
          say('Run review before repair.\n')
          return false
        }
        const findingIds = lastReview?.kind === 'outcome'
          ? (lastReview.outcome.report?.findings ?? []).map((finding) => finding.hypothesis_id)
          : []
        const repairBudget = recordAuthorCycle(cycleState, { kind: 'repair', finding_ids: findingIds.length > 0 ? findingIds : [reviewId] })
        cycleState = repairBudget.state
        if (!repairBudget.allowed) {
          persistenceLifecycle = 'blocked'
          finalizationLimitation = repairBudget.limitation
          say(`${repairBudget.limitation}\n`)
          return false
        }
        input.stderr.write('Running the Repair Portfolio. Apply happens only for a verified winner.\n')
        input.on_controller?.({ type: 'repair', repairing: true })
        const repaired = await runLocalCritiqueCodeRepair({
          cwd: repositoryRoot,
          review_run_id: reviewId,
          store_root: storeRoot,
          env,
          driver,
          specialist_models: input.get_review_models?.() ?? reviewModels,
          apply_winner: false,
          on_generation: (generation) => recordGeneration(generation, 'repair'),
        })
        if (repaired.kind !== 'portfolio') {
          say(`${repaired.limitation}\n`)
          return false
        }
        const pool = await createEphemeralWorktreePool()
        try {
          await workspaceBoundary?.reconcile('external')
          const capsule = workspaceBoundary?.capsule()
            ?? await buildWorkingTreeCapsule({ repositoryRoot })
          let appliedAny = false
          for (const run of repaired.runs) {
            const candidate = selectVerifiedRepairCandidate(run)
            if (!candidate) continue
            const files = await materializeRepairCandidateFiles({
              source_repository: repositoryRoot,
              capsule,
              candidate,
              workspaces: pool,
            })
            const applyFiles = () => applyFilesToAuthorWorkspace({
              workspace_root: repositoryRoot,
              files,
            })
            const applied = workspaceBoundary
              ? (await workspaceBoundary.observe('repair_apply', applyFiles)).result
              : await applyFiles()
            await coordinator.applyVerifiedRepair({
              run,
              applied_paths: applied.applied_paths,
              patch_digest: applied.patch_digest,
            })
            repairRecords.push({
              repair_run_id: run.plan.repair_run_id,
              selected_candidate_id: candidate.assignment.candidate_id,
              applied_paths: [...applied.applied_paths],
              patch_digest: applied.patch_digest,
              applied_at: now().toISOString(),
            })
            appliedAny = true
          }
          if (!appliedAny) {
            input.stderr.write('No verified Repair Portfolio winner. none_promoted is not a correctness proof; partial repair is not applied.\n')
            input.on_controller?.({ type: 'repair', repairing: false, repaired_verified: false })
            return false
          }
          input.on_controller?.({ type: 'repair', repairing: false, repaired_verified: true })
          return true
        } finally {
          await pool.dispose()
        }
    } finally {
      input.on_controller?.({ type: 'repair', repairing: false })
    }
  }

  const finalizeAuthorSession = async (trigger: 'eof' | 'done' | 'ship' | 'exit') => {
    if (!started) return
    const addLimitation = (message: string) => {
      const clean = message.replace(/\s+/g, ' ').trim()
      if (!clean) return
      finalizationLimitation = finalizationLimitation
        ? `${finalizationLimitation} ${clean}`.slice(0, 1_000)
        : clean.slice(0, 1_000)
    }
    const persistFinalState = async (lifecycle: AuthorSessionLifecycle) => {
      const completionBasis = finalization === 'complete' ? lastDone?.completion_basis : undefined
      input.on_controller?.({
        type: 'lifecycle',
        completion_verified: completionBasis === 'verified',
        ...(completionBasis ? { completion_basis: completionBasis } : {}),
        workspace_digest: coordinator.session().current_workspace_digest,
        limitation: finalizationLimitation,
      })
      persistenceLifecycle = lifecycle
      await persistAuthorState({ lifecycle, refresh_tree: true })
      if (persistenceFailure) addLimitation(`Durable author session state could not be saved: ${persistenceFailure}`)
    }
    const resumableLifecycle = (): AuthorSessionLifecycle => {
      const session = sessionForPersistence()
      if (session.review_required || session.status === 'review_pending') return 'review_pending'
      if (session.status === 'repairing') return 'repair_pending'
      if (lastHandoff && !reviewFresh) return 'review_pending'
      return 'incomplete'
    }

    if (trigger === 'done' || trigger === 'ship') {
      const scheduled = await runScheduledValidationGate()
      if (!scheduled) {
        addLimitation('Controller-scheduled validation did not produce complete qualifying evidence; the author must replan before completion.')
        finalization = 'incomplete'
        reason = 'blocked'
        await persistFinalState('incomplete')
        return
      }
      try {
        await runReviewGate('user_done', 'all', 'all')
      } catch (error) {
        addLimitation(`Final review could not complete: ${error instanceof Error ? error.message : String(error)}`)
        finalization = 'incomplete'
        reason = 'blocked'
        await persistFinalState(lastHandoff ? 'review_pending' : 'incomplete')
        return
      }
      if (!isValidAuthorReview(lastReview)) {
        addLimitation(lastReview?.kind === 'kernel_required'
          ? `Final review is incomplete: ${lastReview.limitation}`
          : 'Final review did not produce a valid reviewed Outcome.')
        finalization = 'incomplete'
        reason = 'blocked'
        await persistFinalState(resumableLifecycle())
        return
      }
      if (lastReview.outcome.report?.findings.length) {
        const repaired = await repairCurrentFindings()
        if (!repaired || !(await runScheduledValidationGate())) {
          addLimitation('Changes need repair before completion. No fully verified repair passed all required checks; the current patch is retained.')
          finalization = 'blocked'
          reason = 'blocked'
          await persistFinalState('repair_pending')
          return
        }
        await runReviewGate('user_done', 'all', 'all')
        if (!isValidAuthorReview(lastReview)) {
          addLimitation('The repaired patch needs a complete review. Retry review or choose another reviewer.')
          finalization = 'blocked'
          reason = 'blocked'
          await persistFinalState('review_pending')
          return
        }
      }
      try {
        const live = await workspaceBoundary?.reconcile('external')
        const liveDigest = live?.after.digest ?? (await buildWorkingTreeCapsule({ repositoryRoot })).digest
        const current = coordinator.session()
        if (current.task.expected_effect === 'mutation_required' && current.author_mutation_paths.length === 0) {
          try {
            coordinator.recordAlreadySatisfied({
              workspace_digest: liveDigest,
              requirement_ids: current.requirements.map((requirement) => requirement.id),
            })
          } catch {
            // decideDone below reports the precise missing proof to the user.
          }
        } else if (current.author_mutation_paths.length === 0) {
          try {
            coordinator.recordReadOnlyCompleted({ workspace_digest: liveDigest })
          } catch {
            // A missing/invalid no-mutation resolution is reported by the
            // completion gate; review silence is never treated as proof.
          }
        }
        lastDone = coordinator.decideDone({ outcome: lastReview.outcome, workspace_digest: liveDigest })
        finalization = lastDone.outcome === 'blocked' ? 'blocked' : 'complete'
        reason = lastDone.outcome === 'blocked' ? 'blocked' : 'done'
        if (goal && (goal.status === 'active' || goal.status === 'paused')) {
          goal = {
            ...goal,
            status: finalization === 'complete' ? 'complete' : 'blocked',
            updated_at: now().toISOString(),
          }
        }
        await persistFinalState(finalization)
        if (persistenceFailure) {
          finalization = 'incomplete'
          reason = 'blocked'
        }
      } catch (error) {
        addLimitation(`Finalization could not be recorded: ${error instanceof Error ? error.message : String(error)}`)
        finalization = 'incomplete'
        reason = 'blocked'
        await persistFinalState(resumableLifecycle())
      }
      return
    }

    if (trigger === 'eof') {
      try {
        await workspaceBoundary?.reconcile('external')
        const capsule = workspaceBoundary?.capsule()
          ?? await buildWorkingTreeCapsule({ repositoryRoot })
        workingTreeDigest = capsule.digest
        const dirty = workingTreeChanges(repositoryRoot).files.length > 0
          || sessionForPersistence().author_mutation_paths.length > 0
        const needsReview = dirty
          && (!reviewFresh
            || lastReviewedCapsuleDigest !== capsule.digest
            || sessionForPersistence().review_required)
        if (needsReview) {
          try {
            await runReviewGate('user_done', 'all', 'all')
          } catch (error) {
            addLimitation(`EOF review could not complete: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      } catch (error) {
        addLimitation(`EOF finalization could not inspect the working tree: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    finalization = 'incomplete'
    // EOF is a process lifecycle boundary, not a claim that review/proof is
    // complete. Keep the persisted snapshot resumable while recording the
    // explicit incomplete lifecycle expected by headless callers.
    await persistFinalState('incomplete')
  }

  try {
    if (input.intent?.trim() && (input.expected_effect || input.acceptance_criteria?.length || (!conversationalReply(input.intent) && !isReadOnlyQuestion(input.intent)))) {
      ensureStarted(input.intent.trim())
    } else if (resumeCandidate) {
      ensureStarted(resumeCandidate.author_session.task.intent)
    }
    if (started) {
      const initialDigest = coordinator.session().current_workspace_digest as `sha256:${string}` | undefined
      if (initialDigest) await refreshRepositoryContext(initialDigest)
      if (coordinator.session().phase === 'EXPLORE') {
        coordinator.transitionPhaseChecked('exploration_complete', {
          explicit_requirements: coordinator.requirements().length,
          mapped_requirements: coordinator.requirements().length,
          accepted_plan: false,
          mutation_observed: coordinator.session().author_mutation_paths.length > 0,
          already_satisfied: false,
          all_requirements_validated: false,
          regression_clear: true,
          review_complete: false,
          blocking_findings: 0,
          repair_verified: false,
          workspace_current: Boolean(coordinator.session().current_workspace_digest),
        }, 'Controller repository context was prepared.')
      }
      await persistAuthorState({ refresh_tree: true })
      scheduleGoalTurn()
    }
    for (;;) {
      input.on_turn_state?.(false)
      const lineRaw = await takeLine()
      if (lineRaw === undefined) {
        if (totalTimedOut) {
          finalizationLimitation = 'Author total timeout exceeded before the controller could complete the session.'
          reason = 'blocked'
        }
        break
      }
      input.on_turn_state?.(true)
      const unpacked = unwrapPromptImagePaths(lineRaw)
      const line = unpacked.text
      const packedImages = unpacked.paths.length > 0
        ? (await loadPromptImagesFromPaths(unpacked.paths)).map((image) => ({
          type: 'image' as const,
          data: image.data,
          mimeType: image.mimeType,
        }))
        : []
      let command = authorCommand(line, sessionOps.state().aliases, skills)
      if (!command && !line.trim() && packedImages.length === 0) continue
      if (command && command.kind !== 'repeat' && command.kind !== 'palette' && command.kind !== 'help') {
        await sessionOps.setLastCommand(line.trim())
      }
      if (command?.kind === 'chain') {
        injected.unshift(...command.lines)
        continue
      }
      if (command?.kind === 'repeat') {
        const previous = sessionOps.state().last_command
        if (!previous) {
          say('No previous command to repeat.\n')
          continue
        }
        injected.unshift(previous)
        continue
      }
      if (command?.kind === 'help') {
        say(formatAuthorHelp())
        command = input.settings_ui || input.stdin?.isTTY ? { kind: 'palette' } : undefined
        if (!command) continue
      }
      if (command?.kind === 'palette') {
        reader.pause()
        try {
          const ui = await settingsUiForAuthor({
            ...(input.settings_ui ? { settings_ui: input.settings_ui } : {}),
            ...(input.stdin ? { stdin: input.stdin } : {}),
            stderr: input.stderr,
            readLine,
          })
          const picked = await ui.select('Commands', commandPickerRows(skills))
          if (!picked || picked === 'back') continue
          command = authorCommand(picked, sessionOps.state().aliases, skills)
          if (command?.kind === 'help') {
            say(formatAuthorHelp())
            continue
          }
          if (command?.kind === 'palette') continue
        } finally {
          reader.resume()
        }
      }
      if (command?.kind === 'skills') {
        say(formatCritiqueCodeSkillsList(skills))
        continue
      }
      if (command?.kind === 'remote' || command?.kind === 'slack' || command?.kind === 'telegram' || command?.kind === 'site') {
        if (!input.on_surface) {
          say(command.kind === 'remote'
            ? 'Critique Remote is `critique-code remote --lan`. Browser sign-in runs in that terminal when needed. Leave it running.\n'
            : command.kind === 'site'
              ? 'Website connect is `critique-code connect [CODE]`. Sign-in runs in that terminal when needed. Kernel stays on this laptop.\n'
            : `Connect ${command.kind} with \`critique-code ${command.kind}\` in this repo. The kernel stays on this laptop.\n`)
          continue
        }
        try {
          await input.on_surface(
            command.kind,
            command.kind === 'remote'
              ? { anywhere: command.anywhere, lan: command.lan }
              : command.kind === 'site'
                ? { offerCode: command.offerCode }
                : {},
          )
        } catch (error) {
          say(`${error instanceof Error ? error.message : String(error)}\n`)
        }
        continue
      }
      if (command?.kind === 'skill') {
        const skillId = command.id
        const skill = skills.find((item) => item.id === skillId)
        if (!skill) {
          say(`Unknown skill /${skillId}. Type /skills.\n`)
          continue
        }
        const prompt = formatSkillPrompt(skill)
        ensureStarted(prompt)
        await promptAuthor(prompt)
        if (voiceMode) listenNow = true
        continue
      }
      if (command?.kind === 'thread') {
        let thread = command
        if (thread.action === 'resume' && !thread.id) {
          const rows = sessionOps.state().sessions
          if (rows.length === 0 && threads.size === 0) {
            say('No earlier sessions in this repository yet. /new starts one.\n')
            continue
          }
          reader.pause()
          try {
            const ui = await pickUi()
            const items = (rows.length > 0 ? rows : [...threads.keys()].map((id) => ({
              id,
              title: id,
              created_at: now().toISOString(),
              last_opened_at: now().toISOString(),
            }))).map((row) => ({
              value: row.id,
              label: row.title,
              description: row.id,
            }))
            const picked = await ui.select('Resume session', [...items, { value: 'back', label: 'Cancel' }])
            if (!picked || picked === 'back') continue
            thread = { kind: 'thread', action: 'open', id: picked }
          } finally {
            reader.resume()
          }
        }
        if (thread.action === 'fork') {
          const id = randomBytes(6).toString('hex')
          const briefing = withheld.trim()
          const from = activeThread
          switchThread(id, true)
          await sessionOps.touchSession({
            id,
            title: `Fork ${from}`,
            created_at: now().toISOString(),
            last_opened_at: now().toISOString(),
          })
          if (briefing) {
            withheld = `[forked from ${from}]\n${briefing}\n`
            rememberCarryover(`forked from ${from}`)
          }
          say(`Forked session ${id} from ${from}.\n`)
          continue
        }
        const id = thread.id?.trim() || randomBytes(6).toString('hex')
        switchThread(id, thread.action === 'new')
        await sessionOps.touchSession({
          id,
          title: thread.action === 'new' ? 'New session' : id,
          created_at: now().toISOString(),
          last_opened_at: now().toISOString(),
        })
        say(thread.action === 'new'
          ? 'New session. Earlier chats stay revisitable with /resume.\n'
          : `Reopened session ${id}.\n`)
        continue
      }
      if (command?.kind === 'exec_approval') {
        await persistExecApproval(command.mode)
        say(command.mode === 'always'
          ? 'Always approve is on. critique_run will execute without asking.\n'
          : 'Command approval is on. critique_run asks before it runs.\n')
        continue
      }
      if (command?.kind === 'unsupported') {
        if (!/^Unknown command/i.test(command.message)) {
          say(`${command.message}\n`)
          continue
        }
        const closest = closestSlashMatch(
          slashCatalog({
            commands: AUTHOR_PALETTE_ITEMS.filter((item) => item.value !== 'back'),
            skills,
          }),
          line,
        )
        say(`${formatUnknownCommand(line.trim().split(/\s/)[0] ?? line, closest)}\n`)
        continue
      }
      if (command?.kind === 'exit') {
        reason = 'exit'
        break
      }
      if (command?.kind === 'voice') {
        if (command.mode === 'off') {
          voiceMode = false
          listenNow = false
          say('Voice off. Type a prompt.\n')
          continue
        }
        voiceMode = command.mode === 'on'
        listenNow = true
        if (voiceMode) say('Voice on. Empty clip returns to the keyboard.\n')
        continue
      }
      if (command?.kind === 'goal') {
        const describeGoal = () => {
          if (!goal) return 'No active goal. Set one with /goal <objective>.\n'
          const review = persistenceLastReview
            ? `${persistenceLastReview.status} (${persistenceLastReview.run_id})`
            : 'not run'
          return [
            `Goal ${goal.status}: ${goal.objective}`,
            `Last native review: ${review}.`,
            goal.status === 'complete'
              ? 'Completion was recorded through /done after qualifying native review.'
              : 'Use /done to request controller validation and native review; the author cannot complete this goal directly.',
            '',
          ].join('\n')
        }
        if (command.action === 'show' || command.action === 'status') {
          say(describeGoal())
          continue
        }
        if (command.action === 'set') {
          const objective = command.objective?.trim()
          if (!objective) {
            say('Use /goal <objective>. Include the intended end state and how it can be verified.\n')
            continue
          }
          if (goal && (goal.status === 'active' || goal.status === 'paused')) {
            say('A goal is already active. Use /goal edit <objective> or /goal clear first.\n')
            continue
          }
          ensureStarted(objective)
          const at = now().toISOString()
          goal = { objective, status: 'active', created_at: at, updated_at: at }
          persistenceLifecycle = 'active'
          await persistAuthorState({ refresh_tree: true })
          say(`Goal active: ${objective}\n`)
          scheduleGoalTurn()
          continue
        }
        if (command.action === 'edit') {
          const objective = command.objective?.trim()
          if (!goal) {
            say('No goal to edit. Set one with /goal <objective>.\n')
            continue
          }
          if (!objective) {
            say('Use /goal edit <objective>.\n')
            continue
          }
          goal = { ...goal, objective, status: 'active', updated_at: now().toISOString() }
          persistenceLifecycle = 'active'
          await persistAuthorState({ refresh_tree: true })
          say(`Goal updated and active: ${objective}\n`)
          scheduleGoalTurn()
          continue
        }
        if (!goal) {
          say('No active goal. Set one with /goal <objective>.\n')
          continue
        }
        if (command.action === 'pause') {
          cancelGoalAutonomy()
          goal = { ...goal, status: 'paused', updated_at: now().toISOString() }
          await persistAuthorState({ refresh_tree: true })
          say('Goal paused. It will remain durable but is not injected into author turns.\n')
          continue
        }
        if (command.action === 'resume') {
          goal = { ...goal, status: 'active', updated_at: now().toISOString() }
          persistenceLifecycle = 'active'
          await persistAuthorState({ refresh_tree: true })
          say('Goal resumed.\n')
          scheduleGoalTurn()
          continue
        }
        if (command.action === 'clear') {
          cancelGoalAutonomy()
          goal = undefined
          await persistAuthorState({ refresh_tree: true })
          say('Goal cleared. Existing review and repair state are unchanged.\n')
          continue
        }
      }
      if (command?.kind === 'settings') {
        reader.pause()
        try {
          await runCritiqueCodeSettingsSession({
            ui: await settingsUiForAuthor({
              ...(input.settings_ui ? { settings_ui: input.settings_ui } : {}),
              ...(input.stdin ? { stdin: input.stdin } : {}),
              stderr: input.stderr,
              readLine,
            }),
            env,
            start: command.start,
          })
        } finally {
          reader.resume()
        }
        const config = await loadCritiqueCodeRuntimeConfig(env)
        authorModels = await resolveHarnessModels({ role: 'author', env, config })
        specialistModels = await resolveHarnessModels({ role: 'review', env, config })
        implementer = authorModels.length > 0 ? authorModels : specialistModels
        reviewModels = specialistModels.length > 0 ? specialistModels : implementer
        if (implementer[0]) {
          say(`Using ${piModelId(implementer[0])}. This chat continues with that model.\n`)
        }
        rememberCarryover(`switched author model to ${piModelId(implementer[0]!)}`)
        await dropAuthorSession()
        continue
      }
      if (command?.kind === 'thinking') {
        thinkingLevel = command.level
        rememberCarryover(`changed thinking to ${thinkingLevel}`)
        await dropAuthorSession()
        say(`Thinking ${thinkingLevelLabel(thinkingLevel).toLowerCase()}. This chat continues at that effort.\n`)
        continue
      }
      if (command?.kind === 'checkpoint') {
        const snap = createWorkingTreeSnapshot(repositoryRoot)
        if (!snap.ok || !snap.sha) {
          say(`${snap.error ?? 'Could not snapshot.'}\n`)
          continue
        }
        const id = randomBytes(4).toString('hex')
        await sessionOps.addSnapshot({
          id,
          label: command.label?.trim() || `checkpoint ${id}`,
          created_at: now().toISOString(),
          git_sha: snap.sha,
          thread_id: activeThread,
          withheld,
        })
        say(`Checkpoint ${id} saved. /rollback ${id} restores it. /review since uses the review cursor, not this snapshot.\n`)
        continue
      }
      if (command?.kind === 'rollback') {
        let id = command.id?.trim()
        if (!id) {
          const rows = sessionOps.state().snapshots
          if (rows.length === 0) {
            say('No checkpoints yet. /checkpoint first.\n')
            continue
          }
          reader.pause()
          try {
            const ui = await pickUi()
            const picked = await ui.select('Rollback', [
              ...rows.map((row) => ({ value: row.id, label: row.label, description: row.created_at })),
              { value: 'back', label: 'Cancel' },
            ])
            if (!picked || picked === 'back') continue
            id = picked
          } finally {
            reader.resume()
          }
        }
        const row = sessionOps.snapshot(id)
        if (!row) {
          say(`Unknown checkpoint ${id}.\n`)
          continue
        }
        const restored = workspaceBoundary
          ? (await workspaceBoundary.observe('rollback', async () => restoreWorkingTreeSnapshot(repositoryRoot, row.git_sha))).result
          : restoreWorkingTreeSnapshot(repositoryRoot, row.git_sha)
        if (!restored.ok) {
          say(`${restored.error}\n`)
          continue
        }
        withheld = row.withheld
        switchThread(row.thread_id, false)
        say(`Rolled back to ${row.label} (${row.id}).\n`)
        continue
      }
      if (command?.kind === 'export') {
        const tree = workingTreeChanges(repositoryRoot)
        const findings = lastFindings()
        const markdown = formatSessionExport({
          thread_id: activeThread,
          withheld,
          branch: tree.branch,
          files: tree.files,
          findings,
          conclusion: lastReview?.kind === 'outcome' ? lastReview.outcome.report?.conclusion : undefined,
        })
        const html = command.format === 'html'
          ? `<pre>${markdown.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</pre>\n`
          : markdown
        const name = `session-${activeThread}.${command.format === 'html' ? 'html' : 'md'}`
        const directory = join(storeRoot, 'exports')
        await mkdir(directory, { recursive: true, mode: 0o700 })
        const target = join(directory, name)
        await writeFile(target, html, { mode: 0o600 })
        say(`Exported ${target}\n`)
        continue
      }
      if (command?.kind === 'compact') {
        const compacted = compactWithheld(withheld)
        withheld = compacted.text
        say(compacted.dropped > 0
          ? `Compacted ${compacted.dropped} earlier prompts. Context stays in this session.\n`
          : 'Nothing to compact yet.\n')
        continue
      }
      if (command?.kind === 'explain') {
        const findings = lastFindings()
        if (findings.length === 0) {
          say('Run /review first.\n')
          continue
        }
        let id = command.id?.trim()
        if (!id) {
          reader.pause()
          try {
            const ui = await pickUi()
            const picked = await ui.select('Explain finding', [
              ...findings.map((finding) => ({
                value: finding.hypothesis_id,
                label: finding.claim,
                description: `${finding.severity} ${finding.defect_class}`,
              })),
              { value: 'back', label: 'Cancel' },
            ])
            if (!picked || picked === 'back') continue
            id = picked
          } finally {
            reader.resume()
          }
        }
        const finding = findings.find((item) => item.hypothesis_id === id || item.claim.includes(id ?? ''))
        if (!finding) {
          say(`No finding matching ${id}.\n`)
          continue
        }
        say(`${formatExplainFinding(finding)}\n`)
        continue
      }
      if (command?.kind === 'dismiss') {
        const findings = lastFindings()
        let id = command.id?.trim()
        if (!id && findings.length > 0) {
          reader.pause()
          try {
            const ui = await pickUi()
            const picked = await ui.select('Dismiss finding', [
              ...findings.map((finding) => ({
                value: finding.hypothesis_id,
                label: finding.claim,
                description: finding.severity,
              })),
              { value: 'back', label: 'Cancel' },
            ])
            if (!picked || picked === 'back') continue
            id = picked
          } finally {
            reader.resume()
          }
        }
        if (!id) {
          say('Use /dismiss <finding-id> <reason> after /review.\n')
          continue
        }
        let reasonText = command.reason?.trim()
        if (!reasonText) {
          reader.pause()
          try {
            const ui = await pickUi()
            reasonText = (await ui.prompt('Why dismiss this finding?'))?.trim()
          } finally {
            reader.resume()
          }
        }
        if (!reasonText) {
          say('A reason is required so the suppression stays auditable.\n')
          continue
        }
        const finding = findings.find((item) => item.hypothesis_id === id)
        await sessionOps.suppress({
          fingerprint: finding ? findingFingerprint(finding) : id,
          reason: reasonText,
          created_at: now().toISOString(),
          ...(finding ? { hypothesis_id: finding.hypothesis_id } : {}),
        })
        say(`Suppressed ${id}. Future /review listings hide it.\n`)
        continue
      }
      if (command?.kind === 'watch') {
        if (command.mode === 'off') {
          stopWatch()
          say('Watch off.\n')
        } else {
          startWatch()
        }
        continue
      }
      if (command?.kind === 'compare') {
        const models = reviewModels.slice(0, 2)
        if (models.length < 2) {
          say('Configure two review models in /models, then /compare.\n')
          continue
        }
        ensureStarted(input.intent?.trim() || 'Compare review models on the current working tree.')
        const [left, right] = await Promise.all([
          review({
            cwd: repositoryRoot,
            env,
            driver,
            store_root: storeRoot,
            host_tools: input.host_tools ?? 'discover',
            specialist_models: [models[0]!],
            intent: 'Compare review A',
          }),
          review({
            cwd: repositoryRoot,
            env,
            driver,
            store_root: storeRoot,
            host_tools: input.host_tools ?? 'discover',
            specialist_models: [models[1]!],
            intent: 'Compare review B',
          }),
        ])
        const claims = (result: typeof left) => new Set(
          result.kind === 'outcome' ? (result.outcome.report?.findings ?? []).map((item) => item.claim) : [],
        )
        const a = claims(left)
        const b = claims(right)
        const onlyA = [...a].filter((item) => !b.has(item))
        const onlyB = [...b].filter((item) => !a.has(item))
        say([
          `Compare ${piModelId(models[0]!)} vs ${piModelId(models[1]!)}`,
          `Shared: ${[...a].filter((item) => b.has(item)).length}`,
          `Only ${piModelId(models[0]!)}:`,
          onlyA.length ? onlyA.map((item) => `- ${item}`).join('\n') : '- (none)',
          `Only ${piModelId(models[1]!)}:`,
          onlyB.length ? onlyB.map((item) => `- ${item}`).join('\n') : '- (none)',
          '',
        ].join('\n'))
        input.on_controller?.({
          type: 'compare',
          compare: {
            left_model: piModelId(models[0]!),
            right_model: piModelId(models[1]!),
            left_run_id: left.kind === 'outcome' ? left.outcome.report?.review_run_id : undefined,
            right_run_id: right.kind === 'outcome' ? right.outcome.report?.review_run_id : undefined,
            left_findings: left.kind === 'outcome' ? left.outcome.report?.findings : undefined,
            right_findings: right.kind === 'outcome' ? right.outcome.report?.findings : undefined,
          },
        })
        continue
      }
      if (command?.kind === 'commit') {
        const tree = workingTreeChanges(repositoryRoot)
        const message = command.message?.trim() || commitMessageFromReview({
          conclusion: lastReview?.kind === 'outcome' ? lastReview.outcome.report?.conclusion : undefined,
          findings: lastFindings(),
          changed_paths: tree.files.map((file) => file.path),
        })
        const result = await observeWorkspaceMutation(workspaceBoundary, 'external', () => commitWorkspace(repositoryRoot, message))
        say(result.ok ? `Committed ${result.sha}\n` : `${result.error}\n`)
        continue
      }
      if (command?.kind === 'pr') {
        const tree = workingTreeChanges(repositoryRoot)
        const body = formatSessionExport({
          thread_id: activeThread,
          withheld,
          branch: tree.branch,
          files: tree.files,
          findings: lastFindings(),
          conclusion: lastReview?.kind === 'outcome' ? lastReview.outcome.report?.conclusion : undefined,
        })
        const result = pushAndOpenPullRequest(repositoryRoot, body)
        say(result.ok ? `${result.url}\n` : `${result.error}\n`)
        continue
      }
      if (command?.kind === 'branch') {
        const listed = listGitBranches(repositoryRoot)
        let name = command.name?.trim()
        let create = command.create === true
        if (!name) {
          reader.pause()
          try {
            const ui = await pickUi()
            const picked = await ui.select('Branch', [
              ...listed.branches.map((branch) => ({
                value: branch,
                label: branch,
                description: branch === listed.current ? 'current' : 'switch',
              })),
              { value: '__new__', label: 'Create branch', description: 'Name it next' },
              { value: 'back', label: 'Cancel' },
            ])
            if (!picked || picked === 'back') continue
            if (picked === '__new__') {
              name = (await ui.prompt('New branch name'))?.trim()
              create = true
            } else {
              name = picked
              create = false
            }
          } finally {
            reader.resume()
          }
        }
        if (!name) continue
        const result = await observeWorkspaceMutation(workspaceBoundary, 'external', () => checkoutGitBranch(repositoryRoot, name, create))
        say(result.ok ? `On ${name}\n` : `${result.error}\n`)
        continue
      }
      if (command?.kind === 'stash') {
        const result = await observeWorkspaceMutation(
          workspaceBoundary,
          'external',
          () => command.action === 'pop' ? popWorkingTreeStash(repositoryRoot) : stashWorkingTree(repositoryRoot, 'critique-code'),
        )
        say(result.ok
          ? (command.action === 'pop' ? 'Stash restored.\n' : 'Working tree stashed.\n')
          : `${result.error}\n`)
        continue
      }
      if (command?.kind === 'ask') {
        let prompt = command.prompt?.trim()
        if (!prompt) {
          reader.pause()
          try {
            prompt = (await (await pickUi()).prompt('Ask about the codebase'))?.trim()
          } finally {
            reader.resume()
          }
        }
        if (!prompt) continue
        await promptReadOnly(prompt, packedImages.length > 0 ? packedImages : undefined)
        continue
      }
      if (command?.kind === 'search') {
        let query = command.query?.trim()
        if (!query) {
          reader.pause()
          try {
            query = (await (await pickUi()).prompt('Search'))?.trim()
          } finally {
            reader.resume()
          }
        }
        if (!query) continue
        const hits = grepWorkspace(repositoryRoot, query)
        say(hits.length === 0
          ? `No hits for ${query}\n`
          : `${hits.map((hit) => `${hit.path}:${hit.line}: ${hit.text}`).join('\n')}\n`)
        continue
      }
      if (command?.kind === 'files') {
        const current = sessionOps.state().review_paths
        if (command.action === 'show') {
          say(current.length > 0
            ? `Review scope:\n${current.map((path) => `- ${path}`).join('\n')}\n`
            : 'Review scope is the whole working tree. /files add <path> narrows it.\n')
          continue
        }
        if (command.action === 'clear') {
          await sessionOps.setReviewPaths([])
          say('Review scope cleared.\n')
          continue
        }
        const path = command.path?.trim()
        if (!path) {
          say('Use /files add <path> or /files remove <path>.\n')
          continue
        }
        const next = command.action === 'remove'
          ? current.filter((item) => item !== path)
          : [...current, path]
        await sessionOps.setReviewPaths(next)
        say(`Review scope: ${next.join(', ') || '(whole tree)'}\n`)
        continue
      }
      if (command?.kind === 'pr_work') {
        prRequest = new AbortController()
        let task: string | undefined
        try {
          task = await preparePrAuthorTask((input.pr_run ?? githubPrRunner(repositoryRoot, env)), command.number,
            async () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot, encoding: 'utf8', timeout: 5_000 }), prRequest.signal)
        } catch (error) {
          say(`${error instanceof Error ? error.message : 'Could not prepare PR work.'}\n`)
        } finally {
          prRequest = undefined
        }
        if (task) {
          ensureStarted(`Address review feedback for PR #${command.number}.`)
          await promptAuthor(task)
        }
        continue
      }
      if (command?.kind === 'prs' || command?.kind === 'stats') {
        prRequest = new AbortController()
        try {
          if (!command.json) say('Loading PR activity from GitHub…\n')
          const report = await loadPrReport((input.pr_run ?? githubPrRunner(repositoryRoot, env)), now(), prRequest.signal)
          say(command.json ? `${JSON.stringify(command.kind === 'stats' ? { ...report, metrics: computePrMetrics(report) } : report, null, 2)}\n`
            : command.kind === 'prs' ? formatPrQueue(report) : formatPrStats(report))
        } catch (error) {
          say(`${error instanceof Error ? error.message : 'Could not load PR activity.'}\n`)
        } finally {
          prRequest = undefined
        }
        continue
      }
      if (command?.kind === 'context') {
        const costs = sessionOps.state().costs
        say(formatContextReport({
          filesLoaded: Object.keys(state.relevant_file_digests),
          tokensIn: costs.reduce((sum, row) => sum + row.input_tokens, 0),
          tokensOut: costs.reduce((sum, row) => sum + row.output_tokens, 0),
          withheldChars: withheld.length,
          reviewPaths: sessionOps.state().review_paths,
        }))
        continue
      }
      if (command?.kind === 'status' || command?.kind === 'doctor') {
        const tree = workingTreeChanges(repositoryRoot)
        const config = await loadCritiqueCodeRuntimeConfig(env)
        const health = await driver.health()
        const costs = sessionOps.state().costs
        if (command.kind === 'doctor') {
          say(formatDoctorReport({
            repositoryRoot,
            branch: tree.branch,
            dirty: tree.files.length > 0,
            credentials: config.credentials,
            authorModel: implementer[0] ? piModelId(implementer[0]) : undefined,
            reviewModels: reviewModels.map((model) => piModelId(model)),
            driverOk: health.ok,
            ...(health.detail ? { driverDetail: health.detail } : {}),
            storeRoot,
          }))
        } else {
          say(formatStatusReport({
            threadId: activeThread,
            authorModel: piModelId(implementer[0]!),
            reviewModels: reviewModels.map((model) => piModelId(model)),
            alwaysApprove: config.settings?.exec_approval === 'always',
            watch: watchOn,
            branch: tree.branch,
            dirty: tree.files.length > 0,
            tokensIn: costs.reduce((sum, row) => sum + row.input_tokens, 0),
            tokensOut: costs.reduce((sum, row) => sum + row.output_tokens, 0),
            filesLoaded: Object.keys(state.relevant_file_digests),
            lastReview: lastReview?.kind === 'outcome' ? lastReview.outcome.report?.conclusion ?? lastReview.outcome.status : undefined,
            layout: sessionOps.state().layout,
          }))
        }
        continue
      }
      if (command?.kind === 'logs') {
        say(activity.history(activeThread))
        const diagnostics = toolLogs.filter((line) => /PLAN_RISK|SCHEDULED_VALIDATION_FAILED/.test(line)).slice(-20)
        if (diagnostics.length) say(`Diagnostics\n${diagnostics.join('\n')}\n`)
        continue
      }
      if (command?.kind === 'cost') {
        say(formatCostLedger(sessionOps.state().costs))
        continue
      }
      if (command?.kind === 'undo') {
        const entry = undoStack.pop()
        if (!entry) {
          say('Nothing to undo. /rollback restores a full checkpoint.\n')
          continue
        }
        const target = join(repositoryRoot, entry.path)
        const applyUndo = async () => {
          if (entry.previous === null) await unlink(target).catch(() => undefined)
          else await writeFile(target, entry.previous)
        }
        if (workspaceBoundary) await workspaceBoundary.observe('undo', applyUndo)
        else await applyUndo()
        say(`Undid ${entry.path}.\n`)
        continue
      }
      if (command?.kind === 'theme') {
        let theme = command
        if (theme.target === 'picker') {
          reader.pause()
          try {
            const ui = await pickUi()
            const picked = await ui.select('Theme', [
              { value: 'full', label: 'Full', description: 'Wordmark banner' },
              { value: 'compact', label: 'Compact', description: 'One-line banner' },
              { value: 'on', label: 'Color', description: 'Keep ANSI color' },
              { value: 'off', label: 'Mono', description: 'No color' },
              { value: 'back', label: 'Cancel' },
            ])
            if (!picked || picked === 'back') continue
            theme = picked === 'on' || picked === 'off'
              ? { kind: 'theme', target: 'color', value: picked }
              : { kind: 'theme', target: 'layout', value: picked }
          } finally {
            reader.resume()
          }
        }
        if (theme.target === 'color') {
          colorOn = theme.value !== 'off' && color
          env.CRITIQUE_CODE_TUI_COLOR = colorOn ? '1' : '0'
          await sessionOps.setLayout(sessionOps.state().layout, colorOn)
          say(colorOn ? 'Color on.\n' : 'Mono theme.\n')
          continue
        }
        if (theme.target === 'layout' && theme.value) {
          const layout = theme.value === 'compact' ? 'compact' : 'full'
          await sessionOps.setLayout(layout, colorOn)
          input.stderr.write(formatAuthorBanner(piModelId(implementer[0]!), colorOn, 72, layout))
          continue
        }
        continue
      }
      if (command?.kind === 'alias') {
        if (command.name && command.expansion) {
          await sessionOps.setAlias(command.name, command.expansion)
          say(`Alias /${command.name} → ${command.expansion}\n`)
          continue
        }
        const aliases = Object.entries(sessionOps.state().aliases)
        say(aliases.length > 0
          ? `${aliases.map(([name, expansion]) => `/${name} = ${expansion}`).join('\n')}\n`
          : 'No aliases. Example: /alias rs=/review+/repair\n')
        continue
      }
      if (command?.kind === 'cli') {
        say('Running the Critique CLI sidecar. Native evidence stays on /review.\n')
        const sidecar = workspaceBoundary
          ? (await workspaceBoundary.observe('sidecar_apply', () => spawnSidecar(command.argv, true))).result
          : await spawnSidecar(command.argv, true)
        say(formatCritiqueCliSidecarReport(sidecar))
        continue
      }
      if (command?.kind === 'repair') {
        ensureStarted(input.intent?.trim() || 'Repair the current working tree.')
        if (await repairCurrentFindings()) await runReviewGate('user_review')
        if (voiceMode) listenNow = true
        continue
      }
      if (command?.kind === 'review' || command?.kind === 'done' || command?.kind === 'ship') {
        ensureStarted(input.intent?.trim() || 'Review the current working tree.')
        if (command.kind === 'review') {
          await runReviewGate('user_review', command.mode, command.severity)
        } else {
          reason = 'done'
          await finalizeAuthorSession(command.kind)
          break
        }
        if (voiceMode) listenNow = true
        continue
      }
      const socialReply = packedImages.length === 0 && !input.expected_effect
        && !input.acceptance_criteria?.length ? conversationalReply(line) : undefined
      if (socialReply) {
        input.stderr.write(`${socialReply}\n`)
        input.on_kernel_event?.({ type: 'text_delta', at: now().toISOString(), text: socialReply })
        if (voiceMode) listenNow = true
        continue
      }
      if (!input.expected_effect && !input.acceptance_criteria?.length && isReadOnlyQuestion(line)) {
        await promptReadOnly(line, packedImages.length > 0 ? packedImages : undefined)
        continue
      }
      ensureStarted(line.trim() || 'Look at the attached image.')
      await promptAuthor(line.trim() || 'Look at the attached image.', packedImages.length > 0 ? packedImages : undefined)
      if (voiceMode) listenNow = true
    }
    if (reason === 'eof' || reason === 'exit') await finalizeAuthorSession(reason)
  } finally {
    input.on_turn_state?.(false)
    cancelGoalAutonomy()
    stopWatch()
    const ids = new Set<string>()
    if (conversationId) ids.add(conversationId)
    for (const id of threads.values()) if (id) ids.add(id)
    for (const id of ids) await authors.close(id)
    await differentialPool?.dispose().catch((error: unknown) => {
      validationLimitations.push(`Differential workspace cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    reader.close()
  }

  if (totalTimedOut && started) {
    finalization = 'incomplete'
    await persistAuthorState({ lifecycle: 'incomplete', refresh_tree: true })
  }

  if (!started) {
    return { kind: 'session_ended', reason, finalization: answeredReadOnly ? 'complete' : finalization, generations: generationLedger.rows() }
  }
  return {
    kind: 'session_ended',
    reason,
    finalization,
    ...(lastDone?.completion_basis ? { completion_basis: lastDone.completion_basis } : {}),
    cycle_state: cycleState,
    ...(finalizationLimitation ? { limitation: finalizationLimitation } : {}),
    session: sessionForPersistence(),
    ...(lastReview ? { last_review: lastReview } : {}),
    ...(reviewHistory.length > 0 ? { reviews: structuredClone(reviewHistory) } : {}),
    ...(lastHandoff ? { last_handoff: lastHandoff } : {}),
    ...(lastDone ? { last_done: lastDone } : {}),
    ...(acceptedPlan ? { plan: structuredClone(acceptedPlan) } : {}),
    ...(planRiskSignals.length > 0 ? { risk_signals: structuredClone(planRiskSignals) } : {}),
    ...(authorCheckEntries.length > 0 ? { checks: structuredClone(authorCheckEntries) } : {}),
    ...(repairRecords.length > 0 ? { repairs: structuredClone(repairRecords) } : {}),
    ...(generationLedger.rows().length > 0 ? { generations: generationLedger.rows() } : {}),
    ...(validationSchedule ? { validation_schedule: structuredClone(validationSchedule) } : {}),
    ...(scheduledValidationEntries.length > 0 ? { scheduled_validations: structuredClone(scheduledValidationEntries) } : {}),
    ...(authorEvidenceRegistry.snapshot().evidence.length > 0 ? { evidence_registry: authorEvidenceRegistry.snapshot() } : {}),
    ...(differentialRegressions.length > 0 ? { regressions: structuredClone(differentialRegressions) } : {}),
    ...(validationLimitations.length > 0 ? { validation_limitations: [...new Set(validationLimitations)].slice(0, 100) } : {}),
  }
}
