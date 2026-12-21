/**
 * Shared proof-budget pool for concurrently running Proof Campaigns.
 *
 * Every Campaign runs against a reservation carved out of one global pool
 * before it starts, so concurrent Campaigns can never collectively overspend.
 * A reservation is sized from what the Hypothesis can actually use:
 *
 * - `demand_units` is the most a fresh Campaign can spend (every compiled step
 *   once). A reservation never exceeds it, so cheap Hypotheses do not lock
 *   up budget that riskier ones need.
 * - `floor_units` is the least that buys useful proof (the steps up to and
 *   including the first reproduction). When the pool cannot cover a floor but
 *   other Campaigns still hold reservations, the request waits for unspent
 *   units to return instead of starting a Campaign that can only stop with
 *   `budget_exhausted`. When nothing is outstanding it takes what is left.
 *
 * Waiting requests are served strictly in risk order (lowest index first), so
 * returned budget always reaches the highest-risk Hypothesis that still needs
 * it. Greedy mode (sequential review) offers every remaining unit, which is
 * the historical policy.
 */

export type ProofBudgetDemand = {
  demand_units: number
  floor_units: number
}

export type ProofBudgetPoolOptions = {
  /** Offer every remaining unit to each request, without waiting. */
  greedy?: boolean
}

type Waiter = { index: number; resolve: (units: number) => void }

export class ProofBudgetPool {
  readonly #total: number
  readonly #demands: readonly ProofBudgetDemand[]
  readonly #greedy: boolean
  readonly #granted: boolean[]
  #available: number
  #spent = 0
  #held = 0
  #waiting: Waiter[] = []

  constructor(totalUnits: number, demands: readonly ProofBudgetDemand[], options: ProofBudgetPoolOptions = {}) {
    if (!Number.isInteger(totalUnits) || totalUnits < 0) throw new Error('Proof budget pool total must be a non-negative integer.')
    this.#total = totalUnits
    this.#available = totalUnits
    this.#demands = demands.map((demand) => {
      const demandUnits = Math.max(0, Math.floor(demand.demand_units))
      return { demand_units: demandUnits, floor_units: Math.min(demandUnits, Math.max(0, Math.floor(demand.floor_units))) }
    })
    this.#greedy = options.greedy === true
    this.#granted = demands.map(() => false)
  }

  get spent_units(): number { return this.#spent }
  get remaining_units(): number { return this.#total - this.#spent }

  /** Resolves with the units reserved for the Hypothesis at `index`. */
  reserve(index: number): Promise<number> {
    const demand = this.#demands[index]
    if (!demand) throw new Error(`Proof budget pool has no demand for Hypothesis ${index}.`)
    if (this.#granted[index]) throw new Error(`Proof budget for Hypothesis ${index} was already reserved.`)
    return new Promise((resolve) => {
      this.#waiting.push({ index, resolve })
      this.#waiting.sort((left, right) => left.index - right.index)
      this.#drain()
    })
  }

  /** Records what a Campaign spent and returns the rest of its reservation. */
  settle(reservation: number, spentUnits: number): void {
    if (!Number.isInteger(spentUnits) || spentUnits < 0 || spentUnits > reservation) {
      throw new Error(`Proof budget settlement of ${spentUnits} units is outside the ${reservation}-unit reservation.`)
    }
    this.#spent += spentUnits
    this.#return(reservation - spentUnits)
  }

  /** Returns an entire reservation whose Campaign never produced a usable record. */
  release(reservation: number): void {
    this.#return(reservation)
  }

  /**
   * Non-blocking incremental reservation for a single bounded follow-up step
   * after an initial Campaign has already settled. Returns `units` if the pool
   * can cover the full follow-up right now, otherwise 0 without holding budget.
   */
  reserveAdditional(units: number): number {
    if (!Number.isInteger(units) || units < 0) throw new Error('Additional proof budget reservation must be a non-negative integer.')
    if (units === 0) return 0
    if (this.#available < units) return 0
    this.#available -= units
    this.#held += 1
    return units
  }

  /** Records incremental spend from a follow-up reservation and returns unused units. */
  settleAdditional(reservation: number, incrementalSpent: number): void {
    if (reservation === 0 && incrementalSpent === 0) return
    this.settle(reservation, incrementalSpent)
  }

  /** Releases an unused follow-up reservation. */
  releaseAdditional(reservation: number): void {
    if (reservation === 0) return
    this.release(reservation)
  }

  #return(units: number): void {
    this.#held -= 1
    this.#available += units
    this.#drain()
  }

  #share(index: number): number | undefined {
    const { demand_units: need, floor_units: floor } = this.#demands[index]!
    if (this.#greedy) return this.#available
    if (need === 0) return 0
    let otherDemand = 0
    for (let other = 0; other < this.#demands.length; other += 1) {
      if (other !== index && !this.#granted[other]) otherDemand += this.#demands[other]!.demand_units
    }
    if (this.#available >= need + otherDemand) return need
    if (this.#available < floor && this.#held > 0) return undefined
    const proportional = Math.floor(this.#available * need / (need + otherDemand))
    return Math.min(this.#available, need, Math.max(floor, proportional))
  }

  #drain(): void {
    while (this.#waiting.length > 0) {
      const next = this.#waiting[0]!
      const share = this.#share(next.index)
      if (share === undefined) return
      this.#waiting.shift()
      this.#granted[next.index] = true
      this.#available -= share
      this.#held += 1
      next.resolve(share)
    }
  }
}
