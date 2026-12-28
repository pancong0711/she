/** In-memory repository/event-store implementations for pure control-plane tests. */

import type {
  AgentGroup,
  AgentRun,
  AgentRunRepository,
  AgentGroupMember,
  AgentGroupRepository,
  AgentRegistration,
  AgentRegistrationRepository,
  AgentSession,
  AgentSessionPreference,
  AgentSessionPreferenceRepository,
  AgentSessionRepository,
  Artifact,
  ArtifactRepository,
  CommunicationListQuery,
  CommunicationMessage,
  CommunicationRepository,
  ConversationBinding,
  ConversationBindingRepository,
  ConversationRoute,
  ConversationRouteRepository,
  ConversationEntryRoute,
  ConversationEntryRouteRepository,
  UserAgentGrant,
  UserAgentGrantRepository,
  EventPage,
  EventStore,
  EventStoreBounds,
  SheDomainEvent,
  StoredEvent,
  Schedule,
  ScheduleRepository,
  SchedulerLease,
  SchedulerLeaseRepository,
  ScheduleRun,
  ScheduleRunRepository,
  Task,
  TaskLease,
  LeaseRepository,
  ProposalTaskLink,
  ProposalTaskLinkRepository,
  TaskProposal,
  TaskProposalRepository,
  WorkTask,
  WorkTaskRepository,
  TaskRequestStore,
  TaskRepository,
  TaskWait,
  TaskWaitListQuery,
  TaskWaitRepository,
  TeamFederationLink,
  TeamFederationLinkRepository,
  TeamLeadGrant,
  TeamLeadGrantRepository,
  Topic,
  WorkerDataLease,
  WorkerDataLeaseRepository,
  WorkerGrant,
  WorkerGrantRepository,
  TopicAgentSessionPreference,
  TopicAgentSessionPreferenceRepository,
  TopicRepository,
  Workspace,
  WorkspaceRepository,
} from '@she/core'
import { eventCursor, parseEventCursor } from '@she/core'

export class InMemoryTopicRepository implements TopicRepository {
  private readonly topics = new Map<string, Topic>()

  async get(id: string): Promise<Topic | undefined> {
    return this.topics.get(id)
  }

  async listAll(): Promise<readonly Topic[]> {
    return [...this.topics.values()].sort((left, right) => left.createdAt - right.createdAt)
  }

  async listActive(): Promise<readonly Topic[]> {
    return [...this.topics.values()]
      .filter(topic => topic.status === 'active')
      .sort((left, right) => right.lastActiveAt - left.lastActiveAt)
  }

  async save(topic: Topic): Promise<void> {
    this.topics.set(topic.id, topic)
  }
}

export class InMemoryWorkspaceRepository implements WorkspaceRepository {
  private readonly workspaces = new Map<string, Workspace>()

  async get(id: string): Promise<Workspace | undefined> {
    return this.workspaces.get(id)
  }

  async listAll(): Promise<readonly Workspace[]> {
    return [...this.workspaces.values()]
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  }

  async save(workspace: Workspace): Promise<void> {
    this.workspaces.set(workspace.id, workspace)
  }
}

export class InMemoryConversationBindingRepository implements ConversationBindingRepository {
  private readonly bindings = new Map<string, ConversationBinding>()

  async get(id: string): Promise<ConversationBinding | undefined> {
    return this.bindings.get(id)
  }

  async findActiveByConversation(conversationKey: string): Promise<ConversationBinding | undefined> {
    return [...this.bindings.values()]
      .filter(binding => binding.active && binding.conversationKey === conversationKey)
      .sort((left, right) => right.createdAt - left.createdAt)[0]
  }

  async listByTopic(topicId: string): Promise<readonly ConversationBinding[]> {
    return [...this.bindings.values()]
      .filter(binding => binding.topicId === topicId)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  async save(binding: ConversationBinding): Promise<void> {
    this.bindings.set(binding.id, binding)
  }
}

export class InMemoryConversationRouteRepository implements ConversationRouteRepository {
  private readonly routes = new Map<string, ConversationRoute>()

  private key(connectorId: string | undefined, conversationKey: string): string {
    return `${connectorId?.trim() ?? ''}\u0000${conversationKey}`
  }

  async get(connectorId: string | undefined, conversationKey: string): Promise<ConversationRoute | undefined> {
    return this.routes.get(this.key(connectorId, conversationKey))
  }

