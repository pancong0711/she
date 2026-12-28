/** Repository and service ports for the control-plane core. */

import type { AgentGroup, AgentGroupId, AgentGroupMember, AgentRegistration, AgentSession, AgentSessionPreference, Artifact, ArtifactId, CommunicationDeliveryClass, CommunicationId, CommunicationMessage, ConversationBinding, ConversationEntryRoute, ConversationRoute, Schedule, SchedulerLease, ScheduleRun, Task, TaskId, TeamFederationLink, TeamLeadGrant, Topic, TopicAgentSessionPreference, TopicId, UserAgentGrant, WorkerDataLease, WorkerGrant, Workspace, WorkspaceId } from './domain.js'
import type { AgentRun, ProposalTaskLink, TaskExecutionGrant, TaskProposal, WorkTask } from './proposal.js'
import type { TaskLease } from './lease.js'

export interface Clock {
  now(): number
}

/** Execute a business operation atomically across repositories. */
export interface UnitOfWork {
  run<T>(fn: () => Promise<T>): Promise<T>
}

export interface IdGenerator {
  next(prefix: string): string
}

export interface TopicRepository {
  get(id: TopicId): Promise<Topic | undefined>
  listAll(): Promise<readonly Topic[]>
  /** Optional active-only scan used by compatibility diagnostics. */
  listActive?(): Promise<readonly Topic[]>
  save(topic: Topic): Promise<void>
}

/** Minimal hard project/file scope introduced by Topic demotion Phase 2. */
export interface WorkspaceRepository {
  get(id: WorkspaceId): Promise<Workspace | undefined>
  listAll(): Promise<readonly Workspace[]>
  save(workspace: Workspace): Promise<void>
}

export interface TaskProposalRepository {
  get(proposalId: string): Promise<TaskProposal | undefined>
  listByTopic(topicId: TopicId): Promise<readonly TaskProposal[]>
  /** Durable recovery scans use this; callers must still filter by topic for user reads. */
  listAll(): Promise<readonly TaskProposal[]>
  save(proposal: TaskProposal): Promise<void>
}

export interface AgentRunRepository {
  get(runId: string): Promise<AgentRun | undefined>
  listByTask(taskId: string): Promise<readonly AgentRun[]>
  listBySession(sessionId: string): Promise<readonly AgentRun[]>
  save(run: AgentRun): Promise<void>
}

export interface TaskExecutionGrantRepository {
  get(grantId: string): Promise<TaskExecutionGrant | undefined>
  listAll(): Promise<readonly TaskExecutionGrant[]>
  save(grant: TaskExecutionGrant): Promise<void>
  /** Optimistic CAS used to keep grant consumption atomic across processes. */
  compareAndSave?(expected: TaskExecutionGrant, next: TaskExecutionGrant): Promise<boolean>
}

export interface WorkTaskRepository {
  get(taskId: string): Promise<WorkTask | undefined>
  listByTopic(topicId: TopicId): Promise<readonly WorkTask[]>
  /** Durable recovery/import scans; user reads must still filter by topic. */
  listAll(): Promise<readonly WorkTask[]>
  save(task: WorkTask): Promise<void>
}

export interface ProposalTaskLinkRepository {
  listByProposal(proposalId: string): Promise<readonly ProposalTaskLink[]>
  listByTask(taskId: string): Promise<readonly ProposalTaskLink[]>
  saveLink(link: ProposalTaskLink): Promise<void>
}

export interface ConversationBindingRepository {
  get(id: string): Promise<ConversationBinding | undefined>
  findActiveByConversation(conversationKey: string): Promise<ConversationBinding | undefined>
  listByTopic(topicId: TopicId): Promise<readonly ConversationBinding[]>
  save(binding: ConversationBinding): Promise<void>
}

export interface ConversationRouteRepository {
  get(connectorId: string | undefined, conversationKey: string): Promise<ConversationRoute | undefined>
  listAll(): Promise<readonly ConversationRoute[]>
  listByTopic(topicId: TopicId): Promise<readonly ConversationRoute[]>
  save(route: ConversationRoute): Promise<void>
}

export interface ConversationEntryRouteRepository {
  get(id: string): Promise<ConversationEntryRoute | undefined>
  find(connectorId: string, platformUserId: string, conversationId: string): Promise<ConversationEntryRoute | undefined>
  listAll(): Promise<readonly ConversationEntryRoute[]>
  listByConnector(connectorId: string): Promise<readonly ConversationEntryRoute[]>
  save(route: ConversationEntryRoute): Promise<void>
  delete(id: string): Promise<boolean>
}

