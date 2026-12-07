/** Flat Team domain service: peers, capability grants and topic active-agent selection. */

import type {
  AgentModelRef,
  AddTeamMemberRequest,
  AssignTopicTeamRequest,
  CreateTeamRequest,
  SetActiveAgentRequest,
  TeamLeaderCandidateView,
  TeamMemberCapabilitiesView,
  TeamMemberModelPolicyView,
  TeamMemberView,
  TeamView,
  TopicActiveAgentView,
  UpdateTeamMemberRequest,
} from '@she/protocol'
import type {
  AgentRegistration,
  Clock,
  EventStore,
  IdGenerator,
  SheDomainEvent,
  Team,
  TeamMember,
  TeamMemberModelPolicy,
  TeamModelRef,
  TeamRepository,
  Topic,
  TopicRepository,
  UnitOfWork,
} from '@she/core'

export type FlatTeamErrorCode = 'invalid_request' | 'not_found' | 'conflict'

export class FlatTeamError extends Error {
  readonly code: FlatTeamErrorCode

  constructor(code: FlatTeamErrorCode, message: string) {
    super(message)
    this.name = 'FlatTeamError'
    this.code = code
  }
}

export interface FlatTeamAgentLookup {
  readonly id: string
  readonly displayName: string
  readonly enabled: boolean
  readonly health: AgentRegistration['health']
  readonly capabilities: readonly string[]
}

export interface FlatTeamServiceDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly teams: TeamRepository
  readonly topics: TopicRepository
  readonly events: EventStore
  readonly getAgent: (agentId: string) => Promise<FlatTeamAgentLookup | undefined>
  readonly unitOfWork?: UnitOfWork
}

function requiredText(value: string | undefined, field: string): string {
  const text = value?.trim() ?? ''
  if (text === '') throw new FlatTeamError('invalid_request', `${field} must not be empty`)
  return text
}

function uniqueStrings(values: readonly string[] | undefined): readonly string[] {
  return [...new Set((values ?? []).map(value => value.trim()).filter(value => value !== ''))]
}

function normalizeModelRef(value: AgentModelRef): TeamModelRef {
  const providerId = requiredText(value.providerId, 'modelPolicy.providerId')
  const modelId = requiredText(value.modelId, 'modelPolicy.modelId')
  return {
    providerId,
    modelId,
    ...(value.variant?.trim() ? { variant: value.variant.trim() } : {}),
    ...(value.effort?.trim() ? { effort: value.effort.trim() } : {}),
  }
}

function modelKey(value: TeamModelRef): string {
  return `${value.providerId}\u0000${value.modelId}\u0000${value.variant ?? ''}\u0000${value.effort ?? ''}`
}

function normalizeModelPolicy(value: TeamMemberModelPolicyView | null | undefined): TeamMemberModelPolicy | undefined {
  if (value === null || value === undefined) return undefined
  const allowedModels = uniqueModelRefs(value.allowedModels)
  const defaultModel = value.defaultModel === undefined ? undefined : normalizeModelRef(value.defaultModel)
  if (defaultModel !== undefined && allowedModels !== undefined && !allowedModels.some(item => modelKey(item) === modelKey(defaultModel))) {
    throw new FlatTeamError('invalid_request', 'modelPolicy.defaultModel must be included in modelPolicy.allowedModels')
  }
  const maxCreditsPerTask = value.maxCreditsPerTask
  if (maxCreditsPerTask !== undefined && (!Number.isFinite(maxCreditsPerTask) || maxCreditsPerTask <= 0)) {
    throw new FlatTeamError('invalid_request', 'modelPolicy.maxCreditsPerTask must be a positive number')
  }
  return {
    ...(defaultModel === undefined ? {} : { defaultModel }),
    ...(allowedModels === undefined ? {} : { allowedModels }),
    ...(maxCreditsPerTask === undefined ? {} : { maxCreditsPerTask }),
  }
}

