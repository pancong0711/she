/** Isolated SQLite persistence for group backup connections, OAuth states and jobs. */

import { chmodSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { GroupBackupConnectionView, GroupBackupJobView } from '@she/protocol'
import type { GroupBackupJobStore } from './service.js'

function rowToConnection(row: Record<string, unknown>): GroupBackupConnectionView {
  return {
    id: String(row.id),
    schema: 1,
    groupId: String(row.group_id),
    provider: 'baidu',
    status: row.status as GroupBackupConnectionView['status'],
    ...(row.display_account === null || row.display_account === undefined ? {} : { displayAccount: String(row.display_account) }),
    ...(row.account_fingerprint === null || row.account_fingerprint === undefined ? {} : { accountFingerprint: String(row.account_fingerprint) }),
    ...(row.remote_root === null || row.remote_root === undefined ? {} : { remoteRoot: String(row.remote_root) }),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    ...(row.last_verified_at === null || row.last_verified_at === undefined ? {} : { lastVerifiedAt: Number(row.last_verified_at) }),
    ...(row.last_error === null || row.last_error === undefined ? {} : { lastError: String(row.last_error) }),
  }
}

function rowToJob(row: Record<string, unknown>): GroupBackupJobView {
  const progress = JSON.parse(String(row.progress_json)) as GroupBackupJobView['progress']
  const requestedBy = JSON.parse(String(row.requested_by_json)) as GroupBackupJobView['requestedBy']
  return {
    id: String(row.id),
    schema: 1,
    groupId: String(row.group_id),
    requestedBy,
    mode: row.mode as GroupBackupJobView['mode'],
    state: row.state as GroupBackupJobView['state'],
    progress,
    ...(row.snapshot_id === null || row.snapshot_id === undefined ? {} : { snapshotId: String(row.snapshot_id) }),
    ...(row.remote_root === null || row.remote_root === undefined ? {} : { remoteRoot: String(row.remote_root) }),
    ...(row.error === null || row.error === undefined ? {} : { error: String(row.error) }),
    createdAt: Number(row.created_at),
    ...(row.started_at === null || row.started_at === undefined ? {} : { startedAt: Number(row.started_at) }),
    ...(row.finished_at === null || row.finished_at === undefined ? {} : { finishedAt: Number(row.finished_at) }),
  }
}

export class GroupBackupDb implements GroupBackupJobStore {
  private readonly db: DatabaseSync

  constructor(path: string) {
    const databasePath = resolve(path)
    mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(databasePath)
    chmodSync(databasePath, 0o600)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS group_backup_connections (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL UNIQUE,
        provider TEXT NOT NULL,
        status TEXT NOT NULL,
        display_account TEXT,
        account_fingerprint TEXT,
        remote_root TEXT,
        credential_ref TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_verified_at INTEGER,
        last_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_group_backup_connections_provider
        ON group_backup_connections(provider, status);
      CREATE TABLE IF NOT EXISTS group_backup_oauth_states (
        state TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        remote_root TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_group_backup_oauth_states_expiry
        ON group_backup_oauth_states(expires_at);
      CREATE TABLE IF NOT EXISTS group_backup_jobs (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        requested_by_json TEXT NOT NULL,
        mode TEXT NOT NULL,
        state TEXT NOT NULL,
        progress_json TEXT NOT NULL,
        snapshot_id TEXT,
        remote_root TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_group_backup_jobs_group
        ON group_backup_jobs(group_id, created_at DESC);
    `)
  }

  close(): void {
    this.db.close()
  }

  saveConnection(connection: GroupBackupConnectionView): void {
    this.db.prepare(`
      INSERT INTO group_backup_connections(
        id, group_id, provider, status, display_account, account_fingerprint, remote_root,
        credential_ref, created_at, updated_at, last_verified_at, last_error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(group_id) DO UPDATE SET
        provider = excluded.provider,
        status = excluded.status,
        display_account = excluded.display_account,
        account_fingerprint = excluded.account_fingerprint,
        remote_root = excluded.remote_root,
        credential_ref = excluded.credential_ref,
        updated_at = excluded.updated_at,
        last_verified_at = excluded.last_verified_at,
        last_error = excluded.last_error
    `).run(
      connection.id,
      connection.groupId,
      connection.provider,
      connection.status,
      connection.displayAccount ?? null,
      connection.accountFingerprint ?? null,
      connection.remoteRoot ?? null,
      `group-backup:${connection.groupId}`,
      connection.createdAt,
      connection.updatedAt,
      connection.lastVerifiedAt ?? null,
      connection.lastError ?? null,
    )
  }

  getConnection(groupId: string): GroupBackupConnectionView | undefined {
    const row = this.db.prepare('SELECT * FROM group_backup_connections WHERE group_id = ?').get(groupId) as Record<string, unknown> | undefined
    return row === undefined ? undefined : rowToConnection(row)
  }

  listConnections(): readonly GroupBackupConnectionView[] {
    return (this.db.prepare('SELECT * FROM group_backup_connections ORDER BY updated_at DESC').all() as Record<string, unknown>[]).map(rowToConnection)
  }

  deleteConnection(groupId: string): boolean {
    return this.db.prepare('DELETE FROM group_backup_connections WHERE group_id = ?').run(groupId).changes > 0
  }

  saveOAuthState(state: string, groupId: string, remoteRoot: string | undefined, expiresAt: number, createdAt: number): void {
    this.db.prepare('INSERT INTO group_backup_oauth_states(state, group_id, remote_root, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(state, groupId, remoteRoot ?? null, expiresAt, createdAt)
  }

  consumeOAuthState(state: string, now: number): { readonly groupId: string; readonly remoteRoot?: string } | undefined {
    const row = this.db.prepare('SELECT group_id, remote_root, expires_at FROM group_backup_oauth_states WHERE state = ?').get(state) as
      | { readonly group_id: string; readonly remote_root: string | null; readonly expires_at: number }
      | undefined
    this.db.prepare('DELETE FROM group_backup_oauth_states WHERE state = ?').run(state)
    if (row === undefined || row.expires_at < now) return undefined
    return {
      groupId: row.group_id,
      ...(row.remote_root === null ? {} : { remoteRoot: row.remote_root }),
    }
  }

  save(job: GroupBackupJobView): void {
    this.db.prepare(`
      INSERT INTO group_backup_jobs(
        id, group_id, requested_by_json, mode, state, progress_json, snapshot_id,
        remote_root, error, created_at, started_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        state = excluded.state,
        progress_json = excluded.progress_json,
        snapshot_id = excluded.snapshot_id,
        remote_root = excluded.remote_root,
        error = excluded.error,
        started_at = excluded.started_at,
        finished_at = excluded.finished_at
    `).run(
      job.id,
      job.groupId,
      JSON.stringify(job.requestedBy),
      job.mode,
      job.state,
      JSON.stringify(job.progress),
      job.snapshotId ?? null,
      job.remoteRoot ?? null,
      job.error ?? null,
      job.createdAt,
      job.startedAt ?? null,
      job.finishedAt ?? null,
    )
  }

  get(jobId: string): GroupBackupJobView | undefined {
    const row = this.db.prepare('SELECT * FROM group_backup_jobs WHERE id = ?').get(jobId) as Record<string, unknown> | undefined
    return row === undefined ? undefined : rowToJob(row)
  }

  listByGroup(groupId: string): readonly GroupBackupJobView[] {
    return (this.db.prepare('SELECT * FROM group_backup_jobs WHERE group_id = ? ORDER BY created_at DESC').all(groupId) as Record<string, unknown>[]).map(rowToJob)
  }
}