  async listAll(): Promise<readonly ConversationRoute[]> {
    return [...this.routes.values()].sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async listByTopic(topicId: string): Promise<readonly ConversationRoute[]> {
    return [...this.routes.values()]
      .filter(route => route.topicId === topicId)
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async save(route: ConversationRoute): Promise<void> {
    this.routes.set(this.key(route.connectorId, route.conversationKey), route)
  }
}

export class InMemoryConversationEntryRouteRepository implements ConversationEntryRouteRepository {
  private readonly routes = new Map<string, ConversationEntryRoute>()

  async get(id: string): Promise<ConversationEntryRoute | undefined> {
    return this.routes.get(id)
  }

  async find(connectorId: string, platformUserId: string, conversationId: string): Promise<ConversationEntryRoute | undefined> {
    return [...this.routes.values()].find(route =>
      route.connectorId === connectorId
      && route.platformUserId === platformUserId
      && route.conversationId === conversationId,
    )
  }

  async listAll(): Promise<readonly ConversationEntryRoute[]> {
    return [...this.routes.values()].sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async listByConnector(connectorId: string): Promise<readonly ConversationEntryRoute[]> {
    return [...this.routes.values()]
      .filter(route => route.connectorId === connectorId)
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async save(route: ConversationEntryRoute): Promise<void> {
    this.routes.set(route.id, route)
  }

  async delete(id: string): Promise<boolean> {
    return this.routes.delete(id)
  }
}

export class InMemoryUserAgentGrantRepository implements UserAgentGrantRepository {
  private readonly grants = new Map<string, UserAgentGrant>()

  async get(id: string): Promise<UserAgentGrant | undefined> {
    return this.grants.get(id)
  }

  async listAll(): Promise<readonly UserAgentGrant[]> {
    return [...this.grants.values()].sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async listByPrincipal(principalId: string): Promise<readonly UserAgentGrant[]> {
    return [...this.grants.values()]
      .filter(grant => grant.principalId === principalId)
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async listByAgent(agentId: string): Promise<readonly UserAgentGrant[]> {
    return [...this.grants.values()]
      .filter(grant => grant.agentId === agentId)
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async save(grant: UserAgentGrant): Promise<void> {
    this.grants.set(grant.id, grant)
  }
}

export class InMemoryAgentRegistrationRepository implements AgentRegistrationRepository {
  private readonly registrations = new Map<string, AgentRegistration>()

  async get(id: string): Promise<AgentRegistration | undefined> {
    return this.registrations.get(id)
  }

  async findBySandbox(sandboxName: string): Promise<AgentRegistration | undefined> {
    return [...this.registrations.values()].find(item => item.sandboxName === sandboxName)
  }

  async listAll(): Promise<readonly AgentRegistration[]> {
    return [...this.registrations.values()].sort((left, right) => left.createdAt - right.createdAt)
  }

  async save(registration: AgentRegistration): Promise<void> {
    if (registration.sandboxName !== undefined) {
      const conflict = [...this.registrations.values()].find(item =>
        item.id !== registration.id && item.sandboxName === registration.sandboxName,
      )
      if (conflict !== undefined) throw new Error(`sandbox already has a primary agent: ${registration.sandboxName}`)
    }
    this.registrations.set(registration.id, registration)
  }

  async delete(id: string): Promise<boolean> {
    return this.registrations.delete(id)
  }
}

export class InMemoryAgentGroupRepository implements AgentGroupRepository {
  private readonly groups = new Map<string, AgentGroup>()
  private readonly members = new Map<string, AgentGroupMember>()

  async get(id: string): Promise<AgentGroup | undefined> {
    return this.groups.get(id)
  }

  async findByName(name: string): Promise<AgentGroup | undefined> {
    return [...this.groups.values()].find(group => group.name === name)
  }

  async listAll(): Promise<readonly AgentGroup[]> {
    return [...this.groups.values()].sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  }

  async listMembers(groupId: string): Promise<readonly AgentGroupMember[]> {
    return [...this.members.values()]
      .filter(member => member.groupId === groupId)
      .sort((left, right) => left.addedAt - right.addedAt || left.agentId.localeCompare(right.agentId))
  }

  async listAllMembers(): Promise<readonly AgentGroupMember[]> {
    return [...this.members.values()]
      .sort((left, right) => left.groupId.localeCompare(right.groupId)
        || left.addedAt - right.addedAt
        || left.agentId.localeCompare(right.agentId))
  }

  async listGroupsForAgent(agentId: string): Promise<readonly AgentGroup[]> {
    const ids = new Set([...this.members.values()].filter(member => member.agentId === agentId).map(member => member.groupId))
    return [...this.groups.values()].filter(group => ids.has(group.id)).sort((left, right) => left.createdAt - right.createdAt)
  }

  async save(group: AgentGroup): Promise<void> {
    this.groups.set(group.id, group)
  }

  async saveMember(member: AgentGroupMember): Promise<void> {
    this.members.set(`${member.groupId}\u0000${member.agentId}`, member)
  }

  async deleteMember(groupId: string, agentId: string): Promise<boolean> {
    return this.members.delete(`${groupId}\u0000${agentId}`)
  }
}

export class InMemoryTeamFederationLinkRepository implements TeamFederationLinkRepository {
  private readonly links = new Map<string, TeamFederationLink>()

  async get(id: string): Promise<TeamFederationLink | undefined> {
    return this.links.get(id)
  }

  async find(sourceGroupId: string, targetGroupId: string): Promise<TeamFederationLink | undefined> {
    return [...this.links.values()].find(link => link.sourceGroupId === sourceGroupId && link.targetGroupId === targetGroupId)
  }

  async listAll(): Promise<readonly TeamFederationLink[]> {
    return [...this.links.values()].sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  }

  async listByGroup(groupId: string): Promise<readonly TeamFederationLink[]> {
    return [...this.links.values()]
      .filter(link => link.sourceGroupId === groupId || link.targetGroupId === groupId)
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  }

  async save(link: TeamFederationLink): Promise<void> {
    const duplicate = [...this.links.values()].find(item =>
      item.id !== link.id
      && item.sourceGroupId === link.sourceGroupId
      && item.targetGroupId === link.targetGroupId)
    if (duplicate !== undefined) throw new Error('team federation link already exists')
    this.links.set(link.id, link)
  }
}

export class InMemoryTeamLeadGrantRepository implements TeamLeadGrantRepository {
  private readonly grants = new Map<string, TeamLeadGrant>()

  async get(id: string): Promise<TeamLeadGrant | undefined> {
    return this.grants.get(id)
  }

  async listAll(): Promise<readonly TeamLeadGrant[]> {
    return [...this.grants.values()].sort((left, right) => right.createdAt - left.createdAt)
  }

  async listByTeam(teamGroupId: string): Promise<readonly TeamLeadGrant[]> {
    return [...this.grants.values()]
      .filter(grant => grant.scope.kind === 'team' && grant.scope.teamGroupId === teamGroupId)
      .sort((left, right) => right.createdAt - left.createdAt)
  }

  async listByRootTask(rootTaskId: string): Promise<readonly TeamLeadGrant[]> {
    return [...this.grants.values()]
      .filter(grant => grant.scope.kind === 'task' && grant.scope.rootTaskId === rootTaskId)
      .sort((left, right) => right.createdAt - left.createdAt)
  }

  async save(grant: TeamLeadGrant): Promise<void> {
    this.grants.set(grant.id, grant)
  }
}

export class InMemoryWorkerGrantRepository implements WorkerGrantRepository {
  private readonly grants = new Map<string, WorkerGrant>()

  async get(id: string): Promise<WorkerGrant | undefined> {
    return this.grants.get(id)
  }

  async listAll(): Promise<readonly WorkerGrant[]> {
    return [...this.grants.values()].sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id))
  }

  async listByGroup(groupId: string): Promise<readonly WorkerGrant[]> {
    return [...this.grants.values()].filter(grant => grant.groupId === groupId).sort((left, right) => right.createdAt - left.createdAt)
  }

  async findByScope(groupId: string, principalId: string, tenantId: string): Promise<WorkerGrant | undefined> {
    return [...this.grants.values()].find(grant =>
      grant.groupId === groupId && grant.principalId === principalId && grant.tenantId === tenantId && grant.enabled,
    )
  }

  async save(grant: WorkerGrant): Promise<void> {
    this.grants.set(grant.id, grant)
  }
}

export class InMemoryWorkerDataLeaseRepository implements WorkerDataLeaseRepository {
  private readonly leases = new Map<string, WorkerDataLease>()

  async get(id: string): Promise<WorkerDataLease | undefined> {
    return this.leases.get(id)
  }

  async getByTaskId(taskId: string): Promise<WorkerDataLease | undefined> {
    return [...this.leases.values()].find(lease => lease.taskId === taskId)
  }

  async listAll(): Promise<readonly WorkerDataLease[]> {
    return [...this.leases.values()].sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id))
  }

  async listDue(at: number, limit: number): Promise<readonly WorkerDataLease[]> {
    return [...this.leases.values()]
      .filter(lease => (lease.state === 'sealed' || lease.state === 'cleanup_pending') && lease.expiresAt <= at)
      .sort((left, right) => left.expiresAt - right.expiresAt || left.createdAt - right.createdAt)
      .slice(0, limit)
  }

  async save(lease: WorkerDataLease): Promise<void> {
    this.leases.set(lease.id, lease)
  }
}

export class InMemoryAgentSessionRepository implements AgentSessionRepository {
  private readonly sessions = new Map<string, AgentSession>()

  async get(id: string): Promise<AgentSession | undefined> {
    return this.sessions.get(id)
  }

  async listAll(): Promise<readonly AgentSession[]> {
    return [...this.sessions.values()].sort((left, right) => left.createdAt - right.createdAt)
  }

  async listByTopic(topicId: string): Promise<readonly AgentSession[]> {
    return [...this.sessions.values()]
      .filter(session => session.topicId === topicId)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  async listByWorkspace(workspaceId: string): Promise<readonly AgentSession[]> {
    return [...this.sessions.values()]
      .filter(session => session.workspaceId === workspaceId)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  async listByAgent(agentId: string): Promise<readonly AgentSession[]> {
    return [...this.sessions.values()]
      .filter(session => session.agentId === agentId)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  async listBySandbox(sandboxName: string): Promise<readonly AgentSession[]> {
    return [...this.sessions.values()]
      .filter(session => session.sandboxName === sandboxName)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  async summarizeByTopic(): Promise<readonly { topicId: string; sessions: number; agents: number }[]> {
    const grouped = new Map<string, { sessions: number; agents: Set<string> }>()
    for (const session of this.sessions.values()) {
      if (session.topicId === undefined) continue
      const item = grouped.get(session.topicId) ?? { sessions: 0, agents: new Set<string>() }
      item.sessions += 1
      item.agents.add(session.agentId)
      grouped.set(session.topicId, item)
    }
    return [...grouped.entries()].map(([topicId, item]) => ({
      topicId,
      sessions: item.sessions,
      agents: item.agents.size,
    }))
  }

  async save(session: AgentSession): Promise<void> {
    this.sessions.set(session.id, session)
  }
}

export class InMemoryTopicAgentSessionPreferenceRepository implements TopicAgentSessionPreferenceRepository {
  private readonly preferences = new Map<string, TopicAgentSessionPreference>()

  async get(topicId: string, agentId: string): Promise<TopicAgentSessionPreference | undefined> {
    return this.preferences.get(`${topicId}\u0000${agentId}`)
  }

  async listByTopic(topicId: string): Promise<readonly TopicAgentSessionPreference[]> {
    return [...this.preferences.values()]
      .filter(item => item.topicId === topicId)
      .sort((left, right) => left.agentId.localeCompare(right.agentId))
  }

  async save(preference: TopicAgentSessionPreference): Promise<void> {
    this.preferences.set(`${preference.topicId}\u0000${preference.agentId}`, preference)
  }

  async delete(topicId: string, agentId: string): Promise<void> {
    this.preferences.delete(`${topicId}\u0000${agentId}`)
  }
}

export class InMemoryAgentSessionPreferenceRepository implements AgentSessionPreferenceRepository {
  private readonly preferences = new Map<string, AgentSessionPreference>()

  private key(agentId: string, workspaceId: string): string {
    return `${agentId}\u0000${workspaceId}`
  }

  async get(agentId: string, workspaceId: string): Promise<AgentSessionPreference | undefined> {
    return this.preferences.get(this.key(agentId, workspaceId))
  }

  async listByWorkspace(workspaceId: string): Promise<readonly AgentSessionPreference[]> {
    return [...this.preferences.values()]
      .filter(item => item.workspaceId === workspaceId)
      .sort((left, right) => left.agentId.localeCompare(right.agentId))
  }

  async save(preference: AgentSessionPreference): Promise<void> {
    this.preferences.set(this.key(preference.agentId, preference.workspaceId), preference)
  }

  async delete(agentId: string, workspaceId: string): Promise<void> {
    this.preferences.delete(this.key(agentId, workspaceId))
  }
}

export class InMemoryAgentRunRepository implements AgentRunRepository {
  private readonly runs = new Map<string, AgentRun>()

  async get(runId: string): Promise<AgentRun | undefined> {
    return this.runs.get(runId)
  }

  async listByTask(taskId: string): Promise<readonly AgentRun[]> {
    return [...this.runs.values()]
      .filter(run => run.taskId === taskId)
      .sort((left, right) => left.startedAt - right.startedAt || left.runId.localeCompare(right.runId))
  }

  async listBySession(sessionId: string): Promise<readonly AgentRun[]> {
    return [...this.runs.values()]
      .filter(run => run.sessionId === sessionId)
      .sort((left, right) => left.startedAt - right.startedAt || left.runId.localeCompare(right.runId))
  }

  async save(run: AgentRun): Promise<void> {
    this.runs.set(run.runId, run)
  }
}

export class InMemoryTaskProposalRepository implements TaskProposalRepository {
  private readonly proposals = new Map<string, TaskProposal>()

  async get(proposalId: string): Promise<TaskProposal | undefined> {
    return this.proposals.get(proposalId)
  }

  async listByTopic(topicId: string): Promise<readonly TaskProposal[]> {
    return [...this.proposals.values()]
      .filter(proposal => proposal.topicId === topicId)
      .sort((left, right) => left.createdAt - right.createdAt || left.proposalId.localeCompare(right.proposalId))
  }

  async listAll(): Promise<readonly TaskProposal[]> {
    return [...this.proposals.values()]
      .sort((left, right) => left.createdAt - right.createdAt || left.proposalId.localeCompare(right.proposalId))
  }

  async save(proposal: TaskProposal): Promise<void> {
    this.proposals.set(proposal.proposalId, proposal)
  }
}

export class InMemoryWorkTaskRepository implements WorkTaskRepository {
  private readonly tasks = new Map<string, WorkTask>()

  async get(taskId: string): Promise<WorkTask | undefined> {
    return this.tasks.get(taskId)
  }

  async listByTopic(topicId: string): Promise<readonly WorkTask[]> {
    return [...this.tasks.values()]
      .filter(task => task.topicId === topicId)
      .sort((left, right) => right.updatedAt - left.updatedAt || left.taskId.localeCompare(right.taskId))
  }

  async listAll(): Promise<readonly WorkTask[]> {
    return [...this.tasks.values()]
      .sort((left, right) => left.createdAt - right.createdAt || left.taskId.localeCompare(right.taskId))
  }

  async save(task: WorkTask): Promise<void> {
    this.tasks.set(task.taskId, task)
  }
}

export class InMemoryProposalTaskLinkRepository implements ProposalTaskLinkRepository {
  private readonly links = new Map<string, ProposalTaskLink>()

  private key(proposalId: string, taskId: string, role: ProposalTaskLink['role']): string {
    return `${proposalId}\u0000${taskId}\u0000${role}`
  }

  async listByProposal(proposalId: string): Promise<readonly ProposalTaskLink[]> {
    return [...this.links.values()].filter(link => link.proposalId === proposalId)
  }

  async listByTask(taskId: string): Promise<readonly ProposalTaskLink[]> {
    return [...this.links.values()].filter(link => link.taskId === taskId)
  }

  async saveLink(link: ProposalTaskLink): Promise<void> {
    this.links.set(this.key(link.proposalId, link.taskId, link.role), link)
  }
}

export class InMemoryTaskRepository implements TaskRepository {
  private readonly tasks = new Map<string, Task>()

  async get(id: string): Promise<Task | undefined> {
    return this.tasks.get(id)
  }

  async findByIdempotencyKey(key: string): Promise<Task | undefined> {
    return [...this.tasks.values()].find(task => task.idempotencyKey === key)
  }

  async listByTopic(topicId: string): Promise<readonly Task[]> {
    return [...this.tasks.values()]
      .filter(task => task.topicId === topicId)
      .sort((left, right) => left.seq - right.seq)
  }

  async listByAgentSession(agentSessionId: string): Promise<readonly Task[]> {
    return [...this.tasks.values()]
      .filter(task => task.agentSessionId === agentSessionId)
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  }

  async listByOrigin(origin: {
    readonly connectorId?: string
    readonly principalId?: string
    readonly conversationKey?: string
  }): Promise<readonly Task[]> {
    return [...this.tasks.values()]
      .filter(task =>
        (origin.connectorId === undefined || origin.connectorId === '' || task.originConnectorId === origin.connectorId)
        && (origin.principalId === undefined || origin.principalId === '' || task.originPrincipalId === origin.principalId)
        && (origin.conversationKey === undefined || origin.conversationKey === ''
          || task.originConversationKey === origin.conversationKey))
      .sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq)
  }

  async listByWorkspace(workspaceId: string): Promise<readonly Task[]> {
    return [...this.tasks.values()]
      .filter(task => task.workspaceId === workspaceId)
      .sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq)
  }

  async listByStatuses(statuses: readonly Task['status'][]): Promise<readonly Task[]> {
    const wanted = new Set(statuses)
    return [...this.tasks.values()]
      .filter(task => wanted.has(task.status))
      .sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq)
  }

  async listAll(): Promise<readonly Task[]> {
    return [...this.tasks.values()].sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq)
  }

  async listPage(query: { readonly topicId?: string; readonly workspaceId?: string; readonly teamGroupId?: string; readonly agentSessionId?: string; readonly status?: Task['status']; readonly limit: number; readonly offset: number }): Promise<readonly Task[]> {
    return [...this.tasks.values()]
      .filter(task => query.topicId === undefined || task.topicId === query.topicId)
      .filter(task => query.workspaceId === undefined || task.workspaceId === query.workspaceId)
      .filter(task => query.teamGroupId === undefined || task.teamGroupId === query.teamGroupId)
      .filter(task => query.agentSessionId === undefined || task.agentSessionId === query.agentSessionId)
      .filter(task => query.status === undefined || task.status === query.status)
      .sort((left, right) => right.createdAt - left.createdAt || right.seq - left.seq)
      .slice(query.offset, query.offset + query.limit)
  }

  async summarizeStatusCounts(): Promise<{
    readonly total: number
    readonly running: number
    readonly failed: number
    readonly needsAttention: number
  }> {
    let running = 0
    let failed = 0
    let needsAttention = 0
    for (const task of this.tasks.values()) {
      if (task.status === 'dispatching' || task.status === 'submitted' || task.status === 'running') running += 1
      else if (task.status === 'failed') failed += 1
      else if (task.status === 'needs_attention') needsAttention += 1
    }
    return { total: this.tasks.size, running, failed, needsAttention }
  }

  async summarizeByTopic(): Promise<readonly { topicId: string; total: number; running: number }[]> {
    const running = new Set<Task['status']>(['dispatching', 'submitted', 'running'])
    const grouped = new Map<string, { total: number; running: number }>()
    for (const task of this.tasks.values()) {
      if (task.topicId === undefined) continue
      const item = grouped.get(task.topicId) ?? { total: 0, running: 0 }
      item.total += 1
      if (running.has(task.status)) item.running += 1
      grouped.set(task.topicId, item)
    }
    return [...grouped.entries()].map(([topicId, item]) => ({ topicId, ...item }))
  }

  async summarizeActiveByAgent(): Promise<readonly { agentId: string; activeTasks: number; lastAssignedAt: number | null }[]> {
    const active = new Set<Task['status']>(['queued', 'ready', 'dispatching', 'submitted', 'running', 'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job'])
    const grouped = new Map<string, { activeTasks: number; lastAssignedAt: number | null }>()
    for (const task of this.tasks.values()) {
      if (task.agentId === undefined) continue
      const item = grouped.get(task.agentId) ?? { activeTasks: 0, lastAssignedAt: null }
      if (active.has(task.status)) item.activeTasks += 1
      item.lastAssignedAt = item.lastAssignedAt === null ? task.createdAt : Math.max(item.lastAssignedAt, task.createdAt)
      grouped.set(task.agentId, item)
    }
    return [...grouped.entries()].map(([agentId, item]) => ({ agentId, ...item }))
  }

  async countActiveByAgent(agentId: string): Promise<number> {
    return [...this.tasks.values()].filter(task =>
      task.agentId === agentId
      && (task.status === 'dispatching' || task.status === 'submitted' || task.status === 'running'),
    ).length
  }

  async countQueuedByAgent(agentId: string): Promise<number> {
    return [...this.tasks.values()].filter(task => task.agentId === agentId && task.status === 'queued').length
  }

  async countByTargetGroup(groupId: string, statuses: readonly Task['status'][]): Promise<number> {
    const wanted = new Set(statuses)
    return [...this.tasks.values()].filter(task => task.targetGroupId === groupId && wanted.has(task.status)).length
  }

  async countByWorkerGrant(workerGrantId: string, statuses: readonly Task['status'][]): Promise<number> {
    const wanted = new Set(statuses)
    return [...this.tasks.values()].filter(task => task.workerGrantId === workerGrantId && wanted.has(task.status)).length
  }

  async listByAgent(agentId: string, query: { readonly limit?: number; readonly offset?: number } = {}): Promise<readonly Task[]> {
    const tasks = [...this.tasks.values()]
      .filter(task => task.agentId === agentId)
      .sort((left, right) => right.createdAt - left.createdAt || right.seq - left.seq)
    const offset = query.offset ?? 0
    return query.limit === undefined ? tasks.slice(offset) : tasks.slice(offset, offset + query.limit)
  }

  async listActiveByTopic(topicId: string): Promise<readonly Task[]> {
    const active = new Set<Task['status']>(['queued', 'ready', 'dispatching', 'submitted', 'running', 'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job'])
    return [...this.tasks.values()]
      .filter(task => task.topicId === topicId && active.has(task.status))
      .sort((left, right) => left.seq - right.seq)
  }

  async findActiveByTeamGroup(groupId: string, options: { readonly parentOnly?: boolean } = {}): Promise<Task | undefined> {
    const active = new Set<Task['status']>(['queued', 'ready', 'dispatching', 'submitted', 'running', 'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job'])
    return [...this.tasks.values()]
      .filter(task => task.teamGroupId === groupId && active.has(task.status))
      .filter(task => options.parentOnly !== true || task.parentTaskId !== undefined)
      .sort((left, right) => left.createdAt - right.createdAt)[0]
  }

  async countNonCancelledByGroupCreator(groupId: string, creatorAgentId: string): Promise<number> {
    return [...this.tasks.values()].filter(task =>
      task.teamGroupId === groupId && task.createdByAgentId === creatorAgentId && task.status !== 'cancelled').length
  }

  async listActiveByParent(parentTaskId: string): Promise<readonly Task[]> {
    const active = new Set<Task['status']>(['queued', 'ready', 'dispatching', 'submitted', 'running', 'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job'])
    return [...this.tasks.values()]
      .filter(task => task.parentTaskId === parentTaskId && active.has(task.status))
      .sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq)
  }

  async countNonCancelledByParent(parentTaskId: string): Promise<number> {
    return [...this.tasks.values()].filter(task => task.parentTaskId === parentTaskId && task.status !== 'cancelled').length
  }

  async nextSeq(topicId?: string): Promise<number> {
    // Topic-scoped sequence while a label is present; global fallback for
    // label-free Tasks created in the Contract phase.
    const tasks = topicId === undefined
      ? [...this.tasks.values()]
      : await this.listByTopic(topicId)
    return tasks.reduce((max, task) => Math.max(max, task.seq), 0) + 1
  }

  async save(task: Task): Promise<void> {
    this.tasks.set(task.id, task)
  }
}

export class InMemoryTaskWaitRepository implements TaskWaitRepository {
  private readonly waits = new Map<string, TaskWait>()

  async get(id: string): Promise<TaskWait | undefined> {
    return this.waits.get(id)
  }

  async findActiveByRef(kind: TaskWait['kind'], refId: string): Promise<TaskWait | undefined> {
    return [...this.waits.values()]
      .filter(wait => wait.kind === kind && wait.refId === refId && wait.status === 'active')
      .sort((left, right) => right.createdAt - left.createdAt)[0]
  }

  async findLatestForTask(taskId: string, status?: TaskWait['status']): Promise<TaskWait | undefined> {
    return [...this.waits.values()]
      .filter(wait => wait.taskId === taskId && (status === undefined || wait.status === status))
      .sort((left, right) => right.createdAt - left.createdAt)[0]
  }

  async list(query: TaskWaitListQuery): Promise<readonly TaskWait[]> {
    const offset = query.offset ?? 0
    const rows = [...this.waits.values()]
      .filter(wait => query.taskId === undefined || wait.taskId === query.taskId)
      .filter(wait => query.agentId === undefined || wait.agentId === query.agentId)
      .filter(wait => query.agentSessionId === undefined || wait.agentSessionId === query.agentSessionId)
      .filter(wait => query.kind === undefined || wait.kind === query.kind)
      .filter(wait => query.status === undefined || wait.status === query.status)
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
    return query.limit === undefined ? rows.slice(offset) : rows.slice(offset, offset + query.limit)
  }

  async countActive(agentId?: string): Promise<number> {
    return [...this.waits.values()].filter(wait =>
      wait.status === 'active' && (agentId === undefined || wait.agentId === agentId)).length
  }

  async save(wait: TaskWait): Promise<void> {
    this.waits.set(wait.id, wait)
  }
}

export class InMemoryCommunicationRepository implements CommunicationRepository {
  private readonly messages = new Map<string, CommunicationMessage>()

  async get(id: string): Promise<CommunicationMessage | undefined> {
    return this.messages.get(id)
  }

  async findByIdempotencyKey(key: string): Promise<CommunicationMessage | undefined> {
    return [...this.messages.values()].find(message => message.idempotencyKey === key)
  }

  async list(query: CommunicationListQuery): Promise<readonly CommunicationMessage[]> {
    const offset = query.offset ?? 0
    return [...this.messages.values()]
      .filter(message => query.recipientAgentId === undefined || message.recipient.agentId === query.recipientAgentId)
      .filter(message => query.senderAgentId === undefined || message.sender.agentId === query.senderAgentId)
      .filter(message => query.recipientGroupId === undefined || message.recipient.groupId === query.recipientGroupId)
      .filter(message => query.taskId === undefined || message.correlation.taskId === query.taskId)
      .filter(message => query.topicId === undefined || message.correlation.topicId === query.topicId)
      .filter(message => query.threadId === undefined || message.correlation.threadId === query.threadId)
      .filter(message => query.state === undefined || message.state === query.state)
      .filter(message => query.deliveryClass === undefined || message.deliveryClass === query.deliveryClass)
      .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id))
      .slice(offset, offset + query.limit)
  }

