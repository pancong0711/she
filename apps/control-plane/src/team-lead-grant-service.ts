/** Human-owned Team Coordinator authority and scoped coordination grants. */

import type {
  AgentGroup,
  AgentGroupRepository,
  Clock,
  EventStore,
  IdGenerator,
  TaskRepository,
  TeamLeadGrant,
  TeamLeadGrantRepository,
  TeamLeadGrantScope,
  TeamLeadPermission,
} from '@she/core'
import { TopicManagementError } from '@she/control'
import {
  isAgentCoordinatorCapable,
  type AgentInstanceView,
  type CreateTeamLeadGrantRequest,
  type TeamLeadGrantView,
  type TeamCoordinatorView,
} from '@she/protocol'

const ALL_PERMISSIONS: readonly TeamLeadPermission[] = [
  'team.delegate_task',
  'team.cancel_child_task',
  'team.message_workers',
  'team.send_federated_message',
]

const DEFAULT_MAX_DELEGATION_DEPTH = 1
const DEFAULT_MAX_FANOUT = 3
const ACTIVE_TEAM_TASK_STATUSES = new Set(['queued', 'dispatching', 'submitted', 'running'])

export interface TeamCoordinatorPolicy {
  readonly teamGroupId: string
  readonly agentId: string
  readonly permissions: readonly TeamLeadPermission[]
  readonly maxDelegationDepth: number
  readonly maxFanout: number
  readonly grantId?: string
}

export interface TeamCoordinatorChangeInfo {
  readonly teamGroupId: string
  readonly topicId?: string
  readonly previousAgentId?: string
  readonly coordinatorAgentId?: string
  readonly coordinatorEpoch: number
  readonly memberAgentIds: readonly string[]
}

export interface TeamLeadGrantServiceDeps {
  readonly grants: TeamLeadGrantRepository
  readonly groups: AgentGroupRepository
  readonly tasks: TaskRepository
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly events: EventStore
  /**
   * Optional runtime hook invoked when the Team Coordinator identity changes.
   * It is used to invalidate team collaboration sessions so the next prompt
   * starts with the new role/Coordinator context.
   */
  readonly onCoordinatorChanged?: (info: TeamCoordinatorChangeInfo) => Promise<void> | void
  /**
   * Optional active-turn probe (in-memory AgentTurnCoordinator + busy sessions).
   * Coordinator changes must not race a running Worker/Coordinator turn.
   */
  readonly hasActiveWork?: (input: {
    readonly teamGroupId: string
    readonly topicId?: string
    readonly memberAgentIds: readonly string[]
  }) => Promise<{ readonly active: boolean; readonly detail?: string }> | { readonly active: boolean; readonly detail?: string }
}

export function teamLeadGrantView(grant: TeamLeadGrant): TeamLeadGrantView {
  return {
    id: grant.id,
    schema: 1,
    scope: grant.scope,
    leaderAgentId: grant.leaderAgentId,
    permissions: grant.permissions,
    maxDelegationDepth: grant.maxDelegationDepth,
    maxFanout: grant.maxFanout,
    ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
    createdBy: grant.createdBy,
    createdAt: grant.createdAt,
    ...(grant.revokedAt === undefined ? {} : { revokedAt: grant.revokedAt }),
  }
}

function assertCoordinatorCapable(agent: AgentInstanceView, agentId: string): void {
  // Capability profile is authoritative for all live runtimes. The legacy
  // agentRole fallback lives inside isAgentCoordinatorCapable() and is only
  // reachable for pre-profile registrations.
  if (!isAgentCoordinatorCapable(agent)) {
    throw new TopicManagementError(
      'conflict',
      `agent ${agentId} is not coordinator-capable (requires canCoordinate=true and teamTools=full)`,
    )
  }
}

export class TeamLeadGrantService {
  constructor(private readonly deps: TeamLeadGrantServiceDeps) {}

