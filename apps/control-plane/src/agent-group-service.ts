/** Agent group, membership and public-worker grant management. */

import type {
  AgentGroup,
  AgentGroupMember,
  AgentGroupRepository,
  Clock,
  EventStore,
  IdGenerator,
  SheDomainEvent,
  StoredEvent,
  WorkerDataPolicy,
  WorkerGrant,
  WorkerGrantRepository,
} from '@she/core'
import { parseEventCursor } from '@she/core'
import { TopicManagementError } from '@she/control'
import type {
  AddAgentGroupMemberRequest,
  AgentGroupAuditEventView,
  AgentGroupAuditPageView,
  AgentGroupMemberView,
  AgentGroupView,
  AgentGroupWithMembersView,
  ArchiveAgentGroupRequest,
  CreateAgentGroupRequest,
  CreateWorkerGrantRequest,
  UpdateAgentGroupRequest,
  UpdateWorkerGrantRequest,
  WorkerGrantView,
} from '@she/protocol'

export interface AgentGroupAgentLookupView {
  readonly id: string
  readonly enabled: boolean
  /** @deprecated Legacy metadata; Team role comes from AgentGroup.coordinatorAgentId. */
  readonly agentRole?: 'secretary' | 'worker' | 'custom'
}

export type AgentGroupAgentLookup = (agentId: string) => Promise<AgentGroupAgentLookupView | undefined> | AgentGroupAgentLookupView | undefined

/** Host-side reconciliation hook fired after a Team membership mutation commits. */
export interface AgentGroupMembershipChange {
  readonly action: 'added' | 'removed'
  readonly groupId: string
  readonly agentId: string
}


export interface AgentGroupServiceDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly groups: AgentGroupRepository
  readonly workerGrants: WorkerGrantRepository
  readonly events: EventStore
  readonly getAgent: AgentGroupAgentLookup
  /** Topic lookup used to validate TeamGroup → Topic associations. */
  readonly getTopic: (topicId: string) => Promise<{ readonly id: string; readonly status: string } | undefined>
  /** Optional post-commit Team shared-folder mount reconciliation. */
  readonly onTeamMembershipChanged?: (change: AgentGroupMembershipChange) => Promise<void> | void
}

function requiredText(value: string | undefined, field: string, max = 200): string {
  const text = value?.trim() ?? ''
  if (text === '') throw new TopicManagementError('invalid_request', `${field} must not be empty`)
  if (text.length > max) throw new TopicManagementError('invalid_request', `${field} is too long`)
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new TopicManagementError('invalid_request', `${field} must not contain control characters`)
  return text
}

function optionalText(value: string | undefined, field: string, max = 2_000): string | undefined {
  if (value === undefined) return undefined
  const text = value.trim()
  if (text === '') return undefined
  if (text.length > max) throw new TopicManagementError('invalid_request', `${field} is too long`)
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new TopicManagementError('invalid_request', `${field} must not contain control characters`)
  return text
}

function normalizeCapabilities(value: readonly string[] | undefined): readonly string[] {
  if (value === undefined) return []
  const result = [...new Set(value.map(item => item.trim()).filter(item => item !== ''))]
  if (result.length > 100) throw new TopicManagementError('invalid_request', 'capabilities contains too many entries')
  for (const item of result) {
    if (item.length > 200 || /[\u0000-\u001f\u007f]/.test(item)) {
      throw new TopicManagementError('invalid_request', 'capability is invalid')
    }
  }
  return result
}

function normalizeScope(input: CreateAgentGroupRequest): AgentGroup['scope'] {
  if (input.scope.kind === 'owner') return { kind: 'owner' }
  if (input.scope.kind === 'tenant') {
    return { kind: 'tenant', tenantId: requiredText(input.scope.tenantId, 'scope.tenantId') }
  }
  if (input.scope.kind === 'shared') return { kind: 'shared' }
  throw new TopicManagementError('invalid_request', 'invalid agent group scope')
}

