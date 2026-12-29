/** SQLite-backed implementation of SHE core repositories and event store. */

import { chmodSync, mkdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AgentGroupRepository,
  AgentRegistration,
  AgentRegistrationRepository,
  AgentRunRepository,
  AgentSession,
  AgentSessionRepository,
  AgentSessionPreferenceRepository,
  CommunicationRepository,
  Artifact,
  ArtifactRepository,
  ConversationBinding,
  ConversationBindingRepository,
  ConversationEntryRouteRepository,
  ConversationRoute,
  ConversationRouteRepository,
  UserAgentGrantRepository,
  DomainAggregateType,
  EventPage,
  EventStore,
  EventStoreBounds,
  LeaseRepository,
  SheDomainEvent,
  StoredEvent,
  Task,
  ProposalTaskLinkRepository,
  TaskExecutionGrantRepository,
  TaskPriority,
  TaskProposalRepository,
  TaskRepository,
  TaskRequestStore,
  TaskRisk,
  TaskStatus,
  TaskWaitRepository,
  TaskLease,
  TeamFederationLinkRepository,
  TeamLeadGrantRepository,
  Schedule,
  ScheduleRepository,
  SchedulerLease,
  SchedulerLeaseRepository,
  ScheduleRun,
  ScheduleRunRepository,
  Topic,
  TopicAgentSessionPreferenceRepository,
  TopicRepository,
  TopicStatus,
  UnitOfWork,
  WorkTaskRepository,
  WorkerDataLeaseRepository,
  WorkerGrantRepository,
  WorkspaceRepository,
} from '@she/core'
import { eventCursor, parseEventCursor } from '@she/core'
import { SQLITE_STORE_MIGRATIONS } from './schema.js'
import { SqliteDatabaseExecutor, type SqliteDatabaseExecutorOptions } from './executor.js'
import {
  SqliteAgentGroupRepository,
  SqliteAgentRegistrationRepository,
  SqliteAgentRunRepository,
  SqliteAgentSessionRepository,
  SqliteAgentSessionPreferenceRepository,
  SqliteArtifactRepository,
  SqliteCommunicationRepository,
  SqliteConversationBindingRepository,
  SqliteConversationRouteRepository,
  SqliteConversationEntryRouteRepository,
  SqliteUserAgentGrantRepository,
  SqliteEventStore,
  SqliteLeaseRepository,
  SqliteScheduleRepository,
  SqliteScheduleRunRepository,
  SqliteSchedulerLeaseRepository,
  SqliteProposalTaskLinkRepository,
  SqliteTaskExecutionGrantRepository,
  SqliteTaskProposalRepository,
  SqliteTaskRepository,
  SqliteTaskRequestStore,
  SqliteTaskWaitRepository,
  SqliteWorkTaskRepository,
  SqliteTeamFederationLinkRepository,
  SqliteTeamLeadGrantRepository,
  SqliteTopicAgentSessionPreferenceRepository,
  SqliteTopicRepository,
  SqliteWorkerDataLeaseRepository,
  SqliteWorkerGrantRepository,
  SqliteWorkspaceRepository,
} from './repositories/index.js'

type SqlValue = string | number | null

interface MigrationRow {
  version: number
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
      if (migration.sql.trim() !== '') db.exec(migration.sql)
      migration.apply?.(db)
      db.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, Date.now())
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

/**
 * SQLite-backed store.
 *
 * Opening the store applies idempotent schema migrations. Call `close()` before
 * reopening the same file in tests or service shutdown paths.
 */
export class SqliteStore implements UnitOfWork {
  readonly topics: TopicRepository
  readonly workspaces: WorkspaceRepository
  readonly conversationBindings: ConversationBindingRepository
  readonly conversationRoutes: ConversationRouteRepository
  readonly conversationEntryRoutes: ConversationEntryRouteRepository
  readonly userAgentGrants: UserAgentGrantRepository
  readonly agentGroups: AgentGroupRepository
  readonly workerGrants: WorkerGrantRepository
  readonly teamFederationLinks: TeamFederationLinkRepository
  readonly teamLeadGrants: TeamLeadGrantRepository
  readonly workerDataLeases: WorkerDataLeaseRepository
  readonly agentRegistrations: AgentRegistrationRepository
  readonly agentSessions: AgentSessionRepository
  readonly agentSessionPreferences: AgentSessionPreferenceRepository
  readonly agentRuns: AgentRunRepository
  readonly topicSessionPreferences: TopicAgentSessionPreferenceRepository
  readonly communications: CommunicationRepository
  readonly tasks: TaskRepository
  readonly artifacts: ArtifactRepository
  readonly leases: LeaseRepository
  readonly schedules: ScheduleRepository
  readonly scheduleRuns: ScheduleRunRepository
  readonly schedulerLeases: SchedulerLeaseRepository
  readonly requests: TaskRequestStore
  readonly proposals: TaskProposalRepository
  readonly workTasks: WorkTaskRepository
  readonly proposalTaskLinks: ProposalTaskLinkRepository
  readonly taskExecutionGrants: TaskExecutionGrantRepository
  readonly taskWaits: TaskWaitRepository
  readonly events: EventStore

