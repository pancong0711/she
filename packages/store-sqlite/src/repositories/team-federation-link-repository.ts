/** SQLite repository for explicit TeamGroup federation links. */

import type { DatabaseSync } from 'node:sqlite'
import type { TeamFederationLink, TeamFederationLinkRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson } from './support.js'

interface TeamFederationLinkRow {
  id: string
  schema: number
  source_group_id: string
  target_group_id: string
  allowed_kinds_json: string
  enabled: number
  created_by: string
  created_at: number
  updated_at: number
}

function linkOf(row: TeamFederationLinkRow): TeamFederationLink {
  return {
    id: row.id,
    schema: 1,
    sourceGroupId: row.source_group_id,
    targetGroupId: row.target_group_id,
    allowedKinds: parseJson(row.allowed_kinds_json),
    enabled: row.enabled === 1,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class SqliteTeamFederationLinkRepository implements TeamFederationLinkRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<TeamFederationLink | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM team_federation_links WHERE id = ?').get(id) as TeamFederationLinkRow | undefined
      return row === undefined ? undefined : linkOf(row)
    })
  }

  async find(sourceGroupId: string, targetGroupId: string): Promise<TeamFederationLink | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM team_federation_links WHERE source_group_id = ? AND target_group_id = ?')
        .get(sourceGroupId, targetGroupId) as TeamFederationLinkRow | undefined
      return row === undefined ? undefined : linkOf(row)
    })
  }

  async listAll(): Promise<readonly TeamFederationLink[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM team_federation_links ORDER BY created_at ASC, id ASC')
        .all() as unknown as TeamFederationLinkRow[]
      return rows.map(linkOf)
    })
  }

  async listByGroup(groupId: string): Promise<readonly TeamFederationLink[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM team_federation_links WHERE source_group_id = ? OR target_group_id = ? ORDER BY created_at ASC, id ASC')
        .all(groupId, groupId) as unknown as TeamFederationLinkRow[]
      return rows.map(linkOf)
    })
  }

  async save(link: TeamFederationLink): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO team_federation_links (
          id, schema, source_group_id, target_group_id, allowed_kinds_json,
          enabled, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          allowed_kinds_json = excluded.allowed_kinds_json,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `).run(
        link.id,
        link.schema,
        link.sourceGroupId,
        link.targetGroupId,
        JSON.stringify(link.allowedKinds),
        link.enabled ? 1 : 0,
        link.createdBy,
        link.createdAt,
        link.updatedAt,
      )
    })
  }
}
