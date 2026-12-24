/** SQLite repositories for Agent groups, memberships and public worker grants. */

import type { DatabaseSync } from 'node:sqlite'
import type {
  AgentGroup,
  AgentGroupMember,
  AgentGroupRepository,
  AgentGroupScope,
  WorkerGrant,
  WorkerGrantRepository,
  WorkerGroupSchedulingPolicy,
} from '@she/core'
import type { SqliteDatabaseExecutor } from '../executor.js'
import { parseJson } from './support.js'

interface AgentGroupRow {
  id: string
  schema: number
  name: string
  description: string | null
  kind: string
  scope_kind: string
  tenant_id: string | null
  visibility: string
  capabilities_json: string
  enabled: number
  topic_id: string | null
  coordinator_agent_id: string | null
  coordinator_epoch: number | null
  scheduling_policy_json: string | null
  data_policy_json: string | null
  archived_at: number | null
  archived_by: string | null
  archive_reason: string | null
  created_by: string
  created_at: number
  updated_at: number
}

interface AgentGroupMemberRow {
  group_id: string
  agent_id: string
  enabled: number
  weight: number | null
  added_by: string
  added_at: number
}

interface WorkerGrantRow {
  id: string
  schema: number
  group_id: string
  principal_id: string
  tenant_id: string
  allowed_capabilities_json: string
  max_concurrent_tasks: number
  max_queued_tasks: number
  priority: string
  expires_at: number | null
  enabled: number
  created_by: string
  created_at: number
  updated_at: number
}

function groupOf(row: AgentGroupRow): AgentGroup {
  const scope: AgentGroupScope = row.scope_kind === 'tenant'
    ? { kind: 'tenant', tenantId: row.tenant_id ?? '' }
    : row.scope_kind === 'shared'
      ? { kind: 'shared' }
      : { kind: 'owner' }
  const capabilities = parseJson(row.capabilities_json) as readonly string[]
  return {
    id: row.id,
    schema: 1,
    name: row.name,
    ...(row.description === null ? {} : { description: row.description }),
    kind: row.kind as AgentGroup['kind'],
    scope,
    visibility: row.visibility as AgentGroup['visibility'],
    capabilities,
    enabled: row.enabled === 1,
    ...(row.topic_id === null ? {} : { topicId: row.topic_id }),
    ...(row.coordinator_agent_id === null ? {} : { coordinatorAgentId: row.coordinator_agent_id }),
    ...(row.coordinator_epoch === null ? {} : { coordinatorEpoch: row.coordinator_epoch }),
    ...(row.scheduling_policy_json === null
      ? {}
      : { schedulingPolicy: parseJson(row.scheduling_policy_json) as WorkerGroupSchedulingPolicy }),
    ...(row.data_policy_json === null ? {} : { dataPolicy: parseJson(row.data_policy_json) as NonNullable<AgentGroup['dataPolicy']> }),
    ...(row.archived_at === null ? {} : { archivedAt: row.archived_at }),
    ...(row.archived_by === null ? {} : { archivedBy: row.archived_by }),
    ...(row.archive_reason === null ? {} : { archiveReason: row.archive_reason }),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function memberOf(row: AgentGroupMemberRow): AgentGroupMember {
  return {
    groupId: row.group_id,
    agentId: row.agent_id,
    enabled: row.enabled === 1,
    ...(row.weight === null ? {} : { weight: row.weight }),
    addedBy: row.added_by,
    addedAt: row.added_at,
  }
}

function grantOf(row: WorkerGrantRow): WorkerGrant {
  return {
    id: row.id,
    schema: 1,
    groupId: row.group_id,
    principalId: row.principal_id,
    tenantId: row.tenant_id,
    allowedCapabilities: parseJson(row.allowed_capabilities_json) as readonly string[],
    maxConcurrentTasks: row.max_concurrent_tasks,
    maxQueuedTasks: row.max_queued_tasks,
    priority: row.priority as WorkerGrant['priority'],
    ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
    enabled: row.enabled === 1,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class SqliteAgentGroupRepository implements AgentGroupRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<AgentGroup | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM agent_groups WHERE id = ?').get(id) as AgentGroupRow | undefined
      return row === undefined ? undefined : groupOf(row)
    })
  }

  async findByName(name: string): Promise<AgentGroup | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM agent_groups WHERE name = ? ORDER BY created_at ASC LIMIT 1').get(name) as AgentGroupRow | undefined
      return row === undefined ? undefined : groupOf(row)
    })
  }

  async listAll(): Promise<readonly AgentGroup[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM agent_groups ORDER BY created_at ASC, id ASC').all() as unknown as AgentGroupRow[]
      return rows.map(groupOf)
    })
  }

  async listMembers(groupId: string): Promise<readonly AgentGroupMember[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM agent_group_members WHERE group_id = ? ORDER BY added_at ASC, agent_id ASC')
        .all(groupId) as unknown as AgentGroupMemberRow[]
      return rows.map(memberOf)
    })
  }

  async listAllMembers(): Promise<readonly AgentGroupMember[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(
        'SELECT * FROM agent_group_members ORDER BY group_id ASC, added_at ASC, agent_id ASC',
      ).all() as unknown as AgentGroupMemberRow[]
      return rows.map(memberOf)
    })
  }

  async listGroupsForAgent(agentId: string): Promise<readonly AgentGroup[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare(`
        SELECT g.* FROM agent_groups g
        INNER JOIN agent_group_members m ON m.group_id = g.id
        WHERE m.agent_id = ?
        ORDER BY g.created_at ASC, g.id ASC
      `).all(agentId) as unknown as AgentGroupRow[]
      return rows.map(groupOf)
    })
  }

  async save(group: AgentGroup): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO agent_groups (
          id, schema, name, description, kind, scope_kind, tenant_id, visibility,
          capabilities_json, enabled, topic_id, coordinator_agent_id, coordinator_epoch,
          scheduling_policy_json, data_policy_json,
          archived_at, archived_by, archive_reason, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          kind = excluded.kind,
          scope_kind = excluded.scope_kind,
          tenant_id = excluded.tenant_id,
          visibility = excluded.visibility,
          capabilities_json = excluded.capabilities_json,
          enabled = excluded.enabled,
          topic_id = excluded.topic_id,
          coordinator_agent_id = excluded.coordinator_agent_id,
          coordinator_epoch = excluded.coordinator_epoch,
          scheduling_policy_json = excluded.scheduling_policy_json,
          data_policy_json = excluded.data_policy_json,
          archived_at = excluded.archived_at,
          archived_by = excluded.archived_by,
          archive_reason = excluded.archive_reason,
          updated_at = excluded.updated_at
      `).run(
        group.id,
        group.schema,
        group.name,
        group.description ?? null,
        group.kind,
        group.scope.kind,
        group.scope.kind === 'tenant' ? group.scope.tenantId : null,
        group.visibility,
        JSON.stringify(group.capabilities),
        group.enabled ? 1 : 0,
        group.topicId ?? null,
        group.coordinatorAgentId ?? null,
        group.coordinatorEpoch ?? null,
        group.schedulingPolicy === undefined ? null : JSON.stringify(group.schedulingPolicy),
        group.dataPolicy === undefined ? null : JSON.stringify(group.dataPolicy),
        group.archivedAt ?? null,
        group.archivedBy ?? null,
        group.archiveReason ?? null,
        group.createdBy,
        group.createdAt,
        group.updatedAt,
      )
    })
  }

  async saveMember(member: AgentGroupMember): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO agent_group_members (group_id, agent_id, enabled, weight, added_by, added_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(group_id, agent_id) DO UPDATE SET
          enabled = excluded.enabled,
          weight = excluded.weight,
          added_by = excluded.added_by,
          added_at = excluded.added_at
      `).run(
        member.groupId,
        member.agentId,
        member.enabled ? 1 : 0,
        member.weight ?? null,
        member.addedBy,
        member.addedAt,
      )
    })
  }

  async deleteMember(groupId: string, agentId: string): Promise<boolean> {
    return await this.executor.write(async () => {
      const result = this.db.prepare('DELETE FROM agent_group_members WHERE group_id = ? AND agent_id = ?').run(groupId, agentId)
      return Number(result.changes) > 0
    })
  }
}

