/** Human-owned, scoped coordination grants for Flat Team tasks. */

import type {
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
import type {
  AgentInstanceView,
  CreateTeamLeadGrantRequest,
  TeamLeadGrantView,
} from '@she/protocol'

const ALL_PERMISSIONS: readonly TeamLeadPermission[] = [
  'team.delegate_task',
  'team.cancel_child_task',
  'team.message_workers',
  'team.send_federated_message',
]

export interface TeamLeadGrantServiceDeps {
  readonly grants: TeamLeadGrantRepository
  readonly groups: AgentGroupRepository
  readonly tasks: TaskRepository
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly events: EventStore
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
  if (agent.capabilityProfile !== undefined) {
    if (!agent.capabilityProfile.canCoordinate || agent.capabilityProfile.teamTools !== 'full') {
      throw new TopicManagementError(
        'conflict',
        `agent ${agentId} is not coordinator-capable (requires canCoordinate=true and teamTools=full)`,
      )
    }
    return
  }
  // Compatibility for pre-profile registries: only the legacy secretary role
  // may act as coordinator. New sandbox Agents always carry a capability profile.
  if (agent.agentRole !== undefined && agent.agentRole !== 'secretary') {
    throw new TopicManagementError('conflict', `legacy agent ${agentId} must have role secretary to coordinate`)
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

  async create(input: CreateTeamLeadGrantRequest, createdBy: string): Promise<TeamLeadGrantView> {
    const leaderAgentId = input.leaderAgentId.trim()
    if (leaderAgentId === '') throw new TopicManagementError('invalid_request', 'leaderAgentId must not be empty')
    const agent = await this.deps.getAgent(leaderAgentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${leaderAgentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${leaderAgentId}`)
    assertCoordinatorCapable(agent, leaderAgentId)

    const scope = this.normalizeScope(input.scope)
    if (scope.kind === 'team') {
      const group = await this.deps.groups.get(scope.teamGroupId)
      if (group === undefined) throw new TopicManagementError('not_found', `team group not found: ${scope.teamGroupId}`)
      if (group.kind !== 'team') throw new TopicManagementError('conflict', `group is not a team group: ${scope.teamGroupId}`)
      if (!group.enabled) throw new TopicManagementError('conflict', `team group is disabled: ${scope.teamGroupId}`)
      const members = await this.deps.groups.listMembers(scope.teamGroupId)
      if (!members.some(member => member.enabled && member.agentId === leaderAgentId)) {
        throw new TopicManagementError('conflict', `agent ${leaderAgentId} is not an enabled member of team ${scope.teamGroupId}`)
      }
      const current = await this.activeTeamLead(scope.teamGroupId)
      if (current !== undefined) {
        throw new TopicManagementError(
          'conflict',
          `team ${scope.teamGroupId} already has an active coordinator: ${current.leaderAgentId}. Revoke it before assigning another.`,
        )
      }
    } else if (scope.kind === 'task') {
      const task = await this.deps.tasks.get(scope.rootTaskId)
      if (task === undefined) throw new TopicManagementError('not_found', `root task not found: ${scope.rootTaskId}`)
    } else if (scope.conversationKey.trim() === '') {
      throw new TopicManagementError('invalid_request', 'conversationKey must not be empty')
    }

    const permissions = [...new Set(input.permissions ?? ALL_PERMISSIONS)]
    if (permissions.length === 0) throw new TopicManagementError('invalid_request', 'permissions must not be empty')
    const maxDelegationDepth = input.maxDelegationDepth ?? 1
    const maxFanout = input.maxFanout ?? 3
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
    await this.appendEvent(revoked, true)
    return teamLeadGrantView(revoked)
  }

  async activeTeamLead(teamGroupId: string): Promise<TeamLeadGrant | undefined> {
    return this.pickActive(await this.deps.grants.listByTeam(teamGroupId))
  }

  async activeTaskLead(rootTaskId: string): Promise<TeamLeadGrant | undefined> {
    return this.pickActive(await this.deps.grants.listByRootTask(rootTaskId))
  }

  async hasPermission(
    agentId: string,
    permission: TeamLeadPermission,
    scope: { readonly teamGroupId?: string; readonly rootTaskId?: string },
  ): Promise<boolean> {
    const grants = scope.teamGroupId !== undefined
      ? await this.deps.grants.listByTeam(scope.teamGroupId)
      : scope.rootTaskId !== undefined
        ? await this.deps.grants.listByRootTask(scope.rootTaskId)
        : []
    return this.pickActive(grants, agentId)?.permissions.includes(permission) === true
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

  private async appendEvent(grant: TeamLeadGrant, revoked: boolean): Promise<void> {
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
        occurredAt: this.deps.clock.now(),
      },
    }])
  }
}
