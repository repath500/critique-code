import { checkExecutionResultSchema, type CheckRequest, type StateRef } from '@critique/protocol'
import { CheckExecutor, type CheckExecutionContext } from './check-execution.ts'
import { CheckOutputParserRegistry } from './check-output-parser.ts'
import { assessCheckResult } from './check-result-controller.ts'
import type { CheckResolutionContext, CheckResolver } from './check-runtime.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'

export type CheckControllerContext = CheckResolutionContext & CheckExecutionContext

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

  constructor(options: CheckControllerOptions) {
    this.#runtime = options.runtime
    this.#executor = options.executor
    this.#parsers = options.parsers
    this.#context = structuredClone(options.context)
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
    })
  }

  async execute(request: CheckRequest): Promise<CheckRequestOutcome> {
    const check = this.#runtime.resolve(request, {
      state: this.#context.state,
      project_cwd: this.#context.project_cwd,
    })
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
