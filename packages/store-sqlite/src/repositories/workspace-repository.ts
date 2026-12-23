/** SQLite Workspace repository (hard project/file scope for Topic demotion). */

import type { DatabaseSync } from 'node:sqlite'
import type { Workspace, WorkspaceRepository, WorkspaceRoot, WorkspaceStatus } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'

interface WorkspaceRow {
  id: string
  name: string
  owner_principal_id: string
  root_kind: string | null
  root_ref: string | null
  default_agent_id: string | null
  status: string
  created_at: number
  updated_at: number
}

function rootOf(row: WorkspaceRow): WorkspaceRoot | undefined {
  if (row.root_kind === 'host-workspace' && row.root_ref !== null && row.root_ref !== '') {
    return { kind: 'host-workspace', grantId: row.root_ref }
  }
  if (row.root_kind === 'shared-folder' && row.root_ref !== null && row.root_ref !== '') {
    return { kind: 'shared-folder', resourceId: row.root_ref }
  }
  return undefined
}

function workspaceOf(row: WorkspaceRow): Workspace {
  const root = rootOf(row)
  return {
    id: row.id,
    name: row.name,
    ownerPrincipalId: row.owner_principal_id,
    ...(root === undefined ? {} : { root }),
    ...(row.default_agent_id === null ? {} : { defaultAgentId: row.default_agent_id }),
    status: row.status as WorkspaceStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class SqliteWorkspaceRepository implements WorkspaceRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<Workspace | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRow | undefined
      return row === undefined ? undefined : workspaceOf(row)
    })
  }

  async listAll(): Promise<readonly Workspace[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT * FROM workspaces ORDER BY created_at ASC, id ASC',
      ).all() as unknown as WorkspaceRow[]
      return rows.map(workspaceOf)
    })
  }

  async save(workspace: Workspace): Promise<void> {
    const root = workspace.root
    const rootRef = root === undefined
      ? null
      : root.kind === 'host-workspace'
        ? root.grantId
        : root.resourceId
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO workspaces (
          id, name, owner_principal_id, root_kind, root_ref, default_agent_id,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          owner_principal_id = excluded.owner_principal_id,
          root_kind = excluded.root_kind,
          root_ref = excluded.root_ref,
          default_agent_id = excluded.default_agent_id,
          status = excluded.status,
          updated_at = excluded.updated_at
      `).run(
        workspace.id,
        workspace.name,
        workspace.ownerPrincipalId,
        root?.kind ?? null,
        rootRef,
        workspace.defaultAgentId ?? null,
        workspace.status,
        workspace.createdAt,
        workspace.updatedAt,
      )
    })
  }
}