  async list(query: { readonly teamGroupId?: string; readonly rootTaskId?: string } = {}): Promise<readonly TeamLeadGrantView[]> {
    const grants = query.teamGroupId !== undefined
      ? await this.deps.grants.listByTeam(query.teamGroupId)
      : query.rootTaskId !== undefined
        ? await this.deps.grants.listByRootTask(query.rootTaskId)
        : await this.deps.grants.listAll()
    return grants.map(teamLeadGrantView)
  }

  /**
   * The unique current Coordinator for a TeamGroup. `AgentGroup.coordinatorAgentId`
   * is the authority; the active team grant fallback only covers stores that
   * have not yet run the startup backfill migration.
   */
  async coordinatorAgentId(teamGroupId: string): Promise<string | undefined> {
    const group = await this.deps.groups.get(teamGroupId)
    if (group === undefined || group.kind !== 'team') return undefined
    const coordinator = group.coordinatorAgentId?.trim()
    if (coordinator !== undefined && coordinator !== '') return coordinator
    // Legacy fallback for pre-migration stores where the field was not yet
    // backfilled. Startup migration writes the authoritative group field.
    return (await this.pickActive(await this.deps.grants.listByTeam(teamGroupId)))?.leaderAgentId
  }

  /**
   * Effective policy for the current Coordinator. If a team-scoped grant was
   * explicitly created and is now expired/revoked, actions fail closed instead
   * of silently falling back to defaults.
   */
  async coordinatorPolicy(teamGroupId: string): Promise<TeamCoordinatorPolicy | undefined> {
    const agentId = await this.coordinatorAgentId(teamGroupId)
    if (agentId === undefined || agentId === '') return undefined
    const teamGrants = (await this.deps.grants.listByTeam(teamGroupId))
      .filter(grant => grant.leaderAgentId === agentId)
    const grant = this.pickActive(teamGrants)
    if (grant === undefined && teamGrants.length > 0) {
      // The Identity remains the Team Coordinator, but an explicitly scoped
      // permission grant is expired/revoked. Fail closed on actions instead of
      // silently restoring ALL permissions.
      return {
        teamGroupId,
        agentId,
        permissions: [],
        maxDelegationDepth: 0,
        maxFanout: 0,
      }
    }
    return {
      teamGroupId,
      agentId,
      permissions: grant?.permissions ?? ALL_PERMISSIONS,
      maxDelegationDepth: grant?.maxDelegationDepth ?? DEFAULT_MAX_DELEGATION_DEPTH,
      maxFanout: grant?.maxFanout ?? DEFAULT_MAX_FANOUT,
      ...(grant === undefined ? {} : { grantId: grant.id }),
    }
  }

  async activeTeamLead(teamGroupId: string): Promise<TeamLeadGrant | undefined> {
    const coordinator = await this.coordinatorAgentId(teamGroupId)
    if (coordinator === undefined) return undefined
    // Returns the active team-scoped grant payload for the current identity;
    // permission expiry is handled by coordinatorPolicy().
    return this.pickActive(await this.deps.grants.listByTeam(teamGroupId), coordinator)
  }

  async activeTaskLead(rootTaskId: string): Promise<TeamLeadGrant | undefined> {
    return this.pickActive(await this.deps.grants.listByRootTask(rootTaskId))
  }

  async hasPermission(
    agentId: string,
    permission: TeamLeadPermission,
    scope: { readonly teamGroupId?: string; readonly rootTaskId?: string },
  ): Promise<boolean> {
    if (scope.teamGroupId !== undefined) {
      const policy = await this.coordinatorPolicy(scope.teamGroupId)
      return policy?.agentId === agentId && policy.permissions.includes(permission)
    }
    if (scope.rootTaskId !== undefined) {
      const grants = await this.deps.grants.listByRootTask(scope.rootTaskId)
      return this.pickActive(grants, agentId)?.permissions.includes(permission) === true
    }
    return false
  }

