/** Async event queue used by streaming runtime adapters. */

export class AgentEventQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = []
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = []
  private closed = false

  push(value: T): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter === undefined) this.values.push(value)
    else waiter({ done: false, value })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    while (this.waiters.length > 0) this.waiters.shift()!({ done: true, value: undefined })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: async () => {
        const value = this.values.shift()
        if (value !== undefined) return { done: false, value }
        if (this.closed) return { done: true, value: undefined }
        return await new Promise<IteratorResult<T>>(resolve => this.waiters.push(resolve))
      },
      return: async () => {
        this.close()
        return { done: true, value: undefined }
      },
    }
  }
}

/**
 * Fair FIFO gate for prompts running concurrently across distinct sessions.
 * Acquiring a slot always returns an idempotent release function.
 */
export class PromptConcurrencyLimiter {
  private active = 0
  private readonly waiters: Array<() => void> = []
  private readonly limit: number

  constructor(maxConcurrentPrompts: number) {
    this.limit = Math.max(1, Math.min(32, Math.trunc(maxConcurrentPrompts)))
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.limit) {
      this.active += 1
      return this.releaseSlot()
    }
    await new Promise<void>(resolve => { this.waiters.push(resolve) })
    return this.releaseSlot()
  }

  /** Release every active and queued slot, e.g. after the child process exits. */
  releaseAll(): void {
    const waiters = this.waiters.splice(0)
    this.active = 0
    for (const waiter of waiters) waiter()
  }

  private releaseSlot(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiters.shift()
      if (next !== undefined) {
        next()
        return
      }
      this.active = Math.max(0, this.active - 1)
    }
  }
}
