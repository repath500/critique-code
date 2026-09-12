export class CritiqueCodeLineHub implements AsyncIterable<string> {
  #queued: string[] = []
  #wait?: (line: string | undefined) => void
  #closed = false
  onState?: (busy: boolean) => void

  get closed(): boolean {
    return this.#closed
  }

  push(line: string): boolean {
    if (this.#closed) return false
    if (this.#wait) {
      this.onState?.(true)
      const waiting = this.#wait
      this.#wait = undefined
      waiting(line)
      return true
    }
    this.#queued.push(line)
    return true
  }

  close(): void {
    this.#closed = true
    this.#wait?.(undefined)
    this.#wait = undefined
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<string> {
    for (;;) {
      if (this.#queued.length > 0) {
        this.onState?.(true)
        yield this.#queued.shift()!
        continue
      }
      if (this.#closed) return
      this.onState?.(false)
      const line = await new Promise<string | undefined>((resolve) => {
        this.#wait = resolve
      })
      if (line === undefined) return
      yield line
    }
  }
}
