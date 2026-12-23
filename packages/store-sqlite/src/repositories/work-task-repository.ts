/** SQLite WorkTask and ProposalTaskLink repositories. */

import type { DatabaseSync } from 'node:sqlite'
import type {
  ProposalTaskLink,
  ProposalTaskLinkRepository,
  WorkTask,
  WorkTaskRepository,
} from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson } from './support.js'

interface DataRow {
  data_json: string
  workspace_id: string | null
}

function workTaskOf(row: DataRow): WorkTask {
  const task = parseJson<WorkTask>(row.data_json)
  return row.workspace_id === null || task.workspaceId !== undefined
    ? task
    : { ...task, workspaceId: row.workspace_id }
}

export class SqliteWorkTaskRepository implements WorkTaskRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(taskId: string): Promise<WorkTask | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT data_json, workspace_id FROM work_tasks WHERE task_id = ?')
        .get(taskId) as DataRow | undefined
      return row === undefined ? undefined : workTaskOf(row)
    })
  }

  async listByTopic(topicId: string): Promise<readonly WorkTask[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json, workspace_id FROM work_tasks WHERE topic_id = ? ORDER BY updated_at DESC, task_id ASC',
      ).all(topicId) as unknown as DataRow[]
      return rows.map(workTaskOf)
    })
  }

  async listAll(): Promise<readonly WorkTask[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json, workspace_id FROM work_tasks ORDER BY created_at ASC, task_id ASC',
      ).all() as unknown as DataRow[]
      return rows.map(workTaskOf)
    })
  }

  async save(task: WorkTask): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO work_tasks (
          task_id, topic_id, workspace_id, status, parent_task_id, root_task_id,
          approved_plan_version, result_summary, artifact_count,
          data_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(task_id) DO UPDATE SET
          topic_id = excluded.topic_id,
          workspace_id = excluded.workspace_id,
          status = excluded.status,
          parent_task_id = excluded.parent_task_id,
          root_task_id = excluded.root_task_id,
          approved_plan_version = excluded.approved_plan_version,
          result_summary = excluded.result_summary,
          artifact_count = excluded.artifact_count,
          data_json = excluded.data_json,
          updated_at = excluded.updated_at
      `).run(
        task.taskId,
        task.topicId ?? null,
        task.workspaceId ?? null,
        task.status,
        task.parentTaskId ?? null,
        task.rootTaskId ?? null,
        task.approvedPlanVersion,
        task.resultSummary ?? null,
        task.artifactCount ?? null,
        JSON.stringify(task),
        task.createdAt,
        task.updatedAt,
      )
    })
  }
}

export class SqliteProposalTaskLinkRepository implements ProposalTaskLinkRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async listByProposal(proposalId: string): Promise<readonly ProposalTaskLink[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json FROM proposal_task_links WHERE proposal_id = ? ORDER BY created_at ASC, task_id ASC',
      ).all(proposalId) as unknown as DataRow[]
      return rows.map(row => parseJson<ProposalTaskLink>(row.data_json))
    })
  }

  async listByTask(taskId: string): Promise<readonly ProposalTaskLink[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json FROM proposal_task_links WHERE task_id = ? ORDER BY created_at ASC, proposal_id ASC',
      ).all(taskId) as unknown as DataRow[]
      return rows.map(row => parseJson<ProposalTaskLink>(row.data_json))
    })
  }

  async saveLink(link: ProposalTaskLink): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO proposal_task_links (
          proposal_id, task_id, role, weight, data_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(proposal_id, task_id, role) DO UPDATE SET
          weight = excluded.weight,
          data_json = excluded.data_json
      `).run(
        link.proposalId,
        link.taskId,
        link.role,
        link.weight ?? null,
        JSON.stringify(link),
        link.createdAt,
      )
    })
  }
}
