/** SQLite topic implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { Topic, TopicRepository, TopicStatus } from '@she/core'
import { parseJson } from './support.js'

interface TopicRow {
  id: string
  conversation_key: string
  title: string
  status: string
  created_at: number
  updated_at: number
  last_active_at: number
  description: string | null
  default_agent_id: string | null
  tags_json: string | null
}

function topicOf(row: TopicRow): Topic {
  return {
    id: row.id,
    conversationKey: row.conversation_key,
    title: row.title,
    status: row.status as TopicStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActiveAt: row.last_active_at,
    ...(row.description === null ? {} : { description: row.description }),
    ...(row.default_agent_id === null ? {} : { defaultAgentId: row.default_agent_id }),
    ...(row.tags_json === null ? {} : { tags: parseJson<readonly string[]>(row.tags_json) }),
  }
}

export class SqliteTopicRepository implements TopicRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<Topic | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM topics WHERE id = ?').get(id) as TopicRow | undefined
    return row === undefined ? undefined : topicOf(row)
  
    })}

  async findActiveByConversation(conversationKey: string): Promise<Topic | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare(
      "SELECT * FROM topics WHERE conversation_key = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1",
    ).get(conversationKey) as TopicRow | undefined
    return row === undefined ? undefined : topicOf(row)
  
    })}

  async listByConversation(conversationKey: string): Promise<readonly Topic[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare(
      'SELECT * FROM topics WHERE conversation_key = ? ORDER BY created_at ASC',
    ).all(conversationKey) as unknown as TopicRow[]
    return rows.map(topicOf)
  
    })}

  async listActive(): Promise<readonly Topic[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare("SELECT * FROM topics WHERE status = 'active' ORDER BY last_active_at DESC, id ASC")
        .all() as unknown as TopicRow[]
      return rows.map(topicOf)
    })
  }

  async listAll(): Promise<readonly Topic[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM topics ORDER BY created_at ASC').all() as unknown as TopicRow[]
    return rows.map(topicOf)
  
    })}

  async save(topic: Topic): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO topics (
        id, conversation_key, title, status,
        created_at, updated_at, last_active_at,
        description, default_agent_id, tags_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        conversation_key = excluded.conversation_key,
        title = excluded.title,
        status = excluded.status,
        updated_at = excluded.updated_at,
        last_active_at = excluded.last_active_at,
        description = excluded.description,
        default_agent_id = excluded.default_agent_id,
        tags_json = excluded.tags_json
    `).run(
      topic.id,
      topic.conversationKey,
      topic.title,
      topic.status,
      topic.createdAt,
      topic.updatedAt,
      topic.lastActiveAt,
      topic.description ?? null,
      topic.defaultAgentId ?? null,
      topic.tags === undefined ? null : JSON.stringify(topic.tags),
    )
  
    })}
}
