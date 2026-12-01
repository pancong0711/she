/** SQLite agent-registration implementation. */

import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDatabaseExecutor } from '../executor.js'
import type { AgentRegistration, AgentRegistrationRepository } from '@she/core'
import { parseJson } from './support.js'

interface AgentRegistrationRow {
  id: string
  display_name: string
  kind: string
  adapter_id: string
  runtime: string
  endpoint: string | null
  sandbox_name: string | null
  workspace_key: string | null
  credential_ref: string | null
  capabilities_json: string
  health: string
  enabled: number
  version: string | null
  detail: string | null
  metadata_json: string | null
  created_at: number
  updated_at: number
  last_checked_at: number | null
  last_seen_at: number | null
}

function agentRegistrationOf(row: AgentRegistrationRow): AgentRegistration {
  return {
    id: row.id,
    displayName: row.display_name,
    kind: row.kind,
    adapterId: row.adapter_id,
    runtime: row.runtime as AgentRegistration['runtime'],
    ...(row.endpoint === null ? {} : { endpoint: row.endpoint }),
    ...(row.sandbox_name === null ? {} : { sandboxName: row.sandbox_name }),
    ...(row.workspace_key === null ? {} : { workspaceKey: row.workspace_key }),
    ...(row.credential_ref === null ? {} : { credentialRef: row.credential_ref }),
    capabilities: parseJson<readonly string[]>(row.capabilities_json),
    health: row.health as AgentRegistration['health'],
    enabled: row.enabled === 1,
    ...(row.version === null ? {} : { version: row.version }),
    ...(row.detail === null ? {} : { detail: row.detail }),
    ...(row.metadata_json === null ? {} : { metadata: parseJson<Readonly<Record<string, string>>>(row.metadata_json) }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_checked_at === null ? {} : { lastCheckedAt: row.last_checked_at }),
    ...(row.last_seen_at === null ? {} : { lastSeenAt: row.last_seen_at }),
  }
}

export class SqliteAgentRegistrationRepository implements AgentRegistrationRepository {
  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  private readonly db: DatabaseSync

  async get(id: string): Promise<AgentRegistration | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM agent_registrations WHERE id = ?').get(id) as AgentRegistrationRow | undefined
    return row === undefined ? undefined : agentRegistrationOf(row)
  
    })}

  async findBySandbox(sandboxName: string): Promise<AgentRegistration | undefined> {
    return await this.executor.read(async () => {
    const row = this.db.prepare('SELECT * FROM agent_registrations WHERE sandbox_name = ?').get(sandboxName) as AgentRegistrationRow | undefined
    return row === undefined ? undefined : agentRegistrationOf(row)
  
    })}

  async listAll(): Promise<readonly AgentRegistration[]> {
    return await this.executor.read(async () => {
    const rows = this.db.prepare('SELECT * FROM agent_registrations ORDER BY runtime ASC, created_at ASC')
      .all() as unknown as AgentRegistrationRow[]
    return rows.map(agentRegistrationOf)
  
    })}

  async save(registration: AgentRegistration): Promise<void> {
    return await this.executor.write(async () => {
    this.db.prepare(`
      INSERT INTO agent_registrations (
        id, display_name, kind, adapter_id, runtime, endpoint, sandbox_name,
        workspace_key, credential_ref, capabilities_json, health, enabled,
        version, detail, metadata_json, created_at, updated_at, last_checked_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        display_name = excluded.display_name,
        kind = excluded.kind,
        adapter_id = excluded.adapter_id,
        runtime = excluded.runtime,
        endpoint = excluded.endpoint,
        sandbox_name = excluded.sandbox_name,
        workspace_key = excluded.workspace_key,
        credential_ref = excluded.credential_ref,
        capabilities_json = excluded.capabilities_json,
        health = excluded.health,
        enabled = excluded.enabled,
        version = excluded.version,
        detail = excluded.detail,
        metadata_json = excluded.metadata_json,
        updated_at = excluded.updated_at,
        last_checked_at = excluded.last_checked_at,
        last_seen_at = excluded.last_seen_at
    `).run(
      registration.id,
      registration.displayName,
      registration.kind,
      registration.adapterId,
      registration.runtime,
      registration.endpoint ?? null,
      registration.sandboxName ?? null,
      registration.workspaceKey ?? null,
      registration.credentialRef ?? null,
      JSON.stringify(registration.capabilities),
      registration.health,
      registration.enabled ? 1 : 0,
      registration.version ?? null,
      registration.detail ?? null,
      registration.metadata === undefined ? null : JSON.stringify(registration.metadata),
      registration.createdAt,
      registration.updatedAt,
      registration.lastCheckedAt ?? null,
      registration.lastSeenAt ?? null,
    )
  
    })}


  async delete(id: string): Promise<boolean> {
    return await this.executor.write(async () => {
      const result = this.db.prepare('DELETE FROM agent_registrations WHERE id = ?').run(id)
      return result.changes > 0
    })
  }
}
