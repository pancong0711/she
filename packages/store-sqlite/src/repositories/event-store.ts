/** SQLite event-store implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { DomainAggregateType, EventPage, EventStore, EventStoreBounds, SheDomainEvent, StoredEvent } from '@she/core'
import { eventCursor, parseEventCursor } from '@she/core'
import { parseJson } from './support.js'

interface EventRow {
  sequence: number
  event_id: string
  cursor: string
  aggregate_type: string
  aggregate_id: string
  type: string
  occurred_at: number
  idempotency_key: string | null
  payload_json: string
}

function eventOf(row: EventRow): StoredEvent<SheDomainEvent> {
  return {
    cursor: row.cursor,
    sequence: row.sequence,
    event: {
      eventId: row.event_id,
      aggregateType: row.aggregate_type as DomainAggregateType,
      aggregateId: row.aggregate_id,
      type: row.type,
      occurredAt: row.occurred_at,
      ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
      payload: parseJson(row.payload_json),
    } as SheDomainEvent,
  }
}

export class SqliteEventStore implements EventStore {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async append(events: readonly SheDomainEvent[]): Promise<readonly StoredEvent<SheDomainEvent>[]> {
    return await this.executor.write(async () => {
      if (events.length === 0) return []
      const ownsTransaction = !this.executor.inTransaction()
      if (ownsTransaction) this.db.exec('BEGIN IMMEDIATE')
      try {
        const stored: StoredEvent<SheDomainEvent>[] = []
        for (const event of events) {
          const existing = this.db.prepare('SELECT * FROM events WHERE event_id = ?')
            .get(event.eventId) as EventRow | undefined
          if (existing !== undefined) {
            stored.push(eventOf(existing))
            continue
          }
          const next = this.db.prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM events')
            .get() as { next: number }
          const cursor = eventCursor(next.next)
          this.db.prepare(`
            INSERT INTO events (
              sequence, event_id, cursor, aggregate_type, aggregate_id, type,
              occurred_at, idempotency_key, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            next.next,
            event.eventId,
            cursor,
            event.aggregateType,
            event.aggregateId,
            event.type,
            event.occurredAt,
            event.idempotencyKey ?? null,
            JSON.stringify(event.payload),
          )
          stored.push({ sequence: next.next, cursor, event })
        }
        if (ownsTransaction) this.db.exec('COMMIT')
        return stored
      } catch (error) {
        if (ownsTransaction) this.db.exec('ROLLBACK')
        throw error
      }
    })
  }

  async readAfter(cursor: string | null, limit = 100): Promise<EventPage> {
    return await this.executor.read(async () => {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
    const after = cursor === null ? 0 : parseEventCursor(cursor)
    const rows = this.db.prepare(
      'SELECT * FROM events WHERE sequence > ? ORDER BY sequence ASC LIMIT ?',
    ).all(after, limit + 1) as unknown as EventRow[]
    const page = rows.slice(0, limit).map(eventOf)
    const last = page.at(-1)
    return {
      events: page,
      nextCursor: last?.cursor ?? cursor,
      hasMore: rows.length > limit,
    }
  
    })}

  async listByAggregate(aggregateType: string, aggregateId: string, limit = 200): Promise<readonly StoredEvent<SheDomainEvent>[]> {
    return await this.executor.read(async () => {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
    const rows = this.db.prepare(
      'SELECT * FROM events WHERE aggregate_type = ? AND aggregate_id = ? ORDER BY sequence ASC LIMIT ?',
    ).all(aggregateType, aggregateId, limit) as unknown as EventRow[]
    return rows.map(eventOf)
  
    })}

  async listLatestByAggregate(aggregateType: string, aggregateId: string, limit = 200): Promise<readonly StoredEvent<SheDomainEvent>[]> {
    return await this.executor.read(async () => {
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
      const rows = this.db.prepare(
        'SELECT * FROM events WHERE aggregate_type = ? AND aggregate_id = ? ORDER BY sequence DESC LIMIT ?',
      ).all(aggregateType, aggregateId, limit) as unknown as EventRow[]
      return rows.reverse().map(eventOf)
    })
  }

  async listByAggregatePage(
    aggregateType: string,
    aggregateId: string,
    cursor: string | null,
    limit = 200,
  ): Promise<EventPage> {
    return await this.executor.read(async () => {
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
      const after = cursor === null ? 0 : parseEventCursor(cursor)
      const rows = this.db.prepare(
        'SELECT * FROM events WHERE aggregate_type = ? AND aggregate_id = ? AND sequence > ? ORDER BY sequence ASC LIMIT ?',
      ).all(aggregateType, aggregateId, after, limit + 1) as unknown as EventRow[]
      const page = rows.slice(0, limit).map(eventOf)
      const last = page.at(-1)
      return { events: page, nextCursor: last?.cursor ?? cursor, hasMore: rows.length > limit }
    })
  }

  async listByAggregatePageDesc(
    aggregateType: string,
    aggregateId: string,
    beforeCursor: string | null,
    limit = 200,
  ): Promise<EventPage> {
    return await this.executor.read(async () => {
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
      const before = beforeCursor === null ? null : parseEventCursor(beforeCursor)
      const rows = (before === null
        ? this.db.prepare(
            'SELECT * FROM events WHERE aggregate_type = ? AND aggregate_id = ? ORDER BY sequence DESC LIMIT ?',
          ).all(aggregateType, aggregateId, limit + 1)
        : this.db.prepare(
            'SELECT * FROM events WHERE aggregate_type = ? AND aggregate_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?',
          ).all(aggregateType, aggregateId, before, limit + 1)) as unknown as EventRow[]
      const page = rows.slice(0, limit).map(eventOf)
      const last = page.at(-1)
      return { events: page, nextCursor: last?.cursor ?? beforeCursor, hasMore: rows.length > limit }
    })
  }

  async bounds(): Promise<EventStoreBounds> {
    return await this.executor.read(async () => {
    const row = this.db.prepare(`
      SELECT
        MIN(sequence) AS oldest_sequence,
        MAX(sequence) AS newest_sequence,
        COUNT(*) AS count,
        (SELECT occurred_at FROM events ORDER BY sequence ASC LIMIT 1) AS oldest_occurred_at
      FROM events
    `).get() as { oldest_sequence: number | null; newest_sequence: number | null; count: number; oldest_occurred_at: number | null }
    return {
      oldestSequence: row.oldest_sequence,
      newestSequence: row.newest_sequence,
      oldestOccurredAt: row.oldest_occurred_at,
      count: row.count,
    }
  
    })}

  async pruneBefore(sequence: number): Promise<number> {
    return await this.executor.write(async () => {
    const result = this.db.prepare('DELETE FROM events WHERE sequence < ?').run(sequence)
    return Number(result.changes)
  
    })}

  async pruneOlderThan(occurredAt: number): Promise<number> {
    return await this.executor.write(async () => {
      const result = this.db.prepare('DELETE FROM events WHERE occurred_at < ?').run(occurredAt)
      return Number(result.changes)
    })
  }
}
