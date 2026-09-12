/** Finish the running job, then process only the newest pending value. */
export class LatestWork<T> {
  #pending: { value: T } | undefined
  #running: Promise<void> | undefined
  readonly work: (value: T) => Promise<void>
  constructor(work: (value: T) => Promise<void>) { this.work = work }

  schedule(value: T): Promise<void> {
    this.#pending = { value }
    if (!this.#running) {
      this.#running = Promise.resolve().then(async () => {
        try {
          while (this.#pending) {
            const next = this.#pending.value
            this.#pending = undefined
            await this.work(next)
          }
        } finally {
          this.#running = undefined
        }
      })
    }
    return this.#running
  }
}