  /** Explicitly set or switch the unique Team Coordinator. */
  async setTeamCoordinator(
    teamGroupId: string,
    leaderAgentId: string,
    actorId: string,
  ): Promise<TeamCoordinatorView> {
    const group = await this.requireTeamGroup(teamGroupId)
    const agentId = leaderAgentId.trim()
    if (agentId === '') throw new TopicManagementError('invalid_request', 'agentId must not be empty')
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${agentId}`)
    assertCoordinatorCapable(agent, agentId)
    const members = await this.deps.groups.listMembers(group.id)
    if (!members.some(member => member.enabled && member.agentId === agentId)) {
      throw new TopicManagementError('conflict', `agent ${agentId} is not an enabled member of team ${group.id}`)
    }
    const current = await this.coordinatorAgentId(group.id)
    if (current === agentId) return { teamGroupId: group.id, coordinatorAgentId: agentId }

    const memberAgentIds = members.filter(member => member.enabled).map(member => member.agentId)
    const activeWork = await this.activeWorkDetail(group, memberAgentIds)
    if (activeWork !== undefined) {
      throw new TopicManagementError(
        'conflict',
        `team ${group.id} has ${activeWork}; finish or cancel it before switching coordinator`,
      )
    }

    const now = this.deps.clock.now()
    const previous = group.coordinatorAgentId
    const coordinatorEpoch = (group.coordinatorEpoch ?? 0) + 1
    await this.revokeActiveTeamGrants(group.id, actorId, 'coordinator switched')
    await this.deps.onCoordinatorChanged?.({
      teamGroupId: group.id,
      ...(group.topicId === undefined ? {} : { topicId: group.topicId }),
      ...(previous === undefined ? {} : { previousAgentId: previous }),
      coordinatorAgentId: agentId,
      coordinatorEpoch,
      memberAgentIds,
    })
    await this.deps.groups.save({
      ...group,
      coordinatorAgentId: agentId,
      coordinatorEpoch,
      updatedAt: now,
    })
    // Coordinator identity is independent from optional permission grants.
    // The new Coordinator receives safe defaults until the Owner creates a
    // scoped TeamLeadGrant for custom limits.
    await this.appendCoordinatorEvent(group, previous, agentId, coordinatorEpoch, actorId, now)
    return { teamGroupId: group.id, coordinatorAgentId: agentId }
  }

  /** Clear the current Team Coordinator after checking for active delegated work. */
  async clearTeamCoordinator(teamGroupId: string, actorId: string): Promise<TeamCoordinatorView> {
    const group = await this.requireTeamGroup(teamGroupId)
    const current = group.coordinatorAgentId ?? await this.coordinatorAgentId(group.id)
    if (current === undefined) return { teamGroupId: group.id }
    const members = await this.deps.groups.listMembers(group.id)
    const memberAgentIds = members.filter(member => member.enabled).map(member => member.agentId)
    const activeWork = await this.activeWorkDetail(group, memberAgentIds)
    if (activeWork !== undefined) {
      throw new TopicManagementError(
        'conflict',
        `team ${group.id} has ${activeWork}; finish or cancel it before clearing coordinator`,
      )
    }
    await this.clearCoordinatorInternal(group, current, actorId, 'coordinator cleared')
    return { teamGroupId: group.id }
  }

  /**
   * Assign the first coordinator-capable enabled member when a Team has none.
   * Called after member additions so a new Team works without an extra step.
   */
  async autoAssignCoordinator(teamGroupId: string, actorId: string): Promise<string | undefined> {
    const group = await this.deps.groups.get(teamGroupId)
    if (group === undefined || group.kind !== 'team' || !group.enabled) return undefined
    const current = await this.coordinatorAgentId(teamGroupId)
    if (current !== undefined) return current
    const members = (await this.deps.groups.listMembers(teamGroupId))
      .filter(member => member.enabled)
      .sort((left, right) => left.addedAt - right.addedAt || left.agentId.localeCompare(right.agentId))
    for (const member of members) {
      const agent = await this.deps.getAgent(member.agentId)
      if (agent?.enabled === true && isAgentCoordinatorCapable(agent)) {
        const result = await this.setTeamCoordinator(teamGroupId, member.agentId, actorId)
        return result.coordinatorAgentId
      }
    }
    return undefined
  }

  /**
   * Reconcile after membership changes. If the current coordinator is no
   * longer an enabled capable member, clear it and optionally promote the first
   * eligible remaining member. Active delegated tasks block implicit clearing.
   */
  async reconcileCoordinator(teamGroupId: string, actorId: string): Promise<string | undefined> {
    const group = await this.deps.groups.get(teamGroupId)
    if (group === undefined || group.kind !== 'team' || !group.enabled) return undefined
    const current = await this.coordinatorAgentId(teamGroupId)
    if (current !== undefined) {
      const members = await this.deps.groups.listMembers(teamGroupId)
      const agent = await this.deps.getAgent(current)
      const stillValid = members.some(member => member.enabled && member.agentId === current)
        && agent?.enabled === true
        && isAgentCoordinatorCapable(agent)
      if (stillValid) return current
      const memberAgentIds = members.filter(member => member.enabled).map(member => member.agentId)
      const activeWork = await this.activeWorkDetail(group, memberAgentIds)
      if (activeWork !== undefined) {
        throw new TopicManagementError(
          'conflict',
          `team ${teamGroupId} active coordinator ${current} is no longer eligible and ${activeWork}`,
        )
      }
      await this.clearCoordinatorInternal(group, current, actorId, 'coordinator no longer eligible')
    }
    return await this.autoAssignCoordinator(teamGroupId, actorId)
  }

  async create(input: CreateTeamLeadGrantRequest, createdBy: string): Promise<TeamLeadGrantView> {
    const leaderAgentId = input.leaderAgentId.trim()
    if (leaderAgentId === '') throw new TopicManagementError('invalid_request', 'leaderAgentId must not be empty')
    const agent = await this.deps.getAgent(leaderAgentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${leaderAgentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${leaderAgentId}`)
    assertCoordinatorCapable(agent, leaderAgentId)

