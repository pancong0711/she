/** SQLite-backed implementation of SHE core repositories and event store. */

import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AgentRegistration,
  AgentRegistrationRepository,
  AgentSession,
  AgentSessionRepository,
  Artifact,
  ArtifactRepository,
  ConversationBinding,
  ConversationBindingRepository,
  DomainAggregateType,
  EventPage,
  EventStore,
  EventStoreBounds,
  LeaseRepository,
  SheDomainEvent,
  StoredEvent,
  Task,
  TaskPriority,
  TaskRepository,
  TaskRequestStore,
  TaskRisk,
  TaskStatus,
  TaskLease,
  Topic,
  TopicConcurrencyPolicy,
  TopicRepository,
  TopicStatus,
} from '@she/core'
import { eventCursor, parseEventCursor } from '@she/core'
import { SQLITE_STORE_MIGRATIONS } from './schema.js'

type SqlValue = string | number | null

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

interface TaskRow {
  id: string
  topic_id: string
  seq: number
  status: string
  priority: string
  risk: string
  request_hash: string
  request_excerpt: string
  idempotency_key: string | null
  attachments_json: string
  agent_session_id: string | null
  sandbox_name: string | null
  report_artifact_id: string | null
  error_json: string | null
  created_at: number
  updated_at: number
  started_at: number | null
  finished_at: number | null
  agent_id: string | null
  schedule_id: string | null
  parent_task_id: string | null
  lane_key: string | null
  session_mode: string | null
}

interface ConversationBindingRow {
  id: string
  topic_id: string
  conversation_key: string
  channel: string
  external_chat_id: string | null
  external_thread_id: string | null
  display_name: string | null
  active: number
  created_at: number
  last_seen_at: number
}

interface AgentRegistrationRow {
  id: string
  display_name: string
  kind: string
  adapter_id: string
  runtime: string
  endpoint: string | null
  sandbox_name: string | null
  workspace_key: string | null
  credential_ref: string | null
  capabilities_json: string
  health: string
  enabled: number
  version: string | null
  detail: string | null
  metadata_json: string | null
  created_at: number
  updated_at: number
  last_checked_at: number | null
  last_seen_at: number | null
}

