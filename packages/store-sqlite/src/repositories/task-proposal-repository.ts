/** SQLite TaskProposal repository with indexed routing columns. */

import type { DatabaseSync } from 'node:sqlite'
import type { TaskProposal, TaskProposalRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson } from './support.js'

interface DataRow {
  data_json: string
}

export class SqliteTaskProposalRepository implements TaskProposalRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(proposalId: string): Promise<TaskProposal | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT data_json FROM task_proposals WHERE proposal_id = ?')
        .get(proposalId) as DataRow | undefined
      return row === undefined ? undefined : parseJson<TaskProposal>(row.data_json)
    })
  }

  async listByTopic(topicId: string): Promise<readonly TaskProposal[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json FROM task_proposals WHERE topic_id = ? ORDER BY created_at ASC, proposal_id ASC',
      ).all(topicId) as unknown as DataRow[]
      return rows.map(row => parseJson<TaskProposal>(row.data_json))
    })
  }

  async listAll(): Promise<readonly TaskProposal[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT data_json FROM task_proposals ORDER BY created_at ASC, proposal_id ASC',
      ).all() as unknown as DataRow[]
      return rows.map(row => parseJson<TaskProposal>(row.data_json))
    })
  }

  async save(proposal: TaskProposal): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO task_proposals (
          proposal_id, topic_id, status, plan_version, plan_digest,
          approval_id, data_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(proposal_id) DO UPDATE SET
          topic_id = excluded.topic_id,
          status = excluded.status,
          plan_version = excluded.plan_version,
          plan_digest = excluded.plan_digest,
          approval_id = excluded.approval_id,
          data_json = excluded.data_json,
          updated_at = excluded.updated_at
      `).run(
        proposal.proposalId,
        proposal.topicId,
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
