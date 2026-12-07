import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryConversationBindingRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicAgentSessionPreferenceRepository,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
} from '@she/control'
import { TopicQueryService } from '@she/control-plane'

describe('TopicQueryService', () => {
  it('composes topic summaries and detail with bindings, sessions and tasks', async () => {
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const bindings = new InMemoryConversationBindingRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const topicSessionPreferences = new InMemoryTopicAgentSessionPreferenceRepository()
    const service = new TaskService({
      clock: new SystemClock(),
      ids: new SequentialIdGenerator(),
      topics,
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events: new InMemoryEventStore(),
    })
    const submitted = await service.submit({
      conversationKey: 'feishu:chat-1',
      workspaceKey: 'default',
      request: 'test project topic',
      agentId: 'opencode',
    })
    await topics.save({ ...submitted.topic, teamId: 'team-query' })
    await bindings.save({
      id: 'binding-1',
      topicId: submitted.topic.id,
      conversationKey: 'feishu:chat-1',
      channel: 'feishu',
      active: true,
      createdAt: 1_000,
      lastSeenAt: 1_000,
    })
    await sessions.save({
      id: 'session-1',
      topicId: submitted.topic.id,
      agentId: 'opencode',
      adapterId: 'opencode',
      workspaceKey: 'default',
      externalSessionId: 'ses_external',
      state: 'idle',
      createdAt: 1_000,
      updatedAt: 1_000,
    })
    await topicSessionPreferences.save({
      topicId: submitted.topic.id,
      agentId: 'opencode',
      sessionId: 'session-1',
      updatedAt: 1_100,
    })
    const query = new TopicQueryService({ topics, tasks, bindings, sessions, topicSessionPreferences })

    const list = await query.listTopics()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      id: submitted.topic.id,
      teamId: 'team-query',
      concurrencyPolicy: 'serial',
      counts: { agents: 1, sessions: 1, tasks: 1, runningTasks: 0 },
    })

    const detail = await query.getTopic(submitted.topic.id)
    expect(detail?.bindings[0]?.conversationKey).toBe('feishu:chat-1')
    expect(detail?.sessions[0]?.externalSessionId).toBe('ses_external')
    expect(detail?.preferredSessions?.[0]).toMatchObject({ agentId: 'opencode', sessionId: 'session-1' })
    expect(detail?.tasks[0]).toMatchObject({ taskId: submitted.task.id, agentId: 'opencode' })
    expect(await query.getTopic('missing')).toBeUndefined()
  })
})
