/**
 * Small global query cache + mutation barrier shared by all PWA API domains.
 *
 * Reads are cached briefly and coalesced by RequestDeduper; any mutation
 * invalidates the cache and aborts stale readers so an older GET cannot
 * overwrite post-mutation state.
 */
interface CacheEntry {
  readonly value: unknown
  readonly generation: number
  readonly expiresAt: number
  readonly etag?: string
}

export interface QueryCacheEntry<T> {
  readonly value: T
  readonly etag?: string
}

export interface QueryCacheOptions {
  /** Default cache lifetime for successful reads. 0 disables caching. */
  readonly ttlMs?: number
  /** Bounded cache size; oldest entries are evicted first. Default 300. */
  readonly maxEntries?: number
  readonly now?: () => number
}

export class QueryCoordinator {
  private readonly cache = new Map<string, CacheEntry>()
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly now: () => number
  private generation = 0
  private pendingMutations = 0
  private readonly mutationWaiters: Array<() => void> = []

  constructor(options: QueryCacheOptions = {}) {
    this.ttlMs = Math.max(0, Math.trunc(options.ttlMs ?? 5_000))
    this.maxEntries = Math.max(1, Math.trunc(options.maxEntries ?? 300))
    this.now = options.now ?? (() => Date.now())
  }

  /** Return a fresh cached value with its validator, or undefined when a network read is needed. */
  getEntry<T>(key: string): QueryCacheEntry<T> | undefined {
    if (this.ttlMs === 0) return undefined
    const entry = this.cache.get(key)
    if (entry === undefined) return undefined
    if (entry.generation !== this.generation) {
      this.cache.delete(key)
      return undefined
    }
    if (entry.expiresAt <= this.now()) return undefined
    return {
      value: entry.value as T,
      ...(entry.etag === undefined ? {} : { etag: entry.etag }),
    }
  }

  /** Return a fresh cached value, or undefined when a network read is needed. */
  get<T>(key: string): T | undefined {
    return this.getEntry<T>(key)?.value
  }

  /**
   * Return an expired value only when the cache generation is still current.
   * Callers use it for explicit ETag revalidation or as a network-failure
   * fallback; mutations clear the generation so pre-mutation data cannot leak.
   */
  getStaleEntry<T>(key: string): QueryCacheEntry<T> | undefined {
    if (this.ttlMs === 0) return undefined
    const entry = this.cache.get(key)
    if (entry === undefined || entry.generation !== this.generation) return undefined
    return {
      value: entry.value as T,
      ...(entry.etag === undefined ? {} : { etag: entry.etag }),
    }
  }

  getStale<T>(key: string): T | undefined {
    return this.getStaleEntry<T>(key)?.value
  }

  set<T>(key: string, value: T, etag?: string): void {
    if (this.ttlMs === 0) return
    // Refresh insertion order so eviction is approximate LRU for repeated keys.
    this.cache.delete(key)
    this.cache.set(key, {
      value,
      generation: this.generation,
      expiresAt: this.now() + this.ttlMs,
      ...(etag === undefined || etag === '' ? {} : { etag }),
    })
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next()
      if (oldest.done === true) break
      this.cache.delete(oldest.value)
    }
  }

  /** Invalidate all cached reads, e.g. immediately before/after a mutation. */
  invalidateAll(): void {
    this.generation += 1
    this.cache.clear()
  }

  /**
   * Mark a mutation as in-flight. New reads wait for it to finish instead of
   * racing and caching a pre-mutation snapshot.
   */
  beginMutation(): () => void {
    this.invalidateAll()
    this.pendingMutations += 1
    let ended = false
    return () => {
      if (ended) return
      ended = true
      this.pendingMutations = Math.max(0, this.pendingMutations - 1)
      if (this.pendingMutations === 0) {
        const waiters = this.mutationWaiters.splice(0)
        for (const wake of waiters) wake()
      }
    }
  }

  async waitForMutations(): Promise<void> {
    while (this.pendingMutations > 0) {
      await new Promise<void>(resolve => this.mutationWaiters.push(resolve))
    }
  }

  get size(): number {
    return this.cache.size
  }

  get version(): number {
    return this.generation
  }
}
