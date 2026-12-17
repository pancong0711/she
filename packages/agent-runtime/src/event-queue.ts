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
  private epoch = 0
  private readonly waiters: Array<(release: () => void) => void> = []
  private readonly limit: number

  constructor(maxConcurrentPrompts: number) {
    this.limit = Math.max(1, Math.min(32, Math.trunc(maxConcurrentPrompts)))
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.limit) {
      this.active += 1
      return this.releaseSlot(this.epoch)
    }
    // The releaser transfers its slot to the waiter, so `active` remains
    // unchanged. `releaseAll()` also pre-accounts every waiter it wakes.
    return await new Promise<() => void>(resolve => {
      this.waiters.push(resolve)
    })
  }

  /**
   * Revoke every currently active slot, e.g. after a child process exits, and
   * transfer up to `limit` released slots to queued waiters. Remaining waiters
   * stay queued, so concurrency can never exceed the configured limit.
   */
  releaseAll(): void {
    // Invalidate all release closures from the previous generation so a late
    // release from a revoked prompt cannot decrement a newly granted slot.
    this.epoch += 1
    this.active = 0
    const wake = Math.min(this.limit, this.waiters.length)
    const waiters = this.waiters.splice(0, wake)
    this.active = waiters.length
    for (const waiter of waiters) waiter(this.releaseSlot(this.epoch))
  }

  private releaseSlot(epoch: number): () => void {
    let released = false
    return () => {
      if (released || epoch !== this.epoch) return
      released = true
      const next = this.waiters.shift()
      if (next !== undefined) {
        // Transfer this slot directly to the next waiter; active stays stable.
        next(this.releaseSlot(epoch))
        return
      }
      this.active = Math.max(0, this.active - 1)
    }
  }
}