  async claimQueued(recipientAgentId: string, limit: number, _at: number, deliveryClass?: CommunicationMessage['deliveryClass']): Promise<readonly CommunicationMessage[]> {
    const priority = { urgent: 0, high: 1, normal: 2 } as const
    const candidates = [...this.messages.values()]
      .filter(message => message.recipient.agentId === recipientAgentId && message.state === 'queued')
      .filter(message => deliveryClass === undefined || message.deliveryClass === deliveryClass)
      .sort((left, right) => priority[left.priority] - priority[right.priority] || left.createdAt - right.createdAt)
      .slice(0, limit)
    const updated: CommunicationMessage[] = []
    for (const message of candidates) {
      const next = { ...message, state: 'claimed' as const, attempt: message.attempt + 1, claimedAt: _at }
      this.messages.set(next.id, next)
      updated.push(next)
    }
    return updated
  }

  async heartbeatClaim(messageId: string, at: number): Promise<boolean> {
    const message = this.messages.get(messageId)
    if (message === undefined || message.state !== 'claimed') return false
    this.messages.set(messageId, { ...message, claimedAt: at })
    return true
  }

  async requeueStaleClaims(olderThan: number, _at: number): Promise<readonly CommunicationMessage[]> {
    const stale = [...this.messages.values()].filter(message =>
      message.state === 'claimed' && message.claimedAt !== undefined && message.claimedAt < olderThan,
    )
    const updated: CommunicationMessage[] = []
    for (const message of stale) {
      const { claimedAt: _claimedAt, ...rest } = message
      const normalized: CommunicationMessage = { ...rest, state: 'queued', lastError: 'claim timeout' }
      this.messages.set(message.id, normalized)
      updated.push(normalized)
    }
    return updated
  }

