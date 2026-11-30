/** Serialized SQLite access with async-local transaction context. */

import { AsyncLocalStorage } from 'node:async_hooks'
import type { DatabaseSync } from 'node:sqlite'

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve()

  async runExclusive<T>(fn: () => T | Promise<T>): Promise<T> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise<void>(resolve => { release = resolve })
    await previous
    try {
      return await fn()
    } finally {
      release()
    }
  }
}

/**
 * All repository reads and writes execute through this single serialized
 * executor. A transaction holds the mutex and marks the async context so
 * nested repository calls reuse the same SQLite transaction instead of
 * interleaving unrelated operations.
 */
export class SqliteDatabaseExecutor {
  readonly db: DatabaseSync
  private readonly mutex = new AsyncMutex()
  private readonly executionContext = new AsyncLocalStorage<{ readonly transaction: boolean }>()

  constructor(db: DatabaseSync) {
    this.db = db
  }

  inTransaction(): boolean {
    return this.executionContext.getStore()?.transaction === true
  }

  async read<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.executionContext.getStore() !== undefined) return await fn()
    return await this.mutex.runExclusive(() => this.executionContext.run({ transaction: false }, fn))
  }

  async write<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.executionContext.getStore() !== undefined) return await fn()
    return await this.mutex.runExclusive(() => this.executionContext.run({ transaction: false }, fn))
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inTransaction()) return await fn()
    return await this.mutex.runExclusive(() => this.executionContext.run({ transaction: true }, async () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn()
        this.db.exec('COMMIT')
        return result
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    }))
  }
}
