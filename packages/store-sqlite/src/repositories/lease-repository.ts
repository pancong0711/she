/** SQLite lease implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { LeaseRepository, TaskLease } from '@she/core'

interface LeaseRow {
  id: string
  task_id: string
  topic_id: string | null
  owner_id: string
  acquired_at: number
  heartbeat_at: number
  expires_at: number
  ttl_ms: number
}

function leaseOf(row: LeaseRow): TaskLease {
  return {
    id: row.id,
    taskId: row.task_id,
    ...(row.topic_id === null ? {} : { topicId: row.topic_id }),
    ownerId: row.owner_id,
    acquiredAt: row.acquired_at,
    heartbeatAt: row.heartbeat_at,
    expiresAt: row.expires_at,
    ttlMs: row.ttl_ms,
  }
}

export class SqliteLeaseRepository implements LeaseRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<TaskLease | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM leases WHERE id = ?').get(id) as LeaseRow | undefined
    return row === undefined ? undefined : leaseOf(row)
  
    })}

  async findByTaskId(taskId: string): Promise<TaskLease | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM leases WHERE task_id = ?').get(taskId) as LeaseRow | undefined
    return row === undefined ? undefined : leaseOf(row)
  
    })}

  async listExpired(at: number): Promise<readonly TaskLease[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM leases WHERE expires_at <= ? ORDER BY expires_at ASC')
      .all(at) as unknown as LeaseRow[]
    return rows.map(leaseOf)
  
    })}

  async save(lease: TaskLease): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO leases (
        id, task_id, topic_id, owner_id, acquired_at, heartbeat_at, expires_at, ttl_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        owner_id = excluded.owner_id,
        heartbeat_at = excluded.heartbeat_at,
        expires_at = excluded.expires_at,
        ttl_ms = excluded.ttl_ms
    `).run(
      lease.id,
      lease.taskId,
      lease.topicId ?? null,
      lease.ownerId,
      lease.acquiredAt,
      lease.heartbeatAt,
      lease.expiresAt,
      lease.ttlMs,
    )
  
    })}

  async delete(id: string): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare('DELETE FROM leases WHERE id = ?').run(id)
  
    })}
}
