import { describe, expect, it } from 'vitest'
import { chatSubmitTarget, resolveChatScope } from '../src/chat-scope'

const workspaces = [
  { id: 'workspace-a', status: 'active' },
  { id: 'workspace-b', status: 'active' },
  { id: 'workspace-archived', status: 'archived' },
]
const topics = [{ id: 'topic-label-1' }, { id: 'topic-label-2' }]

describe('Workspace-first Chat scope', () => {
  it('selects an explicit Workspace and keeps Topic only as an optional tag', () => {
    expect(resolveChatScope({
      workspaces,
      topics,
      requestedWorkspaceId: 'workspace-b',
      requestedTopicId: 'topic-label-1',
    })).toEqual({
      workspaceId: 'workspace-b',
      tagTopicId: 'topic-label-1',
      legacyTopicAlias: false,
    })
  })

  it('defaults to the first active Workspace without selecting a Topic label', () => {
    expect(resolveChatScope({ workspaces, topics })).toEqual({
      workspaceId: 'workspace-a',
      tagTopicId: '',
      legacyTopicAlias: false,
    })
  })

  it('treats legacy #/chat/<topicId> links as a Topic tag and never as a Workspace', () => {
    expect(resolveChatScope({
      workspaces,
      topics,
      requestedWorkspaceId: 'topic-label-2',
    })).toEqual({
      workspaceId: 'workspace-a',
      tagTopicId: 'topic-label-2',
      legacyTopicAlias: true,
    })
  })

  it('submits workspaceId with no topicId for an untagged Workspace task', () => {
    expect(chatSubmitTarget('workspace-a', '')).toEqual({ workspaceId: 'workspace-a' })
  })

  it('submits workspaceId plus an optional Topic label when selected', () => {
    expect(chatSubmitTarget('workspace-a', 'topic-label-1')).toEqual({
      workspaceId: 'workspace-a',
      topicId: 'topic-label-1',
    })
  })

  it('keeps a legacy conversationKey fallback only when no Workspace or tag exists', () => {
    expect(chatSubmitTarget('', '')).toEqual({ conversationKey: 'pwa:local' })
    expect(chatSubmitTarget('', 'topic-label-1')).toEqual({ topicId: 'topic-label-1' })
  })
})
