import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryAgentSessionPreferenceRepository,
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryCommunicationRepository,
  InMemoryConversationBindingRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicAgentSessionPreferenceRepository,
  InMemoryTopicRepository,
  InMemoryWorkerGrantRepository,
  InMemoryWorkspaceRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
  TopicManagementService,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { SqliteStore } from '@she/store-sqlite'
import { TaskSubmissionService } from '../src/task-submission-service.js'
import { WorkerGroupRouter } from '../src/worker-group-router.js'

const workerAgent: AgentInstanceView = {
  id: 'sandbox:sbx-worker:opencode',
  displayName: 'sbx-worker · OpenCode',
  kind: 'opencode',
  adapterId: 'opencode',
  runtime: 'sandbox',
  endpoint: 'http://127.0.0.1:49124',
  sandboxName: 'sbx-worker',
  health: 'healthy',
  enabled: true,
  version: '2.4.2',
  capabilities: ['agent.prompt'],
  agentRole: 'secretary',
  lastCheckedAt: 1_000,
}

const groupWorkerA: AgentInstanceView = {
  id: 'sandbox:sbx-group-a:dsh',
  displayName: 'sbx-group-a · dsh',
  kind: 'dsh',
  adapterId: 'dsh',
  runtime: 'sandbox',
  endpoint: 'http://127.0.0.1:49131',
  sandboxName: 'sbx-group-a',
  health: 'healthy',
  enabled: true,
  capabilities: ['agent.prompt', 'workspace.write'],
  agentRole: 'worker',
  lastCheckedAt: 1_000,
}

const groupWorkerB: AgentInstanceView = {
  id: 'sandbox:sbx-group-b:dsh',
  displayName: 'sbx-group-b · dsh',
  kind: 'dsh',
  adapterId: 'dsh',
  runtime: 'sandbox',
  endpoint: 'http://127.0.0.1:49132',
  sandboxName: 'sbx-group-b',
  health: 'healthy',
  enabled: true,
  capabilities: ['agent.prompt', 'workspace.write'],
  agentRole: 'worker',
  lastCheckedAt: 1_000,
}

const dshAcpAgent: AgentInstanceView = {
  id: 'sandbox:sbx-dsh-acp:dsh',
  displayName: 'sbx-dsh-acp · dsh (ACP)',
  kind: 'dsh',
  adapterId: 'dsh',
  runtime: 'sandbox',
  endpoint: 'http://127.0.0.1:4103',
  sandboxName: 'sbx-dsh-acp',
  health: 'healthy',
  enabled: true,
  capabilities: ['agent.prompt', 'agent.session.resume'],
  agentRole: 'secretary',
  agentPreset: 'standard',
  lastCheckedAt: 1_000,
}

const sandboxAgent: AgentInstanceView = {
  id: 'sandbox:sbx-research:opencode',
  displayName: 'sbx-research · OpenCode',
  kind: 'opencode',
  adapterId: 'opencode',
  runtime: 'sandbox',
  endpoint: 'http://127.0.0.1:49123',
  sandboxName: 'sbx-research',
  health: 'healthy',
  enabled: true,
  version: '2.4.2',
  capabilities: ['agent.prompt'],
  agentRole: 'secretary',
  lastCheckedAt: 1_000,
}

type TaskSubmissionOverrides = Partial<ConstructorParameters<typeof TaskSubmissionService>[0]>

function harness(overrides: TaskSubmissionOverrides = {}) {
  const clock = new SystemClock()
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const events = new InMemoryEventStore()
  const bindings = new InMemoryConversationBindingRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const preferences = new InMemoryTopicAgentSessionPreferenceRepository()
  const sessionPreferences = new InMemoryAgentSessionPreferenceRepository()
  const communications = new InMemoryCommunicationRepository()
  const groups = new InMemoryAgentGroupRepository()
  const workerGrants = new InMemoryWorkerGrantRepository()
  const workspaces = new InMemoryWorkspaceRepository()
  void workspaces.save({
    id: 'workspace-test', name: 'Test Workspace', ownerPrincipalId: 'owner',
    status: 'active', createdAt: 1, updatedAt: 1,
  })
  const getAgent = async (agentId: string) => [sandboxAgent, workerAgent, groupWorkerA, groupWorkerB, dshAcpAgent].find(agent => agent.id === agentId)
  const workerGroupRouter = new WorkerGroupRouter({ groups, tasks, workerGrants, getAgent, now: () => clock.now() })
  const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
  const topicManagement = new TopicManagementService({ clock, ids, topics, tasks, bindings, sessions, events })
  const service = new TaskSubmissionService({
    commands,
    topics,
    tasks,
    sessions,
    preferences,
    sessionPreferences,
    topicManagement,
    getAgent,
    workerGroupRouter,
    now: () => clock.now(),
    communications,
    ids,
    events,
    workspaces,
    ...overrides,
  })
  return { service, topics, tasks, sessions, bindings, preferences, sessionPreferences, topicManagement, communications, events, groups, workerGrants, workspaces }
}