interface AgentSessionRow {
  id: string
  topic_id: string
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

interface ArtifactRow {
  id: string
  task_id: string
  kind: string
  file_name: string
  bytes: number
  sha256: string
  storage_ref: string
  created_at: number
}

interface LeaseRow {
  id: string
  task_id: string
  topic_id: string
  owner_id: string
  acquired_at: number
  heartbeat_at: number
  expires_at: number
  ttl_ms: number
}

interface EventRow {
  sequence: number
  event_id: string
  cursor: string
  aggregate_type: string
  aggregate_id: string
  type: string
  occurred_at: number
  idempotency_key: string | null
  payload_json: string
}

interface MigrationRow {
  version: number
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T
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

function bindingOf(row: ConversationBindingRow): ConversationBinding {
  return {
    id: row.id,
    topicId: row.topic_id,
    conversationKey: row.conversation_key,
    channel: row.channel,
    ...(row.external_chat_id === null ? {} : { externalChatId: row.external_chat_id }),
    ...(row.external_thread_id === null ? {} : { externalThreadId: row.external_thread_id }),
    ...(row.display_name === null ? {} : { displayName: row.display_name }),
    active: row.active === 1,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
  }
}

function agentRegistrationOf(row: AgentRegistrationRow): AgentRegistration {
  return {
    id: row.id,
    displayName: row.display_name,
    kind: row.kind,
    adapterId: row.adapter_id,
    runtime: row.runtime as AgentRegistration['runtime'],
    ...(row.endpoint === null ? {} : { endpoint: row.endpoint }),
    ...(row.sandbox_name === null ? {} : { sandboxName: row.sandbox_name }),
    ...(row.workspace_key === null ? {} : { workspaceKey: row.workspace_key }),
    ...(row.credential_ref === null ? {} : { credentialRef: row.credential_ref }),
    capabilities: parseJson<readonly string[]>(row.capabilities_json),
    health: row.health as AgentRegistration['health'],
    enabled: row.enabled === 1,
    ...(row.version === null ? {} : { version: row.version }),
    ...(row.detail === null ? {} : { detail: row.detail }),
    ...(row.metadata_json === null ? {} : { metadata: parseJson<Readonly<Record<string, string>>>(row.metadata_json) }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_checked_at === null ? {} : { lastCheckedAt: row.last_checked_at }),
    ...(row.last_seen_at === null ? {} : { lastSeenAt: row.last_seen_at }),
  }
}

function agentSessionOf(row: AgentSessionRow): AgentSession {
  return {
    id: row.id,
    topicId: row.topic_id,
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

function taskOf(row: TaskRow): Task {
  return {
    id: row.id,
    topicId: row.topic_id,
    seq: row.seq,
    status: row.status as TaskStatus,
    priority: row.priority as TaskPriority,
    risk: row.risk as TaskRisk,
    requestHash: row.request_hash,
    requestExcerpt: row.request_excerpt,
    idempotencyKey: row.idempotency_key,
    attachments: parseJson(row.attachments_json),
    agentSessionId: row.agent_session_id,
    sandboxName: row.sandbox_name,
    reportArtifactId: row.report_artifact_id,
    error: row.error_json === null ? null : parseJson(row.error_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    ...(row.agent_id === null ? {} : { agentId: row.agent_id }),
    ...(row.schedule_id === null ? {} : { scheduleId: row.schedule_id }),
    ...(row.parent_task_id === null ? {} : { parentTaskId: row.parent_task_id }),
    ...(row.lane_key === null ? {} : { laneKey: row.lane_key }),
    ...(row.session_mode === null ? {} : { sessionMode: row.session_mode as NonNullable<Task['sessionMode']> }),
  }
}

function artifactOf(row: ArtifactRow): Artifact {
  return {
    id: row.id,
    taskId: row.task_id,
    kind: row.kind as Artifact['kind'],
    fileName: row.file_name,
    bytes: row.bytes,
    sha256: row.sha256,
    storageRef: row.storage_ref,
    createdAt: row.created_at,
  }
}

function leaseOf(row: LeaseRow): TaskLease {
  return {
    id: row.id,
    taskId: row.task_id,
    topicId: row.topic_id,
    ownerId: row.owner_id,
    acquiredAt: row.acquired_at,
    heartbeatAt: row.heartbeat_at,
    expiresAt: row.expires_at,
    ttlMs: row.ttl_ms,
  }
}

function eventOf(row: EventRow): StoredEvent<SheDomainEvent> {
  return {
    cursor: row.cursor,
    sequence: row.sequence,
    event: {
      eventId: row.event_id,
      aggregateType: row.aggregate_type as DomainAggregateType,
      aggregateId: row.aggregate_id,
      type: row.type,
      occurredAt: row.occurred_at,
      ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
      payload: parseJson(row.payload_json),
    } as SheDomainEvent,
  }
}

function applyMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `)
  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as unknown as MigrationRow[])
      .map(row => row.version),
  )
  for (const migration of SQLITE_STORE_MIGRATIONS) {
    if (applied.has(migration.version)) continue
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(migration.sql)
      db.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, Date.now())
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

class SqliteTopicRepository implements TopicRepository {
  constructor(private readonly db: DatabaseSync) {}

  async get(id: string): Promise<Topic | undefined> {
    const row = this.db.prepare('SELECT * FROM topics WHERE id = ?').get(id) as TopicRow | undefined
    return row === undefined ? undefined : topicOf(row)
  }

  async findActiveByConversation(conversationKey: string): Promise<Topic | undefined> {
    const row = this.db.prepare(
      "SELECT * FROM topics WHERE conversation_key = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1",
    ).get(conversationKey) as TopicRow | undefined
    return row === undefined ? undefined : topicOf(row)
  }

  async listByConversation(conversationKey: string): Promise<readonly Topic[]> {
    const rows = this.db.prepare(
      'SELECT * FROM topics WHERE conversation_key = ? ORDER BY created_at ASC',
    ).all(conversationKey) as unknown as TopicRow[]
    return rows.map(topicOf)
  }

  async listAll(): Promise<readonly Topic[]> {
    const rows = this.db.prepare('SELECT * FROM topics ORDER BY created_at ASC').all() as unknown as TopicRow[]
    return rows.map(topicOf)
  }

  async nextDisplayNo(conversationKey: string): Promise<string> {
    const row = this.db.prepare(
      'SELECT COALESCE(MAX(CAST(display_no AS INTEGER)), 0) + 1 AS next FROM topics WHERE conversation_key = ?',
    ).get(conversationKey) as { next: number }
    return String(row.next)
  }

  async save(topic: Topic): Promise<void> {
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
  }
}

class SqliteConversationBindingRepository implements ConversationBindingRepository {
  constructor(private readonly db: DatabaseSync) {}

  async get(id: string): Promise<ConversationBinding | undefined> {
    const row = this.db.prepare('SELECT * FROM conversation_bindings WHERE id = ?').get(id) as ConversationBindingRow | undefined
    return row === undefined ? undefined : bindingOf(row)
  }

  async findActiveByConversation(conversationKey: string): Promise<ConversationBinding | undefined> {
    const row = this.db.prepare(
      'SELECT * FROM conversation_bindings WHERE conversation_key = ? AND active = 1 ORDER BY created_at DESC LIMIT 1',
    ).get(conversationKey) as ConversationBindingRow | undefined
    return row === undefined ? undefined : bindingOf(row)
  }

  async listByTopic(topicId: string): Promise<readonly ConversationBinding[]> {
    const rows = this.db.prepare(
      'SELECT * FROM conversation_bindings WHERE topic_id = ? ORDER BY created_at ASC',
    ).all(topicId) as unknown as ConversationBindingRow[]
    return rows.map(bindingOf)
  }

  async save(binding: ConversationBinding): Promise<void> {
    this.db.prepare(`
      INSERT INTO conversation_bindings (
        id, topic_id, conversation_key, channel, external_chat_id,
        external_thread_id, display_name, active, created_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        topic_id = excluded.topic_id,
        conversation_key = excluded.conversation_key,
        channel = excluded.channel,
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
      binding.externalChatId ?? null,
      binding.externalThreadId ?? null,
      binding.displayName ?? null,
      binding.active ? 1 : 0,
      binding.createdAt,
      binding.lastSeenAt,
    )
  }
}

class SqliteAgentRegistrationRepository implements AgentRegistrationRepository {
  constructor(private readonly db: DatabaseSync) {}

  async get(id: string): Promise<AgentRegistration | undefined> {
    const row = this.db.prepare('SELECT * FROM agent_registrations WHERE id = ?').get(id) as AgentRegistrationRow | undefined
    return row === undefined ? undefined : agentRegistrationOf(row)
  }

  async findBySandbox(sandboxName: string): Promise<AgentRegistration | undefined> {
    const row = this.db.prepare('SELECT * FROM agent_registrations WHERE sandbox_name = ?').get(sandboxName) as AgentRegistrationRow | undefined
    return row === undefined ? undefined : agentRegistrationOf(row)
  }

  async listAll(): Promise<readonly AgentRegistration[]> {
    const rows = this.db.prepare('SELECT * FROM agent_registrations ORDER BY runtime ASC, created_at ASC')
      .all() as unknown as AgentRegistrationRow[]
    return rows.map(agentRegistrationOf)
  }

  async save(registration: AgentRegistration): Promise<void> {
    this.db.prepare(`
      INSERT INTO agent_registrations (
        id, display_name, kind, adapter_id, runtime, endpoint, sandbox_name,
        workspace_key, credential_ref, capabilities_json, health, enabled,
        version, detail, metadata_json, created_at, updated_at, last_checked_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        display_name = excluded.display_name,
        kind = excluded.kind,
        adapter_id = excluded.adapter_id,
        runtime = excluded.runtime,
        endpoint = excluded.endpoint,
        sandbox_name = excluded.sandbox_name,
        workspace_key = excluded.workspace_key,
        credential_ref = excluded.credential_ref,
        capabilities_json = excluded.capabilities_json,
        health = excluded.health,
        enabled = excluded.enabled,
        version = excluded.version,
        detail = excluded.detail,
        metadata_json = excluded.metadata_json,
        updated_at = excluded.updated_at,
        last_checked_at = excluded.last_checked_at,
        last_seen_at = excluded.last_seen_at
    `).run(
      registration.id,
      registration.displayName,
      registration.kind,
      registration.adapterId,
      registration.runtime,
      registration.endpoint ?? null,
      registration.sandboxName ?? null,
      registration.workspaceKey ?? null,
      registration.credentialRef ?? null,
      JSON.stringify(registration.capabilities),
      registration.health,
      registration.enabled ? 1 : 0,
      registration.version ?? null,
      registration.detail ?? null,
      registration.metadata === undefined ? null : JSON.stringify(registration.metadata),
      registration.createdAt,
      registration.updatedAt,
      registration.lastCheckedAt ?? null,
      registration.lastSeenAt ?? null,
    )
  }
}

class SqliteAgentSessionRepository implements AgentSessionRepository {
  constructor(private readonly db: DatabaseSync) {}

  async get(id: string): Promise<AgentSession | undefined> {
    const row = this.db.prepare('SELECT * FROM agent_sessions WHERE id = ?').get(id) as AgentSessionRow | undefined
    return row === undefined ? undefined : agentSessionOf(row)
  }

  async listByTopic(topicId: string): Promise<readonly AgentSession[]> {
    const rows = this.db.prepare('SELECT * FROM agent_sessions WHERE topic_id = ? ORDER BY created_at ASC')
      .all(topicId) as unknown as AgentSessionRow[]
    return rows.map(agentSessionOf)
  }

  async listByAgent(agentId: string): Promise<readonly AgentSession[]> {
    const rows = this.db.prepare('SELECT * FROM agent_sessions WHERE agent_id = ? ORDER BY created_at ASC')
      .all(agentId) as unknown as AgentSessionRow[]
    return rows.map(agentSessionOf)
  }

  async listBySandbox(sandboxName: string): Promise<readonly AgentSession[]> {
    const rows = this.db.prepare('SELECT * FROM agent_sessions WHERE sandbox_name = ? ORDER BY created_at ASC')
      .all(sandboxName) as unknown as AgentSessionRow[]
    return rows.map(agentSessionOf)
  }

  async save(session: AgentSession): Promise<void> {
    this.db.prepare(`
      INSERT INTO agent_sessions (
        id, topic_id, agent_id, adapter_id, sandbox_name, workspace_key,
        external_session_id, state, last_task_id, last_activity_at,
        created_at, updated_at, metadata_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        topic_id = excluded.topic_id,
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
      session.topicId,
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
  }
}

class SqliteTaskRepository implements TaskRepository {
  constructor(private readonly db: DatabaseSync) {}

  async get(id: string): Promise<Task | undefined> {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined
    return row === undefined ? undefined : taskOf(row)
  }

  async findByIdempotencyKey(key: string): Promise<Task | undefined> {
    const row = this.db.prepare('SELECT * FROM tasks WHERE idempotency_key = ?').get(key) as TaskRow | undefined
    return row === undefined ? undefined : taskOf(row)
  }

  async listByTopic(topicId: string): Promise<readonly Task[]> {
    const rows = this.db.prepare('SELECT * FROM tasks WHERE topic_id = ? ORDER BY seq ASC')
      .all(topicId) as unknown as TaskRow[]
    return rows.map(taskOf)
  }

  async listAll(): Promise<readonly Task[]> {
    const rows = this.db.prepare('SELECT * FROM tasks ORDER BY created_at ASC, topic_id ASC, seq ASC')
      .all() as unknown as TaskRow[]
    return rows.map(taskOf)
  }

  async nextSeq(topicId: string): Promise<number> {
    const row = this.db.prepare(
      'SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM tasks WHERE topic_id = ?',
    ).get(topicId) as { next: number }
    return row.next
  }

  async save(task: Task): Promise<void> {
    this.db.prepare(`
      INSERT INTO tasks (
        id, topic_id, seq, status, priority, risk, request_hash, request_excerpt,
        idempotency_key, attachments_json, agent_session_id, sandbox_name,
        report_artifact_id, error_json, created_at, updated_at, started_at, finished_at,
        agent_id, schedule_id, parent_task_id, lane_key, session_mode
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        priority = excluded.priority,
        risk = excluded.risk,
        attachments_json = excluded.attachments_json,
        agent_session_id = excluded.agent_session_id,
        sandbox_name = excluded.sandbox_name,
        report_artifact_id = excluded.report_artifact_id,
        error_json = excluded.error_json,
        updated_at = excluded.updated_at,
        started_at = excluded.started_at,
        finished_at = excluded.finished_at,
        agent_id = excluded.agent_id,
        schedule_id = excluded.schedule_id,
        parent_task_id = excluded.parent_task_id,
        lane_key = excluded.lane_key,
        session_mode = excluded.session_mode
    `).run(
      task.id,
      task.topicId,
      task.seq,
      task.status,
      task.priority,
      task.risk,
      task.requestHash,
      task.requestExcerpt,
      task.idempotencyKey,
      JSON.stringify(task.attachments),
      task.agentSessionId,
      task.sandboxName,
      task.reportArtifactId,
      task.error === null ? null : JSON.stringify(task.error),
      task.createdAt,
      task.updatedAt,
      task.startedAt,
      task.finishedAt,
      task.agentId ?? null,
      task.scheduleId ?? null,
      task.parentTaskId ?? null,
      task.laneKey ?? null,
      task.sessionMode ?? null,
    )
  }
}

class SqliteArtifactRepository implements ArtifactRepository {
  constructor(private readonly db: DatabaseSync) {}

  async get(id: string): Promise<Artifact | undefined> {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id) as ArtifactRow | undefined
    return row === undefined ? undefined : artifactOf(row)
  }

  async listByTask(taskId: string): Promise<readonly Artifact[]> {
    const rows = this.db.prepare('SELECT * FROM artifacts WHERE task_id = ? ORDER BY created_at ASC')
      .all(taskId) as unknown as ArtifactRow[]
    return rows.map(artifactOf)
  }

  async save(artifact: Artifact): Promise<void> {
    this.db.prepare(`
      INSERT INTO artifacts (
        id, task_id, kind, file_name, bytes, sha256, storage_ref, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        file_name = excluded.file_name,
        bytes = excluded.bytes,
        sha256 = excluded.sha256,
        storage_ref = excluded.storage_ref
    `).run(
      artifact.id,
      artifact.taskId,
      artifact.kind,
      artifact.fileName,
      artifact.bytes,
      artifact.sha256,
      artifact.storageRef,
      artifact.createdAt,
    )
  }
}

class SqliteLeaseRepository implements LeaseRepository {
  constructor(private readonly db: DatabaseSync) {}

  async get(id: string): Promise<TaskLease | undefined> {
    const row = this.db.prepare('SELECT * FROM leases WHERE id = ?').get(id) as LeaseRow | undefined
    return row === undefined ? undefined : leaseOf(row)
  }

  async findByTaskId(taskId: string): Promise<TaskLease | undefined> {
    const row = this.db.prepare('SELECT * FROM leases WHERE task_id = ?').get(taskId) as LeaseRow | undefined
    return row === undefined ? undefined : leaseOf(row)
  }

  async listExpired(at: number): Promise<readonly TaskLease[]> {
    const rows = this.db.prepare('SELECT * FROM leases WHERE expires_at <= ? ORDER BY expires_at ASC')
      .all(at) as unknown as LeaseRow[]
    return rows.map(leaseOf)
  }

  async save(lease: TaskLease): Promise<void> {
    this.db.prepare(`
      INSERT INTO leases (
        id, task_id, topic_id, owner_id, acquired_at, heartbeat_at, expires_at, ttl_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        owner_id = excluded.owner_id,
        heartbeat_at = excluded.heartbeat_at,
        expires_at = excluded.expires_at,
        ttl_ms = excluded.ttl_ms
    `).run(
      lease.id,
      lease.taskId,
      lease.topicId,
      lease.ownerId,
      lease.acquiredAt,
      lease.heartbeatAt,
      lease.expiresAt,
      lease.ttlMs,
    )
  }

  async delete(id: string): Promise<void> {
    this.db.prepare('DELETE FROM leases WHERE id = ?').run(id)
  }
}

class SqliteTaskRequestStore implements TaskRequestStore {
  constructor(private readonly db: DatabaseSync) {}

  async put(taskId: string, request: string): Promise<void> {
    this.db.prepare(`
      INSERT INTO task_requests (task_id, request_text, created_at)
      VALUES (?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET
        request_text = excluded.request_text,
        created_at = excluded.created_at
    `).run(taskId, request, Date.now())
  }

  async get(taskId: string): Promise<string | undefined> {
    const row = this.db.prepare('SELECT request_text FROM task_requests WHERE task_id = ?')
      .get(taskId) as { request_text: string } | undefined
    return row?.request_text
  }

  async delete(taskId: string): Promise<void> {
    this.db.prepare('DELETE FROM task_requests WHERE task_id = ?').run(taskId)
  }
}

class SqliteEventStore implements EventStore {
  constructor(private readonly db: DatabaseSync) {}

  async append(events: readonly SheDomainEvent[]): Promise<readonly StoredEvent<SheDomainEvent>[]> {
    if (events.length === 0) return []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const stored: StoredEvent<SheDomainEvent>[] = []
      for (const event of events) {
        const existing = this.db.prepare('SELECT * FROM events WHERE event_id = ?')
          .get(event.eventId) as EventRow | undefined
        if (existing !== undefined) {
          stored.push(eventOf(existing))
          continue
        }
        const next = this.db.prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM events')
          .get() as { next: number }
        const cursor = eventCursor(next.next)
        this.db.prepare(`
          INSERT INTO events (
            sequence, event_id, cursor, aggregate_type, aggregate_id, type,
            occurred_at, idempotency_key, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          next.next,
          event.eventId,
          cursor,
          event.aggregateType,
          event.aggregateId,
          event.type,
          event.occurredAt,
          event.idempotencyKey ?? null,
          JSON.stringify(event.payload),
        )
        stored.push({
          sequence: next.next,
          cursor,
          event,
        })
      }
      this.db.exec('COMMIT')
      return stored
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async readAfter(cursor: string | null, limit = 100): Promise<EventPage> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
    const after = cursor === null ? 0 : parseEventCursor(cursor)
    const rows = this.db.prepare(
      'SELECT * FROM events WHERE sequence > ? ORDER BY sequence ASC LIMIT ?',
    ).all(after, limit + 1) as unknown as EventRow[]
    const page = rows.slice(0, limit).map(eventOf)
    const last = page.at(-1)
    return {
      events: page,
      nextCursor: last?.cursor ?? cursor,
      hasMore: rows.length > limit,
    }
  }

  async listByAggregate(aggregateType: string, aggregateId: string, limit = 200): Promise<readonly StoredEvent<SheDomainEvent>[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
    const rows = this.db.prepare(
      'SELECT * FROM events WHERE aggregate_type = ? AND aggregate_id = ? ORDER BY sequence ASC LIMIT ?',
    ).all(aggregateType, aggregateId, limit) as unknown as EventRow[]
    return rows.map(eventOf)
  }

  async bounds(): Promise<EventStoreBounds> {
    const row = this.db.prepare(`
      SELECT
        MIN(sequence) AS oldest_sequence,
        MAX(sequence) AS newest_sequence,
        COUNT(*) AS count,
        (SELECT occurred_at FROM events ORDER BY sequence ASC LIMIT 1) AS oldest_occurred_at
      FROM events
    `).get() as { oldest_sequence: number | null; newest_sequence: number | null; count: number; oldest_occurred_at: number | null }
    return {
      oldestSequence: row.oldest_sequence,
      newestSequence: row.newest_sequence,
      oldestOccurredAt: row.oldest_occurred_at,
      count: row.count,
    }
  }

  async pruneBefore(sequence: number): Promise<number> {
    const result = this.db.prepare('DELETE FROM events WHERE sequence < ?').run(sequence)
    return Number(result.changes)
  }
}

/**
 * SQLite-backed store.
 *
 * Opening the store applies idempotent schema migrations. Call `close()` before
 * reopening the same file in tests or service shutdown paths.
 */
export class SqliteStore {
  readonly topics: TopicRepository
  readonly conversationBindings: ConversationBindingRepository
  readonly agentRegistrations: AgentRegistrationRepository
  readonly agentSessions: AgentSessionRepository
  readonly tasks: TaskRepository
  readonly artifacts: ArtifactRepository
  readonly leases: LeaseRepository
  readonly requests: TaskRequestStore
  readonly events: EventStore

  private constructor(private readonly db: DatabaseSync) {
    this.topics = new SqliteTopicRepository(db)
    this.conversationBindings = new SqliteConversationBindingRepository(db)
    this.agentRegistrations = new SqliteAgentRegistrationRepository(db)
    this.agentSessions = new SqliteAgentSessionRepository(db)
    this.tasks = new SqliteTaskRepository(db)
    this.artifacts = new SqliteArtifactRepository(db)
    this.leases = new SqliteLeaseRepository(db)
    this.requests = new SqliteTaskRequestStore(db)
    this.events = new SqliteEventStore(db)
  }

  static open(path: string): SqliteStore {
    if (path.trim() === '') throw new Error('SQLite store path must not be empty')
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(path)
    if (path !== ':memory:') chmodSync(path, 0o600)
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('PRAGMA busy_timeout = 5000')
    if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
    applyMigrations(db)
    return new SqliteStore(db)
  }

  /** Number of applied schema migrations, useful for `she doctor`. */
  schemaVersion(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as { count: number }
    return row.count
  }

  close(): void {
    this.db.close()
  }
}

export type SqlValueExport = SqlValue
