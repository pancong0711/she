/** SQLite agent-session implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { AgentSession, AgentSessionRepository } from '@she/core'
import { parseJson } from './support.js'

interface AgentSessionRow {
  id: string
  topic_id: string | null
  workspace_id: string | null
  agent_id: string
  adapter_id: string
  sandbox_name: string | null
  workspace_key: string
  external_session_id: string | null
  state: string
  last_task_id: string | null
  last_activity_at: number | null
  created_at: number
  updated_at: number
  metadata_json: string | null
}

function agentSessionOf(row: AgentSessionRow): AgentSession {
  return {
    id: row.id,
    ...(row.topic_id === null ? {} : { topicId: row.topic_id }),
    ...(row.workspace_id === null ? {} : { workspaceId: row.workspace_id }),
    agentId: row.agent_id,
    adapterId: row.adapter_id,
    ...(row.sandbox_name === null ? {} : { sandboxName: row.sandbox_name }),
    workspaceKey: row.workspace_key,
    ...(row.external_session_id === null ? {} : { externalSessionId: row.external_session_id }),
    state: row.state as AgentSession['state'],
    ...(row.last_task_id === null ? {} : { lastTaskId: row.last_task_id }),
    ...(row.last_activity_at === null ? {} : { lastActivityAt: row.last_activity_at }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.metadata_json === null ? {} : { metadata: parseJson<Readonly<Record<string, string>>>(row.metadata_json) }),
  }
}

export class SqliteAgentSessionRepository implements AgentSessionRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<AgentSession | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM agent_sessions WHERE id = ?').get(id) as AgentSessionRow | undefined
    return row === undefined ? undefined : agentSessionOf(row)
  
    })}

  async listAll(): Promise<readonly AgentSession[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM agent_sessions ORDER BY created_at ASC, id ASC')
      .all() as unknown as AgentSessionRow[]
    return rows.map(agentSessionOf)
  
    })}

  async listByTopic(topicId: string): Promise<readonly AgentSession[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM agent_sessions WHERE topic_id = ? ORDER BY created_at ASC')
      .all(topicId) as unknown as AgentSessionRow[]
    return rows.map(agentSessionOf)
  
    })}

  async listByWorkspace(workspaceId: string): Promise<readonly AgentSession[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM agent_sessions WHERE workspace_id = ? ORDER BY created_at ASC')
        .all(workspaceId) as unknown as AgentSessionRow[]
      return rows.map(agentSessionOf)
    })
  }

  async listByAgent(agentId: string): Promise<readonly AgentSession[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM agent_sessions WHERE agent_id = ? ORDER BY created_at ASC')
      .all(agentId) as unknown as AgentSessionRow[]
    return rows.map(agentSessionOf)
  
    })}

  async listBySandbox(sandboxName: string): Promise<readonly AgentSession[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM agent_sessions WHERE sandbox_name = ? ORDER BY created_at ASC')
      .all(sandboxName) as unknown as AgentSessionRow[]
    return rows.map(agentSessionOf)
  
    })}

  async summarizeByTopic(): Promise<readonly { topicId: string; sessions: number; agents: number }[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare(`
      SELECT topic_id, COUNT(*) AS sessions, COUNT(DISTINCT agent_id) AS agents
      FROM agent_sessions
      WHERE topic_id IS NOT NULL
      GROUP BY topic_id
    `).all() as unknown as { topic_id: string; sessions: number; agents: number }[]
    return rows.map(row => ({ topicId: row.topic_id, sessions: row.sessions, agents: row.agents }))
  
    })}

  async save(session: AgentSession): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO agent_sessions (
        id, topic_id, workspace_id, agent_id, adapter_id, sandbox_name, workspace_key,
        external_session_id, state, last_task_id, last_activity_at,
        created_at, updated_at, metadata_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        topic_id = excluded.topic_id,
        workspace_id = excluded.workspace_id,
        agent_id = excluded.agent_id,
        adapter_id = excluded.adapter_id,
        sandbox_name = excluded.sandbox_name,
        workspace_key = excluded.workspace_key,
        external_session_id = excluded.external_session_id,
        state = excluded.state,
        last_task_id = excluded.last_task_id,
        last_activity_at = excluded.last_activity_at,
        updated_at = excluded.updated_at,
        metadata_json = excluded.metadata_json
    `).run(
      session.id,
      session.topicId ?? null,
      session.workspaceId ?? null,
      session.agentId,
      session.adapterId,
      session.sandboxName ?? null,
      session.workspaceKey,
      session.externalSessionId ?? null,
      session.state,
      session.lastTaskId ?? null,
      session.lastActivityAt ?? null,
      session.createdAt,
      session.updatedAt,
      session.metadata === undefined ? null : JSON.stringify(session.metadata),
    )
  
    })}
}
