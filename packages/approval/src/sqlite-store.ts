/** SQLite-backed ApprovalStore for durable local approval state. */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, statSync } from 'node:fs'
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

export interface SqliteApprovalStoreOptions {
  /** Optional AES-256-GCM key for approval payloads at rest. */
  readonly encryptionKey?: string
}

const ENCRYPTED_RECORD_PREFIX = 'enc:v1:'

function approvalEncryptionKey(value: string | undefined): Buffer | undefined {
  const material = value?.trim() || process.env.SHE_APPROVAL_ENCRYPTION_KEY?.trim()
  if (material === undefined || material === '') return undefined
  return createHash('sha256').update(material, 'utf8').digest()
}

function encodeApprovalRecord(record: ApprovalRecord, key: Buffer | undefined): string {
  const json = JSON.stringify(record)
  if (key === undefined) return json
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${ENCRYPTED_RECORD_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`
}

function decodeApprovalRecord(value: string, key: Buffer | undefined): ApprovalRecord {
  if (!value.startsWith(ENCRYPTED_RECORD_PREFIX)) return parseRecord(value)
  if (key === undefined) throw new Error('approval payload is encrypted; configure SHE_APPROVAL_ENCRYPTION_KEY to decrypt it')
  const parts = value.slice(ENCRYPTED_RECORD_PREFIX.length).split(':')
  if (parts.length !== 3) throw new Error('invalid encrypted approval payload')
  const [ivRaw, tagRaw, ciphertextRaw] = parts as [string, string, string]
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivRaw, 'base64url'))
    decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'))
    const json = Buffer.concat([
      decipher.update(Buffer.from(ciphertextRaw, 'base64url')),
      decipher.final(),
    ]).toString('utf8')
    return parseRecord(json)
  } catch {
    throw new Error('approval decryption failed: wrong SHE_APPROVAL_ENCRYPTION_KEY or corrupted record')
  }
}

export class SqliteApprovalStore implements ApprovalStore {
  readonly path: string
  private readonly db: DatabaseSync
  private readonly encryptionKey: Buffer | undefined
  private closed = false

  private constructor(path: string, db: DatabaseSync, options: SqliteApprovalStoreOptions = {}) {
    this.path = path
    this.db = db
    this.encryptionKey = approvalEncryptionKey(options.encryptionKey)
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

  static open(path: string, options: SqliteApprovalStoreOptions = {}): SqliteApprovalStore {
    if (path.trim() === '') throw new Error('approval sqlite path must not be empty')
    const directory = dirname(path)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    const store = new SqliteApprovalStore(path, new DatabaseSync(path), options)
    chmodSync(path, 0o600)
    return store
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('approval sqlite store is closed')
  }

  async get(approvalId: string): Promise<ApprovalRecord | undefined> {
    this.assertOpen()
    const row = this.db.prepare('SELECT record_json FROM approvals WHERE approval_id = ?').get(approvalId) as ApprovalRow | undefined
    return row === undefined ? undefined : decodeApprovalRecord(row.record_json, this.encryptionKey)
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
      encodeApprovalRecord(record, this.encryptionKey),
    )
  }

  async createIfAbsent(record: ApprovalRecord): Promise<boolean> {
    this.assertOpen()
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO approvals (approval_id, kind, status, updated_at, record_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      record.request.approvalId,
      record.request.kind,
      record.status,
      record.updatedAt,
      encodeApprovalRecord(record, this.encryptionKey),
    )
    return Number(result.changes) === 1
  }

  async compareAndSave(expected: ApprovalRecord, next: ApprovalRecord): Promise<boolean> {
    this.assertOpen()
    const row = this.db.prepare('SELECT record_json FROM approvals WHERE approval_id = ?')
      .get(expected.request.approvalId) as ApprovalRow | undefined
    if (row === undefined || row.record_json !== encodeApprovalRecord(expected, this.encryptionKey)) {
      // Encryption uses random IVs, so compare decrypted semantic content when
      // a key is configured instead of comparing ciphertext bytes.
      if (row === undefined || JSON.stringify(decodeApprovalRecord(row.record_json, this.encryptionKey)) !== JSON.stringify(expected)) {
        return false
      }
    }
    const result = this.db.prepare(`
      UPDATE approvals SET
        kind = ?,
        status = ?,
        updated_at = ?,
        record_json = ?
      WHERE approval_id = ? AND status = ? AND updated_at = ?
    `).run(
      next.request.kind,
      next.status,
      next.updatedAt,
      encodeApprovalRecord(next, this.encryptionKey),
      expected.request.approvalId,
      expected.status,
      expected.updatedAt,
    )
    return Number(result.changes) === 1
  }

  async list(): Promise<readonly ApprovalRecord[]> {
    this.assertOpen()
    const rows = this.db.prepare('SELECT record_json FROM approvals ORDER BY updated_at DESC, approval_id DESC').all() as unknown as ApprovalRow[]
    return rows.map(row => decodeApprovalRecord(row.record_json, this.encryptionKey))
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

  /** Consistent SQLite backup for the admin backup bundle. */
  backupTo(path: string): { readonly path: string; readonly bytes: number; readonly createdAt: number } {
    this.assertOpen()
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db.prepare('VACUUM INTO ?').run(path)
    chmodSync(path, 0o600)
    return { path, bytes: statSync(path).size, createdAt: Date.now() }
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