function uniqueModelRefs(values: readonly AgentModelRef[] | undefined): readonly AgentModelRef[] | undefined {
  if (values === undefined) return undefined
  const seen = new Set<string>()
  const result: AgentModelRef[] = []
  for (const value of values) {
    const normalized = normalizeModelRef(value)
    const key = modelKey(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
  }
  return result.length === 0 ? undefined : result
}

function memberCapabilitiesView(member: TeamMember): TeamMemberCapabilitiesView {
  return member.capabilities
}

function modelPolicyView(member: TeamMember): TeamMemberModelPolicyView | undefined {
  if (member.modelPolicy === undefined) return undefined
  return {
    ...(member.modelPolicy.defaultModel === undefined ? {} : { defaultModel: member.modelPolicy.defaultModel }),
    ...(member.modelPolicy.allowedModels === undefined ? {} : { allowedModels: member.modelPolicy.allowedModels }),
    ...(member.modelPolicy.maxCreditsPerTask === undefined ? {} : { maxCreditsPerTask: member.modelPolicy.maxCreditsPerTask }),
  }
}

export function teamMemberView(member: TeamMember): TeamMemberView {
  const policy = modelPolicyView(member)
  return {
    teamId: member.teamId,
    agentId: member.agentId,
    capabilities: memberCapabilitiesView(member),
    allowedDelegateTargets: member.allowedDelegateTargets,
    ...(policy === undefined ? {} : { modelPolicy: policy }),
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
  }
}

/**
 * Flat Team MVP.
 *
 * - membership is explicit;
 * - any member with canExecute may become topic active agent;
 * - canDelegate is a scoped capability, not a permanent secretary title;
 * - model policy is constrained by the user-managed allowed list.
 */
export class FlatTeamService {
  constructor(private readonly deps: FlatTeamServiceDeps) {}

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  private async requireTeam(teamId: string): Promise<Team> {
    const team = await this.deps.teams.get(teamId)
    if (team === undefined) throw new FlatTeamError('not_found', `team not found: ${teamId}`)
    return team
  }

  private async findAgent(agentId: string): Promise<FlatTeamAgentLookup> {
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new FlatTeamError('not_found', `agent not found: ${agentId}`)
    return agent
  }

  private async requireExecutableAgent(agentId: string): Promise<FlatTeamAgentLookup> {
    const agent = await this.findAgent(agentId)
    if (!agent.enabled) throw new FlatTeamError('conflict', `agent is not available: ${agent.displayName}`)
    if (!agent.capabilities.includes('agent.prompt')) {
      throw new FlatTeamError('conflict', `agent ${agentId} does not declare agent.prompt`)
    }
    return agent
  }

  private async validateAllowedDelegateTargets(teamId: string, agentId: string, targets: readonly string[]): Promise<void> {
    for (const targetId of targets) {
      if (targetId === agentId) {
        throw new FlatTeamError('invalid_request', 'allowedDelegateTargets must not include the member itself')
      }
      const target = await this.deps.teams.getMember(teamId, targetId)
      if (target === undefined) {
        throw new FlatTeamError('invalid_request', `delegate target is not a team member: ${targetId}`)
      }
      if (!target.capabilities.canExecute) {
        throw new FlatTeamError('invalid_request', `delegate target cannot execute: ${targetId}`)
      }
    }
  }

  private async topicsUsingActiveAgent(teamId: string, agentId: string): Promise<readonly Topic[]> {
    return (await this.deps.topics.listAll())
      .filter(topic => topic.teamId === teamId && topic.defaultAgentId === agentId)
  }

  private async touchTeam(team: Team, now: number): Promise<Team> {
    if (team.updatedAt === now) return team
    const next: Team = { ...team, updatedAt: now }
    await this.deps.teams.save(next)
    return next
  }

  private async removeDelegateTargetReferences(teamId: string, targetId: string, now: number): Promise<readonly SheDomainEvent[]> {
    const events: SheDomainEvent[] = []
    for (const member of (await this.deps.teams.listMembers(teamId))) {
      if (!member.allowedDelegateTargets.includes(targetId)) continue
      const updated: TeamMember = {
        ...member,
        allowedDelegateTargets: member.allowedDelegateTargets.filter(candidate => candidate !== targetId),
        updatedAt: now,
      }
      await this.deps.teams.saveMember(updated)
      events.push({
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: teamId,
        type: 'team.member_changed',
        occurredAt: now,
        payload: { teamId, agentId: member.agentId, action: 'updated', canDelegate: updated.capabilities.canDelegate },
      })
    }
    return events
  }

  private async requireExecutableMember(teamId: string, agentId: string): Promise<TeamMember> {
    const member = await this.deps.teams.getMember(teamId, agentId)
    if (member === undefined) throw new FlatTeamError('invalid_request', `active agent is not a team member: ${agentId}`)
    if (!member.capabilities.canExecute) throw new FlatTeamError('invalid_request', `agent cannot execute: ${agentId}`)
    await this.requireExecutableAgent(agentId)
    return member
  }

  async createTeam(input: CreateTeamRequest): Promise<Team> {
    return await this.atomic(async () => {
      const name = requiredText(input.name, 'name')
      const now = this.deps.clock.now()
      const team: Team = {
        id: this.deps.ids.next('team'),
        name,
        createdAt: now,
        updatedAt: now,
      }
      await this.deps.teams.save(team)
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: team.id,
        type: 'team.created',
        occurredAt: now,
        payload: { teamId: team.id, name: team.name },
      }])
      return team
    })
  }

  async listTeams(): Promise<readonly Team[]> {
    return await this.deps.teams.listAll()
  }

  async getTeamView(teamId: string): Promise<TeamView | undefined> {
    const team = await this.deps.teams.get(teamId)
    if (team === undefined) return undefined
    const members = await this.deps.teams.listMembers(teamId)
    return {
      id: team.id,
      name: team.name,
      members: members.map(teamMemberView),
      createdAt: team.createdAt,
      updatedAt: team.updatedAt,
    }
  }

  async listMemberViews(teamId: string): Promise<readonly TeamMemberView[] | undefined> {
    const team = await this.deps.teams.get(teamId)
    if (team === undefined) return undefined
    return (await this.deps.teams.listMembers(teamId)).map(teamMemberView)
  }

  async addMember(teamId: string, input: AddTeamMemberRequest): Promise<TeamMember> {
    return await this.atomic(async () => {
      const team = await this.requireTeam(teamId)
      const agentId = requiredText(input.agentId, 'agentId')
      await this.findAgent(agentId)
      if (await this.deps.teams.getMember(teamId, agentId) !== undefined) {
        throw new FlatTeamError('conflict', `agent is already a team member: ${agentId}`)
      }
      const allowedDelegateTargets = uniqueStrings(input.allowedDelegateTargets)
      await this.validateAllowedDelegateTargets(teamId, agentId, allowedDelegateTargets)
      const now = this.deps.clock.now()
      const modelPolicy = normalizeModelPolicy(input.modelPolicy)
      const member: TeamMember = {
        teamId,
        agentId,
        capabilities: {
          canExecute: input.canExecute ?? true,
          canDelegate: input.canDelegate ?? false,
          canReadTeamResults: input.canReadTeamResults ?? true,
          canCancelOwnChildren: input.canCancelOwnChildren ?? false,
        },
        allowedDelegateTargets,
        ...(modelPolicy === undefined ? {} : { modelPolicy }),
        createdAt: now,
        updatedAt: now,
      }
      await this.deps.teams.saveMember(member)
      await this.touchTeam(team, now)
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: teamId,
        type: 'team.member_changed',
        occurredAt: now,
        payload: { teamId, agentId, action: 'added', canDelegate: member.capabilities.canDelegate },
      }])
      return member
    })
  }

  async updateMember(teamId: string, agentId: string, input: UpdateTeamMemberRequest): Promise<TeamMember> {
    return await this.atomic(async () => {
      const team = await this.requireTeam(teamId)
      const current = await this.deps.teams.getMember(teamId, agentId)
      if (current === undefined) throw new FlatTeamError('not_found', `team member not found: ${agentId}`)
      if (input.modelPolicy !== undefined) await this.findAgent(agentId)
      const modelPolicy = input.modelPolicy === undefined
        ? current.modelPolicy
        : normalizeModelPolicy(input.modelPolicy)
      const allowedDelegateTargets = input.allowedDelegateTargets === undefined
        ? current.allowedDelegateTargets
        : uniqueStrings(input.allowedDelegateTargets)
      await this.validateAllowedDelegateTargets(teamId, agentId, allowedDelegateTargets)
      const canExecute = input.canExecute ?? current.capabilities.canExecute
      if (!canExecute) {
        const activeTopics = await this.topicsUsingActiveAgent(teamId, agentId)
        if (activeTopics.length > 0) {
          throw new FlatTeamError('conflict', `agent is the active lead for topic(s): ${activeTopics.map(topic => topic.id).join(', ')}`)
        }
      }
      const now = this.deps.clock.now()
      const member: TeamMember = {
        ...current,
        capabilities: {
          canExecute,
          canDelegate: input.canDelegate ?? current.capabilities.canDelegate,
          canReadTeamResults: input.canReadTeamResults ?? current.capabilities.canReadTeamResults,
          canCancelOwnChildren: input.canCancelOwnChildren ?? current.capabilities.canCancelOwnChildren,
        },
        allowedDelegateTargets,
        ...(modelPolicy === undefined ? {} : { modelPolicy }),
        updatedAt: now,
      }
      await this.deps.teams.saveMember(member)
      await this.touchTeam(team, now)
      const events: SheDomainEvent[] = [{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: teamId,
        type: 'team.member_changed',
        occurredAt: now,
        payload: { teamId, agentId, action: 'updated', canDelegate: member.capabilities.canDelegate },
      }]
      if (!member.capabilities.canExecute) {
        events.push(...(await this.removeDelegateTargetReferences(teamId, agentId, now)))
      }
      await this.deps.events.append(events)
      return member
    })
  }

  async removeMember(teamId: string, agentId: string): Promise<boolean> {
    return await this.atomic(async () => {
      const team = await this.requireTeam(teamId)
      if (await this.deps.teams.getMember(teamId, agentId) === undefined) return false
      const activeTopics = await this.topicsUsingActiveAgent(teamId, agentId)
      if (activeTopics.length > 0) {
        throw new FlatTeamError('conflict', `agent is the active lead for topic(s): ${activeTopics.map(topic => topic.id).join(', ')}`)
      }
      const removed = await this.deps.teams.deleteMember(teamId, agentId)
      if (!removed) return false
      const now = this.deps.clock.now()
      const events: SheDomainEvent[] = [{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: teamId,
        type: 'team.member_changed',
        occurredAt: now,
        payload: { teamId, agentId, action: 'removed', canDelegate: false },
      }]
      // Keep delegate target lists referentially valid after membership changes.
      events.push(...(await this.removeDelegateTargetReferences(teamId, agentId, now)))
      await this.touchTeam(team, now)
      await this.deps.events.append(events)
      return true
    })
  }

  async listLeaderCandidates(teamId: string): Promise<readonly TeamLeaderCandidateView[]> {
    await this.requireTeam(teamId)
    const members = (await this.deps.teams.listMembers(teamId))
      .filter(member => member.capabilities.canExecute)
    const candidates: TeamLeaderCandidateView[] = []
    for (const member of members) {
      const agent = await this.deps.getAgent(member.agentId)
      if (agent === undefined || !agent.enabled || !agent.capabilities.includes('agent.prompt')) continue
      candidates.push({
        ...teamMemberView(member),
        agent: {
          id: agent.id,
          displayName: agent.displayName,
          kind: 'unknown',
          adapterId: 'unknown',
          runtime: 'sandbox',
          health: agent.health,
          enabled: agent.enabled,
          capabilities: [...agent.capabilities],
        },
      })
    }
    return candidates
  }

  async assignTopicTeam(topicId: string, input: AssignTopicTeamRequest): Promise<{ readonly teamId: string; readonly activeAgentId: string }> {
    return await this.atomic(async () => {
      const topic = await this.deps.topics.get(topicId)
      if (topic === undefined) throw new FlatTeamError('not_found', `topic not found: ${topicId}`)
      const team = await this.requireTeam(requiredText(input.teamId, 'teamId'))
      let activeAgentId: string | undefined
      if (input.activeAgentId !== undefined) {
        activeAgentId = requiredText(input.activeAgentId, 'activeAgentId')
        await this.requireExecutableMember(team.id, activeAgentId)
      } else if (topic.defaultAgentId !== undefined) {
        const current = await this.deps.teams.getMember(team.id, topic.defaultAgentId)
        if (current?.capabilities.canExecute === true) {
          const agent = await this.deps.getAgent(topic.defaultAgentId)
          if (agent?.enabled === true && agent.capabilities.includes('agent.prompt')) activeAgentId = topic.defaultAgentId
        }
      }
      if (activeAgentId === undefined) {
        const first = (await this.listLeaderCandidates(team.id))[0]
        if (first === undefined) throw new FlatTeamError('conflict', 'team has no enabled executable member')
        activeAgentId = first.agentId
      }
      const now = this.deps.clock.now()
      await this.deps.topics.save({
        ...topic,
        teamId: team.id,
        defaultAgentId: activeAgentId,
        updatedAt: now,
      })
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: team.id,
        type: 'topic.active_agent_changed',
        occurredAt: now,
        payload: {
          topicId,
          teamId: team.id,
          ...(topic.defaultAgentId === undefined || topic.defaultAgentId === activeAgentId ? {} : { previousAgentId: topic.defaultAgentId }),
          activeAgentId,
        },
      }])
      return { teamId: team.id, activeAgentId }
    })
  }

  async getTopicActiveAgent(topicId: string): Promise<TopicActiveAgentView> {
    const topic = await this.deps.topics.get(topicId)
    if (topic === undefined) throw new FlatTeamError('not_found', `topic not found: ${topicId}`)
    if (topic.teamId === undefined) throw new FlatTeamError('conflict', 'topic is not attached to a team')
    if (topic.defaultAgentId === undefined) throw new FlatTeamError('conflict', 'topic has no active agent')
    return { topicId, teamId: topic.teamId, activeAgentId: topic.defaultAgentId }
  }

  async setActiveAgent(topicId: string, input: SetActiveAgentRequest): Promise<{ readonly teamId: string; readonly activeAgentId: string }> {
    return await this.atomic(async () => {
      const topic = await this.deps.topics.get(topicId)
      if (topic === undefined) throw new FlatTeamError('not_found', `topic not found: ${topicId}`)
      if (topic.teamId === undefined) throw new FlatTeamError('conflict', 'topic is not attached to a team')
      const team = await this.requireTeam(topic.teamId)
      const agentId = requiredText(input.agentId, 'agentId')
      await this.requireExecutableMember(team.id, agentId)
      const now = this.deps.clock.now()
      await this.deps.topics.save({
        ...topic,
        defaultAgentId: agentId,
        updatedAt: now,
      })
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: team.id,
        type: 'topic.active_agent_changed',
        occurredAt: now,
        payload: {
          topicId,
          teamId: team.id,
          ...(topic.defaultAgentId === undefined || topic.defaultAgentId === agentId ? {} : { previousAgentId: topic.defaultAgentId }),
          activeAgentId: agentId,
        },
      }])
      return { teamId: team.id, activeAgentId: agentId }
    })
  }
}
