import { createHash } from 'node:crypto'

import {
  checkExecutionResultSchema,
  type CheckProofSemantics,
  type CheckRequest,
  type ResolvedCheck,
  type StateRef,
} from '@critique/protocol'
import { CheckExecutor, verifyRelevantFileDigests, type CheckExecutionContext } from './check-execution.ts'
import { CheckOutputParserRegistry } from './check-output-parser.ts'
import { assessCheckResult } from './check-result-controller.ts'
import type { CheckResolutionContext, CheckResolver } from './check-runtime.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'

export type CheckControllerContext = CheckResolutionContext & CheckExecutionContext

/**
 * Proof semantics whose completed results are pure functions of the bound
 * inputs and may be reused within one run. Behavioral proof (repository tests,
 * reproduction probes, coverage, mutation) always executes again.
 */
const MEMOIZABLE_PROOF_SEMANTICS: ReadonlySet<CheckProofSemantics> = new Set<CheckProofSemantics>([
  'diagnostic_findings', 'structural_presence', 'context_only',
])

type CheckMemoEntry = { outcome: CheckRequestOutcome; workspace_root: string; check: ResolvedCheck }

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, nested]) => nested !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonical(nested)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * Full deterministic execution fingerprint. Environment values are hashed with
 * the rest of the key, so secrets never sit in the memo map in plain text.
 */
function executionFingerprint(check: ResolvedCheck, context: CheckControllerContext): string {
  const environment = { ...(context.environment ?? {}), ...check.environment }
  return createHash('sha256').update(canonical({
    check_id: check.check_id,
    executable: check.executable,
    args: check.args,
    cwd: check.cwd,
    workspace_root: context.workspace_root,
    tool: {
      tool_id: check.tool.tool_id, version: check.tool.version, binary_digest: check.tool.binary_digest,
    },
    dependencies: check.dependencies.map((item) => [item.dependency_id, item.digest]),
    environment,
    parser: check.parser,
    proof_semantics: check.proof_semantics,
    tree_digest: check.state.tree_digest,
    relevant_file_digests: check.state.relevant_file_digests,
  })).digest('hex')
}

export type CheckControllerOptions = {
  runtime: CheckResolver
  executor: CheckExecutor
  parsers: CheckOutputParserRegistry
  context: CheckControllerContext
}

/**
 * The Check Runtime's deep orchestration Module. One intent-level request crosses
 * the Interface; resolution, execution, integrity checks, parsing, and evidence
 * assessment remain local to the Implementation.
 */
export class CheckController implements CheckRequestController {
  readonly #runtime: CheckResolver
  readonly #executor: CheckExecutor
  readonly #parsers: CheckOutputParserRegistry
  readonly #context: CheckControllerContext
  // Identical checks (same content-derived check id, same workspace) that are
  // requested while one is already running share that execution instead of
  // racing a second copy against the same files.
  readonly #inFlight: Map<string, Promise<CheckRequestOutcome>>
  // Per-run memo of clean, completed, input-pure results (see
  // MEMOIZABLE_PROOF_SEMANTICS), keyed by the full execution fingerprint and
  // re-verified against disk before reuse. Shared with `forWorkspace` views of
  // the same run; never shared across controller roots.
  readonly #memo: Map<string, CheckMemoEntry>

  constructor(
    options: CheckControllerOptions,
    inFlight?: Map<string, Promise<CheckRequestOutcome>>,
    memo?: Map<string, CheckMemoEntry>,
  ) {
    this.#runtime = options.runtime
    this.#executor = options.executor
    this.#parsers = options.parsers
    this.#context = structuredClone(options.context)
    this.#inFlight = inFlight ?? new Map()
    this.#memo = memo ?? new Map()
  }

  /**
   * Return a controller with the same immutable resolver/executor/parser
   * policy, rebound to a freshly captured workspace state.  A resolved check
   * carries this state into its attestation, so author validation can never
   * accidentally execute against the task-start digest after a mutation.
   */
  forWorkspace(input: { state: StateRef; workspace_root?: string }): CheckController {
    return new CheckController({
      runtime: this.#runtime,
      executor: this.#executor,
      parsers: this.#parsers,
      context: {
        ...this.#context,
        state: structuredClone(input.state),
        ...(input.workspace_root ? { workspace_root: input.workspace_root } : {}),
      },
    }, this.#inFlight, this.#memo)
  }

  async execute(request: CheckRequest): Promise<CheckRequestOutcome> {
    const check = this.#runtime.resolve(request, {
      state: this.#context.state,
      project_cwd: this.#context.project_cwd,
    })
    const memoKey = MEMOIZABLE_PROOF_SEMANTICS.has(check.proof_semantics)
      ? executionFingerprint(check, this.#context) : undefined
    if (memoKey) {
      const memoized = await this.#memoized(memoKey)
      if (memoized) return memoized
    }
    const key = `${check.check_id}\0${this.#context.workspace_root ?? ''}`
    const running = this.#inFlight.get(key)
    if (running) return structuredClone(await running)
    const pending = this.#run(check)
    this.#inFlight.set(key, pending)
    try {
      const outcome = await pending
      if (memoKey && outcome.result.status === 'completed' && outcome.assessment.binding === 'valid'
        && MEMOIZABLE_PROOF_SEMANTICS.has(outcome.proof_semantics)) {
        this.#memo.set(memoKey, {
          outcome: structuredClone(outcome), workspace_root: this.#context.workspace_root, check: structuredClone(check),
        })
      }
      return outcome
    } finally {
      if (this.#inFlight.get(key) === pending) this.#inFlight.delete(key)
    }
  }

  /** A memo hit is returned only after its relevant files re-verify on disk. */
  async #memoized(memoKey: string): Promise<CheckRequestOutcome | undefined> {
    const entry = this.#memo.get(memoKey)
    if (!entry) return undefined
    const relevant = entry.check.state.relevant_file_digests
    if (Object.keys(relevant).length > 0) {
      const drift = await verifyRelevantFileDigests(entry.workspace_root, relevant).catch(() => undefined)
      if (drift === undefined || drift.length > 0) {
        if (this.#memo.get(memoKey) === entry) this.#memo.delete(memoKey)
        return undefined
      }
    }
    return structuredClone(entry.outcome)
  }

  async #run(check: ReturnType<CheckResolver['resolve']>): Promise<CheckRequestOutcome> {
    const execution = await this.#executor.execute(check, {
      workspace_root: this.#context.workspace_root,
      environment: this.#context.environment,
    })
    const executionAssessment = assessCheckResult(check, execution.result)
    if (executionAssessment.binding === 'invalid') {
      return {
        result: execution.result,
        assessment: executionAssessment,
        observations: [],
        proof_semantics: check.proof_semantics,
        resolved_check: check,
      }
    }
    try {
      const parsed = this.#parsers.parse({ check, result: execution.result, output: execution.output })
      return {
        result: execution.result,
        assessment: parsed.assessment,
        observations: parsed.observations,
        proof_semantics: check.proof_semantics,
        resolved_check: check,
      }
    } catch (error) {
      const parserFailure = checkExecutionResultSchema.parse({
        ...execution.result,
        status: 'parser_error',
      })
      const assessment = assessCheckResult(check, parserFailure)
      return {
        result: parserFailure,
        assessment: {
          ...assessment,
          limitations: [
            ...assessment.limitations,
            `Output parser failed: ${error instanceof Error ? error.message : String(error)}`,
          ],
        },
        observations: [],
        proof_semantics: check.proof_semantics,
        resolved_check: check,
      }
    }
  }
}
