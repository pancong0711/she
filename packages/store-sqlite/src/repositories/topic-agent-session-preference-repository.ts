/** SQLite preferred-session routing metadata for Topic + Agent pairs. */

import type { DatabaseSync } from 'node:sqlite'
import type { TopicAgentSessionPreference, TopicAgentSessionPreferenceRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'

interface PreferenceRow {
  topic_id: string
  agent_id: string
  session_id: string
  updated_at: number
}

function preferenceOf(row: PreferenceRow): TopicAgentSessionPreference {
  return {
    topicId: row.topic_id,
    agentId: row.agent_id,
    sessionId: row.session_id,
    updatedAt: row.updated_at,
  }
}

export class SqliteTopicAgentSessionPreferenceRepository implements TopicAgentSessionPreferenceRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(topicId: string, agentId: string): Promise<TopicAgentSessionPreference | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(`
        SELECT * FROM topic_agent_session_preferences
        WHERE topic_id = ? AND agent_id = ?
      `).get(topicId, agentId) as PreferenceRow | undefined
      return row === undefined ? undefined : preferenceOf(row)
    })
  }

  async listByTopic(topicId: string): Promise<readonly TopicAgentSessionPreference[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM topic_agent_session_preferences
        WHERE topic_id = ?
        ORDER BY agent_id ASC
      `).all(topicId) as unknown as PreferenceRow[]
      return rows.map(preferenceOf)
    })
  }

  async save(preference: TopicAgentSessionPreference): Promise<void> {
    return await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO topic_agent_session_preferences (topic_id, agent_id, session_id, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(topic_id, agent_id) DO UPDATE SET
          session_id = excluded.session_id,
          updated_at = excluded.updated_at
      `).run(preference.topicId, preference.agentId, preference.sessionId, preference.updatedAt)
    })
  }

  async delete(topicId: string, agentId: string): Promise<void> {
    return await this.executor.write(async () => {
      this.db.prepare(`
        DELETE FROM topic_agent_session_preferences
        WHERE topic_id = ? AND agent_id = ?
      `).run(topicId, agentId)
    })
  }
}