function resolveVisibility(input: Pick<CreateAgentGroupRequest, 'kind' | 'scope' | 'visibility'>, current?: AgentGroup): AgentGroup['visibility'] {
  const visibility = input.visibility ?? current?.visibility ?? 'private'
  if (visibility !== 'private' && visibility !== 'tenant' && visibility !== 'public') {
    throw new TopicManagementError('invalid_request', 'invalid agent group visibility')
  }
  if (input.scope.kind === 'shared' && visibility !== 'public') {
    throw new TopicManagementError('invalid_request', 'shared worker pools must be public visibility')
  }
  if (input.kind !== 'worker' && input.scope.kind === 'shared') {
    throw new TopicManagementError('invalid_request', 'only worker groups can use shared scope')
  }
  if (input.kind === 'team' && visibility === 'public') {
    throw new TopicManagementError('invalid_request', 'team groups cannot be public')
  }
  return visibility
}

function normalizeSchedulingPolicy(input: CreateAgentGroupRequest): AgentGroup['schedulingPolicy'] {
  if (input.schedulingPolicy === undefined) return undefined
  if (input.kind !== 'worker') throw new TopicManagementError('invalid_request', 'schedulingPolicy is only valid for worker groups')
  if (input.schedulingPolicy.strategy !== 'least-queue') {
    throw new TopicManagementError('invalid_request', 'unsupported worker group scheduling strategy')
  }
  const max = input.schedulingPolicy.maxConcurrentTasks
  if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > 1_000)) {
    throw new TopicManagementError('invalid_request', 'schedulingPolicy.maxConcurrentTasks must be between 1 and 1000')
  }
  return {
    strategy: 'least-queue',
    ...(max === undefined ? {} : { maxConcurrentTasks: max }),
  }
}


const DEFAULT_SHARED_DATA_POLICY: WorkerDataPolicy = {
  mode: 'ephemeral',
  retentionMs: 5 * 60_000,
  scrubScopes: ['scratch', 'cache', 'outbox', 'inbox'],
  restartAfterScrub: true,
  allowFollowUpWithinTtl: true,
}

function normalizeDataPolicy(
  value: AgentGroup['dataPolicy'] | null | undefined,
  kind: AgentGroup['kind'],
  scope: AgentGroup['scope'],
  current?: AgentGroup['dataPolicy'],
): AgentGroup['dataPolicy'] {
  if (kind !== 'worker') {
    if (value !== undefined && value !== null) throw new TopicManagementError('invalid_request', 'only worker groups can have a worker data policy')
    return undefined
  }
  const fallback = current ?? (scope.kind === 'shared' ? DEFAULT_SHARED_DATA_POLICY : undefined)
  const policy = value === null
    ? (scope.kind === 'shared' ? DEFAULT_SHARED_DATA_POLICY : undefined)
    : (value ?? fallback)
  if (policy === undefined) return undefined
  if (policy.mode !== 'ephemeral' && policy.mode !== 'ttl' && policy.mode !== 'persistent') {
    throw new TopicManagementError('invalid_request', 'invalid worker data mode')
  }
  const shared = scope.kind === 'shared'
  if (shared && policy.mode === 'persistent') {
    throw new TopicManagementError('invalid_request', 'shared public worker pools cannot use persistent data mode')
  }
  if (!Number.isSafeInteger(policy.retentionMs) || policy.retentionMs < 0 || policy.retentionMs > 30 * 24 * 60 * 60_000) {
    throw new TopicManagementError('invalid_request', 'worker data retentionMs must be between 0 and 30 days')
  }
  const allowedScopes = new Set(['scratch', 'cache', 'outbox', 'inbox', 'home'])
  if (!Array.isArray(policy.scrubScopes) || policy.scrubScopes.length === 0 || policy.scrubScopes.some(item => !allowedScopes.has(item))) {
    throw new TopicManagementError('invalid_request', 'worker data scrubScopes are invalid')
  }
  if (shared && policy.restartAfterScrub !== true) {
    throw new TopicManagementError('invalid_request', 'shared public worker pools must restart after scrub')
  }
  return {
    mode: policy.mode,
    retentionMs: policy.retentionMs,
    scrubScopes: [...new Set(policy.scrubScopes)],
    restartAfterScrub: policy.restartAfterScrub,
    allowFollowUpWithinTtl: policy.allowFollowUpWithinTtl,
  }
}