export class SqliteWorkerGrantRepository implements WorkerGrantRepository {
  private readonly db: DatabaseSync

  constructor(private readonly executor: SqliteDatabaseExecutor) {
    this.db = executor.db
  }

  async get(id: string): Promise<WorkerGrant | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare('SELECT * FROM worker_grants WHERE id = ?').get(id) as WorkerGrantRow | undefined
      return row === undefined ? undefined : grantOf(row)
    })
  }

  async listAll(): Promise<readonly WorkerGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM worker_grants ORDER BY created_at DESC, id DESC').all() as unknown as WorkerGrantRow[]
      return rows.map(grantOf)
    })
  }

  async listByGroup(groupId: string): Promise<readonly WorkerGrant[]> {
    return await this.executor.read(async () => {
      const rows = this.db.prepare('SELECT * FROM worker_grants WHERE group_id = ? ORDER BY created_at DESC, id DESC')
        .all(groupId) as unknown as WorkerGrantRow[]
      return rows.map(grantOf)
    })
  }

  async findByScope(groupId: string, principalId: string, tenantId: string): Promise<WorkerGrant | undefined> {
    return await this.executor.read(async () => {
      const row = this.db.prepare(`
        SELECT * FROM worker_grants
        WHERE group_id = ? AND principal_id = ? AND tenant_id = ? AND enabled = 1
        ORDER BY created_at ASC, id ASC
        LIMIT 1
      `).get(groupId, principalId, tenantId) as WorkerGrantRow | undefined
      return row === undefined ? undefined : grantOf(row)
    })
  }

  async save(grant: WorkerGrant): Promise<void> {
    await this.executor.write(async () => {
      this.db.prepare(`
        INSERT INTO worker_grants (
          id, schema, group_id, principal_id, tenant_id, allowed_capabilities_json,
          max_concurrent_tasks, max_queued_tasks, priority, expires_at, enabled,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          allowed_capabilities_json = excluded.allowed_capabilities_json,
          max_concurrent_tasks = excluded.max_concurrent_tasks,
          max_queued_tasks = excluded.max_queued_tasks,
          priority = excluded.priority,
          expires_at = excluded.expires_at,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `).run(
        grant.id,
        grant.schema,
        grant.groupId,
        grant.principalId,
        grant.tenantId,
        JSON.stringify(grant.allowedCapabilities),
        grant.maxConcurrentTasks,
        grant.maxQueuedTasks,
        grant.priority,
        grant.expiresAt ?? null,
        grant.enabled ? 1 : 0,
        grant.createdBy,
        grant.createdAt,
        grant.updatedAt,
      )
    })
  }
}
