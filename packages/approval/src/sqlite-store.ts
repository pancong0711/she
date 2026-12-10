/** SQLite-backed ApprovalStore for durable local approval state. */

import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ApprovalGrantRepository } from './approval-grant-store.js'
import type { ApprovalGrant } from './grants.js'
import type { ApprovalStore } from './kernel.js'
import type { ApprovalRecord } from './types.js'

interface ApprovalRow {
  readonly record_json: string
}

function parseRecord(json: string): ApprovalRecord {
  const parsed = JSON.parse(json) as Partial<ApprovalRecord>
  if (typeof parsed !== 'object' || parsed === null
    || typeof parsed.updatedAt !== 'number'
    || typeof parsed.status !== 'string'
    || typeof parsed.request !== 'object'
    || parsed.request === null
    || typeof parsed.request.approvalId !== 'string') {
    throw new Error('invalid approval record in sqlite store')
  }
  return parsed as ApprovalRecord
}

export class SqliteApprovalStore implements ApprovalStore {
  readonly path: string
  private readonly db: DatabaseSync
  private closed = false

  private constructor(path: string, db: DatabaseSync) {
    this.path = path
    this.db = db
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS approvals (
        approval_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        record_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS approvals_status_idx ON approvals(status, updated_at);
      CREATE INDEX IF NOT EXISTS approvals_kind_status_idx ON approvals(kind, status, updated_at);
      CREATE TABLE IF NOT EXISTS approval_grants (
        grant_id TEXT PRIMARY KEY,
        team_group_id TEXT NOT NULL,
        grantee_agent_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        grant_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS approval_grants_team_idx
        ON approval_grants(team_group_id, expires_at);
    `)
  }

  static open(path: string): SqliteApprovalStore {
    if (path.trim() === '') throw new Error('approval sqlite path must not be empty')
    const directory = dirname(path)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    const store = new SqliteApprovalStore(path, new DatabaseSync(path))
    chmodSync(path, 0o600)
    return store
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('approval sqlite store is closed')
  }

  async get(approvalId: string): Promise<ApprovalRecord | undefined> {
    this.assertOpen()
    const row = this.db.prepare('SELECT record_json FROM approvals WHERE approval_id = ?').get(approvalId) as ApprovalRow | undefined
    return row === undefined ? undefined : parseRecord(row.record_json)
  }

  async save(record: ApprovalRecord): Promise<void> {
    this.assertOpen()
    this.db.prepare(`
      INSERT INTO approvals (approval_id, kind, status, updated_at, record_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(approval_id) DO UPDATE SET
        kind = excluded.kind,
        status = excluded.status,
        updated_at = excluded.updated_at,
        record_json = excluded.record_json
    `).run(
      record.request.approvalId,
      record.request.kind,
      record.status,
      record.updatedAt,
      JSON.stringify(record),
    )
  }

  async list(): Promise<readonly ApprovalRecord[]> {
    this.assertOpen()
    const rows = this.db.prepare('SELECT record_json FROM approvals ORDER BY updated_at DESC, approval_id DESC').all() as unknown as ApprovalRow[]
    return rows.map(row => parseRecord(row.record_json))
  }

  async getGrant(grantId: string): Promise<ApprovalGrant | undefined> {
    this.assertOpen()
    const row = this.db.prepare('SELECT grant_json FROM approval_grants WHERE grant_id = ?')
      .get(grantId) as { readonly grant_json: string } | undefined
    return row === undefined ? undefined : JSON.parse(row.grant_json) as ApprovalGrant
  }

  async listGrants(): Promise<readonly ApprovalGrant[]> {
    this.assertOpen()
    const rows = this.db.prepare('SELECT grant_json FROM approval_grants ORDER BY grant_id ASC')
      .all() as unknown as Array<{ readonly grant_json: string }>
    return rows.map(row => JSON.parse(row.grant_json) as ApprovalGrant)
  }

  async saveGrant(grant: ApprovalGrant): Promise<void> {
    this.assertOpen()
    this.db.prepare(`
      INSERT INTO approval_grants (
        grant_id, team_group_id, grantee_agent_id, expires_at, revoked_at, grant_json
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(grant_id) DO UPDATE SET
        team_group_id = excluded.team_group_id,
        grantee_agent_id = excluded.grantee_agent_id,
        expires_at = excluded.expires_at,
        revoked_at = excluded.revoked_at,
        grant_json = excluded.grant_json
    `).run(
      grant.grantId,
      grant.teamGroupId,
      grant.granteeAgentId,
      grant.expiresAt,
      grant.revokedAt ?? null,
      JSON.stringify(grant),
    )
  }

  grantRepository(): ApprovalGrantRepository {
    return {
      get: async grantId => await this.getGrant(grantId),
      listAll: async () => await this.listGrants(),
      save: async grant => { await this.saveGrant(grant) },
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}
