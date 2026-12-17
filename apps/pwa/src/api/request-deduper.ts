/** Coalesce identical in-flight read requests so parallel panels share one fetch. */

export class RequestDeduper {
  private readonly inflight = new Map<string, Promise<unknown>>()
  private readonly controllers = new Set<AbortController>()
  private generation = 0

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key)
    if (existing !== undefined) return existing as Promise<T>
    const promise = task()
    this.track(key, promise)
    return promise
  }

  /**
   * Like run(), but passes an AbortSignal to the read so a mutation can cancel
   * old in-flight GETs instead of letting stale responses overwrite new state.
   */
  runAbortable<T>(key: string, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key)
    if (existing !== undefined) return existing as Promise<T>
    const controller = new AbortController()
    this.controllers.add(controller)
    const promise = task(controller.signal).finally(() => {
      this.controllers.delete(controller)
    })
    this.track(key, promise)
    return promise
  }

  private track(key: string, promise: Promise<unknown>): void {
    this.inflight.set(key, promise)
    void promise.then(
      () => { if (this.inflight.get(key) === promise) this.inflight.delete(key) },
      () => { if (this.inflight.get(key) === promise) this.inflight.delete(key) },
    )
  }

  /**
   * Invalidate pending read identities and abort their transports. The
   * generation counter lets callers detect writes that interleaved a read.
   */
  clear(): void {
    this.generation += 1
    for (const controller of this.controllers) controller.abort()
    this.controllers.clear()
    this.inflight.clear()
  }

  get version(): number {
    return this.generation
  }

  get size(): number {
    return this.inflight.size
  }
}
