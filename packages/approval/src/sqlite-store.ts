/** SQLite-backed ApprovalStore for durable local approval state. */

import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}