function groupView(group: AgentGroup): AgentGroupView {
  return {
    id: group.id,
    schema: 1,
    name: group.name,
    ...(group.description === undefined ? {} : { description: group.description }),
    kind: group.kind,
    scope: group.scope,
    visibility: group.visibility,
    capabilities: group.capabilities,
    enabled: group.enabled,
    ...(group.topicId === undefined ? {} : { topicId: group.topicId }),
    ...(group.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: group.coordinatorAgentId }),
    ...(group.coordinatorEpoch === undefined ? {} : { coordinatorEpoch: group.coordinatorEpoch }),
    ...(group.schedulingPolicy === undefined ? {} : { schedulingPolicy: group.schedulingPolicy }),
    ...(group.dataPolicy === undefined ? {} : { dataPolicy: group.dataPolicy }),
    ...(group.archivedAt === undefined ? {} : { archivedAt: group.archivedAt }),
    ...(group.archivedBy === undefined ? {} : { archivedBy: group.archivedBy }),
    ...(group.archiveReason === undefined ? {} : { archiveReason: group.archiveReason }),
    createdBy: group.createdBy,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  }
}

function memberView(member: AgentGroupMember): AgentGroupMemberView {
  return {
    groupId: member.groupId,
    agentId: member.agentId,
    enabled: member.enabled,
    ...(member.weight === undefined ? {} : { weight: member.weight }),
    addedBy: member.addedBy,
    addedAt: member.addedAt,
  }
}

function grantView(grant: WorkerGrant): WorkerGrantView {
  return {
    id: grant.id,
    schema: 1,
    groupId: grant.groupId,
    principalId: grant.principalId,
    tenantId: grant.tenantId,
    allowedCapabilities: grant.allowedCapabilities,
    maxConcurrentTasks: grant.maxConcurrentTasks,
    maxQueuedTasks: grant.maxQueuedTasks,
    priority: grant.priority,
    ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
    enabled: grant.enabled,
    createdBy: grant.createdBy,
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt,
  }
}

function auditEventViewOf(item: StoredEvent<SheDomainEvent>): AgentGroupAuditEventView {
  const event = item.event
  const payload = typeof event.payload === 'object' && event.payload !== null
    ? event.payload as unknown as Record<string, unknown>
    : {}
  const changedFields = Array.isArray(payload.changedFields)
    ? payload.changedFields.filter((value): value is string => typeof value === 'string')
    : undefined
  return {
    eventId: event.eventId,
    type: event.type,
    occurredAt: event.occurredAt,
    ...(typeof payload.actorId !== 'string' ? {} : { actorId: payload.actorId }),
    ...(changedFields === undefined ? {} : { changedFields }),
    ...(typeof payload.agentId !== 'string' ? {} : { agentId: payload.agentId }),
    ...(typeof payload.enabled !== 'boolean' ? {} : { enabled: payload.enabled }),
    ...(typeof payload.reason !== 'string' ? {} : { reason: payload.reason }),
    ...(typeof payload.toolName !== 'string' ? {} : { toolName: payload.toolName }),
    ...(typeof payload.ok !== 'boolean' ? {} : { ok: payload.ok }),
    ...(Array.isArray(payload.messageIds)
      ? { messageIds: payload.messageIds.filter((value): value is string => typeof value === 'string') }
      : {}),
    ...(Array.isArray(payload.taskIds)
      ? { taskIds: payload.taskIds.filter((value): value is string => typeof value === 'string') }
      : {}),
    ...(typeof payload.errorCode !== 'string' ? {} : { errorCode: payload.errorCode }),
    ...(typeof payload.error !== 'string' ? {} : { error: payload.error }),
    ...(Array.isArray(payload.pending)
      ? {
          pending: payload.pending.flatMap(item => {
            if (typeof item !== 'object' || item === null) return []
            const pending = item as Record<string, unknown>
            if (typeof pending.agentId !== 'string' || typeof pending.status !== 'string') return []
            return [{
              agentId: pending.agentId,
              status: pending.status,
              ...(typeof pending.reason === 'string' ? { reason: pending.reason } : {}),
            }]
          }),
        }
      : {}),
  }
}

export class AgentGroupService {
  constructor(private readonly deps: AgentGroupServiceDeps) {}

  async listGroups(): Promise<readonly AgentGroupView[]> {
    return (await this.deps.groups.listAll()).map(groupView)
  }