  async save(message: CommunicationMessage): Promise<void> {
    this.messages.set(message.id, message)
  }
}

export class InMemoryArtifactRepository implements ArtifactRepository {
  private readonly artifacts = new Map<string, Artifact>()

  async get(id: string): Promise<Artifact | undefined> {
    return this.artifacts.get(id)
  }

  async listByTask(taskId: string): Promise<readonly Artifact[]> {
    return [...this.artifacts.values()]
      .filter(artifact => artifact.taskId === taskId)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  async save(artifact: Artifact): Promise<void> {
    this.artifacts.set(artifact.id, artifact)
  }

  async summarizeByTask(): Promise<readonly import('@she/core').ArtifactTaskSummary[]> {
    const byTask = new Map<string, { count: number; totalBytes: number; byteSquareSum: number }>()
    for (const artifact of this.artifacts.values()) {
      const current = byTask.get(artifact.taskId) ?? { count: 0, totalBytes: 0, byteSquareSum: 0 }
      current.count += 1
      current.totalBytes += artifact.bytes
      const bytes = Math.max(0, artifact.bytes)
      current.byteSquareSum += bytes * bytes
      byTask.set(artifact.taskId, current)
    }
    return [...byTask.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([taskId, summary]) => ({ taskId, ...summary }))
  }
}

export class InMemoryEventStore implements EventStore {
  private sequence = 0
  private readonly byId = new Map<string, StoredEvent<SheDomainEvent>>()
  private readonly ordered: StoredEvent<SheDomainEvent>[] = []