  private readonly executor: SqliteDatabaseExecutor

  private constructor(private readonly db: DatabaseSync, executorOptions: SqliteDatabaseExecutorOptions = {}) {
    this.executor = new SqliteDatabaseExecutor(db, executorOptions)
    this.topics = new SqliteTopicRepository(this.executor)
    this.workspaces = new SqliteWorkspaceRepository(this.executor)
    this.conversationBindings = new SqliteConversationBindingRepository(this.executor)
    this.conversationRoutes = new SqliteConversationRouteRepository(this.executor)
    this.conversationEntryRoutes = new SqliteConversationEntryRouteRepository(this.executor)
    this.userAgentGrants = new SqliteUserAgentGrantRepository(this.executor)
    this.agentGroups = new SqliteAgentGroupRepository(this.executor)
    this.workerGrants = new SqliteWorkerGrantRepository(this.executor)
    this.teamFederationLinks = new SqliteTeamFederationLinkRepository(this.executor)
    this.teamLeadGrants = new SqliteTeamLeadGrantRepository(this.executor)
    this.workerDataLeases = new SqliteWorkerDataLeaseRepository(this.executor)
    this.agentRegistrations = new SqliteAgentRegistrationRepository(this.executor)
    this.agentSessions = new SqliteAgentSessionRepository(this.executor)
    this.agentSessionPreferences = new SqliteAgentSessionPreferenceRepository(this.executor)
    this.agentRuns = new SqliteAgentRunRepository(this.executor)
    this.topicSessionPreferences = new SqliteTopicAgentSessionPreferenceRepository(this.executor)
    this.communications = new SqliteCommunicationRepository(this.executor)
    this.tasks = new SqliteTaskRepository(this.executor)
    this.artifacts = new SqliteArtifactRepository(this.executor)
    this.leases = new SqliteLeaseRepository(this.executor)
    this.schedules = new SqliteScheduleRepository(this.executor)
    this.scheduleRuns = new SqliteScheduleRunRepository(this.executor)
    this.schedulerLeases = new SqliteSchedulerLeaseRepository(this.executor)
    this.requests = new SqliteTaskRequestStore(this.executor)
    this.proposals = new SqliteTaskProposalRepository(this.executor)
    this.workTasks = new SqliteWorkTaskRepository(this.executor)
    this.proposalTaskLinks = new SqliteProposalTaskLinkRepository(this.executor)
    this.taskExecutionGrants = new SqliteTaskExecutionGrantRepository(this.executor)
    this.taskWaits = new SqliteTaskWaitRepository(this.executor)
    this.events = new SqliteEventStore(this.executor)
  }

  /** Execute multiple repository operations atomically on this store. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    return await this.executor.transaction(fn)
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return await this.executor.transaction(fn)
  }

  static open(path: string, executorOptions: SqliteDatabaseExecutorOptions = {}): SqliteStore {
    if (path.trim() === '') throw new Error('SQLite store path must not be empty')
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(path)
    if (path !== ':memory:') chmodSync(path, 0o600)
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('PRAGMA busy_timeout = 5000')
    if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
    applyMigrations(db)
    return new SqliteStore(db, executorOptions)
  }

  /** Create a consistent SQLite backup using VACUUM INTO. */
  async backupTo(path: string): Promise<{ readonly path: string; readonly bytes: number; readonly createdAt: number }> {
    const target = resolve(path)
    if (target.trim() === '' || !isAbsolute(target)) throw new Error('backup path must be absolute')
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    return await this.executor.write(async () => {
      this.db.prepare('VACUUM INTO ?').run(target)
      chmodSync(target, 0o600)
      return { path: target, bytes: statSync(target).size, createdAt: Date.now() }
    })
  }

