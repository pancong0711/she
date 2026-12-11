/** SQLite AgentRun repository. */

import type { DatabaseSync } from 'node:sqlite'
import type { AgentRun, AgentRunRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson } from './support.js'

interface DataRow {
  data_json: string
}

export class SqliteAgentRunRepository implements AgentRunRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(runId: string): Promise<AgentRun | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT data_json FROM agent_runs WHERE run_id = ?')
        .get(runId) as DataRow | undefined
      return row === undefined ? undefined : parseJson<AgentRun>(row.data_json)
    })
  }

  async listByTask(taskId: string): Promise<readonly AgentRun[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json FROM agent_runs WHERE task_id = ? ORDER BY started_at ASC, run_id ASC',
      ).all(taskId) as unknown as DataRow[]
      return rows.map(row => parseJson<AgentRun>(row.data_json))
    })
  }

  async listBySession(sessionId: string): Promise<readonly AgentRun[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json FROM agent_runs WHERE session_id = ? ORDER BY started_at ASC, run_id ASC',
      ).all(sessionId) as unknown as DataRow[]
      return rows.map(row => parseJson<AgentRun>(row.data_json))
    })
  }

  async save(run: AgentRun): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO agent_runs (
          run_id, session_id, task_id, agent_id, status, started_at, ended_at, data_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET
          session_id = excluded.session_id,
          task_id = excluded.task_id,
          agent_id = excluded.agent_id,
          status = excluded.status,
          ended_at = excluded.ended_at,
          data_json = excluded.data_json
      `).run(
        run.runId,
        run.sessionId,
        run.taskId ?? null,
        run.agentId,
        run.status,
        run.startedAt,
        run.endedAt ?? null,
        JSON.stringify(run),
      )
    })
  }
}
