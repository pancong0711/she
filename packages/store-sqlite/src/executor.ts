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
export interface SlowTransactionObservation {
  readonly durationMs: number
  readonly outcome: 'committed' | 'rolled_back'
}

export interface SqliteDatabaseExecutorOptions {
  readonly slowTransactionMs?: number
  readonly onSlowTransaction?: (observation: SlowTransactionObservation) => void
  readonly now?: () => number
}

export class SqliteDatabaseExecutor {
  readonly db: DatabaseSync
  private readonly mutex = new AsyncMutex()
  private readonly executionContext = new AsyncLocalStorage<{ readonly transaction: boolean }>()
  private readonly slowTransactionMs: number
  private readonly onSlowTransaction: ((observation: SlowTransactionObservation) => void) | undefined
  private readonly now: () => number
  private totalTransactions = 0
  private committedTransactions = 0
  private rolledBackTransactions = 0
  private slowTransactions = 0
  private maxTransactionDurationMs = 0
  private lastSlowAt: number | undefined
  private savepointCounter = 0

  constructor(db: DatabaseSync, options: SqliteDatabaseExecutorOptions = {}) {
    this.db = db
    this.slowTransactionMs = options.slowTransactionMs ?? 1_000
    this.onSlowTransaction = options.onSlowTransaction
    this.now = options.now ?? (() => Date.now())
    if (!Number.isFinite(this.slowTransactionMs) || this.slowTransactionMs < 0) {
      throw new Error('slowTransactionMs must not be negative')
    }
  }

  transactionStats(): {
    readonly total: number
    readonly committed: number
    readonly rolledBack: number
    readonly slow: number
    readonly maxDurationMs: number
    readonly lastSlowAt?: number
  } {
    return {
      total: this.totalTransactions,
      committed: this.committedTransactions,
      rolledBack: this.rolledBackTransactions,
      slow: this.slowTransactions,
      maxDurationMs: this.maxTransactionDurationMs,
      ...(this.lastSlowAt === undefined ? {} : { lastSlowAt: this.lastSlowAt }),
    }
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
    if (this.inTransaction()) {
      const savepoint = `she_sp_${++this.savepointCounter}`
      this.db.exec(`SAVEPOINT ${savepoint}`)
      try {
        const result = await fn()
        this.db.exec(`RELEASE ${savepoint}`)
        return result
      } catch (error) {
        this.db.exec(`ROLLBACK TO ${savepoint}`)
        this.db.exec(`RELEASE ${savepoint}`)
        throw error
      }
    }
    return await this.mutex.runExclusive(() => this.executionContext.run({ transaction: true }, async () => {
      const startedAt = this.now()
      this.totalTransactions += 1
      let outcome: SlowTransactionObservation['outcome'] = 'rolled_back'
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn()
        this.db.exec('COMMIT')
        outcome = 'committed'
        this.committedTransactions += 1
        return result
      } catch (error) {
        this.db.exec('ROLLBACK')
        this.rolledBackTransactions += 1
        throw error
      } finally {
        const durationMs = Math.max(0, this.now() - startedAt)
        this.maxTransactionDurationMs = Math.max(this.maxTransactionDurationMs, durationMs)
        if (durationMs >= this.slowTransactionMs) {
          this.slowTransactions += 1
          this.lastSlowAt = this.now()
          this.onSlowTransaction?.({ durationMs, outcome })
        }
      }
    }))
  }
}
