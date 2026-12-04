/** SQLite repository for worker task-data lifecycle leases. */

import type { DatabaseSync } from 'node:sqlite'
import type { WorkerDataLease, WorkerDataLeaseRepository, WorkerDataPolicy } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson } from './support.js'

interface WorkerDataLeaseRow {
  id: string
  schema: number
  task_id: string
  group_id: string | null
  worker_grant_id: string | null
  agent_id: string
  sandbox_name: string | null
  state: string
  policy_json: string
  created_at: number
  sealed_at: number
  expires_at: number
  cleaned_at: number | null
  attempts: number
  last_error: string | null
}

function leaseOf(row: WorkerDataLeaseRow): WorkerDataLease {
  return {
    id: row.id,
    schema: 1,
    taskId: row.task_id,
    ...(row.group_id === null ? {} : { groupId: row.group_id }),
    ...(row.worker_grant_id === null ? {} : { workerGrantId: row.worker_grant_id }),
    agentId: row.agent_id,
    ...(row.sandbox_name === null ? {} : { sandboxName: row.sandbox_name }),
    state: row.state as WorkerDataLease['state'],
    policy: parseJson(row.policy_json) as WorkerDataPolicy,
    createdAt: row.created_at,
    sealedAt: row.sealed_at,
    expiresAt: row.expires_at,
    ...(row.cleaned_at === null ? {} : { cleanedAt: row.cleaned_at }),
    attempts: row.attempts,
    ...(row.last_error === null ? {} : { lastError: row.last_error }),
  }
}

export class SqliteWorkerDataLeaseRepository implements WorkerDataLeaseRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<WorkerDataLease | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM worker_data_leases WHERE id = ?').get(id) as WorkerDataLeaseRow | undefined
      return row === undefined ? undefined : leaseOf(row)
    })
  }

  async getByTaskId(taskId: string): Promise<WorkerDataLease | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM worker_data_leases WHERE task_id = ?').get(taskId) as WorkerDataLeaseRow | undefined
      return row === undefined ? undefined : leaseOf(row)
    })
  }

  async listAll(): Promise<readonly WorkerDataLease[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM worker_data_leases ORDER BY created_at DESC, id DESC').all() as unknown as WorkerDataLeaseRow[]
      return rows.map(leaseOf)
    })
  }

  async listDue(at: number, limit: number): Promise<readonly WorkerDataLease[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM worker_data_leases
        WHERE state IN ('sealed', 'cleanup_pending') AND expires_at <= ?
        ORDER BY expires_at ASC, created_at ASC
        LIMIT ?
      `).all(at, limit) as unknown as WorkerDataLeaseRow[]
      return rows.map(leaseOf)
    })
  }

  async save(lease: WorkerDataLease): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO worker_data_leases (
          id, schema, task_id, group_id, worker_grant_id, agent_id, sandbox_name,
          state, policy_json, created_at, sealed_at, expires_at, cleaned_at, attempts, last_error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          state = excluded.state,
          policy_json = excluded.policy_json,
          expires_at = excluded.expires_at,
          cleaned_at = excluded.cleaned_at,
          attempts = excluded.attempts,
          last_error = excluded.last_error
      `).run(
        lease.id,
        lease.schema,
        lease.taskId,
        lease.groupId ?? null,
        lease.workerGrantId ?? null,
        lease.agentId,
        lease.sandboxName ?? null,
        lease.state,
        JSON.stringify(lease.policy),
        lease.createdAt,
        lease.sealedAt,
        lease.expiresAt,
        lease.cleanedAt ?? null,
        lease.attempts,
        lease.lastError ?? null,
      )
    })
  }
}
