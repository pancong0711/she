import { describe, expect, it } from 'vitest'
import {
  isCreateSessionRequest,
  isPutConversationRouteRequest,
  isSubmitTaskRequest,
} from '../src/http/validation.js'

describe('HTTP scope validation', () => {
  it('validates optional workspaceId on task submissions', () => {
    expect(isSubmitTaskRequest({ request: 'work' })).toBe(true)
    expect(isSubmitTaskRequest({ request: 'work', workspaceId: 'ws-1' })).toBe(true)
    expect(isSubmitTaskRequest({ request: 'work', workspaceId: 42 })).toBe(false)
    expect(isSubmitTaskRequest({ request: 'work', workspaceId: '   ' })).toBe(false)
  })

  it('validates workspaceId on session creation and conversation route writes', () => {
    expect(isCreateSessionRequest({ agentId: 'agent-1', workspaceId: 'ws-1' })).toBe(true)
    expect(isCreateSessionRequest({ agentId: 'agent-1', workspaceId: 42 })).toBe(false)
    expect(isPutConversationRouteRequest({ agentId: 'agent-1', workspaceId: 'ws-1' })).toBe(true)
    expect(isPutConversationRouteRequest({ agentId: 'agent-1', workspaceId: 42 })).toBe(false)
    // Topic labels have explicit clear semantics (`null`), distinct from omit.
    expect(isPutConversationRouteRequest({ agentId: 'agent-1', topicId: null })).toBe(true)
    expect(isPutConversationRouteRequest({ agentId: 'agent-1', topicId: 'topic-1' })).toBe(true)
    expect(isPutConversationRouteRequest({ agentId: 'agent-1', topicId: 42 })).toBe(false)
  })
})