  /** One aggregate read for Agents-page Team membership; no per-group member N+1. */
  async listGroupMemberships(): Promise<readonly AgentGroupWithMembersView[]> {
    const [groups, members] = await Promise.all([
      this.deps.groups.listAll(),
      this.deps.groups.listAllMembers(),
    ])
    const membersByGroup = new Map<string, AgentGroupMember[]>()
    for (const member of members) {
      const list = membersByGroup.get(member.groupId) ?? []
      list.push(member)
      membersByGroup.set(member.groupId, list)
    }
    return groups.map(group => ({
      group: groupView(group),
      members: (membersByGroup.get(group.id) ?? []).map(memberView),
    }))
  }

  async getGroup(id: string): Promise<AgentGroupView | undefined> {
    const group = await this.deps.groups.get(id)
    return group === undefined ? undefined : groupView(group)
  }

  async createGroup(input: CreateAgentGroupRequest, createdBy: string): Promise<AgentGroupView> {
    if (input.kind !== 'secretary' && input.kind !== 'worker' && input.kind !== 'team') {
      throw new TopicManagementError('invalid_request', 'invalid agent group kind')
    }
    const name = requiredText(input.name, 'name')
    if (await this.deps.groups.findByName(name) !== undefined) {
      throw new TopicManagementError('conflict', `agent group name already exists: ${name}`)
    }
    const scope = normalizeScope(input)
    const now = this.deps.clock.now()
    const description = optionalText(input.description, 'description')
    const topicId = await this.resolveTopicAssociation(input.kind, input.topicId, undefined)
    const schedulingPolicy = normalizeSchedulingPolicy(input)
    const dataPolicy = normalizeDataPolicy(input.dataPolicy, input.kind, scope)
    const group: AgentGroup = {
      id: this.deps.ids.next('agent-group'),
      schema: 1,
      name,
      ...(description === undefined ? {} : { description }),
      kind: input.kind,
      scope,
      visibility: resolveVisibility({ ...input, scope }),
      capabilities: normalizeCapabilities(input.capabilities),
      enabled: true,
      ...(topicId === undefined ? {} : { topicId }),
      ...(schedulingPolicy === undefined ? {} : { schedulingPolicy }),
      ...(dataPolicy === undefined ? {} : { dataPolicy }),
      createdBy: requiredText(createdBy, 'createdBy'),
      createdAt: now,
      updatedAt: now,
    }
    await this.deps.groups.save(group)
    await this.appendGroupEvent(group, ['created'], group.createdBy)
    return groupView(group)
  }

