import { z } from 'zod'

import type { PiProjectedTool } from './pi-check-tool.ts'

export const AUTHOR_TASK_AGENTS = ['explore', 'general', 'implement'] as const
export type AuthorTaskAgent = (typeof AUTHOR_TASK_AGENTS)[number]

export const authorTaskInputSchema = z.object({
  description: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(32_768),
  agent: z.enum(AUTHOR_TASK_AGENTS).default('general'),
  acceptance_criteria: z.array(z.string().trim().min(1).max(2_000)).max(20).optional(),
  integration_context: z.string().trim().min(1).max(8_000).optional(),
}).strict()

export const authorTaskInputJsonSchema = {
  type: 'object',
  properties: {
    description: { type: 'string', minLength: 1, maxLength: 80 },
    prompt: { type: 'string', minLength: 1, maxLength: 32_768 },
    agent: { type: 'string', enum: [...AUTHOR_TASK_AGENTS] },
    acceptance_criteria: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 2000 } },
    integration_context: { type: 'string', minLength: 1, maxLength: 8000 },
  },
  required: ['description', 'prompt'],
  additionalProperties: false,
} as const

export type AuthorTaskInput = z.infer<typeof authorTaskInputSchema>

export type AuthorTaskResult = {
  status: 'completed' | 'failed' | 'denied'
  agent: AuthorTaskAgent
  description: string
  report: string
  stop_reason?: string
  limitation: string
}

export const MAX_AUTHOR_TASK_CONCURRENCY = 3
export const MAX_AUTHOR_TASKS_PER_SESSION = 16
export const AUTHOR_TASK_TIMEOUT_MS = 8 * 60_000
export const AUTHOR_TASK_REPORT_BYTES = 24_576

export class AuthorTaskCancelledError extends Error {
  readonly code = 'author_task_cancelled' as const

  constructor() {
    super('critique_task was cancelled before its worker started.')
    this.name = 'AuthorTaskCancelledError'
  }
}

export function isAuthorSubagentSession(sessionId: string): boolean {
  return /_sub_\d+$/.test(sessionId)
}

export function authorSubagentSessionId(
  parentSessionId: string,
  sequence: number,
  agent: AuthorTaskAgent = 'general',
): string {
  const lane = agent === 'explore' ? `${parentSessionId}_explore` : parentSessionId
  return `${lane}_sub_${sequence}`
}

export function isExploreSubagentSession(sessionId: string): boolean {
  return /_explore_sub_\d+$/.test(sessionId)
}

export function clipAuthorTaskReport(value: unknown, maxBytes = AUTHOR_TASK_REPORT_BYTES): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (Buffer.byteLength(text) <= maxBytes) return text
  const marker = '\n…truncated…'
  const budget = Math.max(0, maxBytes - Buffer.byteLength(marker))
  let prefix = Buffer.from(text).subarray(0, budget).toString('utf8')
  while (Buffer.byteLength(prefix) > budget) prefix = prefix.slice(0, -1)
  return maxBytes >= Buffer.byteLength(marker) ? `${prefix}${marker}` : ''
}

export class AuthorTaskGate {
  #active = 0
  #started = 0
  #cancelled = false
  readonly #waiting: Array<{ resolve: (sequence: number) => void; reject: (error: unknown) => void }> = []
  readonly max_concurrency: number
  readonly max_total: number

  constructor(
    max_concurrency = MAX_AUTHOR_TASK_CONCURRENCY,
    max_total = MAX_AUTHOR_TASKS_PER_SESSION,
  ) {
    this.max_concurrency = max_concurrency
    this.max_total = max_total
  }

  get started(): number {
    return this.#started
  }

  get cancelled(): boolean {
    return this.#cancelled
  }

  #reserve(): number {
    if (this.#cancelled) throw new AuthorTaskCancelledError()
    if (this.#started >= this.max_total) {
      throw new Error(`critique_task is limited to ${this.max_total} workers in one author session.`)
    }
    this.#active += 1
    this.#started += 1
    return this.#started
  }

  #drain(): void {
    while (this.#active < this.max_concurrency && this.#waiting.length > 0) {
      const waiter = this.#waiting.shift()!
      if (this.#cancelled) {
        waiter.reject(new AuthorTaskCancelledError())
        continue
      }
      if (this.#started >= this.max_total) {
        waiter.reject(new Error(`critique_task is limited to ${this.max_total} workers in one author session.`))
        continue
      }
      waiter.resolve(this.#reserve())
    }
    if (this.#started >= this.max_total) {
      while (this.#waiting.length > 0) {
        this.#waiting.shift()!.reject(new Error(`critique_task is limited to ${this.max_total} workers in one author session.`))
      }
    }
  }

  async acquire(): Promise<number> {
    if (this.#cancelled) throw new AuthorTaskCancelledError()
    if (this.#started >= this.max_total) {
      throw new Error(`critique_task is limited to ${this.max_total} workers in one author session.`)
    }
    if (this.#active < this.max_concurrency) return this.#reserve()
    return new Promise<number>((resolve, reject) => {
      this.#waiting.push({ resolve, reject })
    })
  }

  assertCanStart(): void {
    if (this.#cancelled) throw new AuthorTaskCancelledError()
    if (this.#started > this.max_total) {
      throw new Error(`critique_task exceeded its ${this.max_total}-worker session limit.`)
    }
  }

  cancelPending(): void {
    this.#cancelled = true
    while (this.#waiting.length > 0) {
      this.#waiting.shift()!.reject(new AuthorTaskCancelledError())
    }
  }

  release(): void {
    this.#active = Math.max(0, this.#active - 1)
    this.#drain()
  }
}

export class SerialLock {
  #tail: Promise<void> = Promise.resolve()

  run<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work, work)
    this.#tail = run.then(() => undefined, () => undefined)
    return run
  }
}

export type PiAuthorTaskRunner = (input: AuthorTaskInput) => Promise<AuthorTaskResult>

export class PiAuthorTaskProjection {
  readonly #run: PiAuthorTaskRunner

  constructor(run: PiAuthorTaskRunner) {
    this.#run = run
  }

  async execute(rawInput: unknown): Promise<AuthorTaskResult> {
    const input = authorTaskInputSchema.parse(rawInput)
    try {
      return await this.#run(input)
    } catch (error) {
      const cancelled = error instanceof AuthorTaskCancelledError
      return {
        status: cancelled ? 'denied' : 'failed',
        agent: input.agent,
        description: input.description,
        report: '',
        ...(cancelled ? { stop_reason: 'aborted' } : {}),
        limitation: (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().slice(0, 400)
          || 'critique_task failed.',
      }
    }
  }
}

export function createPiAuthorTaskProjectedTool(projection: PiAuthorTaskProjection): PiProjectedTool {
  return {
    name: 'critique_task',
    label: 'Delegate a worker',
    description: [
      'Start a fresh CritiqueCode worker for one slice of work. Use explore for read-only search.',
      'Use general or implement for a bounded implementation slice in the shared tree. Keep simultaneous slices disjoint; wait for prerequisites before launching dependent workers.',
      'Supply acceptance_criteria and integration_context with the relevant decisions, interfaces and ownership boundaries. Require paths changed, checks run, assumptions and remaining integration work in the report.',
      'Independent review is /review, not a worker. The parent may call critique_cli for the sidecar; you cannot.',
      'You may start several critique_task calls in one turn. Workers cannot nest critique_task.',
    ].join(' '),
    effect: 'check',
    input_schema: authorTaskInputJsonSchema,
    execute: (input) => projection.execute(input),
  }
}
