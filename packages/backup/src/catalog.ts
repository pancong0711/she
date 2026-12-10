/** SQLite catalog for fast structured backup browsing and partial restore. */

import { chmod, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readBackupManifest } from './manifest.js'

export interface BackupCatalogSummary {
  readonly schema: 1
  readonly snapshotId: string
  readonly groupId: string
  readonly createdAt: number
  readonly sourceCount: number
  readonly fileCount: number
  readonly totalBytes: number
  readonly objectCount: number
}

export interface BackupCatalogFileRow {
  readonly sourceId: string
  readonly logicalPath: string
  readonly relativePath: string
  readonly type: 'file' | 'symlink'
  readonly size: number
  readonly sha256: string
  readonly mode: number
  readonly mtimeMs: number
  readonly linkTarget?: string
}

export interface BackupCatalogPage {
  readonly summary: BackupCatalogSummary
  readonly files: readonly BackupCatalogFileRow[]
  readonly nextOffset?: number
}

export async function buildBackupCatalog(stagingRoot: string): Promise<{ readonly catalogPath: string; readonly summary: BackupCatalogSummary }> {
  const manifest = await readBackupManifest(join(stagingRoot, 'manifest.json'))
  const catalogPath = join(stagingRoot, 'catalog.sqlite')
  const db = new DatabaseSync(catalogPath)
  try {
    db.exec(`
      PRAGMA user_version = 1;
      CREATE TABLE snapshot (
        snapshot_id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        source_count INTEGER NOT NULL,
        file_count INTEGER NOT NULL,
        total_bytes INTEGER NOT NULL,
        object_count INTEGER NOT NULL
      );
      CREATE TABLE sources (
        source_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        logical_root TEXT NOT NULL,
        agent_id TEXT,
        agent_session_id TEXT,
        task_id TEXT,
        sandbox_name TEXT,
        status TEXT NOT NULL,
        file_count INTEGER NOT NULL,
        total_bytes INTEGER NOT NULL,
        warnings_json TEXT NOT NULL
      );
      CREATE TABLE files (
        file_id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id TEXT NOT NULL,
        logical_path TEXT NOT NULL UNIQUE,
        relative_path TEXT NOT NULL,
        type TEXT NOT NULL,
        size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        mode INTEGER NOT NULL,
        mtime_ms REAL NOT NULL,
        link_target TEXT
      );
      CREATE INDEX idx_files_source ON files(source_id, logical_path);
      CREATE INDEX idx_files_sha ON files(sha256);
    `)
    db.exec('BEGIN IMMEDIATE')
    db.prepare(`INSERT INTO snapshot(
      snapshot_id, group_id, created_at, source_count, file_count, total_bytes, object_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      manifest.snapshotId,
      manifest.groupId,
      manifest.createdAt,
      manifest.sources.length,
      manifest.files.length,
      manifest.totalBytes,
      manifest.objectCount,
    )
    const insertSource = db.prepare(`INSERT INTO sources(
      source_id, kind, logical_root, agent_id, agent_session_id, task_id, sandbox_name,
      status, file_count, total_bytes, warnings_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const source of manifest.sources) {
      insertSource.run(
        source.id,
        source.kind,
        source.logicalRoot,
        source.agentId ?? null,
        source.agentSessionId ?? null,
        source.taskId ?? null,
        source.sandboxName ?? null,
        source.status,
        source.fileCount,
        source.totalBytes,
        JSON.stringify(source.warnings),
      )
    }
    const insertFile = db.prepare(`INSERT INTO files(
      source_id, logical_path, relative_path, type, size, sha256, mode, mtime_ms, link_target
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const file of manifest.files) {
      insertFile.run(
        file.sourceId,
        file.logicalPath,
        file.relativePath,
        file.type,
        file.size,
        file.sha256,
        file.mode,
        file.mtimeMs,
        file.linkTarget ?? null,
      )
    }
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* ignore rollback failure */ }
    db.close()
    throw error
  }
  db.close()
  await chmod(catalogPath, 0o600)
  const catalogStat = await stat(catalogPath)
  return {
    catalogPath,
    summary: {
      schema: 1,
      snapshotId: manifest.snapshotId,
      groupId: manifest.groupId,
      createdAt: manifest.createdAt,
      sourceCount: manifest.sources.length,
      fileCount: manifest.files.length,
      totalBytes: manifest.totalBytes,
      objectCount: manifest.objectCount,
    },
  }
}

export function queryBackupCatalog(catalogPath: string, options: { readonly pathPrefix?: string; readonly offset?: number; readonly limit?: number } = {}): BackupCatalogPage {
  const db = new DatabaseSync(catalogPath)
  try {
    const snapshotRow = db.prepare('SELECT * FROM snapshot LIMIT 1').get() as {
      readonly snapshot_id: string
      readonly group_id: string
      readonly created_at: number
      readonly source_count: number
      readonly file_count: number
      readonly total_bytes: number
      readonly object_count: number
    }
    const summary: BackupCatalogSummary = {
      schema: 1,
      snapshotId: snapshotRow.snapshot_id,
      groupId: snapshotRow.group_id,
      createdAt: snapshotRow.created_at,
      sourceCount: snapshotRow.source_count,
      fileCount: snapshotRow.file_count,
      totalBytes: snapshotRow.total_bytes,
      objectCount: snapshotRow.object_count,
    }
    const offset = Math.max(0, Math.trunc(options.offset ?? 0))
    const limit = Math.max(1, Math.min(1000, Math.trunc(options.limit ?? 100)))
    const prefix = options.pathPrefix?.trim()
    const rows = prefix === undefined || prefix === ''
      ? db.prepare('SELECT * FROM files ORDER BY logical_path LIMIT ? OFFSET ?').all(limit + 1, offset)
      : db.prepare('SELECT * FROM files WHERE logical_path = ? OR logical_path LIKE ? ORDER BY logical_path LIMIT ? OFFSET ?')
        .all(prefix, `${prefix}/%`, limit + 1, offset)
    const mapped = (rows as readonly Record<string, unknown>[]).slice(0, limit).map(row => ({
      sourceId: String(row.source_id),
      logicalPath: String(row.logical_path),
      relativePath: String(row.relative_path),
      type: row.type === 'symlink' ? 'symlink' as const : 'file' as const,
      size: Number(row.size),
      sha256: String(row.sha256),
      mode: Number(row.mode),
      mtimeMs: Number(row.mtime_ms),
      ...(row.link_target === null || row.link_target === undefined ? {} : { linkTarget: String(row.link_target) }),
    }))
    return {
      summary,
      files: mapped,
      ...(rows.length > limit ? { nextOffset: offset + limit } : {}),
    }
  } finally {
    db.close()
  }
}
