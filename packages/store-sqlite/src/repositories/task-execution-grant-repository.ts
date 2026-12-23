/** SQLite TaskExecutionGrant repository. */

import type { DatabaseSync } from 'node:sqlite'
import type { TaskExecutionGrant, TaskExecutionGrantRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson } from './support.js'

interface DataRow {
  data_json: string
  workspace_id: string | null
}

function grantOf(row: DataRow): TaskExecutionGrant {
  const grant = parseJson<TaskExecutionGrant>(row.data_json)
  return row.workspace_id === null || grant.workspaceId !== undefined
    ? grant
    : { ...grant, workspaceId: row.workspace_id }
}

export class SqliteTaskExecutionGrantRepository implements TaskExecutionGrantRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(grantId: string): Promise<TaskExecutionGrant | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT data_json, workspace_id FROM task_execution_grants WHERE grant_id = ?')
        .get(grantId) as DataRow | undefined
      return row === undefined ? undefined : grantOf(row)
    })
  }

  async listAll(): Promise<readonly TaskExecutionGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json, workspace_id FROM task_execution_grants ORDER BY created_at ASC, grant_id ASC',
      ).all() as unknown as DataRow[]
      return rows.map(grantOf)
    })
  }

  async compareAndSave(expected: TaskExecutionGrant, next: TaskExecutionGrant): Promise<boolean> {
    return await this.executor.write(async () => {
      const result = this.db.prepare(`
        UPDATE task_execution_grants SET
          topic_id = ?,
          workspace_id = ?,
          grantee_agent_id = ?,
          expires_at = ?,
          revoked_at = ?,
          data_json = ?
        WHERE grant_id = ? AND data_json = ?
      `).run(
        next.topicId ?? null,
        next.workspaceId ?? null,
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
          grant_id, topic_id, workspace_id, grantee_agent_id, expires_at, revoked_at,
          data_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(grant_id) DO UPDATE SET
          topic_id = excluded.topic_id,
          workspace_id = excluded.workspace_id,
          grantee_agent_id = excluded.grantee_agent_id,
          expires_at = excluded.expires_at,
          revoked_at = excluded.revoked_at,
          data_json = excluded.data_json
      `).run(
        grant.grantId,
        grant.topicId ?? null,
        grant.workspaceId ?? null,
        grant.granteeAgentId,
        grant.expiresAt,
        grant.revokedAt ?? null,
        JSON.stringify(grant),
        grant.createdAt ?? 0,
      )
    })
  }
}