  async append(events: readonly SheDomainEvent[]): Promise<readonly StoredEvent<SheDomainEvent>[]> {
    const stored: StoredEvent<SheDomainEvent>[] = []
    for (const event of events) {
      const existing = this.byId.get(event.eventId)
      if (existing !== undefined) {
        stored.push(existing)
        continue
      }
      this.sequence += 1
      const item: StoredEvent<SheDomainEvent> = {
        cursor: eventCursor(this.sequence),
        sequence: this.sequence,
        event,
      }
      this.byId.set(event.eventId, item)
      this.ordered.push(item)
      stored.push(item)
    }
    return stored
  }

  async readAfter(cursor: string | null, limit = 100): Promise<EventPage> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
    const after = cursor === null ? 0 : parseEventCursor(cursor)
    const matching = this.ordered.filter(item => item.sequence > after)
    const page = matching.slice(0, limit)
    const last = page.at(-1)
    return {
      events: page,
      nextCursor: last?.cursor ?? cursor,
      hasMore: matching.length > page.length,
    }
  }

  async listByAggregate(aggregateType: string, aggregateId: string, limit = 200): Promise<readonly StoredEvent<SheDomainEvent>[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
    return this.ordered
      .filter(item => item.event.aggregateType === aggregateType && item.event.aggregateId === aggregateId)
      .slice(0, limit)
  }

