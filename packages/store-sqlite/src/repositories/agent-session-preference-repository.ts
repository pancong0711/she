/** SQLite Agent+Workspace preferred session repository. */

import type { DatabaseSync } from 'node:sqlite'
import type { AgentSessionPreference, AgentSessionPreferenceRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'

interface PreferenceRow {
  agent_id: string
  workspace_id: string
  session_id: string
  updated_at: number
}

function preferenceOf(row: PreferenceRow): AgentSessionPreference {
  return {
    agentId: row.agent_id,
    workspaceId: row.workspace_id,
    sessionId: row.session_id,
    updatedAt: row.updated_at,
  }
}

export class SqliteAgentSessionPreferenceRepository implements AgentSessionPreferenceRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(agentId: string, workspaceId: string): Promise<AgentSessionPreference | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(
        'SELECT * FROM agent_session_preferences WHERE agent_id = ? AND workspace_id = ?',
      ).get(agentId, workspaceId) as PreferenceRow | undefined
      return row === undefined ? undefined : preferenceOf(row)
    })
  }

  async listByWorkspace(workspaceId: string): Promise<readonly AgentSessionPreference[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT * FROM agent_session_preferences WHERE workspace_id = ? ORDER BY agent_id ASC',
      ).all(workspaceId) as unknown as PreferenceRow[]
      return rows.map(preferenceOf)
    })
  }

  async save(preference: AgentSessionPreference): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO agent_session_preferences (agent_id, workspace_id, session_id, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(agent_id, workspace_id) DO UPDATE SET
          session_id = excluded.session_id,
          updated_at = excluded.updated_at
      `).run(preference.agentId, preference.workspaceId, preference.sessionId, preference.updatedAt)
    })
  }

  async delete(agentId: string, workspaceId: string): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare('DELETE FROM agent_session_preferences WHERE agent_id = ? AND workspace_id = ?')
        .run(agentId, workspaceId)
    })
  }
}
