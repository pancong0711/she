/** SQLite repository for the durable Communication Log. */

import type { DatabaseSync } from 'node:sqlite'
import type {
  CommunicationMessage,
  CommunicationPayload,
  CommunicationRepository,
  CommunicationListQuery,
  TaskReportKind,
} from '@she/core'
import type { AttachmentRef } from '@she/protocol'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson, type SqlValue } from './support.js'

interface CommunicationRow {
  id: string
  schema: number
  kind: string
  delivery_class: string
  owner_id: string | null
  tenant_id: string | null
  sender_agent_id: string | null
  sender_session_id: string | null
  sender_role: string
  sender_principal_id: string | null
  sender_group_id: string | null
  recipient_agent_id: string | null
  recipient_session_id: string | null
  recipient_role: string
  recipient_group_id: string | null
  topic_id: string | null
  task_id: string | null
  thread_id: string | null
  parent_message_id: string | null
  idempotency_key: string
  priority: string
  payload_json: string
  attachment_refs_json: string
  wake: number | null
  reply_expected: number | null
  batchable: number | null
  created_at: number
  expires_at: number | null
  state: string
  attempt: number
  last_error: string | null
  claimed_at: number | null
  delivered_at: number | null
  acked_at: number | null
}

function messageOf(row: CommunicationRow): CommunicationMessage {
  const payload = parseJson(row.payload_json) as CommunicationPayload
  const refs = parseJson(row.attachment_refs_json) as readonly AttachmentRef[]
  return {
    id: row.id,
    schema: 1,
    kind: row.kind as CommunicationMessage['kind'],
    deliveryClass: row.delivery_class as CommunicationMessage['deliveryClass'],
    ...(row.owner_id === null ? {} : { ownerId: row.owner_id }),
    ...(row.tenant_id === null ? {} : { tenantId: row.tenant_id }),
    sender: {
      ...(row.sender_agent_id === null ? {} : { agentId: row.sender_agent_id }),
      ...(row.sender_session_id === null ? {} : { sessionId: row.sender_session_id }),
      role: row.sender_role as CommunicationMessage['sender']['role'],
      ...(row.sender_principal_id === null ? {} : { principalId: row.sender_principal_id }),
      ...(row.sender_group_id === null ? {} : { groupId: row.sender_group_id }),
    },
    recipient: {
      ...(row.recipient_agent_id === null ? {} : { agentId: row.recipient_agent_id }),
      ...(row.recipient_session_id === null ? {} : { sessionId: row.recipient_session_id }),
      role: row.recipient_role as CommunicationMessage['recipient']['role'],
      ...(row.recipient_group_id === null ? {} : { groupId: row.recipient_group_id }),
    },
    correlation: {
      ...(row.topic_id === null ? {} : { topicId: row.topic_id }),
      ...(row.task_id === null ? {} : { taskId: row.task_id }),
      ...(row.thread_id === null ? {} : { threadId: row.thread_id }),
      ...(row.parent_message_id === null ? {} : { parentMessageId: row.parent_message_id }),
    },
    idempotencyKey: row.idempotency_key,
    priority: row.priority as CommunicationMessage['priority'],
    payload,
    ...(refs.length === 0 ? {} : { attachmentRefs: refs }),
    ...(row.wake === null ? {} : { wake: row.wake === 1 }),
    ...(row.reply_expected === null ? {} : { replyExpected: row.reply_expected === 1 }),
    ...(row.batchable === null ? {} : { batchable: row.batchable === 1 }),
    createdAt: row.created_at,
    ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
    state: row.state as CommunicationMessage['state'],
    attempt: row.attempt,
    ...(row.last_error === null ? {} : { lastError: row.last_error }),
    ...(row.claimed_at === null ? {} : { claimedAt: row.claimed_at }),
    ...(row.delivered_at === null ? {} : { deliveredAt: row.delivered_at }),
    ...(row.acked_at === null ? {} : { ackedAt: row.acked_at }),
  }
}

