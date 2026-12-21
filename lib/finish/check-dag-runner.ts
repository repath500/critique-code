/**
 * Bounded-parallel dependency-graph runner for deterministic checks.
 *
 * Items run concurrently up to `concurrency` while every dependency edge is
 * respected. Hard gate items (`failFastIds`) run before every non-gate item;
 * when a gate rejects (or `isGateFailure` reports a failed result) every item
 * that has not started is skipped. Results always come back in the original
 * item order, independent of completion timing.
 */

export type CheckDagNodeResult<TItem, TResult> =
  | { id: string; index: number; item: TItem; status: 'fulfilled'; value: TResult }
  | { id: string; index: number; item: TItem; status: 'rejected'; error: unknown }
  | { id: string; index: number; item: TItem; status: 'skipped'; reason: 'gate_failed' | 'dependency_failed' }

export type CheckDagExecutionContext<TItem, TResult> = {
  index: number
  /** Settled results of this item's declared dependencies (and gates), by id. */
  dependencies: ReadonlyMap<string, CheckDagNodeResult<TItem, TResult>>
}

export type RunCheckDagInput<TItem, TResult> = {
  items: readonly TItem[]
  getId: (item: TItem, index: number) => string
  getDependencies?: (item: TItem, index: number) => readonly string[]
  /** Maximum in-flight executions. Values below 1 (or non-finite) mean 1. */
  concurrency?: number
  execute: (item: TItem, context: CheckDagExecutionContext<TItem, TResult>) => Promise<TResult>
  /** Hard gates: run first, and a failed gate skips every not-yet-started item. */
  failFastIds?: Iterable<string>
  /** Whether a fulfilled gate result counts as a gate failure. Defaults to never. */
  isGateFailure?: (value: TResult, item: TItem) => boolean
  /** Skip dependents of a rejected dependency instead of running them. Default false. */
  skipOnDependencyFailure?: boolean
}

function normalizeConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return value === Infinity ? Number.MAX_SAFE_INTEGER : 1
  return Math.max(1, Math.floor(value))
}

export async function runCheckDag<TItem, TResult>(
  input: RunCheckDagInput<TItem, TResult>,
): Promise<Array<CheckDagNodeResult<TItem, TResult>>> {
  const { items } = input
  const concurrency = normalizeConcurrency(input.concurrency)
  const ids = items.map((item, index) => input.getId(item, index))
  const indexById = new Map<string, number>()
  ids.forEach((id, index) => {
    if (indexById.has(id)) throw new Error(`Check DAG item id ${id} is not unique.`)
    indexById.set(id, index)
  })
  const gates = new Set<string>()
  for (const id of input.failFastIds ?? []) if (indexById.has(id)) gates.add(id)

  const deps: number[][] = items.map((item, index) => {
    const declared = input.getDependencies?.(item, index) ?? []
    const result = new Set<number>()
    for (const dependency of declared) {
      const target = indexById.get(dependency)
      // Unknown dependencies are ignored: the caller decides what an absent
      // prerequisite means inside `execute` via the context map.
      if (target === undefined) continue
      if (target === index) throw new Error(`Check DAG item ${ids[index]} depends on itself.`)
      result.add(target)
    }
    if (!gates.has(ids[index]!)) for (const gate of gates) result.add(indexById.get(gate)!)
    return [...result]
  })

  // Reject cycles up front so the scheduler can never stall.
  const visiting = new Uint8Array(items.length)
  const visit = (index: number): void => {
    if (visiting[index] === 2) return
    if (visiting[index] === 1) throw new Error(`Check DAG has a dependency cycle through ${ids[index]}.`)
    visiting[index] = 1
    for (const dependency of deps[index]!) visit(dependency)
    visiting[index] = 2
  }
  for (let index = 0; index < items.length; index += 1) visit(index)

  const results: Array<CheckDagNodeResult<TItem, TResult> | undefined> = new Array(items.length)
  const started = new Uint8Array(items.length)
  let gateFailed = false
  let inFlight = 0
  let settled = 0

  return await new Promise((resolve, reject) => {
    const finish = () => {
      if (settled === items.length) resolve(results as Array<CheckDagNodeResult<TItem, TResult>>)
    }
    const record = (index: number, result: CheckDagNodeResult<TItem, TResult>) => {
      results[index] = result
      settled += 1
    }
    const pump = (): void => {
      try {
        for (let index = 0; index < items.length; index += 1) {
          if (started[index]) continue
          const item = items[index]!
          const id = ids[index]!
          if (gateFailed && !gates.has(id)) {
            started[index] = 1
            record(index, { id, index, item, status: 'skipped', reason: 'gate_failed' })
            continue
          }
          if (!deps[index]!.every((dependency) => results[dependency] !== undefined)) continue
          if (input.skipOnDependencyFailure && deps[index]!.some((dependency) => results[dependency]!.status !== 'fulfilled')) {
            started[index] = 1
            record(index, { id, index, item, status: 'skipped', reason: 'dependency_failed' })
            continue
          }
          if (inFlight >= concurrency) continue
          started[index] = 1
          inFlight += 1
          const dependencies = new Map(deps[index]!.map((dependency) => [ids[dependency]!, results[dependency]!]))
          let promise: Promise<TResult>
          try {
            promise = Promise.resolve(input.execute(item, { index, dependencies }))
          } catch (error) {
            promise = Promise.reject(error)
          }
          promise.then(
            (value) => {
              record(index, { id, index, item, status: 'fulfilled', value })
              if (gates.has(id) && input.isGateFailure?.(value, item)) gateFailed = true
            },
            (error: unknown) => {
              record(index, { id, index, item, status: 'rejected', error })
              if (gates.has(id)) gateFailed = true
            },
          ).then(() => {
            inFlight -= 1
            pump()
          }, reject)
        }
        finish()
      } catch (error) {
        reject(error)
      }
    }
    if (items.length === 0) {
      resolve([])
      return
    }
    pump()
  })
}

/** Run independent async thunks with a concurrency bound, preserving order. */
export async function mapBounded<TItem, TResult>(
  items: readonly TItem[],
  concurrency: number,
  execute: (item: TItem, index: number) => Promise<TResult>,
): Promise<TResult[]> {
  const settled = await runCheckDag<TItem, TResult>({
    items,
    getId: (_item, index) => String(index),
    concurrency,
    execute: (item, context) => execute(item, context.index),
  })
  return settled.map((entry) => {
    if (entry.status === 'fulfilled') return entry.value
    if (entry.status === 'rejected') throw entry.error
    throw new Error('Bounded map item was skipped unexpectedly.')
  })
}
