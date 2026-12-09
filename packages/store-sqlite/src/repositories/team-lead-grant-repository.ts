/** SQLite-backed scoped Team coordinator grants. */

import type { DatabaseSync } from 'node:sqlite'
import type { TeamLeadGrant, TeamLeadGrantRepository, TeamLeadGrantScope, TeamLeadPermission } from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'

interface TeamLeadGrantRow {
  id: string
  schema: number
  scope_kind: 'conversation' | 'team' | 'task'
  conversation_key: string | null
  team_group_id: string | null
  root_task_id: string | null
  leader_agent_id: string
  permissions_json: string
  max_delegation_depth: number
  max_fanout: number
  expires_at: number | null
  created_by: string
  created_at: number
  revoked_at: number | null
}

function scopeOf(row: TeamLeadGrantRow): TeamLeadGrantScope {
  if (row.scope_kind === 'team') return { kind: 'team', teamGroupId: row.team_group_id ?? '' }
  if (row.scope_kind === 'task') return { kind: 'task', rootTaskId: row.root_task_id ?? '' }
  return { kind: 'conversation', conversationKey: row.conversation_key ?? '' }
}

function grantOf(row: TeamLeadGrantRow): TeamLeadGrant {
  return {
    id: row.id,
    schema: 1,
    scope: scopeOf(row),
    leaderAgentId: row.leader_agent_id,
    permissions: JSON.parse(row.permissions_json) as readonly TeamLeadPermission[],
    maxDelegationDepth: row.max_delegation_depth,
    maxFanout: row.max_fanout,
    ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
    createdBy: row.created_by,
    createdAt: row.created_at,
    ...(row.revoked_at === null ? {} : { revokedAt: row.revoked_at }),
  }
}

export class SqliteTeamLeadGrantRepository implements TeamLeadGrantRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<TeamLeadGrant | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM team_lead_grants WHERE id = ?').get(id) as TeamLeadGrantRow | undefined
      return row === undefined ? undefined : grantOf(row)
    })
  }

  async listAll(): Promise<readonly TeamLeadGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM team_lead_grants ORDER BY created_at DESC').all() as unknown as TeamLeadGrantRow[]
      return rows.map(grantOf)
    })
  }

  async listByTeam(teamGroupId: string): Promise<readonly TeamLeadGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM team_lead_grants
        WHERE scope_kind = 'team' AND team_group_id = ?
        ORDER BY created_at DESC
      `).all(teamGroupId) as unknown as TeamLeadGrantRow[]
      return rows.map(grantOf)
    })
  }

  async listByRootTask(rootTaskId: string): Promise<readonly TeamLeadGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT * FROM team_lead_grants
        WHERE scope_kind = 'task' AND root_task_id = ?
        ORDER BY created_at DESC
      `).all(rootTaskId) as unknown as TeamLeadGrantRow[]
      return rows.map(grantOf)
    })
  }

  async save(grant: TeamLeadGrant): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO team_lead_grants (
          id, schema, scope_kind, conversation_key, team_group_id, root_task_id,
          leader_agent_id, permissions_json, max_delegation_depth, max_fanout,
          expires_at, created_by, created_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          permissions_json = excluded.permissions_json,
          max_delegation_depth = excluded.max_delegation_depth,
          max_fanout = excluded.max_fanout,
          expires_at = excluded.expires_at,
          revoked_at = excluded.revoked_at
      `).run(
        grant.id,
        grant.schema,
        grant.scope.kind,
        grant.scope.kind === 'conversation' ? grant.scope.conversationKey : null,
        grant.scope.kind === 'team' ? grant.scope.teamGroupId : null,
        grant.scope.kind === 'task' ? grant.scope.rootTaskId : null,
        grant.leaderAgentId,
        JSON.stringify(grant.permissions),
        grant.maxDelegationDepth,
        grant.maxFanout,
        grant.expiresAt ?? null,
        grant.createdBy,
        grant.createdAt,
        grant.revokedAt ?? null,
      )
    })
  }
}
