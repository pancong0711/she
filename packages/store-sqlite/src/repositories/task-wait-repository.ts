/** SQLite durable task waiting registrations. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { TaskWait, TaskWaitListQuery } from '@she/core'
import type { TaskWaitKind, TaskWaitRepository, TaskWaitStatus } from '@she/core'

interface TaskWaitRow {
  id: string
  task_id: string
  agent_id: string
  agent_session_id: string | null
  kind: string
  ref_id: string
  thread_id: string | null
  reason: string | null
  session_occupied: number
  status: string
  resume_text: string | null
  created_at: number
  deadline_at: number | null
  resolved_at: number | null
  updated_at: number
}

function waitOf(row: TaskWaitRow): TaskWait {
  return {
    id: row.id,
    taskId: row.task_id,
    agentId: row.agent_id,
    agentSessionId: row.agent_session_id,
    kind: row.kind as TaskWaitKind,
    refId: row.ref_id,
    ...(row.thread_id === null ? {} : { threadId: row.thread_id }),
    ...(row.reason === null ? {} : { reason: row.reason }),
    sessionOccupied: row.session_occupied === 1,
    status: row.status as TaskWaitStatus,
    ...(row.resume_text === null ? {} : { resumeText: row.resume_text }),
    createdAt: row.created_at,
    ...(row.deadline_at === null ? {} : { deadlineAt: row.deadline_at }),
    ...(row.resolved_at === null ? {} : { resolvedAt: row.resolved_at }),
    updatedAt: row.updated_at,
  }
}

export class SqliteTaskWaitRepository implements TaskWaitRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<TaskWait | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM task_waits WHERE id = ?').get(id) as TaskWaitRow | undefined
      return row === undefined ? undefined : waitOf(row)
    })
  }

  async findActiveByRef(kind: TaskWaitKind, refId: string): Promise<TaskWait | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(`
        SELECT * FROM task_waits
        WHERE kind = ? AND ref_id = ? AND status = 'active'
        ORDER BY created_at DESC, id DESC LIMIT 1
      `).get(kind, refId) as TaskWaitRow | undefined
      return row === undefined ? undefined : waitOf(row)
    })
  }

  async findLatestForTask(taskId: string, status?: TaskWaitStatus): Promise<TaskWait | undefined> {
    return await this.executor.read(async () => {
      const row = status === undefined
        ? this.db.prepare('SELECT * FROM task_waits WHERE task_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
          .get(taskId) as TaskWaitRow | undefined
        : this.db.prepare('SELECT * FROM task_waits WHERE task_id = ? AND status = ? ORDER BY created_at DESC, id DESC LIMIT 1')
          .get(taskId, status) as TaskWaitRow | undefined
      return row === undefined ? undefined : waitOf(row)
    })
  }

  async list(query: TaskWaitListQuery): Promise<readonly TaskWait[]> {
    return await this.executor.read(async () => {
      const clauses: string[] = []
      const params: (string | number)[] = []
      if (query.taskId !== undefined) { clauses.push('task_id = ?'); params.push(query.taskId) }
      if (query.agentId !== undefined) { clauses.push('agent_id = ?'); params.push(query.agentId) }
      if (query.agentSessionId !== undefined) { clauses.push('agent_session_id = ?'); params.push(query.agentSessionId) }
      if (query.kind !== undefined) { clauses.push('kind = ?'); params.push(query.kind) }
      if (query.status !== undefined) { clauses.push('status = ?'); params.push(query.status) }
      const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
      const limit = query.limit === undefined ? -1 : Math.max(1, Math.trunc(query.limit))
      const offset = Math.max(0, Math.trunc(query.offset ?? 0))
      const rows = this.db.prepare(
        `SELECT * FROM task_waits ${where} ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`,
      ).all(...params, limit, offset) as unknown as TaskWaitRow[]
      return rows.map(waitOf)
    })
  }

  async countActive(agentId?: string): Promise<number> {
    return await this.executor.read(async () => {
      const row = agentId === undefined
        ? this.db.prepare("SELECT COUNT(*) AS count FROM task_waits WHERE status = 'active'").get() as { count: number }
        : this.db.prepare("SELECT COUNT(*) AS count FROM task_waits WHERE status = 'active' AND agent_id = ?").get(agentId) as { count: number }
      return row.count
    })
  }

  async save(wait: TaskWait): Promise<void> {
    return await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO task_waits (
          id, task_id, agent_id, agent_session_id, kind, ref_id, thread_id, reason,
          session_occupied, status, resume_text, created_at, deadline_at, resolved_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          agent_session_id = excluded.agent_session_id,
          thread_id = excluded.thread_id,
          reason = excluded.reason,
          session_occupied = excluded.session_occupied,
          status = excluded.status,
          resume_text = excluded.resume_text,
          deadline_at = excluded.deadline_at,
          resolved_at = excluded.resolved_at,
          updated_at = excluded.updated_at
      `).run(
        wait.id,
        wait.taskId,
        wait.agentId,
        wait.agentSessionId,
        wait.kind,
        wait.refId,
        wait.threadId ?? null,
        wait.reason ?? null,
        wait.sessionOccupied ? 1 : 0,
        wait.status,
        wait.resumeText ?? null,
        wait.createdAt,
        wait.deadlineAt ?? null,
        wait.resolvedAt ?? null,
        wait.updatedAt,
      )
    })
  }
}
