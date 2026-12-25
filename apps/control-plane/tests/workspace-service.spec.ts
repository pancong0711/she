import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionPreferenceRepository,
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryCommunicationRepository,
  InMemoryConversationBindingRepository,
  InMemoryConversationRouteRepository,
  InMemoryEventStore,
  InMemoryScheduleRepository,
  InMemoryScheduleRunRepository,
  InMemoryProposalTaskLinkRepository,
  InMemoryTaskExecutionGrantStore,
  InMemoryTaskProposalRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicAgentSessionPreferenceRepository,
  InMemoryTopicRepository,
  InMemoryWorkTaskRepository,
  InMemoryWorkspaceRepository,
  ScheduleService,
  SequentialIdGenerator,
  TaskExecutionGrantService,
  TaskProposalService,
  WorkTaskService,
  SystemClock,
  TaskService,
  TopicManagementService,
} from '@she/control'
import type { AgentInstanceView, CreateScheduleRequest } from '@she/protocol'
import { TaskSubmissionService } from '../src/task-submission-service.js'
import { createWorkspaceRuntime } from '../src/workspace-runtime.js'
import { WorkspaceService, connectorDefaultWorkspaceId } from '../src/workspace-service.js'

const agent: AgentInstanceView = {
  id: 'agent-workspace',
  displayName: 'Workspace Agent',
  kind: 'opencode',
  adapterId: 'opencode',
  runtime: 'sandbox',
  sandboxName: 'sbx-workspace',
  workspaceKey: 'workspace',
  health: 'healthy',
  enabled: true,
  capabilities: ['agent.prompt'],
}

function harness(options: { readonly resolveSharedFolder?: (resourceId: string) => { readonly mountPath?: string } | undefined } = {}) {
  const clock = new SystemClock()
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const workspaces = new InMemoryWorkspaceRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const events = new InMemoryEventStore()
  const bindings = new InMemoryConversationBindingRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const sessionPreferences = new InMemoryAgentSessionPreferenceRepository()
  const preferences = new InMemoryTopicAgentSessionPreferenceRepository()
  const communications = new InMemoryCommunicationRepository()
  const schedules = new InMemoryScheduleRepository()
  const scheduleRuns = new InMemoryScheduleRunRepository()
  const routes = new InMemoryConversationRouteRepository()
  const proposals = new InMemoryTaskProposalRepository()
  const workTasks = new InMemoryWorkTaskRepository()
  const executionGrants = new InMemoryTaskExecutionGrantStore()
  const proposalTaskLinks = new InMemoryProposalTaskLinkRepository()

  const workspaceService = new WorkspaceService({
    clock,
    ids,
    workspaces,
    topics,
    sessions,
    tasks,
    schedules,
    proposals,
    workTasks,
    executionGrants,
    routes,
    ...(options.resolveSharedFolder === undefined ? {} : { resolveSharedFolder: options.resolveSharedFolder }),
  })
  const workspaceIdForTopic = (topic: import('@she/core').Topic) => workspaceService.workspaceIdForTopic(topic)
  const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
  const topicManagement = new TopicManagementService({
    clock,
    ids,
    topics,
    tasks,
    bindings,
    sessions,
    events,
    workspaceIdForTopic,
  })
  const taskSubmission = new TaskSubmissionService({
    commands,
    topics,
    tasks,
    sessions,
    sessionPreferences,
    preferences,
    topicManagement,
    getAgent: async agentId => agentId === agent.id ? agent : undefined,
    now: () => clock.now(),
    communications,
    ids,
    events,
    workspaceIdForTopic,
  })
  const scheduleService = new ScheduleService({
    clock,
    ids,
    topics,
    schedules,
    runs: scheduleRuns,
    tasks,
    events,
    dispatcher: {
      submit: async input => await taskSubmission.submit(input),
    },
    workspaceIdForTopic,
  })
  return {
    clock, ids, topics, workspaces, tasks, sessions, sessionPreferences, preferences, bindings, schedules, routes,
    proposals, workTasks, executionGrants, proposalTaskLinks, events, workspaceService,
    topicManagement, taskSubmission, scheduleService,
  }
}