    const scope = this.normalizeScope(input.scope)
    if (scope.kind === 'team') {
      const group = await this.requireTeamGroup(scope.teamGroupId)
      const members = await this.deps.groups.listMembers(scope.teamGroupId)
      if (!members.some(member => member.enabled && member.agentId === leaderAgentId)) {
        throw new TopicManagementError('conflict', `agent ${leaderAgentId} is not an enabled member of team ${scope.teamGroupId}`)
      }
      const current = await this.coordinatorAgentId(scope.teamGroupId)
      if (current !== undefined && current !== leaderAgentId) {
        throw new TopicManagementError(
          'conflict',
          `team ${scope.teamGroupId} already has an active coordinator: ${current}. Switch coordinator explicitly before changing grants.`,
        )
      }
      if (current === leaderAgentId) {
        const existing = this.pickActive(await this.deps.grants.listByTeam(scope.teamGroupId), leaderAgentId)
        if (existing !== undefined) {
          throw new TopicManagementError(
            'conflict',
            `team ${scope.teamGroupId} already has an active coordinator grant: ${existing.id}`,
          )
        }
      } else {
        const coordinatorEpoch = (group.coordinatorEpoch ?? 0) + 1
        await this.deps.groups.save({
          ...group,
          coordinatorAgentId: leaderAgentId,
          coordinatorEpoch,
          updatedAt: this.deps.clock.now(),
        })
        await this.deps.onCoordinatorChanged?.({
          teamGroupId: group.id,
          ...(group.topicId === undefined ? {} : { topicId: group.topicId }),
          coordinatorAgentId: leaderAgentId,
          coordinatorEpoch,
          memberAgentIds: members.filter(member => member.enabled).map(member => member.agentId),
        })
      }
    } else if (scope.kind === 'task') {
      const task = await this.deps.tasks.get(scope.rootTaskId)
      if (task === undefined) throw new TopicManagementError('not_found', `root task not found: ${scope.rootTaskId}`)
    } else if (scope.conversationKey.trim() === '') {
      throw new TopicManagementError('invalid_request', 'conversationKey must not be empty')
    }

