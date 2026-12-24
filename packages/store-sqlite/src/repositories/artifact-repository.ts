/** SQLite artifact implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { Artifact, ArtifactRepository, ArtifactTaskSummary } from '@she/core'

interface ArtifactRow {
  id: string
  task_id: string
  kind: string
  file_name: string
  bytes: number
  sha256: string
  storage_ref: string
  created_at: number
}

function artifactOf(row: ArtifactRow): Artifact {
  return {
    id: row.id,
    taskId: row.task_id,
    kind: row.kind as Artifact['kind'],
    fileName: row.file_name,
    bytes: row.bytes,
    sha256: row.sha256,
    storageRef: row.storage_ref,
    createdAt: row.created_at,
  }
}

export class SqliteArtifactRepository implements ArtifactRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<Artifact | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id) as ArtifactRow | undefined
    return row === undefined ? undefined : artifactOf(row)
  
    })}

  async listByTask(taskId: string): Promise<readonly Artifact[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM artifacts WHERE task_id = ? ORDER BY created_at ASC')
      .all(taskId) as unknown as ArtifactRow[]
    return rows.map(artifactOf)
  
    })}

  async summarizeByTask(): Promise<readonly ArtifactTaskSummary[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT
          task_id,
          COUNT(*) AS file_count,
          COALESCE(SUM(bytes), 0) AS total_bytes,
          COALESCE(SUM(CAST(bytes AS REAL) * CAST(bytes AS REAL)), 0) AS byte_square_sum
        FROM artifacts
        GROUP BY task_id
        ORDER BY task_id ASC
      `).all() as unknown as Array<{
        task_id: string
        file_count: number
        total_bytes: number
        byte_square_sum: number
      }>
      return rows.map(row => ({
        taskId: row.task_id,
        count: Number(row.file_count),
        totalBytes: Number(row.total_bytes),
        byteSquareSum: Number(row.byte_square_sum),
      }))
    })
  }

  async save(artifact: Artifact): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO artifacts (
        id, task_id, kind, file_name, bytes, sha256, storage_ref, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        file_name = excluded.file_name,
        bytes = excluded.bytes,
        sha256 = excluded.sha256,
        storage_ref = excluded.storage_ref
    `).run(
      artifact.id,
      artifact.taskId,
      artifact.kind,
      artifact.fileName,
      artifact.bytes,
      artifact.sha256,
      artifact.storageRef,
      artifact.createdAt,
    )
  
    })}
}
