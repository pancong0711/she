/** Isolated SQLite persistence for group backup connections, OAuth states and jobs. */

import { chmodSync, mkdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { GroupBackupConnectionView, GroupBackupJobView, GroupRestoreView } from '@she/protocol'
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


function rowToRestore(row: Record<string, unknown>): GroupRestoreView {
  return {
    id: String(row.id),
    schema: 1,
    groupId: String(row.group_id),
    snapshotId: String(row.snapshot_id),
    requestedBy: JSON.parse(String(row.requested_by_json)) as GroupRestoreView['requestedBy'],
    mode: row.mode as GroupRestoreView['mode'],
    state: row.state as GroupRestoreView['state'],
    ...(row.target_path === null || row.target_path === undefined ? {} : { targetPath: String(row.target_path) }),
    ...(row.staging_path === null || row.staging_path === undefined ? {} : { stagingPath: String(row.staging_path) }),
    ...(row.approved_by === null || row.approved_by === undefined ? {} : { approvedBy: String(row.approved_by) }),
    ...(row.error === null || row.error === undefined ? {} : { error: String(row.error) }),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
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
      CREATE TABLE IF NOT EXISTS group_backup_holds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        task_id TEXT,
        sandbox_name TEXT,
        created_at INTEGER NOT NULL,
        released_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_group_backup_holds_active
        ON group_backup_holds(released_at, created_at);
      CREATE INDEX IF NOT EXISTS idx_group_backup_holds_task
        ON group_backup_holds(task_id, released_at);
      CREATE INDEX IF NOT EXISTS idx_group_backup_holds_sandbox
        ON group_backup_holds(sandbox_name, released_at);
      CREATE TABLE IF NOT EXISTS group_restore_requests (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        snapshot_id TEXT NOT NULL,
        requested_by_json TEXT NOT NULL,
        mode TEXT NOT NULL,
        state TEXT NOT NULL,
        path_prefix TEXT,
        target_path TEXT,
        staging_path TEXT,
        approved_by TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_group_restore_requests_group
        ON group_restore_requests(group_id, created_at DESC);
    `)
    const restoreColumns = this.db.prepare('PRAGMA table_info(group_restore_requests)').all() as Array<{ readonly name?: string }>
    if (!restoreColumns.some(column => column.name === 'path_prefix')) {
      this.db.exec('ALTER TABLE group_restore_requests ADD COLUMN path_prefix TEXT')
    }
    const jobColumns = this.db.prepare('PRAGMA table_info(group_backup_jobs)').all() as Array<{ readonly name?: string }>
    if (!jobColumns.some(column => column.name === 'sources_json')) {
      this.db.exec('ALTER TABLE group_backup_jobs ADD COLUMN sources_json TEXT')
    }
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

  listAll(): readonly GroupBackupJobView[] {
    return (this.db.prepare('SELECT * FROM group_backup_jobs ORDER BY created_at DESC').all() as Record<string, unknown>[]).map(rowToJob)
  }

  saveRecoveryContext(jobId: string, context: { readonly sources: readonly unknown[] }): void {
    this.db.prepare('UPDATE group_backup_jobs SET sources_json = ? WHERE id = ?')
      .run(JSON.stringify(context), jobId)
  }

  getRecoveryContext(jobId: string): { readonly sources: readonly import('./types.js').BackupSourceInput[] } | undefined {
    const row = this.db.prepare('SELECT sources_json FROM group_backup_jobs WHERE id = ?')
      .get(jobId) as { readonly sources_json?: string | null } | undefined
    if (row?.sources_json === undefined || row.sources_json === null || row.sources_json === '') return undefined
    try {
      const parsed = JSON.parse(row.sources_json) as { readonly sources?: readonly import('./types.js').BackupSourceInput[] }
      return Array.isArray(parsed.sources) ? { sources: parsed.sources } : undefined
    } catch {
      return undefined
    }
  }

  /** Consistent SQLite backup for the admin backup bundle. */
  backupTo(path: string): { readonly path: string; readonly bytes: number; readonly createdAt: number } {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db.prepare('VACUUM INTO ?').run(path)
    chmodSync(path, 0o600)
    return { path, bytes: statSync(path).size, createdAt: Date.now() }
  }

  saveHolds(jobId: string, groupId: string, holds: readonly { readonly taskId?: string; readonly sandboxName?: string }[], now: number): void {
    const insert = this.db.prepare('INSERT INTO group_backup_holds(job_id, group_id, task_id, sandbox_name, created_at) VALUES (?, ?, ?, ?, ?)')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const hold of holds) {
        if (hold.taskId === undefined && hold.sandboxName === undefined) continue
        insert.run(jobId, groupId, hold.taskId ?? null, hold.sandboxName ?? null, now)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  releaseHolds(jobId: string, now: number): void {
    this.db.prepare('UPDATE group_backup_holds SET released_at = ? WHERE job_id = ? AND released_at IS NULL').run(now, jobId)
  }

  findActiveHold(query: { readonly groupId?: string; readonly taskId?: string; readonly sandboxName?: string }): { readonly jobId: string; readonly groupId: string } | undefined {
    const conditions = ['released_at IS NULL']
    const values: Array<string> = []
    if (query.groupId !== undefined) { conditions.push('group_id = ?'); values.push(query.groupId) }
    if (query.taskId !== undefined) { conditions.push('task_id = ?'); values.push(query.taskId) }
    if (query.sandboxName !== undefined) { conditions.push('sandbox_name = ?'); values.push(query.sandboxName) }
    if (values.length === 0) return undefined
    const row = this.db.prepare(`SELECT job_id, group_id FROM group_backup_holds WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC LIMIT 1`).get(...values) as
      | { readonly job_id: string; readonly group_id: string }
      | undefined
    return row === undefined ? undefined : { jobId: row.job_id, groupId: row.group_id }
  }

  findJobBySnapshotId(groupId: string, snapshotId: string): GroupBackupJobView | undefined {
    const row = this.db.prepare('SELECT * FROM group_backup_jobs WHERE group_id = ? AND snapshot_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(groupId, snapshotId) as Record<string, unknown> | undefined
    return row === undefined ? undefined : rowToJob(row)
  }

  saveRestore(restore: GroupRestoreView): void {
    this.db.prepare(`
      INSERT INTO group_restore_requests(
        id, group_id, snapshot_id, requested_by_json, mode, state, path_prefix, target_path,
        staging_path, approved_by, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        state = excluded.state,
        path_prefix = excluded.path_prefix,
        target_path = excluded.target_path,
        staging_path = excluded.staging_path,
        approved_by = excluded.approved_by,
        error = excluded.error,
        updated_at = excluded.updated_at
    `).run(
      restore.id,
      restore.groupId,
      restore.snapshotId,
      JSON.stringify(restore.requestedBy),
      restore.mode,
      restore.state,
      restore.pathPrefix ?? null,
      restore.targetPath ?? null,
      restore.stagingPath ?? null,
      restore.approvedBy ?? null,
      restore.error ?? null,
      restore.createdAt,
      restore.updatedAt,
    )
  }

  getRestore(restoreId: string): GroupRestoreView | undefined {
    const row = this.db.prepare('SELECT * FROM group_restore_requests WHERE id = ?').get(restoreId) as Record<string, unknown> | undefined
    return row === undefined ? undefined : rowToRestore(row)
  }

  listRestoresByGroup(groupId: string): readonly GroupRestoreView[] {
    return (this.db.prepare('SELECT * FROM group_restore_requests WHERE group_id = ? ORDER BY created_at DESC').all(groupId) as Record<string, unknown>[]).map(rowToRestore)
  }

  listAllRestores(): readonly GroupRestoreView[] {
    return (this.db.prepare('SELECT * FROM group_restore_requests ORDER BY created_at DESC').all() as Record<string, unknown>[]).map(rowToRestore)
  }
}