    const permissions = [...new Set(input.permissions ?? ALL_PERMISSIONS)]
    if (permissions.length === 0) throw new TopicManagementError('invalid_request', 'permissions must not be empty')
    const maxDelegationDepth = input.maxDelegationDepth ?? DEFAULT_MAX_DELEGATION_DEPTH
    const maxFanout = input.maxFanout ?? DEFAULT_MAX_FANOUT
    if (!Number.isInteger(maxDelegationDepth) || maxDelegationDepth < 0 || maxDelegationDepth > 8) {
      throw new TopicManagementError('invalid_request', 'maxDelegationDepth must be between 0 and 8')
    }
    if (!Number.isInteger(maxFanout) || maxFanout < 1 || maxFanout > 20) {
      throw new TopicManagementError('invalid_request', 'maxFanout must be between 1 and 20')
    }
    if (input.expiresAt !== undefined && (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= this.deps.clock.now())) {
      throw new TopicManagementError('invalid_request', 'expiresAt must be a future millisecond timestamp')
    }

    const now = this.deps.clock.now()
    const grant: TeamLeadGrant = {
      id: this.deps.ids.next('lead'),
      schema: 1,
      scope,
      leaderAgentId,
      permissions,
      maxDelegationDepth,
      maxFanout,
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      createdBy,
      createdAt: now,
    }
    await this.deps.grants.save(grant)
    await this.appendEvent(grant, false)
    return teamLeadGrantView(grant)
  }

  async revoke(grantId: string, _actorId: string): Promise<TeamLeadGrantView> {
    const grant = await this.deps.grants.get(grantId)
    if (grant === undefined) throw new TopicManagementError('not_found', `team lead grant not found: ${grantId}`)
    if (grant.revokedAt !== undefined) return teamLeadGrantView(grant)
    const revoked: TeamLeadGrant = { ...grant, revokedAt: this.deps.clock.now() }
    await this.deps.grants.save(revoked)
    // Compatibility: old callers used team-scoped grant revocation as the way
    // to remove a Coordinator. New callers should use clearTeamCoordinator().
    if (grant.scope.kind === 'team') {
      const group = await this.deps.groups.get(grant.scope.teamGroupId)
      if (group?.coordinatorAgentId === grant.leaderAgentId) {
        const next: AgentGroup = { ...group, updatedAt: this.deps.clock.now() }
        delete (next as { coordinatorAgentId?: string }).coordinatorAgentId
        await this.deps.groups.save(next)
      }
    }
    await this.appendEvent(revoked, true)
    return teamLeadGrantView(revoked)
  }

  private async requireTeamGroup(teamGroupId: string): Promise<AgentGroup> {
    const group = await this.deps.groups.get(teamGroupId)
    if (group === undefined) throw new TopicManagementError('not_found', `team group not found: ${teamGroupId}`)
    if (group.kind !== 'team') throw new TopicManagementError('conflict', `group is not a team group: ${teamGroupId}`)
    if (!group.enabled) throw new TopicManagementError('conflict', `team group is disabled: ${teamGroupId}`)
    if (group.archivedAt !== undefined) throw new TopicManagementError('conflict', `team group is archived: ${teamGroupId}`)
    return group
  }

  private async activeWorkDetail(group: AgentGroup, memberAgentIds: readonly string[]): Promise<string | undefined> {
    const activeTask = this.deps.tasks.findActiveByTeamGroup !== undefined
      ? await this.deps.tasks.findActiveByTeamGroup(group.id)
      : (await this.deps.tasks.listAll()).find(task =>
          task.teamGroupId === group.id
          && ACTIVE_TEAM_TASK_STATUSES.has(task.status))
    if (activeTask !== undefined) return `active team task ${activeTask.id}`
    if (this.deps.hasActiveWork === undefined) return undefined
    const result = await this.deps.hasActiveWork({
      teamGroupId: group.id,
      ...(group.topicId === undefined ? {} : { topicId: group.topicId }),
      memberAgentIds,
    })
    if (!result.active) return undefined
    return result.detail ?? 'an active agent turn'
  }

  private async revokeActiveTeamGrants(teamGroupId: string, actorId: string, reason: string): Promise<void> {
    const now = this.deps.clock.now()
    const active = (await this.deps.grants.listByTeam(teamGroupId)).filter(grant => grant.revokedAt === undefined)
    for (const grant of active) {
      const revoked: TeamLeadGrant = { ...grant, revokedAt: now }
      await this.deps.grants.save(revoked)
      await this.appendEvent(revoked, true, actorId, reason)
    }
  }

  private async clearCoordinatorInternal(
    group: AgentGroup,
    current: string,
    actorId: string,
    reason: string,
  ): Promise<void> {
    const now = this.deps.clock.now()
    const coordinatorEpoch = (group.coordinatorEpoch ?? 0) + 1
    const members = await this.deps.groups.listMembers(group.id)
    await this.revokeActiveTeamGrants(group.id, actorId, reason)
    await this.deps.onCoordinatorChanged?.({
      teamGroupId: group.id,
      ...(group.topicId === undefined ? {} : { topicId: group.topicId }),
      previousAgentId: current,
      coordinatorEpoch,
      memberAgentIds: members.filter(member => member.enabled).map(member => member.agentId),
    })
    const next: AgentGroup = { ...group, coordinatorEpoch, updatedAt: now }
    delete (next as { coordinatorAgentId?: string }).coordinatorAgentId
    await this.deps.groups.save(next)
    await this.appendCoordinatorEvent(group, current, undefined, coordinatorEpoch, actorId, now, reason)
  }

  private normalizeScope(scope: TeamLeadGrantScope): TeamLeadGrantScope {
    if (scope.kind === 'team') {
      const teamGroupId = scope.teamGroupId.trim()
      if (teamGroupId === '') throw new TopicManagementError('invalid_request', 'teamGroupId must not be empty')
      return { kind: 'team', teamGroupId }
    }
    if (scope.kind === 'task') {
      const rootTaskId = scope.rootTaskId.trim()
      if (rootTaskId === '') throw new TopicManagementError('invalid_request', 'rootTaskId must not be empty')
      return { kind: 'task', rootTaskId }
    }
    return { kind: 'conversation', conversationKey: scope.conversationKey.trim() }
  }

  private pickActive(grants: readonly TeamLeadGrant[], agentId?: string): TeamLeadGrant | undefined {
    const now = this.deps.clock.now()
    return grants
      .filter(grant => grant.revokedAt === undefined)
      .filter(grant => grant.expiresAt === undefined || grant.expiresAt > now)
      .filter(grant => agentId === undefined || grant.leaderAgentId === agentId)
      .sort((left, right) => right.createdAt - left.createdAt)[0]
  }

  private async appendEvent(grant: TeamLeadGrant, revoked: boolean, actorId?: string, reason?: string): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'team_lead_grant',
      aggregateId: grant.id,
      type: revoked ? 'team_lead_grant.revoked' : 'team_lead_grant.changed',
      occurredAt: this.deps.clock.now(),
      payload: {
        grantId: grant.id,
        scopeKind: grant.scope.kind,
        ...(grant.scope.kind === 'team' ? { teamGroupId: grant.scope.teamGroupId } : {}),
        ...(grant.scope.kind === 'task' ? { rootTaskId: grant.scope.rootTaskId } : {}),
        ...(grant.scope.kind === 'conversation' ? { conversationKey: grant.scope.conversationKey } : {}),
        leaderAgentId: grant.leaderAgentId,
        revoked,
        ...(actorId === undefined ? {} : { actorId }),
        ...(reason === undefined ? {} : { reason }),
        occurredAt: this.deps.clock.now(),
      },
    }])
  }

  private async appendCoordinatorEvent(
    group: AgentGroup,
    previousAgentId: string | undefined,
    nextAgentId: string | undefined,
    coordinatorEpoch: number,
    actorId: string,
    occurredAt: number,
    reason?: string,
  ): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'agent_group',
      aggregateId: group.id,
      type: 'agent_group.changed',
      occurredAt,
      payload: {
        groupId: group.id,
        kind: group.kind,
        changedFields: ['coordinatorAgentId'],
        enabled: group.enabled,
        ...(previousAgentId === undefined ? {} : { previousCoordinatorAgentId: previousAgentId }),
        ...(nextAgentId === undefined ? {} : { coordinatorAgentId: nextAgentId }),
        coordinatorEpoch,
        actorId,
        ...(reason === undefined ? {} : { reason }),
      },
    }])
  }
}
