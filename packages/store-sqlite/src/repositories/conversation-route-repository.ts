/** SQLite-backed active Agent route for external conversations. */

import type { DatabaseSync } from 'node:sqlite'
import type { ConversationRoute, ConversationRouteRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'

interface ConversationRouteRow {
  connector_id: string
  conversation_key: string
  topic_id: string | null
  workspace_id: string | null
  active_agent_id: string
  active_agent_session_id: string | null
  selected_by_kind: 'user' | 'system' | 'policy'
  selected_by_id: string | null
  updated_at: number
}

function routeOf(row: ConversationRouteRow): ConversationRoute {
  return {
    ...(row.connector_id === '' ? {} : { connectorId: row.connector_id }),
    conversationKey: row.conversation_key,
    ...(row.topic_id === null ? {} : { topicId: row.topic_id }),
    ...(row.workspace_id === null ? {} : { workspaceId: row.workspace_id }),
    activeAgentId: row.active_agent_id,
    ...(row.active_agent_session_id === null ? {} : { activeAgentSessionId: row.active_agent_session_id }),
    selectedBy: {
      kind: row.selected_by_kind,
      ...(row.selected_by_id === null ? {} : { id: row.selected_by_id }),
    },
    updatedAt: row.updated_at,
  }
}

export class SqliteConversationRouteRepository implements ConversationRouteRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(connectorId: string | undefined, conversationKey: string): Promise<ConversationRoute | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(`
        SELECT * FROM conversation_routes
        WHERE connector_id = ? AND conversation_key = ?
      `).get(connectorId?.trim() ?? '', conversationKey) as ConversationRouteRow | undefined
      return row === undefined ? undefined : routeOf(row)
    })
  }

  async listAll(): Promise<readonly ConversationRoute[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM conversation_routes
        ORDER BY updated_at DESC, connector_id ASC, conversation_key ASC
      `).all() as unknown as ConversationRouteRow[]
      return rows.map(routeOf)
    })
  }

  async listByTopic(topicId: string): Promise<readonly ConversationRoute[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM conversation_routes
        WHERE topic_id = ?
        ORDER BY updated_at DESC, connector_id ASC, conversation_key ASC
      `).all(topicId) as unknown as ConversationRouteRow[]
      return rows.map(routeOf)
    })
  }

  async save(route: ConversationRoute): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO conversation_routes (
          connector_id, conversation_key, topic_id, workspace_id, active_agent_id,
          active_agent_session_id, selected_by_kind, selected_by_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(connector_id, conversation_key) DO UPDATE SET
          topic_id = excluded.topic_id,
          workspace_id = excluded.workspace_id,
          active_agent_id = excluded.active_agent_id,
          active_agent_session_id = excluded.active_agent_session_id,
          selected_by_kind = excluded.selected_by_kind,
          selected_by_id = excluded.selected_by_id,
          updated_at = excluded.updated_at
      `).run(
        route.connectorId?.trim() ?? '',
        route.conversationKey,
        route.topicId ?? null,
        route.workspaceId ?? null,
        route.activeAgentId,
        route.activeAgentSessionId ?? null,
        route.selectedBy.kind,
        route.selectedBy.id ?? null,
        route.updatedAt,
      )
    })
  }
}