describe('WorkspaceService', () => {
  it('composes route handlers and topic resolvers through the runtime helper', async () => {
    const {
      clock, ids, topics, workspaces, sessions, tasks, schedules, routes, proposals,
      workTasks, executionGrants, topicManagement,
    } = harness()
    const runtime = createWorkspaceRuntime({
      clock, ids, workspaces, topics, sessions, tasks, schedules, proposals,
      workTasks, executionGrants, routes,
    })
    const created = await runtime.routeHandlers.create({ name: 'Runtime Project' })
    expect(created).toMatchObject({ name: 'Runtime Project', status: 'active' })
    expect(await runtime.routeHandlers.list()).toHaveLength(1)
    expect(await runtime.routeHandlers.get(created.id)).toMatchObject({ id: created.id })
    const topic = await topicManagement.createTopic({ title: 'Runtime Topic', defaultAgentId: agent.id })
    expect(await runtime.resolveWorkspaceIdForTopicId(topic.id)).toBe(`workspace-legacy-${topic.id}`)
    expect((await runtime.routeHandlers.migrationShadow()).summary.missingDerivedWorkspaces).toBe(0)
  })

  it('creates, reads and updates a Workspace with an explicit root', async () => {
    const { workspaceService } = harness()
    const created = await workspaceService.create({
      name: 'Project Alpha',
      ownerPrincipalId: 'owner-1',
      root: { kind: 'host-workspace', grantId: 'grant-alpha' },
      defaultAgentId: 'agent-workspace',
    })
    expect(created).toMatchObject({
      name: 'Project Alpha',
      ownerPrincipalId: 'owner-1',
      root: { kind: 'host-workspace', grantId: 'grant-alpha' },
      defaultAgentId: 'agent-workspace',
      status: 'active',
    })
    expect(await workspaceService.list()).toHaveLength(1)
    const updated = await workspaceService.update(created.id, {
      name: 'Project Alpha 2',
      root: { kind: 'shared-folder', resourceId: 'shared-alpha' },
      status: 'archived',
    })
    expect(updated).toMatchObject({
      name: 'Project Alpha 2',
      root: { kind: 'shared-folder', resourceId: 'shared-alpha' },
      status: 'archived',
    })
    await expect(workspaceService.update(created.id, { name: '   ' })).rejects.toThrow(/name must not be empty/)
    await expect(workspaceService.update('missing-workspace', { name: 'x' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('validates shared-folder roots through the broker resolver and exposes the resolved mountPath', async () => {
    const shared = new Map<string, { readonly mountPath: string }>([
      ['shared-ok', { mountPath: '/shared/shared-ok' }],
    ])
    const { workspaceService } = harness({ resolveSharedFolder: id => shared.get(id) })
    const created = await workspaceService.create({
      name: 'Shared Project',
      root: { kind: 'shared-folder', resourceId: 'shared-ok' },
    })
    expect(await workspaceService.view(created)).toMatchObject({
      root: { kind: 'shared-folder', resourceId: 'shared-ok' },
      mountPath: '/shared/shared-ok',
    })
    await expect(workspaceService.create({
      name: 'Missing Shared Project',
      root: { kind: 'shared-folder', resourceId: 'shared-missing' },
    })).rejects.toMatchObject({
      code: 'not_found',
      message: expect.stringContaining('shared folder resource not found'),
    })
    await expect(workspaceService.update(created.id, {
      root: { kind: 'shared-folder', resourceId: 'shared-missing' },
    })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('derives one virtual Workspace per Topic, backfills all additive workspaceId fields, and reaches zero unexplained shadow diffs', async () => {
    const {
      clock, topics, tasks, sessions, schedules, routes, proposals, workTasks,
      executionGrants, workspaceService,
    } = harness()
    const now = clock.now()
    await topics.save({
      id: 'topic-legacy', title: 'Legacy Project',
      status: 'active',
      defaultAgentId: agent.id, createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await sessions.save({
      id: 'session-legacy', topicId: 'topic-legacy', agentId: agent.id, adapterId: 'opencode',
      workspaceKey: 'legacy-key', state: 'idle', createdAt: now, updatedAt: now,
    })
    await tasks.save({
      id: 'task-legacy', topicId: 'topic-legacy', seq: 1, status: 'queued', priority: 'interactive',
      risk: 'workspace-write', requestHash: 'h', requestExcerpt: 'legacy', idempotencyKey: null,
      attachments: [], originMessageId: null, lastReportMessageId: null, agentSessionId: 'session-legacy',
      sandboxName: null, reportArtifactId: null, error: null, createdAt: now, updatedAt: now,
      startedAt: null, finishedAt: null, agentId: agent.id,
    })
    await schedules.save({
      id: 'schedule-legacy', topicId: 'topic-legacy', title: 'Legacy schedule', request: 'work',
      status: 'active', trigger: { type: 'interval', everyMs: 60_000 }, missedRunPolicy: 'run_once',
      sessionMode: 'new', priority: 'background', risk: 'workspace-write', nextRunAt: now + 60_000,
      lastRunAt: null, lastTaskId: null, lastError: null, createdAt: now, updatedAt: now, completedAt: null,
    })
    await routes.save({
      connectorId: 'connector-legacy', conversationKey: 'chat-legacy', topicId: 'topic-legacy',
      activeAgentId: agent.id, selectedBy: { kind: 'system' }, updatedAt: now,
    })
    await proposals.save({
      proposalId: 'proposal-legacy', topicId: 'topic-legacy', title: 'Legacy proposal',
      motivation: 'm', goal: 'g', scope: 's', acceptanceCriteria: [], expectedOutputs: [], plan: [],
      risk: 'low', origin: 'user', sourceTurnIds: [], planVersion: 1, planDigest: 'sha256:legacy',
      status: 'draft', createdAt: now, updatedAt: now,
    })
    await workTasks.save({
      taskId: 'worktask-legacy', topicId: 'topic-legacy', title: 'Legacy work task', status: 'approved',
      createdFromTurnIds: [], approvedPlanVersion: 1, createdAt: now, updatedAt: now,
    })
    await executionGrants.save({
      grantId: 'grant-legacy', granteeAgentId: agent.id, topicId: 'topic-legacy', allowedRisk: 'low',
      expiresAt: now + 60_000, createdBy: 'owner', createdAt: now,
    })

    const backfilled = await workspaceService.backfill()
    expect(backfilled).toMatchObject({
      workspacesEnsured: 1,
      sessionsUpdated: 1,
      tasksUpdated: 1,
      schedulesUpdated: 1,
      proposalsUpdated: 1,
      workTasksUpdated: 1,
      executionGrantsUpdated: 1,
      conversationRoutesUpdated: 1,
    })
    const expectedWorkspaceId = 'workspace-legacy-topic-legacy'
    expect(await workspaceService.get(expectedWorkspaceId)).toMatchObject({
      id: expectedWorkspaceId,
      name: 'Legacy Project',
      ownerPrincipalId: 'local-owner',
      defaultAgentId: agent.id,
      status: 'active',
    })
    expect((await workspaceService.get(expectedWorkspaceId))?.root).toBeUndefined()
    expect(await sessions.get('session-legacy')).toMatchObject({ workspaceId: expectedWorkspaceId })
    expect(await tasks.get('task-legacy')).toMatchObject({ workspaceId: expectedWorkspaceId })
    expect(await schedules.get('schedule-legacy')).toMatchObject({ workspaceId: expectedWorkspaceId })
    expect(await routes.get('connector-legacy', 'chat-legacy')).toMatchObject({ workspaceId: expectedWorkspaceId })
    expect(await proposals.get('proposal-legacy')).toMatchObject({ workspaceId: expectedWorkspaceId })
    expect(await workTasks.get('worktask-legacy')).toMatchObject({ workspaceId: expectedWorkspaceId })
    expect(await executionGrants.get('grant-legacy')).toMatchObject({ workspaceId: expectedWorkspaceId })

    const shadow = await workspaceService.shadowReport()
    expect(shadow.summary).toMatchObject({
      topics: 1,
      workspaces: 1,
      missingDerivedWorkspaces: 0,
      checkedRecords: 7,
      missingWorkspaceIds: 0,
      mismatchedWorkspaceIds: 0,
      unexplainedDiffs: 0,
    })
    expect(shadow.diffs).toEqual([])
    expect(await workspaceService.backfill()).toMatchObject({
      workspacesEnsured: 0,
      sessionsUpdated: 0,
      tasksUpdated: 0,
      schedulesUpdated: 0,
      proposalsUpdated: 0,
      workTasksUpdated: 0,
      executionGrantsUpdated: 0,
      conversationRoutesUpdated: 0,
    })
  })

  it('reports missing and unknown workspaceId values as unexplained shadow diffs', async () => {
    const { clock, topics, tasks, sessions, workspaceService } = harness()
    const now = clock.now()
    await topics.save({
      id: 'topic-shadow', title: 'Shadow',
      status: 'active',
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await workspaceService.backfill()
    await sessions.save({
      id: 'session-missing', topicId: 'topic-shadow', agentId: agent.id, adapterId: 'opencode',
      workspaceKey: 'default', state: 'idle', createdAt: now, updatedAt: now,
    })
    await tasks.save({
      id: 'task-ghost', topicId: 'topic-shadow', workspaceId: 'workspace-ghost', seq: 1,
      status: 'queued', priority: 'interactive', risk: 'workspace-write', requestHash: 'h',
      requestExcerpt: 'ghost', idempotencyKey: null, attachments: [], originMessageId: null,
      lastReportMessageId: null, agentSessionId: null, sandboxName: null, reportArtifactId: null,
      error: null, createdAt: now, updatedAt: now, startedAt: null, finishedAt: null,
    })
    const report = await workspaceService.shadowReport()
    expect(report.summary).toMatchObject({
      missingWorkspaceIds: 1,
      mismatchedWorkspaceIds: 1,
      unexplainedDiffs: 2,
    })
    expect(report.diffs).toEqual(expect.arrayContaining([
      expect.objectContaining({ entity: 'agent_session', recordId: 'session-missing', reason: 'missing' }),
      expect.objectContaining({
        entity: 'task', recordId: 'task-ghost', actualWorkspaceId: 'workspace-ghost', reason: 'mismatch',
      }),
    ]))
  })

  it('bootstraps a connector first message through a deterministic virtual default Workspace', async () => {
    const { sessions, taskSubmission, workspaceService } = harness()
    const connectorId = 'dingtalk-owner'
    const expectedId = connectorDefaultWorkspaceId(connectorId)
    expect(expectedId).toBe(connectorDefaultWorkspaceId(connectorId))
    expect(expectedId).toContain('dingtalk-owner')
    expect(expectedId).not.toMatch(/[/\\\0]/)
    expect(connectorDefaultWorkspaceId(connectorId, 'principal:ou_alice'))
      .not.toBe(connectorDefaultWorkspaceId(connectorId, 'principal:ou_bob'))

    const workspace = await workspaceService.ensureConnectorDefault({
      connectorId,
      connectorLabel: '钉钉 Connector',
      defaultAgentId: agent.id,
    })
    expect(workspace).toMatchObject({
      id: expectedId,
      name: '钉钉 Connector 默认工作区',
      ownerPrincipalId: 'local-owner',
      defaultAgentId: agent.id,
      status: 'active',
    })
    expect((await workspaceService.ensureConnectorDefault({ connectorId })).id).toBe(expectedId)
    const alice = await workspaceService.ensureConnectorDefault({ connectorId, scopeKey: 'principal:ou_alice' })
    const bob = await workspaceService.ensureConnectorDefault({ connectorId, scopeKey: 'principal:ou_bob' })
    expect(alice.id).not.toBe(bob.id)

    const submitted = await taskSubmission.submit({
      workspaceId: workspace.id,
      request: 'first connector message',
      agentId: agent.id,
      sessionMode: 'reuse',
    })
    expect(submitted.task.workspaceId).toBe(expectedId)
    expect(await sessions.get(submitted.agentSessionId!)).toMatchObject({ workspaceId: expectedId })

    await workspaceService.update(expectedId, { status: 'archived' })
    await expect(workspaceService.ensureConnectorDefault({ connectorId })).rejects.toThrow(/archived/)
  })

  it('rejects conversationKey-only submits while deriving Workspace for topicId-only and honoring explicit workspaceId', async () => {
    const { taskSubmission, topicManagement, sessions, tasks, workspaces, workspaceService } = harness()

    await expect(taskSubmission.submit({
      conversationKey: 'pwa:workspace-chat',
      request: 'first message',
      agentId: agent.id,
      sessionMode: 'new',
    })).rejects.toThrow(/workspaceId, topicId, teamGroupId or parentTaskId is required/)
    expect(await tasks.listAll()).toHaveLength(0)

    const explicitTopic = await topicManagement.createTopic({
      title: 'Explicit topic', defaultAgentId: agent.id,
    })
    const topicOnly = await taskSubmission.submit({
      topicId: explicitTopic.id,
      request: 'topic only',
      agentId: agent.id,
      sessionMode: 'new',
    })
    expect(topicOnly.task.workspaceId).toBe(`workspace-legacy-${explicitTopic.id}`)
    expect(await workspaces.get(`workspace-legacy-${explicitTopic.id}`)).toBeDefined()
    expect(await sessions.get(topicOnly.agentSessionId!)).toMatchObject({
      workspaceId: `workspace-legacy-${explicitTopic.id}`,
    })

    const explicitWorkspace = await workspaceService.create({ name: 'Explicit workspace' })
    const explicit = await taskSubmission.submit({
      topicId: explicitTopic.id,
      workspaceId: explicitWorkspace.id,
      request: 'explicit workspace',
      agentId: agent.id,
      sessionMode: 'new',
    })
    expect(explicit.task.workspaceId).toBe(explicitWorkspace.id)
    expect(await sessions.get(explicit.agentSessionId!)).toMatchObject({ workspaceId: explicitWorkspace.id })
  })

  it('dual-writes workspaceId on proposals, WorkTasks and TaskExecutionGrants', async () => {
    const { clock, ids, topics, proposals, workTasks, proposalTaskLinks, executionGrants, workspaceService } = harness()
    const topic = await workspaceService.ensureForTopic({
      id: 'topic-proposal-scope',
      title: 'Proposal Project', status: 'active',
      createdAt: clock.now(), updatedAt: clock.now(), lastActiveAt: clock.now(),
    }).then(async workspace => {
      await topics.save({
        id: workspace.id.replace('workspace-legacy-', ''),
        title: 'Proposal Project', status: 'active',
        createdAt: clock.now(), updatedAt: clock.now(), lastActiveAt: clock.now(),
      })
      return workspace
    })
    const topicId = topic.id.replace('workspace-legacy-', '')
    const resolveWorkspaceId = async (id: string) => `workspace-legacy-${id}`
    const proposalService = new TaskProposalService({
      proposals, clock, ids, resolveWorkspaceId,
    })
    const proposal = await proposalService.create({
      topicId,
      title: 'Plan',
      motivation: 'm',
      goal: 'g',
      scope: 's',
      acceptanceCriteria: [],
      expectedOutputs: [],
      plan: [],
      risk: 'low',
    })
    expect(proposal.workspaceId).toBe(`workspace-legacy-${topicId}`)

    await proposals.save({ ...proposal, status: 'approved' })
    const workTaskService = new WorkTaskService({
      workTasks, links: proposalTaskLinks, clock, ids,
    })
    const materialized = await workTaskService.materializeFromProposal(
      (await proposals.get(proposal.proposalId))!,
      { workTaskIds: ['worktask-proposal-scope'] },
    )
    expect(materialized.tasks[0]).toMatchObject({ workspaceId: `workspace-legacy-${topicId}` })

    const grantService = new TaskExecutionGrantService({
      grants: executionGrants,
      proposals,
      clock,
      ids,
      resolveWorkspaceId,
    })
    const grant = await grantService.create({
      granteeAgentId: agent.id,
      topicId,
      allowedRisk: 'low',
      expiresAt: clock.now() + 60_000,
    }, { kind: 'user', id: 'owner' })
    expect(grant.workspaceId).toBe(`workspace-legacy-${topicId}`)
  })

  it('prefers Agent+Workspace session preference and falls back to legacy Topic preference', async () => {
    const { topicManagement, taskSubmission, preferences, sessionPreferences, workspaces } = harness()
    const topic = await topicManagement.createTopic({
      title: 'Preference topic', defaultAgentId: agent.id,
    })
    const workspaceId = `workspace-legacy-${topic.id}`
    await workspaces.save({
      id: workspaceId, name: 'Preference topic', ownerPrincipalId: 'local-owner',
      status: 'active', createdAt: 1, updatedAt: 1,
    })
    const legacySession = await topicManagement.createSession(topic.id, {
      agentId: agent.id, adapterId: 'opencode', workspaceId, state: 'idle',
    })
    // Only the legacy Topic preference exists: reuse must still resolve it and
    // then dual-write the new Agent+Workspace preference.
    await preferences.save({
      topicId: topic.id, agentId: agent.id, sessionId: legacySession.id, updatedAt: 10,
    })
    const reused = await taskSubmission.submit({
      topicId: topic.id,
      request: 'reuse legacy preference',
      agentId: agent.id,
      sessionMode: 'reuse',
    })
    expect(reused.agentSessionId).toBe(legacySession.id)
    expect((await sessionPreferences.get(agent.id, workspaceId))?.sessionId).toBe(legacySession.id)

    const newSession = await topicManagement.createSession(topic.id, {
      agentId: agent.id, adapterId: 'opencode', workspaceId, state: 'idle',
    })
    await sessionPreferences.save({
      agentId: agent.id, workspaceId, sessionId: newSession.id, updatedAt: 20,
    })
    const preferred = await taskSubmission.submit({
      topicId: topic.id,
      request: 'reuse workspace preference',
      agentId: agent.id,
      sessionMode: 'reuse',
    })
    expect(preferred.agentSessionId).toBe(newSession.id)
  })

  it('dual-writes workspaceId on new Schedules while preserving topicId input compatibility', async () => {
    const { topicManagement, scheduleService, workspaces } = harness()
    const topic = await topicManagement.createTopic({
      title: 'Schedule topic', defaultAgentId: agent.id,
    })
    const input: CreateScheduleRequest = {
      topicId: topic.id,
      title: 'Daily build',
      request: 'run build',
      trigger: { type: 'interval', everyMs: 60_000 },
    }
    const created = await scheduleService.create(input)
    const expectedWorkspaceId = `workspace-legacy-${topic.id}`
    expect(created.schedule).toMatchObject({
      topicId: topic.id,
      workspaceId: expectedWorkspaceId,
    })
    expect(await workspaces.get(expectedWorkspaceId)).toBeDefined()
  })
})
