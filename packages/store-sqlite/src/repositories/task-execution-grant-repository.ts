/** SQLite TaskExecutionGrant repository. */

import type { DatabaseSync } from 'node:sqlite'
import type { TaskExecutionGrant, TaskExecutionGrantRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson } from './support.js'

interface DataRow {
  data_json: string
}

export class SqliteTaskExecutionGrantRepository implements TaskExecutionGrantRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(grantId: string): Promise<TaskExecutionGrant | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT data_json FROM task_execution_grants WHERE grant_id = ?')
        .get(grantId) as DataRow | undefined
      return row === undefined ? undefined : parseJson<TaskExecutionGrant>(row.data_json)
    })
  }

  async listAll(): Promise<readonly TaskExecutionGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json FROM task_execution_grants ORDER BY created_at ASC, grant_id ASC',
      ).all() as unknown as DataRow[]
      return rows.map(row => parseJson<TaskExecutionGrant>(row.data_json))
    })
  }

  async compareAndSave(expected: TaskExecutionGrant, next: TaskExecutionGrant): Promise<boolean> {
    return await this.executor.write(async () => {
      const result = this.db.prepare(`
        UPDATE task_execution_grants SET
          topic_id = ?,
          grantee_agent_id = ?,
          expires_at = ?,
          revoked_at = ?,
          data_json = ?
        WHERE grant_id = ? AND data_json = ?
      `).run(
        next.topicId,
        next.granteeAgentId,
        next.expiresAt,
        next.revokedAt ?? null,
        JSON.stringify(next),
        expected.grantId,
        JSON.stringify(expected),
      )
      return Number(result.changes) === 1
    })
  }

  async save(grant: TaskExecutionGrant): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO task_execution_grants (
          grant_id, topic_id, grantee_agent_id, expires_at, revoked_at,
          data_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(grant_id) DO UPDATE SET
          topic_id = excluded.topic_id,
          grantee_agent_id = excluded.grantee_agent_id,
          expires_at = excluded.expires_at,
          revoked_at = excluded.revoked_at,
          data_json = excluded.data_json
      `).run(
        grant.grantId,
        grant.topicId,
        grant.granteeAgentId,
        grant.expiresAt,
        grant.revokedAt ?? null,
        JSON.stringify(grant),
        grant.createdAt ?? 0,
      )
    })
  }
}