describe('TaskSubmissionService', () => {
  it('creates a durable Workspace session and sandbox agent task without auto-creating a Topic', async () => {
    const { service, topics, tasks, sessions } = harness()
    const result = await service.submit({
      request: 'inspect the workspace',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    })

    expect(result).toMatchObject({
      sessionMode: 'new',
      deduplicated: false,
    })
    expect(result.topicId).toBeUndefined()
    expect(result.agentSessionId).toBeTruthy()
    expect(result.task).toMatchObject({
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sandboxName: 'sbx-research',
      agentSessionId: result.agentSessionId,
    })
    expect(result.task.topicId).toBeUndefined()
    expect(await topics.listAll()).toHaveLength(0)
    const session = await sessions.get(result.agentSessionId!)
    expect(session).toMatchObject({
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sandboxName: 'sbx-research',
      state: 'idle',
    })
    expect(session?.topicId).toBeUndefined()
    expect((await tasks.get(result.task.taskId))?.agentSessionId).toBe(result.agentSessionId)
  })


  it('persists host-supplied TaskOrigin as immutable task metadata', async () => {
    const { service, tasks } = harness()
    const submitted = await service.submit({
      request: 'origin metadata',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    }, {
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      originWorkspaceId: 'workspace-test',
      originAgentSessionId: 'session-origin',
    })
    expect(await tasks.get(submitted.task.taskId)).toMatchObject({
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      originWorkspaceId: 'workspace-test',
      originAgentSessionId: 'session-origin',
    })
  })

  it('requires an explicit agent when the topic has no default instead of falling back to host OpenCode', async () => {
    const { service } = harness()
    await expect(service.submit({
      request: 'no target',
      workspaceId: 'workspace-test',
      sessionMode: 'new',
    })).rejects.toThrow(/agentId is required/)
  })

  it('records a durable task.assignment communication for the selected agent', async () => {
    const { service, communications, events } = harness()
    const result = await service.submit({
      request: 'assignment message',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    })
    const messages = await communications.list({ recipientAgentId: sandboxAgent.id, limit: 10 })
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      kind: 'task.assignment',
      deliveryClass: 'task',
      state: 'queued',
      sender: { role: 'user' },
      recipient: { role: 'secretary', agentId: sandboxAgent.id },
      correlation: { taskId: result.task.taskId },
      payload: { type: 'text', text: 'assignment message' },
    })
    expect((await events.readAfter(null)).events.some(item => item.event.type === 'communication.enqueued')).toBe(true)
  })


  it('creates a worker task from a secretary parent and records task.assignment semantics', async () => {
    const { service, communications, tasks } = harness()
    const parent = await service.submit({
      request: 'design and delegate',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    })
    const child = await service.submit({
      request: 'execute worker task',
      workspaceId: 'workspace-test',
      agentId: workerAgent.id,
      sessionMode: 'new',
      parentTaskId: parent.task.taskId,
    })
    const childTask = await tasks.get(child.task.taskId)
    expect(childTask).toMatchObject({
      parentTaskId: parent.task.taskId,
      rootTaskId: parent.task.taskId,
      createdByAgentId: sandboxAgent.id,
      agentId: workerAgent.id,
    })
    // coordinatorAgentId is explicit audit attribution, never inferred from
    // the executing parent/root agent.
    expect(childTask?.coordinatorAgentId).toBeUndefined()
    const assignment = (await communications.list({ recipientAgentId: workerAgent.id, limit: 10 }))
      .find(message => message.correlation.taskId === child.task.taskId)
    expect(assignment).toMatchObject({
      kind: 'task.assignment',
      deliveryClass: 'task',
      sender: { role: 'secretary', agentId: sandboxAgent.id },
      recipient: { role: 'worker', agentId: workerAgent.id },
    })
  })

  it('reuses the selected durable session for follow-up Chat tasks', async () => {
    const { service, sessions } = harness()
    const first = await service.submit({
      request: 'first', workspaceId: 'workspace-test', agentId: sandboxAgent.id, sessionMode: 'new',
    })
    const second = await service.submit({
      request: 'second', workspaceId: 'workspace-test', agentId: sandboxAgent.id,
      agentSessionId: first.agentSessionId, sessionMode: 'reuse',
    })
    expect(second.agentSessionId).toBe(first.agentSessionId)
    expect(second.task.agentSessionId).toBe(first.agentSessionId)
    expect(await sessions.listByWorkspace('workspace-test')).toHaveLength(1)
  })

  it('uses the persisted preferred session instead of the latest session', async () => {
    const { service, sessions, sessionPreferences, topicManagement } = harness()
    const first = await service.submit({
      request: 'first', workspaceId: 'workspace-test', agentId: sandboxAgent.id, sessionMode: 'new',
    })
    const preferred = await sessionPreferences.get(sandboxAgent.id, 'workspace-test')
    expect(preferred?.sessionId).toBe(first.agentSessionId)

    const newer = await topicManagement.createSession(undefined, {
      agentId: sandboxAgent.id,
      workspaceId: 'workspace-test',
      adapterId: sandboxAgent.adapterId,
      sandboxName: sandboxAgent.sandboxName,
      state: 'idle',
    })
    await sessions.save({ ...newer, updatedAt: newer.updatedAt + 10_000 })

    const reused = await service.submit({
      request: 'second', workspaceId: 'workspace-test', agentId: sandboxAgent.id, sessionMode: 'reuse',
    })
    expect(reused.agentSessionId).toBe(first.agentSessionId)
    expect(await sessions.listByWorkspace('workspace-test')).toHaveLength(2)
  })

  it('captures an explicit dsh preset on a new session and keeps it fixed on reuse', async () => {
    const { service, sessions } = harness()
    const first = await service.submit({
      request: 'minimal turn',
      workspaceId: 'workspace-test',
      agentId: dshAcpAgent.id,
      sessionMode: 'new',
      agentPreset: 'minimal',
    })
    const session = await sessions.get(first.agentSessionId!)
    expect(session?.metadata?.agentPreset).toBe('minimal')

    const reused = await service.submit({
      request: 'follow-up',
      workspaceId: 'workspace-test',
      agentId: dshAcpAgent.id,
      agentSessionId: first.agentSessionId,
      sessionMode: 'reuse',
      agentPreset: 'standard',
    })
    expect(reused.agentSessionId).toBe(first.agentSessionId)
    expect((await sessions.get(first.agentSessionId!))?.metadata?.agentPreset).toBe('minimal')

    const defaulted = await service.submit({
      request: 'agent default turn',
      workspaceId: 'workspace-test',
      agentId: dshAcpAgent.id,
      sessionMode: 'new',
    })
    expect((await sessions.get(defaulted.agentSessionId!))?.metadata?.agentPreset).toBe('standard')
  })

  it('applies explicit > Connector > Agent priority when creating a session', async () => {
    const { service, sessions } = harness()
    const connectorDefault = await service.submit({
      request: 'connector mode',
      workspaceId: 'workspace-test',
      agentId: dshAcpAgent.id,
      sessionMode: 'new',
    }, { connectorAgentPreset: 'minimal' })
    expect((await sessions.get(connectorDefault.agentSessionId!))?.metadata?.agentPreset).toBe('minimal')

    const explicitWins = await service.submit({
      request: 'explicit mode',
      workspaceId: 'workspace-test',
      agentId: dshAcpAgent.id,
      sessionMode: 'new',
      agentPreset: 'standard',
    }, { connectorAgentPreset: 'minimal' })
    expect((await sessions.get(explicitWins.agentSessionId!))?.metadata?.agentPreset).toBe('standard')
  })

  it('rejects invalid or non-dsh agentPreset submissions', async () => {
    const { service } = harness()
    await expect(service.submit({
      request: 'bad mode',
      workspaceId: 'workspace-test',
      agentId: dshAcpAgent.id,
      sessionMode: 'new',
      agentPreset: 'turbo',
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.submit({
      request: 'wrong agent',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
      agentPreset: 'minimal',
    })).rejects.toMatchObject({ code: 'invalid_request', message: expect.stringMatching(/long-lived dsh ACP/) })
  })

  it('rejects unavailable sandbox agents before enqueueing a task', async () => {
    const { service } = harness()
    await expect(service.submit({
      request: 'should fail', workspaceId: 'workspace-test', agentId: 'sandbox:missing:opencode', sessionMode: 'new',
    })).rejects.toMatchObject({ code: 'not_found' })
  })
  it('deduplicates task submission before creating another agent session', async () => {
    const { service, sessions } = harness()
    const input = {
      request: 'scheduled work', workspaceId: 'workspace-test', agentId: sandboxAgent.id,
      sessionMode: 'new' as const, idempotencyKey: 'schedule:s1:123',
    }
    const first = await service.submit(input)
    const second = await service.submit(input)
    expect(second.deduplicated).toBe(true)
    expect(second.task.taskId).toBe(first.task.taskId)
    expect(second.agentSessionId).toBe(first.agentSessionId)
    expect(await sessions.listByWorkspace('workspace-test')).toHaveLength(1)
    expect(await service.submit({ ...input, scheduleId: 'schedule-1' })).toMatchObject({ deduplicated: true })
  })

  it('persists scheduleId on the standard task and keeps idempotency stable', async () => {
    const { service, tasks } = harness()
    const result = await service.submit({
      request: 'scheduled task', workspaceId: 'workspace-test', agentId: sandboxAgent.id,
      sessionMode: 'new', idempotencyKey: 'schedule:s1:1000', scheduleId: 'schedule-1',
    })
    expect((await tasks.get(result.task.taskId))?.scheduleId).toBe('schedule-1')
  })

  it('routes a WorkerGroup task to one concrete worker and records the routing audit', async () => {
    const { service, groups, tasks, communications, events } = harness()
    await groups.save({
      id: 'wg-build', schema: 1, name: 'Builders', kind: 'worker', scope: { kind: 'owner' },
      visibility: 'private', capabilities: ['agent.prompt', 'workspace.write'], enabled: true,
      createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await groups.saveMember({ groupId: 'wg-build', agentId: groupWorkerA.id, enabled: true, weight: 1, addedBy: 'owner', addedAt: 1_001 })
    await groups.saveMember({ groupId: 'wg-build', agentId: groupWorkerB.id, enabled: true, weight: 1, addedBy: 'owner', addedAt: 1_002 })

    const parent = await service.submit({
      request: 'delegate build', workspaceId: 'workspace-test', agentId: sandboxAgent.id, sessionMode: 'new',
    })
    const result = await service.submit({
      request: 'build the project',
      topicId: parent.topicId,
      parentTaskId: parent.task.taskId,
      target: { kind: 'worker_group', groupId: 'wg-build', selection: 'one' },
      requiredCapabilities: ['agent.prompt', 'workspace.write'],
      sessionMode: 'new',
    })
    expect(result.routing).toMatchObject({
      requestedTarget: { kind: 'worker_group', groupId: 'wg-build', selection: 'one' },
      selectedAgentId: groupWorkerA.id,
      selectedGroupId: 'wg-build',
    })
    expect(result.task).toMatchObject({ agentId: groupWorkerA.id, targetGroupId: 'wg-build' })
    const task = await tasks.get(result.task.taskId)
    expect(task).toMatchObject({
      agentId: groupWorkerA.id,
      targetGroupId: 'wg-build',
      parentTaskId: parent.task.taskId,
      rootTaskId: parent.task.taskId,
      createdByAgentId: sandboxAgent.id,
    })
    expect(task?.coordinatorAgentId).toBeUndefined()
    const assignment = (await communications.list({ recipientAgentId: groupWorkerA.id, limit: 10 }))
      .find(message => message.correlation.taskId === result.task.taskId)
    expect(assignment).toMatchObject({ kind: 'task.assignment', recipient: { role: 'worker', agentId: groupWorkerA.id } })
    const selected = (await events.readAfter(null)).events.find(item => item.event.type === 'task.worker_selected')
    expect(selected?.event.payload).toMatchObject({
      taskId: result.task.taskId,
      selectedAgentId: groupWorkerA.id,
      selectedGroupId: 'wg-build',
    })
  })

  it('fails closed when a WorkerGroup has no eligible worker or public opt-in/grant is missing', async () => {
    const { service, groups } = harness()
    await groups.save({
      id: 'wg-empty', schema: 1, name: 'Empty', kind: 'worker', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await expect(service.submit({
      request: 'no worker', workspaceId: 'workspace-test', target: { kind: 'worker_group', groupId: 'wg-empty', selection: 'one' },
    })).rejects.toMatchObject({ code: 'conflict' })

    await groups.save({
      id: 'wg-public', schema: 1, name: 'Public', kind: 'worker', scope: { kind: 'shared' },
      visibility: 'public', capabilities: ['agent.prompt'], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await expect(service.submit({
      request: 'public worker', workspaceId: 'workspace-test', target: { kind: 'worker_group', groupId: 'wg-public', selection: 'one' },
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('applies per-Agent queued-task backpressure with agent_queue_full and retryAfterMs', async () => {
    const { service } = harness()
    for (let index = 0; index < 5; index += 1) {
      const accepted = await service.submit({
        request: `queued task ${String(index)}`,
      workspaceId: 'workspace-test',
        agentId: sandboxAgent.id,
        sessionMode: 'new',
      })
      expect(accepted.deduplicated).toBe(false)
    }
    await expect(service.submit({
      request: 'one too many',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    })).rejects.toThrow(/agent_queue_full.*retryAfterMs=1000/)
  })

  it('routes a public worker pool only when the user opts in with a valid grant', async () => {
    const { service, groups, workerGrants, tasks, events } = harness()
    await groups.save({
      id: 'wg-public', schema: 1, name: 'Public', kind: 'worker', scope: { kind: 'shared' },
      visibility: 'public', capabilities: ['agent.prompt'], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await groups.saveMember({ groupId: 'wg-public', agentId: groupWorkerA.id, enabled: true, weight: 1, addedBy: 'owner', addedAt: 1_001 })
    await workerGrants.save({
      id: 'grant-public', schema: 1, groupId: 'wg-public', principalId: 'user-a', tenantId: 'tenant-a',
      allowedCapabilities: ['agent.prompt'], maxConcurrentTasks: 2, maxQueuedTasks: 10, priority: 'normal',
      enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    const result = await service.submit({
      request: 'use public worker',
      workspaceId: 'workspace-test',
      target: {
        kind: 'worker_group', groupId: 'wg-public', selection: 'one',
        grantId: 'grant-public', publicWorkerOptIn: true,
      },
      requiredCapabilities: ['agent.prompt'],
      sessionMode: 'reuse',
    })
    expect(result.sessionMode).toBe('new')
    expect(result.routing).toMatchObject({ selectedAgentId: groupWorkerA.id, workerGrantId: 'grant-public' })
    expect(await tasks.get(result.task.taskId)).toMatchObject({ workerGrantId: 'grant-public', targetGroupId: 'wg-public' })
    const selected = (await events.readAfter(null)).events.find(item => item.event.type === 'task.worker_selected')
    expect(selected?.event.payload).toMatchObject({ workerGrantId: 'grant-public', selectedAgentId: groupWorkerA.id })
  })

  it('treats paused or archived Topics as labels for all interactive submits', async () => {
    const { service, topics, tasks, topicManagement } = harness()
    const topic = await topicManagement.createTopic({ title: 'Label only', defaultAgentId: sandboxAgent.id })
    const first = await service.submit({
      request: 'first', topicId: topic.id, workspaceId: 'workspace-test',
      agentId: sandboxAgent.id, sessionMode: 'new',
    })
    await topics.save({ ...topic, status: 'paused' })
    const paused = await service.submit({
      request: 'paused label', topicId: topic.id, workspaceId: 'workspace-test',
      agentId: sandboxAgent.id, sessionMode: 'new',
    })
    expect(await tasks.get(paused.task.taskId)).toMatchObject({ topicId: topic.id, status: 'queued' })

    await topics.save({ ...topic, status: 'archived' })
    const archived = await service.submit({
      request: 'archived label', topicId: topic.id, workspaceId: 'workspace-test',
      agentId: sandboxAgent.id, sessionMode: 'new',
    })
    expect(await tasks.get(archived.task.taskId)).toMatchObject({ topicId: topic.id, status: 'queued' })

    // Explicit Schedule and approved WorkTask dispatches remain supported too.
    const workTaskExecution = await service.submit({
      request: 'execute approved work task',
      topicId: topic.id,
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      agentSessionId: first.agentSessionId ?? undefined,
      sessionMode: 'reuse',
      workTaskId: 'wt-1',
    })
    expect(await tasks.get(workTaskExecution.task.taskId)).toMatchObject({
      topicId: topic.id,
      workspaceId: 'workspace-test',
      workTaskId: 'wt-1',
      status: 'queued',
    })
  })


  it('rotates a stale Team collaboration session into a fresh session on reuse', async () => {
    let stale = false
    const { service, sessions, sessionPreferences } = harness({
      isSessionReusable: () => !stale,
      teamSessionMetadata: async () => ({ 'teamRoleEpoch:team-a': '2' }),
    })
    const first = await service.submit({
      request: 'first team turn',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    })
    expect((await sessions.get(first.agentSessionId!))?.metadata).toMatchObject({ 'teamRoleEpoch:team-a': '2' })

    // Simulate a Coordinator switch marking the old collaboration session stale.
    stale = true
    const rotated = await service.submit({
      request: 'after coordinator switch',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      agentSessionId: first.agentSessionId,
      sessionMode: 'reuse',
    })
    expect(rotated.agentSessionId).toBeTruthy()
    expect(rotated.agentSessionId).not.toBe(first.agentSessionId)
    expect(rotated.sessionMode).toBe('new')
    expect(await sessions.listByWorkspace('workspace-test')).toHaveLength(2)
    expect((await sessionPreferences.get(sandboxAgent.id, 'workspace-test'))?.sessionId).toBe(rotated.agentSessionId)
  })

  it('forwards inbound attachments into Task.attachments and the task.assignment communication', async () => {
    const { service, tasks, communications } = harness()
    const attachments = [{
      id: 'att-00000000-0000-0000-0000-000000000010',
      fileName: 'brief.pdf',
      mediaType: 'application/pdf',
      bytes: 128,
      sha256: 'd'.repeat(64),
      source: 'upload' as const,
    }]
    const result = await service.submit({
      request: 'review the attached brief',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
      attachments,
    })
    expect((await tasks.get(result.task.taskId))?.attachments).toEqual(attachments)
    expect(await communications.list({ taskId: result.task.taskId, limit: 10 })).toEqual([
      expect.objectContaining({
        kind: 'task.assignment',
        attachmentRefs: attachments,
      }),
    ])
  })

  it('persists explicit and delegated Workspace write intent', async () => {
    const { service, tasks, workspaces } = harness()
    await workspaces.save({
      id: 'workspace-1', name: 'Workspace 1', ownerPrincipalId: 'owner',
      status: 'active', createdAt: 1, updatedAt: 1,
    })
    const explicit = await service.submit({
      request: 'write personal folder',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      workspaceId: 'workspace-1',
      sessionMode: 'new',
      workspaceWriteIntent: 'personal-shared-folder',
    })
    expect(await tasks.get(explicit.task.taskId)).toMatchObject({
      workspaceId: 'workspace-1',
      workspaceWriteIntent: 'personal-shared-folder',
    })
    const delegated = await service.submit({
      request: 'delegated root write',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      workspaceId: 'workspace-1',
      sessionMode: 'new',
    }, { workspaceWriteIntent: 'workspace-root' })
    expect(await tasks.get(delegated.task.taskId)).toMatchObject({
      workspaceId: 'workspace-1',
      workspaceWriteIntent: 'workspace-root',
    })
  })

  it('preserves caller priority and risk on submitted tasks', async () => {
    const { service, tasks } = harness()
    const result = await service.submit({
      request: 'low priority job',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      priority: 'background',
      risk: 'read-only',
      sessionMode: 'new',
    })
    expect(await tasks.get(result.task.taskId)).toMatchObject({
      priority: 'background',
      risk: 'read-only',
    })
  })


  it('fails fast when the selected agent has no usable model with principal-aware guidance', async () => {
    const { service, tasks } = harness({
      modelReadiness: async () => ({ ready: false, reason: 'no_models' }),
    })
    await expect(service.submit({
      request: 'owner message',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    }, { requesterKind: 'owner' })).rejects.toThrow(/尚未配置可用模型.*\/model select/)
    await expect(service.submit({
      request: 'user message',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    }, { requesterKind: 'user' })).rejects.toThrow(/请联系 owner/)
    expect(await tasks.listAll()).toHaveLength(0)
  })

  it('reports an unavailable configured model without queueing the task', async () => {
    const { service, tasks } = harness({
      modelReadiness: async () => ({ ready: false, reason: 'configured_model_unavailable' }),
    })
    await expect(service.submit({
      request: 'broken override',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    })).rejects.toThrow(/配置的模型当前不可用/)
    expect(await tasks.listAll()).toHaveLength(0)
  })

  it('re-checks per-user concurrency quota inside the submission transaction', async () => {
    const { service, tasks } = harness()
    const quota = { agentId: sandboxAgent.id, maxConcurrentTasks: 1 }
    const first = await service.submit({
      request: 'first user task',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    }, { userConcurrencyQuota: quota })
    const stored = await tasks.get(first.task.taskId)
    expect(stored).toBeDefined()
    await tasks.save({ ...stored!, status: 'running' })
    await expect(service.submit({
      request: 'second user task',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    }, { userConcurrencyQuota: quota })).rejects.toMatchObject({ code: 'conflict' })
  })


  it('charges the per-user concurrency quota through Workspace scope for label-free tasks', async () => {
    const { service, tasks, workspaces } = harness()
    await workspaces.save({
      id: 'workspace-quota', name: 'Quota Workspace', ownerPrincipalId: 'owner',
      status: 'active', createdAt: 1, updatedAt: 1,
    })
    const quota = {
      workspaceId: 'workspace-quota',
      agentId: sandboxAgent.id,
      maxConcurrentTasks: 1,
    }
    const first = await service.submit({
      request: 'label-free quota first',
      workspaceId: 'workspace-quota',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    }, { userConcurrencyQuota: quota })
    const stored = await tasks.get(first.task.taskId)
    await tasks.save({ ...stored!, status: 'running' })
    await expect(service.submit({
      request: 'label-free quota second',
      workspaceId: 'workspace-quota',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    }, { userConcurrencyQuota: quota })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('rejects conversationKey-only submissions and keeps explicit topicId labels working', async () => {
    const { service, topics } = harness()
    await expect(service.submit({
      request: 'legacy conversation-key submission',
      conversationKey: 'legacy:conversation:1',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    })).rejects.toThrow(/workspaceId, topicId, teamGroupId or parentTaskId is required/)

    await topics.save({
      id: 'topic-legacy', title: 'Legacy label', status: 'active',
      createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    })
    const byTopic = await service.submit({
      request: 'explicit topic label submission',
      topicId: 'topic-legacy',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'new',
    })
    expect(byTopic.topicId).toBe('topic-legacy')
    expect(byTopic.task.topicId).toBe('topic-legacy')
  })

  it('backfills workspaceId when reusing a legacy Topic-only session', async () => {
    const { service, topics, sessions } = harness()
    await topics.save({
      id: 'topic-legacy-session', title: 'Legacy label', status: 'active',
      createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    })
    await sessions.save({
      id: 'session-legacy-label', topicId: 'topic-legacy-session', agentId: sandboxAgent.id,
      adapterId: sandboxAgent.adapterId, workspaceKey: 'default', externalSessionId: 'ext-legacy',
      state: 'idle', createdAt: 1, updatedAt: 1,
    })
    const result = await service.submit({
      request: 'reuse legacy label session',
      topicId: 'topic-legacy-session',
      workspaceId: 'workspace-test',
      agentId: sandboxAgent.id,
      sessionMode: 'reuse',
    })
    expect(result.agentSessionId).toBe('session-legacy-label')
    expect(await sessions.get('session-legacy-label')).toMatchObject({
      workspaceId: 'workspace-test',
      topicId: 'topic-legacy-session',
    })
    expect(result.task).toMatchObject({
      workspaceId: 'workspace-test',
      topicId: 'topic-legacy-session',
      agentSessionId: 'session-legacy-label',
    })
  })

  it('submits a Workspace-scoped task without creating a user-visible Topic', async () => {
    const { service, topics, tasks, sessions, workspaces } = harness()
    await workspaces.save({
      id: 'workspace-1', name: 'Project One', ownerPrincipalId: 'owner',
      defaultAgentId: sandboxAgent.id, status: 'active', createdAt: 1, updatedAt: 1,
    })
    const result = await service.submit({
      request: 'workspace-only task',
      workspaceId: 'workspace-1',
      sessionMode: 'new',
    })
    expect(result.topicId).toBeUndefined()
    expect(result.task).toMatchObject({ workspaceId: 'workspace-1', taskId: result.task.taskId })
    expect(result.task.topicId).toBeUndefined()
    expect(await topics.get('topic-system-unfiled')).toBeUndefined()
    expect(await topics.listAll()).toHaveLength(0)
    expect(await tasks.get(result.task.taskId)).toMatchObject({ workspaceId: 'workspace-1' })
    const session = await sessions.get(result.agentSessionId!)
    expect(session).toMatchObject({ workspaceId: 'workspace-1', agentId: sandboxAgent.id })
    expect(session?.topicId).toBeUndefined()
  })

  it('reuses one AgentSession across different Topic labels inside the same Workspace', async () => {
    const { service, topics, sessions, workspaces } = harness()
    await workspaces.save({
      id: 'ws-shared', name: 'Shared Workspace', ownerPrincipalId: 'owner',
      status: 'active', createdAt: 1, updatedAt: 1,
    })
    await topics.save({
      id: 'topic-label-a', workspaceId: 'workspace-test', title: 'Label A',
      status: 'archived',
      createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    })
    await topics.save({
      id: 'topic-label-b', workspaceId: 'workspace-test', title: 'Label B',
      status: 'active',
      createdAt: 2, updatedAt: 2, lastActiveAt: 2,
    })
    const first = await service.submit({
      request: 'first label', topicId: 'topic-label-a', workspaceId: 'ws-shared',
      agentId: sandboxAgent.id, sessionMode: 'new',
    })
    const second = await service.submit({
      request: 'second label', topicId: 'topic-label-b', workspaceId: 'ws-shared',
      agentId: sandboxAgent.id, agentSessionId: first.agentSessionId, sessionMode: 'reuse',
    })
    expect(second.agentSessionId).toBe(first.agentSessionId)
    expect(second.task.topicId).toBe('topic-label-b')
    expect(await sessions.listByWorkspace('ws-shared')).toHaveLength(1)
  })

  it('does not write a legacy Topic preference when a Workspace session is relabeled to another Topic', async () => {
    const store = SqliteStore.open(':memory:')
    try {
      const now = 1_000
      const clock = { now: () => now }
      const ids = new SequentialIdGenerator()
      await store.workspaces.save({
        id: 'ws-sqlite-shared', name: 'Shared Workspace', ownerPrincipalId: 'owner',
        status: 'active', createdAt: now, updatedAt: now,
      })
      await store.topics.save({
        id: 'topic-sqlite-a', title: 'Label A', status: 'active',
        createdAt: now, updatedAt: now, lastActiveAt: now,
      })
      await store.topics.save({
        id: 'topic-sqlite-b', title: 'Label B', status: 'active',
        createdAt: now, updatedAt: now, lastActiveAt: now,
      })
      const commands = new TaskService({
        clock, ids, topics: store.topics, tasks: store.tasks, artifacts: store.artifacts,
        requests: store.requests, events: store.events, unitOfWork: store,
      })
      const topicManagement = new TopicManagementService({
        clock, ids, topics: store.topics, tasks: store.tasks, bindings: store.conversationBindings,
        sessions: store.agentSessions, topicSessionPreferences: store.topicSessionPreferences,
        events: store.events, unitOfWork: store,
      })
      const service = new TaskSubmissionService({
        commands,
        topics: store.topics,
        tasks: store.tasks,
        sessions: store.agentSessions,
        preferences: store.topicSessionPreferences,
        sessionPreferences: store.agentSessionPreferences,
        topicManagement,
        getAgent: async agentId => agentId === sandboxAgent.id ? sandboxAgent : undefined,
        now: () => now,
        ids,
        events: store.events,
        unitOfWork: store,
        workspaces: store.workspaces,
      })

      const first = await service.submit({
        request: 'first label',
        topicId: 'topic-sqlite-a',
        workspaceId: 'ws-sqlite-shared',
        agentId: sandboxAgent.id,
        sessionMode: 'new',
      })
      expect(await store.topicSessionPreferences.get('topic-sqlite-a', sandboxAgent.id)).toMatchObject({
        sessionId: first.agentSessionId,
      })

      // `/tag new` changes only the optional Topic label on the Workspace-scoped
      // route. The session still belongs to the same hard scope, but its stored
      // Topic is a historical snapshot and must not cause an invalid legacy
      // preference row for the new label.
      const second = await service.submit({
        request: 'second label',
        topicId: 'topic-sqlite-b',
        workspaceId: 'ws-sqlite-shared',
        agentId: sandboxAgent.id,
        agentSessionId: first.agentSessionId,
        sessionMode: 'reuse',
      })
      expect(second.agentSessionId).toBe(first.agentSessionId)
      expect(await store.topicSessionPreferences.get('topic-sqlite-b', sandboxAgent.id)).toBeUndefined()
      expect(await store.agentSessionPreferences.get(sandboxAgent.id, 'ws-sqlite-shared')).toMatchObject({
        sessionId: first.agentSessionId,
      })
      expect(store.integrityReport().ok).toBe(true)
    } finally {
      store.close()
    }
  })

  it('allows a child task inside the same Workspace even when the parent carries another Topic label', async () => {
    const { service, tasks, workspaces, topics } = harness()
    await workspaces.save({
      id: 'ws-shared', name: 'Shared Workspace', ownerPrincipalId: 'owner',
      status: 'active', createdAt: 1, updatedAt: 1,
    })
    await topics.save({
      id: 'topic-parent', workspaceId: 'workspace-test', title: 'Parent Label',
      status: 'active',
      createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    })
    await topics.save({
      id: 'topic-child', workspaceId: 'workspace-test', title: 'Child Label',
      status: 'archived',
      createdAt: 2, updatedAt: 2, lastActiveAt: 2,
    })
    const parent = await service.submit({
      request: 'parent task', topicId: 'topic-parent', workspaceId: 'ws-shared',
      agentId: sandboxAgent.id, sessionMode: 'new',
    })
    const child = await service.submit({
      request: 'child task', topicId: 'topic-child', workspaceId: 'ws-shared',
      agentId: workerAgent.id, sessionMode: 'new', parentTaskId: parent.task.taskId,
    })
    expect(await tasks.get(child.task.taskId)).toMatchObject({
      parentTaskId: parent.task.taskId,
      rootTaskId: parent.task.taskId,
      workspaceId: 'ws-shared',
    })
  })

})
