/** Coalesce identical in-flight read requests so parallel panels share one fetch. */

export class RequestDeduper {
  private readonly inflight = new Map<string, Promise<unknown>>()

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key)
    if (existing !== undefined) return existing as Promise<T>
    const promise = task()
    this.inflight.set(key, promise)
    void promise.then(
      () => { if (this.inflight.get(key) === promise) this.inflight.delete(key) },
      () => { if (this.inflight.get(key) === promise) this.inflight.delete(key) },
    )
    return promise
  }

  /** Drop pending read identities, e.g. immediately before a mutation. */
  clear(): void {
    this.inflight.clear()
  }

  get size(): number {
    return this.inflight.size
  }
}
