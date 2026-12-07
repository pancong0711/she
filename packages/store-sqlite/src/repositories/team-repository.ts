/** SQLite Flat Team and team-member implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { Team, TeamMember, TeamMemberCapabilities, TeamMemberModelPolicy, TeamRepository } from '@she/core'
import { parseJson } from './support.js'

interface TeamRow {
  id: string
  name: string
  created_at: number
  updated_at: number
}

interface TeamMemberRow {
  team_id: string
  agent_id: string
  capabilities_json: string
  allowed_targets_json: string
  model_policy_json: string | null
  created_at: number
  updated_at: number
}

function teamOf(row: TeamRow): Team {
  return { id: row.id, name: row.name, createdAt: row.created_at, updatedAt: row.updated_at }
}

function capabilitiesOf(value: unknown): TeamMemberCapabilities {
  const record = typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
  return {
    canExecute: record.canExecute === true,
    canDelegate: record.canDelegate === true,
    canReadTeamResults: record.canReadTeamResults === true,
    canCancelOwnChildren: record.canCancelOwnChildren === true,
  }
}

function memberOf(row: TeamMemberRow): TeamMember {
  const modelPolicy = row.model_policy_json === null ? undefined : parseJson<TeamMemberModelPolicy>(row.model_policy_json)
  return {
    teamId: row.team_id,
    agentId: row.agent_id,
    capabilities: capabilitiesOf(parseJson<unknown>(row.capabilities_json)),
    allowedDelegateTargets: parseJson<readonly string[]>(row.allowed_targets_json),
    ...(modelPolicy === undefined ? {} : { modelPolicy }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class SqliteTeamRepository implements TeamRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<Team | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as TeamRow | undefined
      return row === undefined ? undefined : teamOf(row)
    })
  }

  async listAll(): Promise<readonly Team[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM teams ORDER BY created_at ASC').all() as unknown as TeamRow[]
      return rows.map(teamOf)
    })
  }

  async save(team: Team): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO teams (id, name, created_at, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          updated_at = excluded.updated_at
      `).run(team.id, team.name, team.createdAt, team.updatedAt)
    })
  }

  async delete(id: string): Promise<boolean> {
    return await this.executor.write(async () => {
      this.db.prepare('DELETE FROM team_members WHERE team_id = ?').run(id)
      const result = this.db.prepare('DELETE FROM teams WHERE id = ?').run(id)
      return result.changes > 0
    })
  }

  async getMember(teamId: string, agentId: string): Promise<TeamMember | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM team_members WHERE team_id = ? AND agent_id = ?')
        .get(teamId, agentId) as TeamMemberRow | undefined
      return row === undefined ? undefined : memberOf(row)
    })
  }

  async listMembers(teamId: string): Promise<readonly TeamMember[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM team_members WHERE team_id = ? ORDER BY created_at ASC')
        .all(teamId) as unknown as TeamMemberRow[]
      return rows.map(memberOf)
    })
  }

  async saveMember(member: TeamMember): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO team_members (
          team_id, agent_id, capabilities_json, allowed_targets_json,
          model_policy_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(team_id, agent_id) DO UPDATE SET
          capabilities_json = excluded.capabilities_json,
          allowed_targets_json = excluded.allowed_targets_json,
          model_policy_json = excluded.model_policy_json,
          updated_at = excluded.updated_at
      `).run(
        member.teamId,
        member.agentId,
        JSON.stringify(member.capabilities),
        JSON.stringify(member.allowedDelegateTargets),
        member.modelPolicy === undefined ? null : JSON.stringify(member.modelPolicy),
        member.createdAt,
        member.updatedAt,
      )
    })
  }

  async deleteMember(teamId: string, agentId: string): Promise<boolean> {
    return await this.executor.write(async () => {
      const result = this.db.prepare('DELETE FROM team_members WHERE team_id = ? AND agent_id = ?').run(teamId, agentId)
      return result.changes > 0
    })
  }
}