export class SqliteCommunicationRepository implements CommunicationRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<CommunicationMessage | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM communication_messages WHERE id = ?').get(id) as CommunicationRow | undefined
      return row === undefined ? undefined : messageOf(row)
    })
  }

  async findByIdempotencyKey(key: string): Promise<CommunicationMessage | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM communication_messages WHERE idempotency_key = ?').get(key) as CommunicationRow | undefined
      return row === undefined ? undefined : messageOf(row)
    })
  }

  async list(query: CommunicationListQuery): Promise<readonly CommunicationMessage[]> {
    return await this.executor.read(async () => {
      const clauses: string[] = []
      const params: SqlValue[] = []
      if (query.recipientAgentId !== undefined) { clauses.push('recipient_agent_id = ?'); params.push(query.recipientAgentId) }
      if (query.senderAgentId !== undefined) { clauses.push('sender_agent_id = ?'); params.push(query.senderAgentId) }
      if (query.recipientGroupId !== undefined) { clauses.push('recipient_group_id = ?'); params.push(query.recipientGroupId) }
      if (query.taskId !== undefined) { clauses.push('task_id = ?'); params.push(query.taskId) }
      if (query.topicId !== undefined) { clauses.push('topic_id = ?'); params.push(query.topicId) }
      if (query.threadId !== undefined) { clauses.push('thread_id = ?'); params.push(query.threadId) }
      if (query.state !== undefined) { clauses.push('state = ?'); params.push(query.state) }
      if (query.deliveryClass !== undefined) { clauses.push('delivery_class = ?'); params.push(query.deliveryClass) }
      const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
      const rows = this.db.prepare(`SELECT * FROM communication_messages ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all(...params, query.limit, query.offset ?? 0) as unknown as CommunicationRow[]
      return rows.map(messageOf)
    })
  }

  async claimQueued(recipientAgentId: string, limit: number, at: number, deliveryClass?: CommunicationMessage['deliveryClass']): Promise<readonly CommunicationMessage[]> {
    return await this.executor.write(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM communication_messages
        WHERE recipient_agent_id = ? AND state = 'queued'
          AND (? IS NULL OR delivery_class = ?)
        ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, created_at ASC, id ASC
        LIMIT ?
      `).all(recipientAgentId, deliveryClass ?? null, deliveryClass ?? null, limit) as unknown as CommunicationRow[]
      if (rows.length === 0) return []
      const ids = rows.map(row => row.id)
      const placeholders = ids.map(() => '?').join(', ')
      this.db.prepare(`UPDATE communication_messages SET state = 'claimed', attempt = attempt + 1, claimed_at = ? WHERE id IN (${placeholders})`)
        .run(at, ...ids)
      const updated = this.db.prepare(`SELECT * FROM communication_messages WHERE id IN (${placeholders})`).all(...ids) as unknown as CommunicationRow[]
      return updated.map(messageOf)
    })
  }

  async heartbeatClaim(messageId: string, at: number): Promise<boolean> {
    return await this.executor.write(async () => {
      const result = this.db.prepare(`
        UPDATE communication_messages SET claimed_at = ?
        WHERE id = ? AND state = 'claimed'
      `).run(at, messageId)
      return Number(result.changes) === 1
    })
  }

  async requeueStaleClaims(olderThan: number, at: number): Promise<readonly CommunicationMessage[]> {
    return await this.executor.write(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM communication_messages
        WHERE state = 'claimed' AND claimed_at IS NOT NULL AND claimed_at < ?
        ORDER BY claimed_at ASC
      `).all(olderThan) as unknown as CommunicationRow[]
      if (rows.length === 0) return []
      const ids = rows.map(row => row.id)
      const placeholders = ids.map(() => '?').join(', ')
      this.db.prepare(`
        UPDATE communication_messages
        SET state = 'queued', claimed_at = NULL, last_error = 'claim timeout'
        WHERE id IN (${placeholders})
      `).run(...ids)
      const updated = this.db.prepare(`SELECT * FROM communication_messages WHERE id IN (${placeholders})`).all(...ids) as unknown as CommunicationRow[]
      return updated.map(messageOf)
    })
  }

  async save(message: CommunicationMessage): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO communication_messages (
          id, schema, kind, delivery_class, owner_id, tenant_id,
          sender_agent_id, sender_session_id, sender_role, sender_principal_id, sender_group_id,
          recipient_agent_id, recipient_session_id, recipient_role, recipient_group_id,
          topic_id, task_id, thread_id, parent_message_id,
          idempotency_key, priority, payload_json, attachment_refs_json,
          wake, reply_expected, batchable,
          created_at, expires_at, state, attempt, last_error, claimed_at, delivered_at, acked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          delivery_class = excluded.delivery_class,
          owner_id = excluded.owner_id,
          tenant_id = excluded.tenant_id,
          sender_agent_id = excluded.sender_agent_id,
          sender_session_id = excluded.sender_session_id,
          sender_role = excluded.sender_role,
          sender_principal_id = excluded.sender_principal_id,
          sender_group_id = excluded.sender_group_id,
          recipient_agent_id = excluded.recipient_agent_id,
          recipient_session_id = excluded.recipient_session_id,
          recipient_role = excluded.recipient_role,
          recipient_group_id = excluded.recipient_group_id,
          topic_id = excluded.topic_id,
          task_id = excluded.task_id,
          thread_id = excluded.thread_id,
          parent_message_id = excluded.parent_message_id,
          priority = excluded.priority,
          payload_json = excluded.payload_json,
          attachment_refs_json = excluded.attachment_refs_json,
          wake = excluded.wake,
          reply_expected = excluded.reply_expected,
          batchable = excluded.batchable,
          expires_at = excluded.expires_at,
          state = excluded.state,
          attempt = excluded.attempt,
          last_error = excluded.last_error,
          claimed_at = excluded.claimed_at,
          delivered_at = excluded.delivered_at,
          acked_at = excluded.acked_at
      `).run(
        message.id, message.schema, message.kind, message.deliveryClass, message.ownerId ?? null, message.tenantId ?? null,
        message.sender.agentId ?? null, message.sender.sessionId ?? null, message.sender.role, message.sender.principalId ?? null, message.sender.groupId ?? null,
        message.recipient.agentId ?? null, message.recipient.sessionId ?? null, message.recipient.role, message.recipient.groupId ?? null,
        message.correlation.topicId ?? null, message.correlation.taskId ?? null, message.correlation.threadId ?? null, message.correlation.parentMessageId ?? null,
        message.idempotencyKey, message.priority, JSON.stringify(message.payload), JSON.stringify(message.attachmentRefs ?? []),
        message.wake === undefined ? null : message.wake ? 1 : 0,
        message.replyExpected === undefined ? null : message.replyExpected ? 1 : 0,
        message.batchable === undefined ? null : message.batchable ? 1 : 0,
        message.createdAt, message.expiresAt ?? null, message.state, message.attempt, message.lastError ?? null, message.claimedAt ?? null, message.deliveredAt ?? null, message.ackedAt ?? null,
      )
    })
  }
}

export type { TaskReportKind }
