/** SQLite TaskProposal repository with indexed routing columns. */

import type { DatabaseSync } from 'node:sqlite'
import type { TaskProposal, TaskProposalRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson } from './support.js'

interface DataRow {
  data_json: string
  workspace_id: string | null
}

function proposalOf(row: DataRow): TaskProposal {
  const proposal = parseJson<TaskProposal>(row.data_json)
  return row.workspace_id === null || proposal.workspaceId !== undefined
    ? proposal
    : { ...proposal, workspaceId: row.workspace_id }
}

export class SqliteTaskProposalRepository implements TaskProposalRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(proposalId: string): Promise<TaskProposal | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT data_json, workspace_id FROM task_proposals WHERE proposal_id = ?')
        .get(proposalId) as DataRow | undefined
      return row === undefined ? undefined : proposalOf(row)
    })
  }

  async listByTopic(topicId: string): Promise<readonly TaskProposal[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json, workspace_id FROM task_proposals WHERE topic_id = ? ORDER BY created_at ASC, proposal_id ASC',
      ).all(topicId) as unknown as DataRow[]
      return rows.map(proposalOf)
    })
  }

  async listAll(): Promise<readonly TaskProposal[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json, workspace_id FROM task_proposals ORDER BY created_at ASC, proposal_id ASC',
      ).all() as unknown as DataRow[]
      return rows.map(proposalOf)
    })
  }

  async save(proposal: TaskProposal): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO task_proposals (
          proposal_id, topic_id, workspace_id, status, plan_version, plan_digest,
          approval_id, data_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(proposal_id) DO UPDATE SET
          topic_id = excluded.topic_id,
          workspace_id = excluded.workspace_id,
          status = excluded.status,
          plan_version = excluded.plan_version,
          plan_digest = excluded.plan_digest,
          approval_id = excluded.approval_id,
          data_json = excluded.data_json,
          updated_at = excluded.updated_at
      `).run(
        proposal.proposalId,
        proposal.topicId ?? null,
        proposal.workspaceId ?? null,
        proposal.status,
        proposal.planVersion,
        proposal.planDigest,
        proposal.approvalId ?? null,
        JSON.stringify(proposal),
        proposal.createdAt,
        proposal.updatedAt,
      )
    })
  }
}
