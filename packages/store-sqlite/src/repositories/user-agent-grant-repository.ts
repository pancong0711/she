/** SQLite owner-managed user -> entry Agent access grants. */

import type { DatabaseSync } from 'node:sqlite'
import type { UserAgentGrant, UserAgentGrantRepository } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'

interface UserAgentGrantRow {
  id: string
  principal_id: string
  agent_id: string
  connector_id: string | null
  enabled: number
  expires_at: number | null
  revoked_at: number | null
  data_json: string
  created_at: number
  updated_at: number
}

function grantOf(row: UserAgentGrantRow): UserAgentGrant {
  const data = JSON.parse(row.data_json) as Partial<UserAgentGrant>
  return {
    id: row.id,
    schema: 1,
    principalId: row.principal_id,
    agentId: row.agent_id,
    ...(row.connector_id === null ? {} : { connectorId: row.connector_id }),
    allowedModes: data.allowedModes ?? ['direct'],
    ...(data.exclusive === undefined ? {} : { exclusive: data.exclusive }),
    ...(data.teamGroupId === undefined ? {} : { teamGroupId: data.teamGroupId }),
    ...(data.maxConcurrentTasks === undefined ? {} : { maxConcurrentTasks: data.maxConcurrentTasks }),
    ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
    enabled: row.enabled === 1,
    createdBy: data.createdBy ?? 'unknown',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.revoked_at === null ? {} : { revokedAt: row.revoked_at }),
    ...(data.revokedBy === undefined ? {} : { revokedBy: data.revokedBy }),
    ...(data.revokeReason === undefined ? {} : { revokeReason: data.revokeReason }),
  }
}

export class SqliteUserAgentGrantRepository implements UserAgentGrantRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<UserAgentGrant | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM user_agent_grants WHERE id = ?').get(id) as UserAgentGrantRow | undefined
      return row === undefined ? undefined : grantOf(row)
    })
  }

  async listAll(): Promise<readonly UserAgentGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM user_agent_grants ORDER BY updated_at DESC').all() as unknown as UserAgentGrantRow[]
      return rows.map(grantOf)
    })
  }

  async listByPrincipal(principalId: string): Promise<readonly UserAgentGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT * FROM user_agent_grants WHERE principal_id = ? ORDER BY updated_at DESC',
      ).all(principalId) as unknown as UserAgentGrantRow[]
      return rows.map(grantOf)
    })
  }

  async listByAgent(agentId: string): Promise<readonly UserAgentGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT * FROM user_agent_grants WHERE agent_id = ? ORDER BY updated_at DESC',
      ).all(agentId) as unknown as UserAgentGrantRow[]
      return rows.map(grantOf)
    })
  }

  async save(grant: UserAgentGrant): Promise<void> {
    return await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO user_agent_grants (
          id, principal_id, agent_id, connector_id, enabled, expires_at,
          revoked_at, data_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          principal_id = excluded.principal_id,
          agent_id = excluded.agent_id,
          connector_id = excluded.connector_id,
          enabled = excluded.enabled,
          expires_at = excluded.expires_at,
          revoked_at = excluded.revoked_at,
          data_json = excluded.data_json,
          updated_at = excluded.updated_at
      `).run(
        grant.id,
        grant.principalId,
        grant.agentId,
        grant.connectorId ?? null,
        grant.enabled ? 1 : 0,
        grant.expiresAt ?? null,
        grant.revokedAt ?? null,
        JSON.stringify({
          allowedModes: grant.allowedModes,
          ...(grant.exclusive === undefined ? {} : { exclusive: grant.exclusive }),
          ...(grant.teamGroupId === undefined ? {} : { teamGroupId: grant.teamGroupId }),
          ...(grant.maxConcurrentTasks === undefined ? {} : { maxConcurrentTasks: grant.maxConcurrentTasks }),
          createdBy: grant.createdBy,
          ...(grant.revokedBy === undefined ? {} : { revokedBy: grant.revokedBy }),
          ...(grant.revokeReason === undefined ? {} : { revokeReason: grant.revokeReason }),
        }),
        grant.createdAt,
        grant.updatedAt,
      )
    })
  }
}
