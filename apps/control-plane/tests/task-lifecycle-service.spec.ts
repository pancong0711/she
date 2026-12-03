import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryCommunicationRepository,
  InMemoryConversationBindingRepository,
  InMemoryEventStore,
  InMemoryLeaseRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
  TopicManagementService,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { TaskSubmissionService } from '../src/task-submission-service.js'
import { TaskLifecycleService } from '../src/task-lifecycle-service.js'

const agent: AgentInstanceView = {
  id: 'sandbox:sbx-lifecycle:opencode', displayName: 'Lifecycle Agent', kind: 'opencode', adapterId: 'opencode',
  runtime: 'sandbox', sandboxName: 'sbx-lifecycle', workspaceKey: 'workspace', health: 'healthy', enabled: true,
  capabilities: ['agent.prompt'], lastCheckedAt: 1_000,
}

function harness() {
  const clock = new SystemClock()
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const events = new InMemoryEventStore()
  const bindings = new InMemoryConversationBindingRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const leases = new InMemoryLeaseRepository()
  const communications = new InMemoryCommunicationRepository()
  const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
  const topicManagement = new TopicManagementService({ clock, ids, topics, tasks, bindings, sessions, events })
  const taskSubmission = new TaskSubmissionService({
    commands, topics, tasks, sessions, topicManagement,
    getAgent: async id => id === agent.id ? agent : undefined,
    now: () => clock.now(),
    communications,
    ids,
    events,
  })
  const cancelledRunning: string[] = []
  const lifecycle = new TaskLifecycleService({
    commands, taskSubmission, topics, tasks, sessions, artifacts, leases, requests, events,
    communications, ids, clock,
    cancelRunningTask: taskId => { cancelledRunning.push(taskId) },
  })
  return { taskSubmission, lifecycle, tasks, artifacts, sessions, leases, events, requests, communications, commands, cancelledRunning }
}

describe('TaskLifecycleService', () => {
  it('composes task detail with topic, session, artifact and event timeline', async () => {
    const { taskSubmission, lifecycle, artifacts, leases } = harness()
    const submitted = await taskSubmission.submit({
      request: 'lifecycle detail', conversationKey: 'pwa:lifecycle', agentId: agent.id, sessionMode: 'new',
    })
    await artifacts.save({
      id: 'artifact-1', taskId: submitted.task.taskId, kind: 'report', fileName: 'report.md', bytes: 12,
      sha256: 'a'.repeat(64), storageRef: '.she/reports/report.md', createdAt: 1_000,
    })
    await leases.save({
      id: 'lease-1', taskId: submitted.task.taskId, topicId: submitted.topicId, ownerId: 'worker-1',
      acquiredAt: 1_000, heartbeatAt: 1_000, expiresAt: 2_000, ttlMs: 1_000,
    })
    const detail = await lifecycle.get(submitted.task.taskId)
    expect(detail).toMatchObject({
      task: { taskId: submitted.task.taskId, agentId: agent.id, sandboxName: 'sbx-lifecycle' },
      topic: { id: submitted.topicId, concurrencyPolicy: 'per-session' },
      session: { id: submitted.agentSessionId, agentId: agent.id },
      lease: { id: 'lease-1', ownerId: 'worker-1', ttlMs: 1_000 },
      artifacts: [{ id: 'artifact-1', downloadPath: '/v1/artifacts/artifact-1/download' }],
    })
    expect(detail?.events.map(event => event.type)).toContain('task.enqueued')
    expect(await lifecycle.get('missing')).toBeUndefined()
  })


  it('applies a clarification to a needs_attention task, preserves the request and requeues it', async () => {
    const { taskSubmission, lifecycle, commands, tasks, requests, communications } = harness()
    const parent = await taskSubmission.submit({
      request: 'parent task', conversationKey: 'pwa:clarify', agentId: agent.id, sessionMode: 'new',
    })
    const child = await taskSubmission.submit({
      request: 'worker needs help', topicId: parent.topicId, agentId: agent.id, sessionMode: 'new',
      parentTaskId: parent.task.taskId,
    })
    await commands.transitionTask(child.task.taskId, 'dispatching', 'test')
    await commands.transitionTask(child.task.taskId, 'needs_attention', 'input-required')
    const detail = await lifecycle.clarify(child.task.taskId, { text: 'use the staging credential', requestId: 'clarify-1' })
    expect(detail.task.status).toBe('queued')
    expect(detail.events.map(event => event.type)).toContain('task.status_changed')
    expect(await requests.get(child.task.taskId)).toContain('[SHE task clarification]')
    expect(await requests.get(child.task.taskId)).toContain('use the staging credential')
    const message = (await communications.list({ taskId: child.task.taskId, limit: 20 }))
      .find(item => item.kind === 'task.clarification')
    expect(message).toMatchObject({
      deliveryClass: 'task',
      recipient: { role: 'worker', agentId: agent.id },
      payload: { type: 'text', text: 'use the staging credential' },
    })
    expect((await tasks.get(child.task.taskId))?.status).toBe('queued')
  })

  it('cancels queued tasks and retries as a new targeted task', async () => {
    const { taskSubmission, lifecycle, tasks, cancelledRunning } = harness()
    const submitted = await taskSubmission.submit({
      request: 'cancel me', conversationKey: 'pwa:cancel', agentId: agent.id, sessionMode: 'new',
    })
    const cancelled = await lifecycle.cancel(submitted.task.taskId, { reason: 'test cancel' })
    expect(cancelled.task.status).toBe('cancelled')
    expect(cancelled.events.at(-1)?.type).toBe('task.status_changed')
    expect(cancelledRunning).toEqual([submitted.task.taskId])

    const retried = await lifecycle.retry(submitted.task.taskId, { request: 'retry me', sessionMode: 'new' })
    expect(retried.task.taskId).not.toBe(submitted.task.taskId)
    expect(retried).toMatchObject({ topicId: submitted.topicId, sessionMode: 'new', deduplicated: false })
    expect(await tasks.get(retried.task.taskId)).toMatchObject({
      status: 'queued', agentId: agent.id, sandboxName: 'sbx-lifecycle', agentSessionId: retried.agentSessionId,
    })
  })

  it('requires an explicit prompt when a retry cannot recover the raw request', async () => {
    const { taskSubmission, lifecycle, requests } = harness()
    const submitted = await taskSubmission.submit({
      request: 'lost prompt', conversationKey: 'pwa:lost', agentId: agent.id, sessionMode: 'new',
    })
    await lifecycle.cancel(submitted.task.taskId, {})
    await requests.delete(submitted.task.taskId)
    await expect(lifecycle.retry(submitted.task.taskId, {})).rejects.toMatchObject({ code: 'conflict' })
  })
  it('bounds task lists with limit and offset', async () => {
    const { taskSubmission, lifecycle } = harness()
    for (let index = 0; index < 5; index += 1) {
      await taskSubmission.submit({
        request: `task ${index}`, conversationKey: 'pwa:page', agentId: agent.id, sessionMode: 'new',
      })
    }
    const first = await lifecycle.list({ limit: 2, offset: 0 })
    const second = await lifecycle.list({ limit: 2, offset: 2 })
    expect(first).toHaveLength(2)
    expect(second).toHaveLength(2)
    expect(first.map(task => task.taskId)).not.toEqual(second.map(task => task.taskId))
    expect(await lifecycle.list({ limit: 20 })).toHaveLength(5)
  })

})