export interface UserAgentGrantRepository {
  get(id: string): Promise<UserAgentGrant | undefined>
  listAll(): Promise<readonly UserAgentGrant[]>
  listByPrincipal(principalId: string): Promise<readonly UserAgentGrant[]>
  listByAgent(agentId: string): Promise<readonly UserAgentGrant[]>
  save(grant: UserAgentGrant): Promise<void>
}

export interface AgentRegistrationRepository {
  get(id: string): Promise<AgentRegistration | undefined>
  findBySandbox(sandboxName: string): Promise<AgentRegistration | undefined>
  listAll(): Promise<readonly AgentRegistration[]>
  save(registration: AgentRegistration): Promise<void>
  delete(id: string): Promise<boolean>
}

export interface AgentGroupRepository {
  get(id: AgentGroupId): Promise<AgentGroup | undefined>
  findByName(name: string): Promise<AgentGroup | undefined>
  listAll(): Promise<readonly AgentGroup[]>
  listMembers(groupId: AgentGroupId): Promise<readonly AgentGroupMember[]>
  /** All membership rows in one read; avoids per-group N+1 in list projections. */
  listAllMembers(): Promise<readonly AgentGroupMember[]>
  listGroupsForAgent(agentId: string): Promise<readonly AgentGroup[]>
  save(group: AgentGroup): Promise<void>
  saveMember(member: AgentGroupMember): Promise<void>
  deleteMember(groupId: AgentGroupId, agentId: string): Promise<boolean>
}

export interface TeamFederationLinkRepository {
  get(id: string): Promise<TeamFederationLink | undefined>
  find(sourceGroupId: AgentGroupId, targetGroupId: AgentGroupId): Promise<TeamFederationLink | undefined>
  listAll(): Promise<readonly TeamFederationLink[]>
  listByGroup(groupId: AgentGroupId): Promise<readonly TeamFederationLink[]>
  save(link: TeamFederationLink): Promise<void>
}

export interface TeamLeadGrantRepository {
  get(id: string): Promise<TeamLeadGrant | undefined>
  listAll(): Promise<readonly TeamLeadGrant[]>
  listByTeam(teamGroupId: AgentGroupId): Promise<readonly TeamLeadGrant[]>
  listByRootTask(rootTaskId: TaskId): Promise<readonly TeamLeadGrant[]>
  save(grant: TeamLeadGrant): Promise<void>
}

export interface WorkerGrantRepository {
  get(id: string): Promise<WorkerGrant | undefined>
  listAll(): Promise<readonly WorkerGrant[]>
  listByGroup(groupId: AgentGroupId): Promise<readonly WorkerGrant[]>
  findByScope(groupId: AgentGroupId, principalId: string, tenantId: string): Promise<WorkerGrant | undefined>
  save(grant: WorkerGrant): Promise<void>
}

export interface WorkerDataLeaseRepository {
  get(id: string): Promise<WorkerDataLease | undefined>
  getByTaskId(taskId: TaskId): Promise<WorkerDataLease | undefined>
  listAll(): Promise<readonly WorkerDataLease[]>
  listDue(at: number, limit: number): Promise<readonly WorkerDataLease[]>
  save(lease: WorkerDataLease): Promise<void>
}

export interface TopicSessionSummary {
  readonly topicId: TopicId
  readonly sessions: number
  readonly agents: number
}

export interface AgentSessionRepository {
  get(id: string): Promise<AgentSession | undefined>
  listAll(): Promise<readonly AgentSession[]>
  listByTopic(topicId: TopicId): Promise<readonly AgentSession[]>
  listByWorkspace?(workspaceId: WorkspaceId): Promise<readonly AgentSession[]>
  listByAgent(agentId: string): Promise<readonly AgentSession[]>
  listBySandbox(sandboxName: string): Promise<readonly AgentSession[]>
  summarizeByTopic(): Promise<readonly TopicSessionSummary[]>
  save(session: AgentSession): Promise<void>
}

export interface TopicAgentSessionPreferenceRepository {
  get(topicId: TopicId, agentId: string): Promise<TopicAgentSessionPreference | undefined>
  listByTopic(topicId: TopicId): Promise<readonly TopicAgentSessionPreference[]>
  save(preference: TopicAgentSessionPreference): Promise<void>
  delete(topicId: TopicId, agentId: string): Promise<void>
}

/** Preferred Session keyed by Agent+Workspace; replaces Topic-keyed preferences. */
export interface AgentSessionPreferenceRepository {
  get(agentId: string, workspaceId: WorkspaceId): Promise<AgentSessionPreference | undefined>
  listByWorkspace(workspaceId: WorkspaceId): Promise<readonly AgentSessionPreference[]>
  save(preference: AgentSessionPreference): Promise<void>
  delete(agentId: string, workspaceId: WorkspaceId): Promise<void>
}