  async listLatestByAggregate(aggregateType: string, aggregateId: string, limit = 200): Promise<readonly StoredEvent<SheDomainEvent>[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
    return this.ordered
      .filter(item => item.event.aggregateType === aggregateType && item.event.aggregateId === aggregateId)
      .slice(-limit)
  }

  async listByAggregatePage(
    aggregateType: string,
    aggregateId: string,
    cursor: string | null,
    limit = 200,
  ): Promise<EventPage> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
    const after = cursor === null ? 0 : parseEventCursor(cursor)
    const rows = this.ordered.filter(item =>
      item.event.aggregateType === aggregateType
      && item.event.aggregateId === aggregateId
      && item.sequence > after)
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return { events: page, nextCursor: last?.cursor ?? cursor, hasMore: rows.length > limit }
  }

  async listByAggregatePageDesc(
    aggregateType: string,
    aggregateId: string,
    beforeCursor: string | null,
    limit = 200,
  ): Promise<EventPage> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid event limit: ${limit}`)
    const before = beforeCursor === null ? null : parseEventCursor(beforeCursor)
    const rows = this.ordered.filter(item =>
      item.event.aggregateType === aggregateType
      && item.event.aggregateId === aggregateId
      && (before === null || item.sequence < before))
      .reverse()
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return { events: page, nextCursor: last?.cursor ?? beforeCursor, hasMore: rows.length > limit }
  }

  async bounds(): Promise<EventStoreBounds> {
    const first = this.ordered[0]
    const last = this.ordered.at(-1)
    return {
      oldestSequence: first?.sequence ?? null,
      newestSequence: last?.sequence ?? null,
      oldestOccurredAt: first?.event.occurredAt ?? null,
      count: this.ordered.length,
    }
  }

  async pruneBefore(sequence: number): Promise<number> {
    let removed = 0
    while (this.ordered.length > 0 && (this.ordered[0]?.sequence ?? 0) < sequence) {
      const item = this.ordered.shift()
      if (item !== undefined) {
        this.byId.delete(item.event.eventId)
        removed += 1
      }
    }
    return removed
  }

  async pruneOlderThan(occurredAt: number): Promise<number> {
    let removed = 0
    for (const item of [...this.ordered]) {
      if (item.event.occurredAt >= occurredAt) continue
      this.byId.delete(item.event.eventId)
      removed += 1
    }
    for (let index = this.ordered.length - 1; index >= 0; index -= 1) {
      if ((this.ordered[index]?.event.occurredAt ?? 0) < occurredAt) this.ordered.splice(index, 1)
    }
    return removed
  }
}

export class InMemoryLeaseRepository implements LeaseRepository {
  private readonly leases = new Map<string, TaskLease>()

  async get(id: string): Promise<TaskLease | undefined> {
    return this.leases.get(id)
  }

  async findByTaskId(taskId: string): Promise<TaskLease | undefined> {
    return [...this.leases.values()].find(lease => lease.taskId === taskId)
  }

  async listExpired(at: number): Promise<readonly TaskLease[]> {
    return [...this.leases.values()]
      .filter(lease => lease.expiresAt <= at)
      .sort((left, right) => left.expiresAt - right.expiresAt)
  }

  async save(lease: TaskLease): Promise<void> {
    this.leases.set(lease.id, lease)
  }

  async delete(id: string): Promise<void> {
    this.leases.delete(id)
  }
}

export class InMemoryTaskRequestStore implements TaskRequestStore {
  private readonly requests = new Map<string, string>()

  async put(taskId: string, request: string): Promise<void> {
    this.requests.set(taskId, request)
  }

  async get(taskId: string): Promise<string | undefined> {
    return this.requests.get(taskId)
  }

  async delete(taskId: string): Promise<void> {
    this.requests.delete(taskId)
  }
}


export class InMemoryScheduleRepository implements ScheduleRepository {
  private readonly schedules = new Map<string, Schedule>()

  async get(id: string): Promise<Schedule | undefined> {
    return this.schedules.get(id)
  }

  async listByTopic(topicId: string): Promise<readonly Schedule[]> {
    return [...this.schedules.values()]
      .filter(schedule => schedule.topicId === topicId)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  async listAll(): Promise<readonly Schedule[]> {
    return [...this.schedules.values()].sort((left, right) => left.createdAt - right.createdAt)
  }

  async listPage(query: { readonly topicId?: string; readonly workspaceId?: string; readonly teamGroupId?: string; readonly status?: Schedule['status']; readonly limit: number; readonly offset: number }): Promise<readonly Schedule[]> {
    return [...this.schedules.values()]
      .filter(schedule => query.topicId === undefined || schedule.topicId === query.topicId)
      .filter(schedule => query.workspaceId === undefined || schedule.workspaceId === query.workspaceId)
      .filter(schedule => query.teamGroupId === undefined || schedule.teamGroupId === query.teamGroupId)
      .filter(schedule => query.status === undefined || schedule.status === query.status)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(query.offset, query.offset + query.limit)
  }

  async listDue(at: number): Promise<readonly Schedule[]> {
    return [...this.schedules.values()]
      .filter(schedule => schedule.status === 'active' && schedule.nextRunAt !== null && schedule.nextRunAt <= at)
      .sort((left, right) => (left.nextRunAt ?? 0) - (right.nextRunAt ?? 0))
  }

  async save(schedule: Schedule): Promise<void> {
    this.schedules.set(schedule.id, schedule)
  }
}

export class InMemoryScheduleRunRepository implements ScheduleRunRepository {
  private readonly runs = new Map<string, ScheduleRun>()

  async get(id: string): Promise<ScheduleRun | undefined> {
    return this.runs.get(id)
  }

  async findByOccurrence(scheduleId: string, scheduledFor: number): Promise<ScheduleRun | undefined> {
    return [...this.runs.values()].find(run => run.scheduleId === scheduleId && run.scheduledFor === scheduledFor)
  }

  async listBySchedule(scheduleId: string, limit = 100): Promise<readonly ScheduleRun[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid schedule run limit: ${limit}`)
    return [...this.runs.values()]
      .filter(run => run.scheduleId === scheduleId)
      .sort((left, right) => right.scheduledFor - left.scheduledFor || right.createdAt - left.createdAt)
      .slice(0, limit)
  }

  async claim(run: ScheduleRun): Promise<{ readonly run: ScheduleRun; readonly created: boolean }> {
    const existing = await this.findByOccurrence(run.scheduleId, run.scheduledFor)
    if (existing !== undefined) return { run: existing, created: false }
    this.runs.set(run.id, run)
    return { run, created: true }
  }

  async save(run: ScheduleRun): Promise<void> {
    this.runs.set(run.id, run)
  }
}

export class InMemorySchedulerLeaseRepository implements SchedulerLeaseRepository {
  private readonly leases = new Map<string, SchedulerLease>()

  async get(id: string): Promise<SchedulerLease | undefined> {
    return this.leases.get(id)
  }

  async tryAcquire(lease: SchedulerLease, at: number): Promise<boolean> {
    const current = this.leases.get(lease.id)
    if (current !== undefined && current.ownerId !== lease.ownerId && current.expiresAt > at) return false
    this.leases.set(lease.id, lease)
    return true
  }

  async delete(id: string): Promise<void> {
    this.leases.delete(id)
  }
}
