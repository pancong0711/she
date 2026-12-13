/** SQLite SHE-owned conversation entry route implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { ConversationEntryRoute, ConversationEntryRouteRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'

interface ConversationEntryRouteRow {
  id: string
  connector_id: string
  platform_user_id: string
  conversation_id: string
  entry_agent_id: string
  mode: string
  topic_id: string | null
  created_at: number
  updated_at: number
}

function routeOf(row: ConversationEntryRouteRow): ConversationEntryRoute {
  return {
    id: row.id,
    schema: 1,
    connectorId: row.connector_id,
    platformUserId: row.platform_user_id,
    conversationId: row.conversation_id,
    entryAgentId: row.entry_agent_id,
    mode: row.mode === 'team-coordinator' ? 'team-coordinator' : 'direct',
    ...(row.topic_id === null ? {} : { topicId: row.topic_id }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class SqliteConversationEntryRouteRepository implements ConversationEntryRouteRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<ConversationEntryRoute | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM conversation_entry_routes WHERE id = ?').get(id) as ConversationEntryRouteRow | undefined
      return row === undefined ? undefined : routeOf(row)
    })
  }

  async find(connectorId: string, platformUserId: string, conversationId: string): Promise<ConversationEntryRoute | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(
        'SELECT * FROM conversation_entry_routes WHERE connector_id = ? AND platform_user_id = ? AND conversation_id = ?',
      ).get(connectorId, platformUserId, conversationId) as ConversationEntryRouteRow | undefined
      return row === undefined ? undefined : routeOf(row)
    })
  }

  async listAll(): Promise<readonly ConversationEntryRoute[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM conversation_entry_routes ORDER BY updated_at DESC').all() as unknown as ConversationEntryRouteRow[]
      return rows.map(routeOf)
    })
  }

  async listByConnector(connectorId: string): Promise<readonly ConversationEntryRoute[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT * FROM conversation_entry_routes WHERE connector_id = ? ORDER BY updated_at DESC',
      ).all(connectorId) as unknown as ConversationEntryRouteRow[]
      return rows.map(routeOf)
    })
  }

  async save(route: ConversationEntryRoute): Promise<void> {
    return await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO conversation_entry_routes (
          id, connector_id, platform_user_id, conversation_id, entry_agent_id,
          mode, topic_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          connector_id = excluded.connector_id,
          platform_user_id = excluded.platform_user_id,
          conversation_id = excluded.conversation_id,
          entry_agent_id = excluded.entry_agent_id,
          mode = excluded.mode,
          topic_id = excluded.topic_id,
          updated_at = excluded.updated_at
      `).run(
        route.id,
        route.connectorId,
        route.platformUserId,
        route.conversationId,
        route.entryAgentId,
        route.mode,
        route.topicId ?? null,
        route.createdAt,
        route.updatedAt,
      )
    })
  }

  async delete(id: string): Promise<boolean> {
    return await this.executor.write(async () => {
      const result = this.db.prepare('DELETE FROM conversation_entry_routes WHERE id = ?').run(id)
      return Number(result.changes) > 0
    })
  }
}