  async updateGroup(id: string, input: UpdateAgentGroupRequest, updatedBy?: string): Promise<AgentGroupView> {
    const current = await this.deps.groups.get(id)
    if (current === undefined) throw new TopicManagementError('not_found', `agent group not found: ${id}`)
    const changed = Object.entries(input).filter(([, value]) => value !== undefined).map(([field]) => field).sort()
    if (changed.length === 0) throw new TopicManagementError('invalid_request', 'at least one agent group field is required')
    const name = input.name === undefined ? current.name : requiredText(input.name, 'name')
    if (name !== current.name) {
      const duplicate = await this.deps.groups.findByName(name)
      if (duplicate !== undefined && duplicate.id !== id) throw new TopicManagementError('conflict', `agent group name already exists: ${name}`)
    }
    const visibility = input.visibility === undefined
      ? current.visibility
      : resolveVisibility({ kind: current.kind, scope: current.scope, visibility: input.visibility }, current)
    let schedulingPolicy = current.schedulingPolicy
    if (input.schedulingPolicy === null) schedulingPolicy = undefined
    else if (input.schedulingPolicy !== undefined) {
      if (current.kind !== 'worker') throw new TopicManagementError('invalid_request', 'schedulingPolicy is only valid for worker groups')
      if (input.schedulingPolicy.strategy !== 'least-queue') throw new TopicManagementError('invalid_request', 'unsupported worker group scheduling strategy')
      const max = input.schedulingPolicy.maxConcurrentTasks
      if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > 1_000)) {
        throw new TopicManagementError('invalid_request', 'schedulingPolicy.maxConcurrentTasks must be between 1 and 1000')
      }
      schedulingPolicy = { strategy: 'least-queue', ...(max === undefined ? {} : { maxConcurrentTasks: max }) }
    }
    const description = input.description === undefined
      ? current.description
      : input.description === null
        ? undefined
        : optionalText(input.description, 'description')
    const topicId = input.topicId === undefined
      ? current.topicId
      : await this.resolveTopicAssociation(current.kind, input.topicId, current.topicId)
    const dataPolicy = normalizeDataPolicy(input.dataPolicy, current.kind, current.scope, current.dataPolicy)
    const next: AgentGroup = {
      ...current,
      name,
      ...(description === undefined ? {} : { description }),
      visibility,
      capabilities: input.capabilities === undefined ? current.capabilities : normalizeCapabilities(input.capabilities),
      enabled: input.enabled ?? current.enabled,
      ...(topicId === undefined ? {} : { topicId }),
      ...(schedulingPolicy === undefined ? {} : { schedulingPolicy }),
      ...(dataPolicy === undefined ? {} : { dataPolicy }),
      updatedAt: this.deps.clock.now(),
    }
    if (description === undefined) delete (next as { description?: string }).description
    if (topicId === undefined) delete (next as { topicId?: string }).topicId
    if (schedulingPolicy === undefined) delete (next as { schedulingPolicy?: AgentGroup['schedulingPolicy'] }).schedulingPolicy
    if (dataPolicy === undefined) delete (next as { dataPolicy?: AgentGroup['dataPolicy'] }).dataPolicy
    // Re-enabling a group through PATCH is also an implicit restore. Archived
    // metadata must never survive into an enabled group.
    if (next.enabled) {
      delete (next as { archivedAt?: number }).archivedAt
      delete (next as { archivedBy?: string }).archivedBy
      delete (next as { archiveReason?: string }).archiveReason
    }
    await this.deps.groups.save(next)
    await this.appendGroupEvent(next, changed, updatedBy)
    return groupView(next)
  }

  /**
   * Archive is a reversible soft-delete: it disables the group and records who
   * archived it and why. Memberships and audit history are retained.
   */
  async archiveGroup(id: string, input: ArchiveAgentGroupRequest, archivedBy: string): Promise<AgentGroupView> {
    const current = await this.deps.groups.get(id)
    if (current === undefined) throw new TopicManagementError('not_found', `agent group not found: ${id}`)
    if (current.archivedAt !== undefined) return groupView(current)
    const now = this.deps.clock.now()
    const reason = optionalText(input.reason, 'reason', 500)
    const next: AgentGroup = {
      ...current,
      enabled: false,
      archivedAt: now,
      archivedBy: requiredText(archivedBy, 'archivedBy'),
      ...(reason === undefined ? {} : { archiveReason: reason }),
      updatedAt: now,
    }
    await this.deps.groups.save(next)
    await this.appendGroupEvent(next, ['archived', 'enabled'], archivedBy, reason)
    return groupView(next)
  }

  /** Restore clears archive metadata and re-enables the group. */
  async restoreGroup(id: string, restoredBy: string): Promise<AgentGroupView> {
    const current = await this.deps.groups.get(id)
    if (current === undefined) throw new TopicManagementError('not_found', `agent group not found: ${id}`)
    if (current.archivedAt === undefined && current.enabled) return groupView(current)
    const next: AgentGroup = {
      ...current,
      enabled: true,
      updatedAt: this.deps.clock.now(),
    }
    delete (next as { archivedAt?: number }).archivedAt
    delete (next as { archivedBy?: string }).archivedBy
    delete (next as { archiveReason?: string }).archiveReason
    await this.deps.groups.save(next)
    await this.appendGroupEvent(next, ['restored', 'enabled'], restoredBy)
    return groupView(next)
  }

  async listAudit(id: string, limit = 100): Promise<readonly AgentGroupAuditEventView[]> {
    if (await this.deps.groups.get(id) === undefined) throw new TopicManagementError('not_found', `agent group not found: ${id}`)
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new TopicManagementError('invalid_request', 'audit limit must be between 1 and 500')
    }
    const events = this.deps.events.listLatestByAggregate === undefined
      ? (await this.deps.events.listByAggregate('agent_group', id, 500)).slice(-limit)
      : await this.deps.events.listLatestByAggregate('agent_group', id, limit)
    return [...events].reverse().map(auditEventViewOf)
  }

  /**
   * Keyset-paginated audit history, newest first. The cursor is an event-store
   * cursor (for example `evt:42`) pointing at the oldest already-read event;
   * the next page contains events strictly older than it.
   */
  async listAuditPage(id: string, cursor: string | null = null, limit = 100): Promise<AgentGroupAuditPageView> {
    if (await this.deps.groups.get(id) === undefined) throw new TopicManagementError('not_found', `agent group not found: ${id}`)
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new TopicManagementError('invalid_request', 'audit limit must be between 1 and 500')
    }
    if (cursor !== null) {
      try {
        parseEventCursor(cursor)
      } catch {
        throw new TopicManagementError('invalid_request', 'audit cursor must have the form evt:<positive-sequence>')
      }
    }
    if (this.deps.events.listByAggregatePageDesc !== undefined) {
      const page = await this.deps.events.listByAggregatePageDesc('agent_group', id, cursor, limit)
      return {
        events: page.events.map(auditEventViewOf),
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      }
    }
    // Compatibility path for stores without descending keyset pagination.
    // It still supports paging within the bounded recent scan window.
    const events = this.deps.events.listLatestByAggregate === undefined
      ? (await this.deps.events.listByAggregate('agent_group', id, 500)).slice(-500)
      : await this.deps.events.listLatestByAggregate('agent_group', id, 500)
    const before = cursor === null ? Number.POSITIVE_INFINITY : parseEventCursor(cursor)
    const older = [...events].reverse().filter(item => item.sequence < before)
    const slice = older.slice(0, limit)
    return {
      events: slice.map(auditEventViewOf),
      nextCursor: slice.at(-1)?.cursor ?? cursor,
      hasMore: older.length > limit,
    }
  }

  async listMembers(groupId: string): Promise<readonly AgentGroupMemberView[]> {
    if (await this.deps.groups.get(groupId) === undefined) throw new TopicManagementError('not_found', `agent group not found: ${groupId}`)
    return (await this.deps.groups.listMembers(groupId)).map(memberView)
  }

  async addMember(groupId: string, input: AddAgentGroupMemberRequest, addedBy: string): Promise<AgentGroupMemberView> {
    const group = await this.deps.groups.get(groupId)
    if (group === undefined) throw new TopicManagementError('not_found', `agent group not found: ${groupId}`)
    if (!group.enabled) throw new TopicManagementError('conflict', `agent group is disabled: ${groupId}`)
    const agentId = requiredText(input.agentId, 'agentId', 300)
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${agentId}`)
    if (group.kind === 'worker') {
      const existing = (await this.deps.groups.listGroupsForAgent(agentId)).filter(item => item.kind === 'worker' && item.id !== groupId)
      if (existing.length > 0) {
        throw new TopicManagementError('conflict', `worker ${agentId} already belongs to scheduling group ${existing[0]?.id ?? ''}`)
      }
    }
    // Team roles and Team MCP calls are scoped to one collaboration boundary.
    // Multi-team membership would let an Agent act as coordinator in one team
    // while invoked from another team's task/session context. WorkerGroups are
    // scheduling pools and are intentionally not restricted by this rule.
    if (group.kind === 'team') {
      const existingTeams = (await this.deps.groups.listGroupsForAgent(agentId)).filter(item => item.kind === 'team' && item.id !== groupId)
      if (existingTeams.length > 0) {
        throw new TopicManagementError('conflict', `agent ${agentId} already belongs to team group ${existingTeams[0]?.id ?? ''}`)
      }
    }
    const weight = input.weight
    if (weight !== undefined && (!Number.isInteger(weight) || weight < 1 || weight > 100)) {
      throw new TopicManagementError('invalid_request', 'weight must be an integer between 1 and 100')
    }
    if (weight !== undefined && group.kind !== 'worker') {
      throw new TopicManagementError('invalid_request', 'weight is only valid for worker groups')
    }
    const now = this.deps.clock.now()
    const member: AgentGroupMember = {
      groupId,
      agentId,
      enabled: true,
      ...(weight === undefined ? {} : { weight }),
      addedBy: requiredText(addedBy, 'addedBy'),
      addedAt: now,
    }
    await this.deps.groups.saveMember(member)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'agent_group',
      aggregateId: groupId,
      type: 'agent_group.member_added',
      occurredAt: now,
      payload: { groupId, agentId, actorId: requiredText(addedBy, 'addedBy') },
    } satisfies SheDomainEvent])
    if (group.kind === 'team' && this.deps.onTeamMembershipChanged !== undefined) {
      await this.deps.onTeamMembershipChanged({ action: 'added', groupId, agentId })
    }
    return memberView(member)
  }

  async removeMember(groupId: string, agentId: string, removedBy?: string): Promise<boolean> {
    const group = await this.deps.groups.get(groupId)
    if (group === undefined) throw new TopicManagementError('not_found', `agent group not found: ${groupId}`)
    const removed = await this.deps.groups.deleteMember(groupId, agentId)
    if (removed) {
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'agent_group',
        aggregateId: groupId,
        type: 'agent_group.member_removed',
        occurredAt: this.deps.clock.now(),
        payload: { groupId, agentId, ...(removedBy === undefined ? {} : { actorId: removedBy }) },
      } satisfies SheDomainEvent])
      if (group.kind === 'team' && this.deps.onTeamMembershipChanged !== undefined) {
        await this.deps.onTeamMembershipChanged({ action: 'removed', groupId, agentId })
      }
    }
    return removed
  }

  async listWorkerGrants(groupId?: string): Promise<readonly WorkerGrantView[]> {
    const grants = groupId === undefined ? await this.deps.workerGrants.listAll() : await this.deps.workerGrants.listByGroup(groupId)
    return grants.map(grantView)
  }

  async createWorkerGrant(input: CreateWorkerGrantRequest, createdBy: string): Promise<WorkerGrantView> {
    const group = await this.deps.groups.get(input.groupId)
    if (group === undefined) throw new TopicManagementError('not_found', `agent group not found: ${input.groupId}`)
    if (group.kind !== 'worker' || group.scope.kind !== 'shared' || group.visibility !== 'public') {
      throw new TopicManagementError('conflict', 'worker grants require a shared public worker group')
    }
    if (!group.enabled) throw new TopicManagementError('conflict', 'worker grant target group is disabled')
    const now = this.deps.clock.now()
    const maxConcurrentTasks = input.maxConcurrentTasks
    if (!Number.isInteger(maxConcurrentTasks) || maxConcurrentTasks < 1 || maxConcurrentTasks > 1_000) {
      throw new TopicManagementError('invalid_request', 'maxConcurrentTasks must be between 1 and 1000')
    }
    const maxQueuedTasks = input.maxQueuedTasks
    if (!Number.isInteger(maxQueuedTasks) || maxQueuedTasks < 0 || maxQueuedTasks > 100_000) {
      throw new TopicManagementError('invalid_request', 'maxQueuedTasks must be between 0 and 100000')
    }
    if (input.expiresAt !== undefined && (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now)) {
      throw new TopicManagementError('invalid_request', 'expiresAt must be a future epoch millisecond value')
    }
    if (input.priority !== undefined && input.priority !== 'normal' && input.priority !== 'high') {
      throw new TopicManagementError('invalid_request', 'invalid worker grant priority')
    }
    const allowedCapabilities = normalizeCapabilities(input.allowedCapabilities ?? group.capabilities)
    if (group.capabilities.length > 0 && allowedCapabilities.some(capability => !group.capabilities.includes(capability))) {
      throw new TopicManagementError('invalid_request', 'worker grant capabilities must be a subset of the worker group capabilities')
    }
    if (await this.deps.workerGrants.findByScope(group.id, requiredText(input.principalId, 'principalId'), requiredText(input.tenantId, 'tenantId')) !== undefined) {
      throw new TopicManagementError('conflict', 'an active worker grant already exists for this group/principal/tenant scope')
    }
    const grant: WorkerGrant = {
      id: this.deps.ids.next('worker-grant'),
      schema: 1,
      groupId: group.id,
      principalId: requiredText(input.principalId, 'principalId'),
      tenantId: requiredText(input.tenantId, 'tenantId'),
      allowedCapabilities,
      maxConcurrentTasks,
      maxQueuedTasks,
      priority: input.priority ?? 'normal',
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      enabled: true,
      createdBy: requiredText(createdBy, 'createdBy'),
      createdAt: now,
      updatedAt: now,
    }
    await this.deps.workerGrants.save(grant)
    await this.appendGrantEvent(grant)
    return grantView(grant)
  }

  async updateWorkerGrant(id: string, input: UpdateWorkerGrantRequest): Promise<WorkerGrantView> {
    const current = await this.deps.workerGrants.get(id)
    if (current === undefined) throw new TopicManagementError('not_found', `worker grant not found: ${id}`)
    const changed = Object.entries(input).filter(([, value]) => value !== undefined).map(([field]) => field).sort()
    if (changed.length === 0) throw new TopicManagementError('invalid_request', 'at least one worker grant field is required')
    if (input.maxConcurrentTasks !== undefined && (!Number.isInteger(input.maxConcurrentTasks) || input.maxConcurrentTasks < 1 || input.maxConcurrentTasks > 1_000)) {
      throw new TopicManagementError('invalid_request', 'maxConcurrentTasks must be between 1 and 1000')
    }
    if (input.maxQueuedTasks !== undefined && (!Number.isInteger(input.maxQueuedTasks) || input.maxQueuedTasks < 0 || input.maxQueuedTasks > 100_000)) {
      throw new TopicManagementError('invalid_request', 'maxQueuedTasks must be between 0 and 100000')
    }
    if (input.priority !== undefined && input.priority !== 'normal' && input.priority !== 'high') {
      throw new TopicManagementError('invalid_request', 'invalid worker grant priority')
    }
    if (input.expiresAt !== undefined && input.expiresAt !== null && (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= this.deps.clock.now())) {
      throw new TopicManagementError('invalid_request', 'expiresAt must be a future epoch millisecond value')
    }
    const next: WorkerGrant = {
      ...current,
      allowedCapabilities: input.allowedCapabilities === undefined ? current.allowedCapabilities : normalizeCapabilities(input.allowedCapabilities),
      maxConcurrentTasks: input.maxConcurrentTasks ?? current.maxConcurrentTasks,
      maxQueuedTasks: input.maxQueuedTasks ?? current.maxQueuedTasks,
      priority: input.priority ?? current.priority,
      enabled: input.enabled ?? current.enabled,
      updatedAt: this.deps.clock.now(),
      ...(input.expiresAt === null
        ? {}
        : input.expiresAt === undefined
          ? (current.expiresAt === undefined ? {} : { expiresAt: current.expiresAt })
          : { expiresAt: input.expiresAt }),
    }
    if (input.expiresAt === null) delete (next as { expiresAt?: number }).expiresAt
    await this.deps.workerGrants.save(next)
    await this.appendGrantEvent(next)
    return grantView(next)
  }

  async revokeWorkerGrant(id: string): Promise<WorkerGrantView> {
    const current = await this.deps.workerGrants.get(id)
    if (current === undefined) throw new TopicManagementError('not_found', `worker grant not found: ${id}`)
    const next: WorkerGrant = { ...current, enabled: false, updatedAt: this.deps.clock.now() }
    await this.deps.workerGrants.save(next)
    await this.appendGrantEvent(next)
    return grantView(next)
  }

  private async resolveTopicAssociation(
    kind: AgentGroup['kind'],
    value: string | null | undefined,
    current: string | undefined,
  ): Promise<string | undefined> {
    if (value === undefined) return current
    if (kind !== 'team') {
      throw new TopicManagementError('invalid_request', 'topicId is only valid for team groups')
    }
    if (value === null) return undefined
    const topicId = requiredText(value, 'topicId', 300)
    const topic = await this.deps.getTopic(topicId)
    if (topic === undefined) throw new TopicManagementError('not_found', `topic not found: ${topicId}`)
    if (topic.status === 'archived') throw new TopicManagementError('conflict', `topic is archived: ${topicId}`)
    return topicId
  }

  private async appendGroupEvent(
    group: AgentGroup,
    changedFields: readonly string[],
    actorId?: string,
    reason?: string,
  ): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'agent_group',
      aggregateId: group.id,
      type: 'agent_group.changed',
      occurredAt: this.deps.clock.now(),
      payload: {
        groupId: group.id,
        kind: group.kind,
        changedFields,
        enabled: group.enabled,
        ...(actorId === undefined ? {} : { actorId: requiredText(actorId, 'actorId') }),
        ...(reason === undefined ? {} : { reason }),
      },
    } satisfies SheDomainEvent])
  }

  private async appendGrantEvent(grant: WorkerGrant): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'worker_grant',
      aggregateId: grant.id,
      type: grant.enabled ? 'worker_grant.changed' : 'worker_grant.revoked',
      occurredAt: this.deps.clock.now(),
      payload: {
        grantId: grant.id,
        groupId: grant.groupId,
        principalId: grant.principalId,
        tenantId: grant.tenantId,
        enabled: grant.enabled,
      },
    } satisfies SheDomainEvent])
  }
}
