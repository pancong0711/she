import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryConversationBindingRepository,
  InMemoryEventStore,
  InMemoryScheduleRepository,
  InMemoryTaskRepository,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TopicManagementError,
  TopicManagementService,
} from '@she/control'

function harness() {
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const bindings = new InMemoryConversationBindingRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const events = new InMemoryEventStore()
  const schedules = new InMemoryScheduleRepository()
  const service = new TopicManagementService({
    clock: new SystemClock(),
    ids: new SequentialIdGenerator(),
    topics,
    tasks,
    bindings,
    sessions,
    events,
    schedules,
  })
  return { service, topics, bindings, sessions, events, schedules }
}

describe('TopicManagementService', () => {
  it('creates an independent project topic with recommended defaults', async () => {
    const { service, topics, events } = harness()
    const topic = await service.createTopic({
      title: '  Paper project  ',
      description: 'A long-running project',
      defaultAgentId: 'opencode',
      tags: ['paper', ' paper ', 'writing'],
    })

    expect(topic).toMatchObject({
      title: 'Paper project',
      status: 'active',
      defaultAgentId: 'opencode',
      description: 'A long-running project',
      tags: ['paper', 'writing'],
    })
    expect(await topics.get(topic.id)).toEqual(topic)
    expect((await events.readAfter(null)).events.map(event => event.event.type)).toEqual(['topic.created'])
  })

  it('updates metadata, clears optional fields and archives without deleting history', async () => {
    const { service } = harness()
    const topic = await service.createTopic({ title: 'Project' })
    const updated = await service.updateTopic(topic.id, {
      title: 'Renamed',
      description: null,
      defaultAgentId: null,
      tags: ['one', 'two'],
    })
    expect(updated).toMatchObject({
      title: 'Renamed',
      tags: ['one', 'two'],
    })
    expect(updated.description).toBeUndefined()
    expect(updated.defaultAgentId).toBeUndefined()
    const archived = await service.archiveTopic(topic.id)
    expect(archived.status).toBe('archived')
    expect((await service.archiveTopic(topic.id)).status).toBe('archived')
  })

  it('enforces one active conversation binding per conversationKey', async () => {
    const { service, bindings } = harness()
    const first = await service.createTopic({ title: 'First' })
    const second = await service.createTopic({ title: 'Second' })
    const binding = await service.createBinding(first.id, {
      conversationKey: 'feishu:chat-1',
      channel: 'feishu',
      displayName: 'Research chat',
    })
    expect(await bindings.findActiveByConversation('feishu:chat-1')).toMatchObject({ topicId: first.id })
    await expect(service.createBinding(second.id, { conversationKey: 'feishu:chat-1' }))
      .rejects.toMatchObject({ code: 'conflict' })
    expect((await service.unbind(binding.id)).active).toBe(false)
    expect(await bindings.findActiveByConversation('feishu:chat-1')).toBeUndefined()
    await expect(service.createBinding(second.id, { conversationKey: 'feishu:chat-1' })).resolves.toMatchObject({
      topicId: second.id,
      active: true,
    })
  })

  it('creates multiple sessions, resumes closed sessions and refuses unsafe close', async () => {
    const { service, sessions } = harness()
    const topic = await service.createTopic({
      title: 'Multi-agent project',
      defaultAgentId: 'opencode',
    })
    const one = await service.createSession(topic.id, {
      agentId: 'opencode',
      sandboxName: 'sbx-one',
      externalSessionId: 'ext-one',
    })
    const two = await service.createSession(topic.id, {
      agentId: 'hermes',
      adapterId: 'hermes-adapter',
    })
    expect(await sessions.listByTopic(topic.id)).toHaveLength(2)
    expect(two).toMatchObject({ adapterId: 'hermes-adapter', state: 'idle' })

    expect((await service.closeSession(one.id)).state).toBe('closed')
    expect((await service.resumeSession(one.id)).state).toBe('idle')

    const busy = await service.createSession(topic.id, { agentId: 'opencode', state: 'busy' })
    await expect(service.closeSession(busy.id)).rejects.toMatchObject({ code: 'invalid_transition' })

    // Legacy host-created sessions that never materialized a runtime session
    // must not remain stuck in `starting`.
    const unmaterialized = await service.createSession(topic.id, { agentId: 'opencode', state: 'starting' })
    await expect(service.resumeSession(unmaterialized.id)).resolves.toMatchObject({ state: 'idle' })
    const stuck = await service.createSession(topic.id, {
      agentId: 'opencode', state: 'starting', externalSessionId: 'ext-materialized',
    })
    await expect(service.resumeSession(stuck.id)).rejects.toMatchObject({ code: 'invalid_transition' })
    await expect(service.closeSession(stuck.id)).rejects.toMatchObject({ code: 'invalid_transition' })
  })

  it('clears Chat history markers without deleting tasks, events or session identity', async () => {
    const { service, sessions, events } = harness()
    const topic = await service.createTopic({ title: 'History project' })
    const one = await service.createSession(topic.id, { agentId: 'opencode', metadata: { keep: 'value' } })
    const two = await service.createSession(topic.id, { agentId: 'qwen' })
    const cleared = await service.clearSessionHistory(one.id)
    expect(cleared.metadata).toMatchObject({ keep: 'value' })
    expect(Number(cleared.metadata?.historyClearedAt)).toBeGreaterThan(0)
    expect((await sessions.get(one.id))?.state).toBe('idle')
    const topicCleared = await service.clearTopicHistory(topic.id)
    expect(topicCleared.sessions).toHaveLength(2)
    expect(topicCleared.sessions.every(session => Number(session.metadata?.historyClearedAt) > 0)).toBe(true)
    const eventTypes = (await events.readAfter(null)).events.map(event => event.event.type)
    expect(eventTypes).toContain('agent_session.history_cleared')
    expect(eventTypes).toContain('topic.history_cleared')
    expect(await sessions.get(two.id)).toBeDefined()
  })

  it('creates a label-free session with Workspace scope without consulting a Topic resolver', async () => {
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const bindings = new InMemoryConversationBindingRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const service = new TopicManagementService({
      clock: new SystemClock(),
      ids: new SequentialIdGenerator(),
      topics,
      tasks,
      bindings,
      sessions,
      events: new InMemoryEventStore(),
      // Passing undefined here used to crash callers that created a
      // Workspace/Team-scoped session without a Topic label.
      workspaceIdForTopic: () => { throw new Error('workspaceIdForTopic must not run without a Topic') },
    })
    const session = await service.createSession(undefined, {
      agentId: 'opencode',
      workspaceId: 'workspace-1',
      workspaceKey: 'default',
    })
    expect(session.topicId).toBeUndefined()
    expect(session.workspaceId).toBe('workspace-1')
    expect(await sessions.get(session.id)).toMatchObject({ workspaceId: 'workspace-1' })
  })

  it('validates required fields and unknown topic/session ids', async () => {
    const { service } = harness()
    await expect(service.createTopic({ title: ' ' }))
      .rejects.toBeInstanceOf(TopicManagementError)
    await expect(service.updateTopic('missing', { title: 'x' }))
      .rejects.toMatchObject({ code: 'not_found' })
    await expect(service.closeSession('missing'))
      .rejects.toMatchObject({ code: 'not_found' })
  })
  it('does not cascade Topic pause/archive into active schedules', async () => {
    const { service, schedules } = harness()
    const topic = await service.createTopic({ title: 'Scheduled project' })
    const now = Date.now()
    await schedules.save({
      id: 'schedule-1', topicId: topic.id, title: 'Hourly', request: 'work',
      status: 'active', trigger: { type: 'interval', everyMs: 60_000 }, missedRunPolicy: 'run_once',
      sessionMode: 'new', priority: 'background', risk: 'workspace-write', nextRunAt: now + 60_000,
      lastRunAt: null, lastTaskId: null, lastError: null, createdAt: now, updatedAt: now, completedAt: null,
    })
    await service.updateTopic(topic.id, { status: 'paused' })
    expect(await schedules.get('schedule-1')).toMatchObject({ status: 'active', lastError: null })
    await service.archiveTopic(topic.id)
    expect(await schedules.get('schedule-1')).toMatchObject({ status: 'active', lastError: null })
  })

})
