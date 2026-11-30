import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryConversationBindingRepository,
} from '@she/control'

describe('topic management repositories', () => {
  it('stores conversation bindings and finds the active binding', async () => {
    const bindings = new InMemoryConversationBindingRepository()
    const now = 1_700_000_000_000
    await bindings.save({
      id: 'binding-1',
      topicId: 'topic-1',
      conversationKey: 'feishu:chat-1',
      channel: 'feishu',
      active: true,
      createdAt: now,
      lastSeenAt: now,
    })
    await bindings.save({
      id: 'binding-2',
      topicId: 'topic-2',
      conversationKey: 'feishu:chat-2',
      channel: 'feishu',
      active: true,
      createdAt: now + 1,
      lastSeenAt: now + 1,
    })
    expect(await bindings.findActiveByConversation('feishu:chat-1')).toMatchObject({ topicId: 'topic-1' })
    expect(await bindings.listByTopic('topic-2')).toHaveLength(1)
  })

  it('stores multiple agent sessions under one topic', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const now = 1_700_000_000_000
    await sessions.save({
      id: 'session-1', topicId: 'topic-1', agentId: 'opencode', adapterId: 'opencode',
      sandboxName: 'sbx-1', workspaceKey: 'workspace-1', externalSessionId: 'ses_1',
      state: 'idle', createdAt: now, updatedAt: now,
    })
    await sessions.save({
      id: 'session-2', topicId: 'topic-1', agentId: 'hermes', adapterId: 'hermes',
      workspaceKey: 'workspace-1', externalSessionId: 'ses_2',
      state: 'ready', createdAt: now + 1, updatedAt: now + 1,
    })
    expect(await sessions.listByTopic('topic-1')).toHaveLength(2)
    expect(await sessions.listByAgent('opencode')).toHaveLength(1)
    expect(await sessions.listBySandbox('sbx-1')).toHaveLength(1)
  })
})
