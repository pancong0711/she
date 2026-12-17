/** SQLite topic implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { Topic, TopicConcurrencyPolicy, TopicRepository, TopicStatus } from '@she/core'
import { parseJson } from './support.js'

interface TopicRow {
  id: string
  conversation_key: string
  display_no: string | null
  title: string
  workspace_key: string
  status: string
  active_task_id: string | null
  created_at: number
  updated_at: number
  last_active_at: number
  description: string | null
  default_agent_id: string | null
  concurrency_policy: string | null
  tags_json: string | null
}

function topicOf(row: TopicRow): Topic {
  return {
    id: row.id,
    conversationKey: row.conversation_key,
    displayNo: row.display_no,
    title: row.title,
    workspaceKey: row.workspace_key,
    status: row.status as TopicStatus,
    activeTaskId: row.active_task_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActiveAt: row.last_active_at,
    ...(row.description === null ? {} : { description: row.description }),
    ...(row.default_agent_id === null ? {} : { defaultAgentId: row.default_agent_id }),
    ...(row.concurrency_policy === null ? {} : { concurrencyPolicy: row.concurrency_policy as TopicConcurrencyPolicy }),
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

  async nextDisplayNo(conversationKey: string): Promise<string> {
    return await this.executor.read(async () => {
    const row = this.db.prepare(
      'SELECT COALESCE(MAX(CAST(display_no AS INTEGER)), 0) + 1 AS next FROM topics WHERE conversation_key = ?',
    ).get(conversationKey) as { next: number }
    return String(row.next)
  
    })}

  async save(topic: Topic): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO topics (
        id, conversation_key, display_no, title, workspace_key, status,
        active_task_id, created_at, updated_at, last_active_at,
        description, default_agent_id, concurrency_policy, tags_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        conversation_key = excluded.conversation_key,
        display_no = excluded.display_no,
        title = excluded.title,
        workspace_key = excluded.workspace_key,
        status = excluded.status,
        active_task_id = excluded.active_task_id,
        updated_at = excluded.updated_at,
        last_active_at = excluded.last_active_at,
        description = excluded.description,
        default_agent_id = excluded.default_agent_id,
        concurrency_policy = excluded.concurrency_policy,
        tags_json = excluded.tags_json
    `).run(
      topic.id,
      topic.conversationKey,
      topic.displayNo,
      topic.title,
      topic.workspaceKey,
      topic.status,
      topic.activeTaskId,
      topic.createdAt,
      topic.updatedAt,
      topic.lastActiveAt,
      topic.description ?? null,
      topic.defaultAgentId ?? null,
      topic.concurrencyPolicy ?? null,
      topic.tags === undefined ? null : JSON.stringify(topic.tags),
    )
  
    })}
}
