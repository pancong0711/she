import { describe, expect, it } from 'vitest'
import { connectorConversationKey } from '../src/connector-access.js'

describe('connectorConversationKey', () => {
  it('keeps the platform conversation key for owners', () => {
    expect(connectorConversationKey({
      connectorId: 'feishu-owner',
      conversationId: 'oc_chat',
      access: { kind: 'owner', principalId: 'ou_owner', connectorId: 'feishu-owner' },
    })).toBe('oc_chat')
  })

  it('isolates each user inside a shared user connector', () => {
    const first = connectorConversationKey({
      connectorId: 'feishu-users',
      conversationId: 'oc_chat',
      access: { kind: 'user', principalId: 'ou_alice', connectorId: 'feishu-users', boundAgentId: 'worker' },
    })
    const second = connectorConversationKey({
      connectorId: 'feishu-users',
      conversationId: 'oc_chat',
      access: { kind: 'user', principalId: 'ou_bob', connectorId: 'feishu-users', boundAgentId: 'worker' },
    })
    expect(first).not.toBe(second)
    expect(first).toContain('ou_alice')
    expect(second).toContain('ou_bob')
  })
})