export interface TopicTaskSummary {
  readonly topicId: TopicId
  readonly total: number
  readonly running: number
}

export interface TaskListQuery {
  readonly topicId?: TopicId
  /** Hard project/file scope; Topic remains an optional filter label. */
  readonly workspaceId?: WorkspaceId
  /** Team collaboration scope for delegated/team tasks. */
  readonly teamGroupId?: AgentGroupId
  /** Direct transcript/history lookup by execution context. */
  readonly agentSessionId?: string
  readonly status?: Task['status']
  readonly limit: number
  readonly offset: number
}

export interface AgentTaskLoad {
  readonly agentId: string
  readonly activeTasks: number
  readonly lastAssignedAt: number | null
}

export interface TaskRepository {
  get(id: TaskId): Promise<Task | undefined>
  findByIdempotencyKey(key: string): Promise<Task | undefined>
  listByTopic(topicId: TopicId): Promise<readonly Task[]>
  /** Transcript/history source keyed by the hard AgentSession scope. */
  listByAgentSession(agentSessionId: string): Promise<readonly Task[]>
  listByWorkspace?(workspaceId: WorkspaceId): Promise<readonly Task[]>
  /** Optional status-filtered queue scan; avoids loading terminal history. */
  listByStatuses?(statuses: readonly Task['status'][]): Promise<readonly Task[]>
  listAll(): Promise<readonly Task[]>
  /** Bounded newest-first task query used by API/page read models. */
  listPage(query: TaskListQuery): Promise<readonly Task[]>
  /** Optional aggregate for bounded dashboard snapshots. */
  summarizeStatusCounts?(): Promise<{
    readonly total: number
    readonly running: number
    readonly failed: number
    readonly needsAttention: number
  }>
  summarizeByTopic(): Promise<readonly TopicTaskSummary[]>
  summarizeActiveByAgent(): Promise<readonly AgentTaskLoad[]>
  /** Number of dispatching/submitted/running tasks for one Agent. */
  countActiveByAgent(agentId: string): Promise<number>
  /** Number of queued tasks waiting for one Agent (capacity/backpressure). */
  countQueuedByAgent?(agentId: string): Promise<number>
  /** Optional SQL aggregate for WorkerGroup scheduling limits. */
  countByTargetGroup?(groupId: AgentGroupId, statuses: readonly Task['status'][]): Promise<number>
  /** Optional SQL aggregate for public WorkerGrant concurrency limits. */
  countByWorkerGrant?(workerGrantId: string, statuses: readonly Task['status'][]): Promise<number>
  /** Optional agent-scoped task listing, newest first. */
  listByAgent?(agentId: string, query?: { readonly limit?: number; readonly offset?: number }): Promise<readonly Task[]>
  /** Immutable-origin lookup used by principal-scoped user commands. */
  listByOrigin?(origin: {
    readonly connectorId?: string
    readonly principalId?: string
    readonly conversationKey?: string
  }): Promise<readonly Task[]>
  /** Queued + active tasks for one Topic. */
  listActiveByTopic?(topicId: TopicId): Promise<readonly Task[]>
  /** First queued/active task for a TeamGroup, optionally only child tasks. */
  findActiveByTeamGroup?(groupId: AgentGroupId, options?: { readonly parentOnly?: boolean }): Promise<Task | undefined>
  /** Queued + active child tasks for one parent task. */
  listActiveByParent?(parentTaskId: TaskId): Promise<readonly Task[]>
  countNonCancelledByGroupCreator?(groupId: AgentGroupId, creatorAgentId: string): Promise<number>
  countNonCancelledByParent?(parentTaskId: TaskId): Promise<number>
  /** Topic-scoped when a label is present; global fallback when omitted. */
  nextSeq(topicId?: TopicId): Promise<number>
  save(task: Task): Promise<void>
}

export interface CommunicationListQuery {
  readonly recipientAgentId?: string
  readonly senderAgentId?: string
  readonly recipientGroupId?: string
  readonly taskId?: TaskId
  readonly topicId?: TopicId
  readonly threadId?: string
  readonly state?: CommunicationMessage['state']
  readonly deliveryClass?: CommunicationMessage['deliveryClass']
  readonly limit: number
  readonly offset?: number
}

export interface TaskWaitListQuery {
  readonly taskId?: TaskId
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly kind?: import('./domain.js').TaskWaitKind
  readonly status?: import('./domain.js').TaskWaitStatus
  readonly limit?: number
  readonly offset?: number
}