  transactionStats(): {
    readonly total: number
    readonly committed: number
    readonly rolledBack: number
    readonly slow: number
    readonly maxDurationMs: number
    readonly lastSlowAt?: number
  } {
    return this.executor.transactionStats()
  }

  /** Read-only referential integrity diagnostics for orphaned aggregate rows. */
  integrityReport(): {
    readonly ok: boolean
    readonly checkedAt: number
    readonly issues: readonly { readonly check: string; readonly count: number; readonly detail: string }[]
  } {
    const checks: readonly { readonly check: string; readonly sql: string; readonly detail: string }[] = [
      { check: 'tasks.topic_id', sql: 'SELECT COUNT(*) AS count FROM tasks t LEFT JOIN topics p ON p.id = t.topic_id WHERE p.id IS NULL', detail: 'tasks reference a missing topic' },
      { check: 'tasks.workspace_id', sql: 'SELECT COUNT(*) AS count FROM tasks t LEFT JOIN workspaces w ON w.id = t.workspace_id WHERE t.workspace_id IS NOT NULL AND w.id IS NULL', detail: 'tasks reference a missing workspace' },
      { check: 'agent_sessions.workspace_id', sql: 'SELECT COUNT(*) AS count FROM agent_sessions s LEFT JOIN workspaces w ON w.id = s.workspace_id WHERE s.workspace_id IS NOT NULL AND w.id IS NULL', detail: 'agent sessions reference a missing workspace' },
      { check: 'agent_sessions.topic_id', sql: 'SELECT COUNT(*) AS count FROM agent_sessions s LEFT JOIN topics p ON p.id = s.topic_id WHERE p.id IS NULL', detail: 'agent sessions reference a missing topic' },
      { check: 'topic_agent_session_preferences.session', sql: 'SELECT COUNT(*) AS count FROM topic_agent_session_preferences pref LEFT JOIN agent_sessions s ON s.id = pref.session_id AND s.topic_id = pref.topic_id AND s.agent_id = pref.agent_id WHERE s.id IS NULL', detail: 'topic session preferences reference an invalid topic/agent/session' },
      { check: 'conversation_bindings.topic_id', sql: 'SELECT COUNT(*) AS count FROM conversation_bindings b LEFT JOIN topics p ON p.id = b.topic_id WHERE p.id IS NULL', detail: 'conversation bindings reference a missing topic' },
      { check: 'conversation_routes.topic_id', sql: 'SELECT COUNT(*) AS count FROM conversation_routes r LEFT JOIN topics p ON p.id = r.topic_id WHERE p.id IS NULL', detail: 'conversation routes reference a missing topic' },
      { check: 'conversation_routes.session', sql: 'SELECT COUNT(*) AS count FROM conversation_routes r LEFT JOIN agent_sessions s ON s.id = r.active_agent_session_id AND s.agent_id = r.active_agent_id AND (r.workspace_id IS NULL OR s.workspace_id IS NULL OR s.workspace_id = r.workspace_id) WHERE r.active_agent_session_id IS NOT NULL AND s.id IS NULL', detail: 'conversation routes reference an invalid agent session' },
      { check: 'schedules.topic_id', sql: 'SELECT COUNT(*) AS count FROM schedules s LEFT JOIN topics p ON p.id = s.topic_id WHERE p.id IS NULL', detail: 'schedules reference a missing topic' },
      { check: 'schedule_runs.schedule_id', sql: 'SELECT COUNT(*) AS count FROM schedule_runs r LEFT JOIN schedules s ON s.id = r.schedule_id WHERE s.id IS NULL', detail: 'schedule runs reference a missing schedule' },
      { check: 'artifacts.task_id', sql: 'SELECT COUNT(*) AS count FROM artifacts a LEFT JOIN tasks t ON t.id = a.task_id WHERE t.id IS NULL', detail: 'artifacts reference a missing task' },
      { check: 'leases.task_id', sql: 'SELECT COUNT(*) AS count FROM leases l LEFT JOIN tasks t ON t.id = l.task_id WHERE t.id IS NULL', detail: 'leases reference a missing task' },
      { check: 'task_waits.task_id', sql: 'SELECT COUNT(*) AS count FROM task_waits w LEFT JOIN tasks t ON t.id = w.task_id WHERE t.id IS NULL', detail: 'task waits reference a missing task' },
    ]
    const issues = checks.map(item => {
      const row = this.db.prepare(item.sql).get() as { count: number }
      return { check: item.check, count: row.count, detail: item.detail }
    }).filter(item => item.count > 0)
    return { ok: issues.length === 0, checkedAt: Date.now(), issues }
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
