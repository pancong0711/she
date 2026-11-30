/** SQLite task-request-store implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { TaskRequestStore } from '@she/core'

export class SqliteTaskRequestStore implements TaskRequestStore {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async put(taskId: string, request: string): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO task_requests (task_id, request_text, created_at)
      VALUES (?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET
        request_text = excluded.request_text,
        created_at = excluded.created_at
    `).run(taskId, request, Date.now())
  
    })}

  async get(taskId: string): Promise<string | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT request_text FROM task_requests WHERE task_id = ?')
      .get(taskId) as { request_text: string } | undefined
    return row?.request_text
  
    })}

  async delete(taskId: string): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare('DELETE FROM task_requests WHERE task_id = ?').run(taskId)
  
    })}
}
