/** SQLite Schedule, occurrence and scheduler lease repositories. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type {
  Schedule,
  ScheduleRepository,
  SchedulerLease,
  SchedulerLeaseRepository,
  ScheduleRun,
  ScheduleRunRepository,
  TaskPriority,
  TaskRisk,
} from '@she/core'
import type { SqlValue } from './support.js'

interface ScheduleRow {
  id: string
  topic_id: string | null
  workspace_id: string | null
  team_group_id: string | null
  title: string
  request_text: string
  status: string
  trigger_kind: string
  cron_expression: string | null
  timezone: string | null
  interval_ms: number | null
  run_at: number | null
  start_at: number | null
  missed_run_policy: string
  agent_id: string | null
  agent_session_id: string | null
  session_mode: string
  priority: string
  risk: string
  next_run_at: number | null
  last_run_at: number | null
  last_task_id: string | null
  last_error: string | null
  created_at: number
  updated_at: number
  completed_at: number | null
}

interface ScheduleRunRow {
  id: string
  schedule_id: string
  scheduled_for: number
  cause: string
  status: string
  task_id: string | null
  error: string | null
  created_at: number
  updated_at: number
}

interface SchedulerLeaseRow {
  id: string
  owner_id: string
  acquired_at: number
  heartbeat_at: number
  expires_at: number
  ttl_ms: number
}

function scheduleOf(row: ScheduleRow): Schedule {
  const trigger = row.trigger_kind === 'once'
    ? { type: 'once' as const, at: row.run_at ?? 0 }
    : row.trigger_kind === 'interval'
      ? {
          type: 'interval' as const,
          everyMs: row.interval_ms ?? 0,
          ...(row.start_at === null ? {} : { startAt: row.start_at }),
        }
      : {
          type: 'cron' as const,
          expression: row.cron_expression ?? '',
          timezone: row.timezone ?? 'UTC',
        }
  return {
    id: row.id,
    ...(row.topic_id === null ? {} : { topicId: row.topic_id }),
    ...(row.workspace_id === null ? {} : { workspaceId: row.workspace_id }),
    ...(row.team_group_id === null ? {} : { teamGroupId: row.team_group_id }),
    title: row.title,
    request: row.request_text,
    status: row.status as Schedule['status'],
    trigger,
    missedRunPolicy: row.missed_run_policy as Schedule['missedRunPolicy'],
    ...(row.agent_id === null ? {} : { agentId: row.agent_id }),
    ...(row.agent_session_id === null ? {} : { agentSessionId: row.agent_session_id }),
    sessionMode: row.session_mode as Schedule['sessionMode'],
    priority: row.priority as TaskPriority,
    risk: row.risk as TaskRisk,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastTaskId: row.last_task_id,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  }
}

function scheduleRunOf(row: ScheduleRunRow): ScheduleRun {
  return {
    id: row.id,
    scheduleId: row.schedule_id,
    scheduledFor: row.scheduled_for,
    cause: row.cause as ScheduleRun['cause'],
    status: row.status as ScheduleRun['status'],
    taskId: row.task_id,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function schedulerLeaseOf(row: SchedulerLeaseRow): SchedulerLease {
  return {
    id: row.id,
    ownerId: row.owner_id,
    acquiredAt: row.acquired_at,
    heartbeatAt: row.heartbeat_at,
    expiresAt: row.expires_at,
    ttlMs: row.ttl_ms,
  }
}

export class SqliteScheduleRepository implements ScheduleRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<Schedule | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(id) as ScheduleRow | undefined
    return row === undefined ? undefined : scheduleOf(row)
  
    })}

  async listByTopic(topicId: string): Promise<readonly Schedule[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM schedules WHERE topic_id = ? ORDER BY created_at ASC')
      .all(topicId) as unknown as ScheduleRow[]
    return rows.map(scheduleOf)
  
    })}

  async listAll(): Promise<readonly Schedule[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM schedules ORDER BY created_at ASC, id ASC')
      .all() as unknown as ScheduleRow[]
    return rows.map(scheduleOf)
  
    })}

  async listPage(query: { readonly topicId?: string; readonly workspaceId?: string; readonly teamGroupId?: string; readonly status?: Schedule['status']; readonly limit: number; readonly offset: number }): Promise<readonly Schedule[]> {
    return await this.executor.read(async () => {
    const clauses: string[] = []
    const params: SqlValue[] = []
    if (query.topicId !== undefined) { clauses.push('topic_id = ?'); params.push(query.topicId) }
    if (query.workspaceId !== undefined) { clauses.push('workspace_id = ?'); params.push(query.workspaceId) }
    if (query.teamGroupId !== undefined) { clauses.push('team_group_id = ?'); params.push(query.teamGroupId) }
    if (query.status !== undefined) { clauses.push('status = ?'); params.push(query.status) }
    const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
    const rows = this.db.prepare(
      `SELECT * FROM schedules ${where} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
    ).all(...params, query.limit, query.offset) as unknown as ScheduleRow[]
    return rows.map(scheduleOf)
  
    })}

  async listDue(at: number): Promise<readonly Schedule[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare(
      "SELECT * FROM schedules WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC, id ASC",
    ).all(at) as unknown as ScheduleRow[]
    return rows.map(scheduleOf)
  
    })}

  async save(schedule: Schedule): Promise<void> {
    return await this.executor.write(async () => {
    const trigger = schedule.trigger
    this.db.prepare(`
      INSERT INTO schedules (
        id, topic_id, workspace_id, team_group_id, title, request_text, status, trigger_kind, cron_expression,
        timezone, interval_ms, run_at, start_at, missed_run_policy, agent_id,
        agent_session_id, session_mode, priority, risk, next_run_at, last_run_at,
        last_task_id, last_error, created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        topic_id = excluded.topic_id,
        workspace_id = excluded.workspace_id,
        team_group_id = excluded.team_group_id,
        title = excluded.title,
        request_text = excluded.request_text,
        status = excluded.status,
        trigger_kind = excluded.trigger_kind,
        cron_expression = excluded.cron_expression,
        timezone = excluded.timezone,
        interval_ms = excluded.interval_ms,
        run_at = excluded.run_at,
        start_at = excluded.start_at,
        missed_run_policy = excluded.missed_run_policy,
        agent_id = excluded.agent_id,
        agent_session_id = excluded.agent_session_id,
        session_mode = excluded.session_mode,
        priority = excluded.priority,
        risk = excluded.risk,
        next_run_at = excluded.next_run_at,
        last_run_at = excluded.last_run_at,
        last_task_id = excluded.last_task_id,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at,
        completed_at = excluded.completed_at
    `).run(
      schedule.id,
      schedule.topicId ?? null,
      schedule.workspaceId ?? null,
      schedule.teamGroupId ?? null,
      schedule.title,
      schedule.request,
      schedule.status,
      trigger.type,
      trigger.type === 'cron' ? trigger.expression : null,
      trigger.type === 'cron' ? trigger.timezone : null,
      trigger.type === 'interval' ? trigger.everyMs : null,
      trigger.type === 'once' ? trigger.at : null,
      trigger.type === 'interval' ? trigger.startAt ?? null : null,
      schedule.missedRunPolicy,
      schedule.agentId ?? null,
      schedule.agentSessionId ?? null,
      schedule.sessionMode,
      schedule.priority,
      schedule.risk,
      schedule.nextRunAt,
      schedule.lastRunAt,
      schedule.lastTaskId,
      schedule.lastError,
      schedule.createdAt,
      schedule.updatedAt,
      schedule.completedAt,
    )
  
    })}
}

export class SqliteScheduleRunRepository implements ScheduleRunRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<ScheduleRun | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(id) as ScheduleRunRow | undefined
    return row === undefined ? undefined : scheduleRunOf(row)
  
    })}

  async findByOccurrence(scheduleId: string, scheduledFor: number): Promise<ScheduleRun | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare(
      'SELECT * FROM schedule_runs WHERE schedule_id = ? AND scheduled_for = ?',
    ).get(scheduleId, scheduledFor) as ScheduleRunRow | undefined
    return row === undefined ? undefined : scheduleRunOf(row)
  
    })}

  async listBySchedule(scheduleId: string, limit = 100): Promise<readonly ScheduleRun[]> {
    return await this.executor.read(async () => {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid schedule run limit: ${limit}`)
    const rows = this.db.prepare(
      'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY scheduled_for DESC, created_at DESC LIMIT ?',
    ).all(scheduleId, limit) as unknown as ScheduleRunRow[]
    return rows.map(scheduleRunOf)
  
    })}

  async claim(run: ScheduleRun): Promise<{ readonly run: ScheduleRun; readonly created: boolean }> {
    return await this.executor.write(async () => {
    const result = this.db.prepare(`
      INSERT INTO schedule_runs (
        id, schedule_id, scheduled_for, cause, status, task_id, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(schedule_id, scheduled_for) DO NOTHING
    `).run(
      run.id,
      run.scheduleId,
      run.scheduledFor,
      run.cause,
      run.status,
      run.taskId,
      run.error,
      run.createdAt,
      run.updatedAt,
    )
    const stored = await this.findByOccurrence(run.scheduleId, run.scheduledFor)
    if (stored === undefined) throw new Error(`failed to claim schedule run for ${run.scheduleId}@${run.scheduledFor}`)
    return { run: stored, created: Number(result.changes) > 0 }
  
    })}

  async save(run: ScheduleRun): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO schedule_runs (
        id, schedule_id, scheduled_for, cause, status, task_id, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        cause = excluded.cause,
        status = excluded.status,
        task_id = excluded.task_id,
        error = excluded.error,
        updated_at = excluded.updated_at
    `).run(
      run.id,
      run.scheduleId,
      run.scheduledFor,
      run.cause,
      run.status,
      run.taskId,
      run.error,
      run.createdAt,
      run.updatedAt,
    )
  
    })}
}

export class SqliteSchedulerLeaseRepository implements SchedulerLeaseRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<SchedulerLease | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM scheduler_leases WHERE id = ?').get(id) as SchedulerLeaseRow | undefined
    return row === undefined ? undefined : schedulerLeaseOf(row)
  
    })}

  async tryAcquire(lease: SchedulerLease, at: number): Promise<boolean> {
    return await this.executor.write(async () => {
      const ownsTransaction = !this.executor.inTransaction()
      if (ownsTransaction) this.db.exec('BEGIN IMMEDIATE')
      try {
        const current = this.db.prepare('SELECT * FROM scheduler_leases WHERE id = ?').get(lease.id) as SchedulerLeaseRow | undefined
        if (current !== undefined && current.owner_id !== lease.ownerId && current.expires_at > at) {
          if (ownsTransaction) this.db.exec('COMMIT')
          return false
        }
        this.db.prepare(`
          INSERT INTO scheduler_leases (id, owner_id, acquired_at, heartbeat_at, expires_at, ttl_ms)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            owner_id = excluded.owner_id,
            acquired_at = CASE WHEN scheduler_leases.owner_id = excluded.owner_id THEN scheduler_leases.acquired_at ELSE excluded.acquired_at END,
            heartbeat_at = excluded.heartbeat_at,
            expires_at = excluded.expires_at,
            ttl_ms = excluded.ttl_ms
        `).run(
          lease.id,
          lease.ownerId,
          lease.acquiredAt,
          lease.heartbeatAt,
          lease.expiresAt,
          lease.ttlMs,
        )
        if (ownsTransaction) this.db.exec('COMMIT')
        return true
      } catch (error) {
        if (ownsTransaction) this.db.exec('ROLLBACK')
        throw error
      }
    })
  }

  async delete(id: string): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare('DELETE FROM scheduler_leases WHERE id = ?').run(id)
  
    })}
}
