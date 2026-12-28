/** SQLite Task repository. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { Task, TaskPriority, TaskRepository, TaskRisk, TaskStatus } from '@she/core'
import { parseJson, type SqlValue } from './support.js'

interface TaskRow {
  id: string
  title: string | null
  result_path: string | null
  topic_id: string | null
  workspace_id: string | null
  workspace_write_intent: string | null
  seq: number
  status: string
  priority: string
  risk: string
  request_hash: string
  request_excerpt: string
  idempotency_key: string | null
  attachments_json: string
  origin_message_id: string | null
  origin_connector_id: string | null
  origin_principal_id: string | null
  origin_conversation_key: string | null
  origin_workspace_id: string | null
  origin_agent_session_id: string | null
  created_by_agent_id: string | null
  created_by_agent_session_id: string | null
  last_report_message_id: string | null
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
  root_task_id: string | null
  coordinator_agent_id: string | null
  target_group_id: string | null
  team_group_id: string | null
  delegation_depth: number | null
  worker_grant_id: string | null
  lane_key: string | null
  session_mode: string | null
}

function taskOf(row: TaskRow): Task {
  return {
    id: row.id,
    ...(row.title === null ? {} : { title: row.title }),
    ...(row.result_path === null ? {} : { resultPath: row.result_path }),
    ...(row.topic_id === null ? {} : { topicId: row.topic_id }),
    ...(row.workspace_id === null ? {} : { workspaceId: row.workspace_id }),
    ...(row.workspace_write_intent === null
      ? {}
      : { workspaceWriteIntent: row.workspace_write_intent as NonNullable<Task['workspaceWriteIntent']> }),
    seq: row.seq,
    status: row.status as TaskStatus,
    priority: row.priority as TaskPriority,
    risk: row.risk as TaskRisk,
    requestHash: row.request_hash,
    requestExcerpt: row.request_excerpt,
    idempotencyKey: row.idempotency_key,
    attachments: parseJson(row.attachments_json),
    originMessageId: row.origin_message_id,
    ...(row.origin_connector_id === null ? {} : { originConnectorId: row.origin_connector_id }),
    ...(row.origin_principal_id === null ? {} : { originPrincipalId: row.origin_principal_id }),
    ...(row.origin_conversation_key === null ? {} : { originConversationKey: row.origin_conversation_key }),
    ...(row.origin_workspace_id === null ? {} : { originWorkspaceId: row.origin_workspace_id }),
    ...(row.origin_agent_session_id === null ? {} : { originAgentSessionId: row.origin_agent_session_id }),
    lastReportMessageId: row.last_report_message_id,
    ...(row.created_by_agent_id === null ? {} : { createdByAgentId: row.created_by_agent_id }),
    ...(row.created_by_agent_session_id === null ? {} : { createdByAgentSessionId: row.created_by_agent_session_id }),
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
    ...(row.root_task_id === null ? {} : { rootTaskId: row.root_task_id }),
    ...(row.coordinator_agent_id === null ? {} : { coordinatorAgentId: row.coordinator_agent_id }),
    ...(row.target_group_id === null ? {} : { targetGroupId: row.target_group_id }),
    ...(row.team_group_id === null ? {} : { teamGroupId: row.team_group_id }),
    ...(row.delegation_depth === null ? {} : { delegationDepth: row.delegation_depth }),
    ...(row.worker_grant_id === null ? {} : { workerGrantId: row.worker_grant_id }),
    ...(row.lane_key === null ? {} : { laneKey: row.lane_key }),
    ...(row.session_mode === null ? {} : { sessionMode: row.session_mode as NonNullable<Task['sessionMode']> }),
  }
}

export class SqliteTaskRepository implements TaskRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<Task | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined
    return row === undefined ? undefined : taskOf(row)
  
    })}

  async findByIdempotencyKey(key: string): Promise<Task | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM tasks WHERE idempotency_key = ?').get(key) as TaskRow | undefined
    return row === undefined ? undefined : taskOf(row)
  
    })}

  async listByTopic(topicId: string): Promise<readonly Task[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM tasks WHERE topic_id = ? ORDER BY seq ASC')
      .all(topicId) as unknown as TaskRow[]
    return rows.map(taskOf)
  
    })}

  async listByAgentSession(agentSessionId: string): Promise<readonly Task[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT * FROM tasks WHERE agent_session_id = ? ORDER BY created_at ASC, id ASC',
      ).all(agentSessionId) as unknown as TaskRow[]
      return rows.map(taskOf)
    })
  }

  async listByOrigin(origin: {
    readonly connectorId?: string
    readonly principalId?: string
    readonly conversationKey?: string
  }): Promise<readonly Task[]> {
    return await this.executor.read(async () => {
      const clauses: string[] = []
      const params: SqlValue[] = []
      if (origin.connectorId !== undefined && origin.connectorId !== '') {
        clauses.push('origin_connector_id = ?')
        params.push(origin.connectorId)
      }
      if (origin.principalId !== undefined && origin.principalId !== '') {
        clauses.push('origin_principal_id = ?')
        params.push(origin.principalId)
      }
      if (origin.conversationKey !== undefined && origin.conversationKey !== '') {
        clauses.push('origin_conversation_key = ?')
        params.push(origin.conversationKey)
      }
      if (clauses.length === 0) return []
      const rows = this.db.prepare(
        `SELECT * FROM tasks WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC, seq ASC`,
      ).all(...params) as unknown as TaskRow[]
      return rows.map(taskOf)
    })
  }

  async listByWorkspace(workspaceId: string): Promise<readonly Task[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM tasks WHERE workspace_id = ? ORDER BY created_at ASC, seq ASC')
        .all(workspaceId) as unknown as TaskRow[]
      return rows.map(taskOf)
    })
  }

  async listByStatuses(statuses: readonly TaskStatus[]): Promise<readonly Task[]> {
    if (statuses.length === 0) return []
    return await this.executor.read(async () => {
      const placeholders = statuses.map(() => '?').join(', ')
      const rows = this.db.prepare(
        `SELECT * FROM tasks WHERE status IN (${placeholders}) ORDER BY created_at ASC, seq ASC`,
      ).all(...statuses) as unknown as TaskRow[]
      return rows.map(taskOf)
    })
  }

  async listAll(): Promise<readonly Task[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM tasks ORDER BY created_at ASC, topic_id ASC, seq ASC')
      .all() as unknown as TaskRow[]
    return rows.map(taskOf)
  
    })}

  async listPage(query: { readonly topicId?: string; readonly workspaceId?: string; readonly teamGroupId?: string; readonly agentSessionId?: string; readonly status?: TaskStatus; readonly limit: number; readonly offset: number }): Promise<readonly Task[]> {
    return await this.executor.read(async () => {
    const clauses: string[] = []
    const params: SqlValue[] = []
    if (query.topicId !== undefined) { clauses.push('topic_id = ?'); params.push(query.topicId) }
    if (query.workspaceId !== undefined) { clauses.push('workspace_id = ?'); params.push(query.workspaceId) }
    if (query.teamGroupId !== undefined) { clauses.push('team_group_id = ?'); params.push(query.teamGroupId) }
    if (query.agentSessionId !== undefined) { clauses.push('agent_session_id = ?'); params.push(query.agentSessionId) }
    if (query.status !== undefined) { clauses.push('status = ?'); params.push(query.status) }
    const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
    const rows = this.db.prepare(
      `SELECT * FROM tasks ${where} ORDER BY created_at DESC, seq DESC LIMIT ? OFFSET ?`,
    ).all(...params, query.limit, query.offset) as unknown as TaskRow[]
    return rows.map(taskOf)
  
    })}

  async summarizeStatusCounts(): Promise<{
    readonly total: number
    readonly running: number
    readonly failed: number
    readonly needsAttention: number
  }> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(`
        SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN status IN ('dispatching', 'submitted', 'running') THEN 1 ELSE 0 END), 0) AS running,
          COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
          COALESCE(SUM(CASE WHEN status = 'needs_attention' THEN 1 ELSE 0 END), 0) AS needs_attention
        FROM tasks
      `).get() as { total: number; running: number; failed: number; needs_attention: number } | undefined
      return {
        total: Number(row?.total ?? 0),
        running: Number(row?.running ?? 0),
        failed: Number(row?.failed ?? 0),
        needsAttention: Number(row?.needs_attention ?? 0),
      }
    })
  }

  async summarizeByTopic(): Promise<readonly { topicId: string; total: number; running: number }[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare(`
      SELECT topic_id, COUNT(*) AS total,
        SUM(CASE WHEN status IN ('dispatching', 'submitted', 'running') THEN 1 ELSE 0 END) AS running
      FROM tasks
      WHERE topic_id IS NOT NULL
      GROUP BY topic_id
    `).all() as unknown as { topic_id: string; total: number; running: number }[]
    return rows.map(row => ({ topicId: row.topic_id, total: row.total, running: row.running }))
  
    })}

  async summarizeActiveByAgent(): Promise<readonly { agentId: string; activeTasks: number; lastAssignedAt: number | null }[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT agent_id,
          SUM(CASE WHEN status IN ('queued', 'ready', 'dispatching', 'submitted', 'running', 'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job') THEN 1 ELSE 0 END) AS active_tasks,
          MAX(created_at) AS last_assigned_at
        FROM tasks
        WHERE agent_id IS NOT NULL
        GROUP BY agent_id
      `).all() as unknown as { agent_id: string; active_tasks: number; last_assigned_at: number | null }[]
      return rows.map(row => ({
        agentId: row.agent_id,
        activeTasks: row.active_tasks,
        lastAssignedAt: row.last_assigned_at,
      }))
    })
  }

  async countActiveByAgent(agentId: string): Promise<number> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(`
        SELECT COUNT(*) AS count
        FROM tasks
        WHERE agent_id = ? AND status IN ('dispatching', 'submitted', 'running')
      `).get(agentId) as { count: number }
      return row.count
    })
  }

  async countQueuedByAgent(agentId: string): Promise<number> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(`
        SELECT COUNT(*) AS count
        FROM tasks
        WHERE agent_id = ? AND status = 'queued'
      `).get(agentId) as { count: number }
      return row.count
    })
  }

  async countByTargetGroup(groupId: string, statuses: readonly Task['status'][]): Promise<number> {
    if (statuses.length === 0) return 0
    return await this.executor.read(async () => {
      const placeholders = statuses.map(() => '?').join(', ')
      const row = this.db.prepare(`
        SELECT COUNT(*) AS count FROM tasks
        WHERE target_group_id = ? AND status IN (${placeholders})
      `).get(groupId, ...statuses) as { count: number }
      return row.count
    })
  }

  async countByWorkerGrant(workerGrantId: string, statuses: readonly Task['status'][]): Promise<number> {
    if (statuses.length === 0) return 0
    return await this.executor.read(async () => {
      const placeholders = statuses.map(() => '?').join(', ')
      const row = this.db.prepare(`
        SELECT COUNT(*) AS count FROM tasks
        WHERE worker_grant_id = ? AND status IN (${placeholders})
      `).get(workerGrantId, ...statuses) as { count: number }
      return row.count
    })
  }

  async listByAgent(agentId: string, query: { readonly limit?: number; readonly offset?: number } = {}): Promise<readonly Task[]> {
    return await this.executor.read(async () => {
      const offset = query.offset ?? 0
      const rows = query.limit === undefined
        ? this.db.prepare('SELECT * FROM tasks WHERE agent_id = ? ORDER BY created_at DESC, seq DESC LIMIT -1 OFFSET ?')
          .all(agentId, offset)
        : this.db.prepare('SELECT * FROM tasks WHERE agent_id = ? ORDER BY created_at DESC, seq DESC LIMIT ? OFFSET ?')
          .all(agentId, query.limit, offset)
      return (rows as unknown as TaskRow[]).map(taskOf)
    })
  }

  async listActiveByTopic(topicId: string): Promise<readonly Task[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM tasks
        WHERE topic_id = ? AND status IN ('queued', 'ready', 'dispatching', 'submitted', 'running', 'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job')
        ORDER BY seq ASC
      `).all(topicId) as unknown as TaskRow[]
      return rows.map(taskOf)
    })
  }

  async findActiveByTeamGroup(groupId: string, options: { readonly parentOnly?: boolean } = {}): Promise<Task | undefined> {
    return await this.executor.read(async () => {
      const parentClause = options.parentOnly === true ? ' AND parent_task_id IS NOT NULL' : ''
      const row = this.db.prepare(`
        SELECT * FROM tasks
        WHERE team_group_id = ? AND status IN ('queued', 'ready', 'dispatching', 'submitted', 'running', 'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job')${parentClause}
        ORDER BY created_at ASC, seq ASC LIMIT 1
      `).get(groupId) as TaskRow | undefined
      return row === undefined ? undefined : taskOf(row)
    })
  }

  async countNonCancelledByGroupCreator(groupId: string, creatorAgentId: string): Promise<number> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(`
        SELECT COUNT(*) AS count FROM tasks
        WHERE team_group_id = ? AND created_by_agent_id = ? AND status <> 'cancelled'
      `).get(groupId, creatorAgentId) as { count: number }
      return row.count
    })
  }

  async listActiveByParent(parentTaskId: string): Promise<readonly Task[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM tasks
        WHERE parent_task_id = ?
          AND status IN ('queued', 'ready', 'dispatching', 'submitted', 'running', 'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job')
        ORDER BY created_at ASC, seq ASC
      `).all(parentTaskId) as unknown as TaskRow[]
      return rows.map(taskOf)
    })
  }

  async countNonCancelledByParent(parentTaskId: string): Promise<number> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(`
        SELECT COUNT(*) AS count FROM tasks
        WHERE parent_task_id = ? AND status <> 'cancelled'
      `).get(parentTaskId) as { count: number }
      return row.count
    })
  }

  async nextSeq(topicId?: string): Promise<number> {
    return await this.executor.read(async () => {
      const row = topicId === undefined
        ? this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM tasks').get()
        : this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM tasks WHERE topic_id = ?').get(topicId)
      return (row as { next: number }).next
    })
  }

  async save(task: Task): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO tasks (
        id, title, result_path, topic_id, workspace_id, workspace_write_intent, seq, status, priority, risk, request_hash, request_excerpt,
        idempotency_key, attachments_json, origin_message_id, created_by_agent_id, created_by_agent_session_id, last_report_message_id,
        agent_session_id, sandbox_name, report_artifact_id, error_json, created_at, updated_at, started_at, finished_at,
        agent_id, schedule_id, parent_task_id, root_task_id, coordinator_agent_id, target_group_id, team_group_id, delegation_depth, worker_grant_id, lane_key, session_mode,
        origin_connector_id, origin_principal_id, origin_conversation_key, origin_workspace_id, origin_agent_session_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        result_path = excluded.result_path,
        workspace_id = excluded.workspace_id,
        workspace_write_intent = excluded.workspace_write_intent,
        status = excluded.status,
        priority = excluded.priority,
        risk = excluded.risk,
        attachments_json = excluded.attachments_json,
        origin_message_id = excluded.origin_message_id,
        created_by_agent_id = excluded.created_by_agent_id,
        created_by_agent_session_id = excluded.created_by_agent_session_id,
        last_report_message_id = excluded.last_report_message_id,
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
        root_task_id = excluded.root_task_id,
        coordinator_agent_id = excluded.coordinator_agent_id,
        target_group_id = excluded.target_group_id,
        team_group_id = excluded.team_group_id,
        delegation_depth = excluded.delegation_depth,
        worker_grant_id = excluded.worker_grant_id,
        lane_key = excluded.lane_key,
        session_mode = excluded.session_mode
    `).run(
      task.id,
      task.title ?? null,
      task.resultPath ?? null,
      task.topicId ?? null,
      task.workspaceId ?? null,
      task.workspaceWriteIntent ?? null,
      task.seq,
      task.status,
      task.priority,
      task.risk,
      task.requestHash,
      task.requestExcerpt,
      task.idempotencyKey,
      JSON.stringify(task.attachments),
      task.originMessageId,
      task.createdByAgentId ?? null,
      task.createdByAgentSessionId ?? null,
      task.lastReportMessageId,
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
      task.rootTaskId ?? null,
      task.coordinatorAgentId ?? null,
      task.targetGroupId ?? null,
      task.teamGroupId ?? null,
      task.delegationDepth ?? null,
      task.workerGrantId ?? null,
      task.laneKey ?? null,
      task.sessionMode ?? null,
      task.originConnectorId ?? null,
      task.originPrincipalId ?? null,
      task.originConversationKey ?? null,
      task.originWorkspaceId ?? null,
      task.originAgentSessionId ?? null,
    )
  
    })}
}