export interface TaskWaitRepository {
  get(id: string): Promise<import('./domain.js').TaskWait | undefined>
  findActiveByRef(kind: import('./domain.js').TaskWaitKind, refId: string): Promise<import('./domain.js').TaskWait | undefined>
  findLatestForTask(taskId: TaskId, status?: import('./domain.js').TaskWaitStatus): Promise<import('./domain.js').TaskWait | undefined>
  list(query: TaskWaitListQuery): Promise<readonly import('./domain.js').TaskWait[]>
  countActive(agentId?: string): Promise<number>
  save(wait: import('./domain.js').TaskWait): Promise<void>
}

export interface CommunicationRepository {
  get(id: CommunicationId): Promise<CommunicationMessage | undefined>
  findByIdempotencyKey(key: string): Promise<CommunicationMessage | undefined>
  list(query: CommunicationListQuery): Promise<readonly CommunicationMessage[]>
  /** Atomically claim the oldest queued messages for one recipient. */
  claimQueued(recipientAgentId: string, limit: number, at: number, deliveryClass?: CommunicationDeliveryClass): Promise<readonly CommunicationMessage[]>
  /** Requeue claims that have been owned by a dead/stalled worker. */
  requeueStaleClaims(olderThan: number, at: number): Promise<readonly CommunicationMessage[]>
  /** Renew a claimed message lease (updates claimedAt) while delivery is active. */
  heartbeatClaim?(messageId: CommunicationId, at: number): Promise<boolean>
  save(message: CommunicationMessage): Promise<void>
}

export interface ScheduleListQuery {
  /** Legacy Topic label filter; never a hard scope. */
  readonly topicId?: TopicId
  readonly workspaceId?: WorkspaceId
  readonly teamGroupId?: AgentGroupId
  readonly status?: Schedule['status']
  readonly limit: number
  readonly offset: number
}

export interface ScheduleRepository {
  get(id: string): Promise<Schedule | undefined>
  listByTopic(topicId: TopicId): Promise<readonly Schedule[]>
  listAll(): Promise<readonly Schedule[]>
  listPage(query: ScheduleListQuery): Promise<readonly Schedule[]>
  /** Active schedules whose next occurrence is due at or before `at`. */
  listDue(at: number): Promise<readonly Schedule[]>
  save(schedule: Schedule): Promise<void>
}

export interface ScheduleRunRepository {
  get(id: string): Promise<ScheduleRun | undefined>
  findByOccurrence(scheduleId: string, scheduledFor: number): Promise<ScheduleRun | undefined>
  listBySchedule(scheduleId: string, limit?: number): Promise<readonly ScheduleRun[]>
  /** Atomically create a run unless one already exists for this schedule occurrence. */
  claim(run: ScheduleRun): Promise<{ readonly run: ScheduleRun; readonly created: boolean }>
  save(run: ScheduleRun): Promise<void>
}

export interface SchedulerLeaseRepository {
  get(id: string): Promise<SchedulerLease | undefined>
  /** Atomically acquire/renew if free, expired, or already owned by `ownerId`. */
  tryAcquire(lease: SchedulerLease, at: number): Promise<boolean>
  delete(id: string): Promise<void>
}

export interface ArtifactTaskSummary {
  readonly taskId: TaskId
  readonly count: number
  readonly totalBytes: number
  readonly byteSquareSum: number
}

export interface ArtifactRepository {
  get(id: ArtifactId): Promise<Artifact | undefined>
  listByTask(taskId: TaskId): Promise<readonly Artifact[]>
  save(artifact: Artifact): Promise<void>
  /** Cheap per-task artifact aggregate used by topology collaboration hints. */
  summarizeByTask?(): Promise<readonly ArtifactTaskSummary[]>
}

export interface LeaseRepository {
  get(id: string): Promise<TaskLease | undefined>
  findByTaskId(taskId: TaskId): Promise<TaskLease | undefined>
  listExpired(at: number): Promise<readonly TaskLease[]>
  save(lease: TaskLease): Promise<void>
  delete(id: string): Promise<void>
}

/**
 * Ephemeral storage for the exact user request text.
 *
 * Task records intentionally keep only hash/excerpt. The raw request must be
 * stored separately, protected by filesystem/store permissions, and deleted
 * once the executor has consumed it (or by an explicit retention policy).
 */
export interface TaskRequestStore {
  put(taskId: TaskId, request: string): Promise<void>
  get(taskId: TaskId): Promise<string | undefined>
  delete(taskId: TaskId): Promise<void>
}
