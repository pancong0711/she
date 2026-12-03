/** SQLite conversation-binding implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { ConversationBinding, ConversationBindingRepository } from '@she/core'

interface ConversationBindingRow {
  id: string
  topic_id: string
  conversation_key: string
  channel: string
  connector_id: string | null
  external_chat_id: string | null
  external_thread_id: string | null
  display_name: string | null
  active: number
  created_at: number
  last_seen_at: number
}

function bindingOf(row: ConversationBindingRow): ConversationBinding {
  return {
    id: row.id,
    topicId: row.topic_id,
    conversationKey: row.conversation_key,
    channel: row.channel,
    ...(row.connector_id === null ? {} : { connectorId: row.connector_id }),
    ...(row.external_chat_id === null ? {} : { externalChatId: row.external_chat_id }),
    ...(row.external_thread_id === null ? {} : { externalThreadId: row.external_thread_id }),
    ...(row.display_name === null ? {} : { displayName: row.display_name }),
    active: row.active === 1,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
  }
}

export class SqliteConversationBindingRepository implements ConversationBindingRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<ConversationBinding | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM conversation_bindings WHERE id = ?').get(id) as ConversationBindingRow | undefined
    return row === undefined ? undefined : bindingOf(row)
  
    })}

  async findActiveByConversation(conversationKey: string): Promise<ConversationBinding | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare(
      'SELECT * FROM conversation_bindings WHERE conversation_key = ? AND active = 1 ORDER BY created_at DESC LIMIT 1',
    ).get(conversationKey) as ConversationBindingRow | undefined
    return row === undefined ? undefined : bindingOf(row)
  
    })}

  async listByTopic(topicId: string): Promise<readonly ConversationBinding[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare(
      'SELECT * FROM conversation_bindings WHERE topic_id = ? ORDER BY created_at ASC',
    ).all(topicId) as unknown as ConversationBindingRow[]
    return rows.map(bindingOf)
  
    })}

  async save(binding: ConversationBinding): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO conversation_bindings (
        id, topic_id, conversation_key, channel, connector_id, external_chat_id,
        external_thread_id, display_name, active, created_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        topic_id = excluded.topic_id,
        conversation_key = excluded.conversation_key,
        channel = excluded.channel,
        connector_id = excluded.connector_id,
        external_chat_id = excluded.external_chat_id,
        external_thread_id = excluded.external_thread_id,
        display_name = excluded.display_name,
        active = excluded.active,
        last_seen_at = excluded.last_seen_at
    `).run(
      binding.id,
      binding.topicId,
      binding.conversationKey,
      binding.channel,
      binding.connectorId ?? null,
      binding.externalChatId ?? null,
      binding.externalThreadId ?? null,
      binding.displayName ?? null,
      binding.active ? 1 : 0,
      binding.createdAt,
      binding.lastSeenAt,
    )
  
    })}
}
