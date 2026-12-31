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

describe('connectorConversationKey group-shared mode', () => {
  const userAccess = { kind: 'user' as const, principalId: 'ou_alice', connectorId: 'feishu-users', boundAgentId: 'worker' }
  const otherAccess = { kind: 'user' as const, principalId: 'ou_bob', connectorId: 'feishu-users', boundAgentId: 'worker' }

  it('collapses group chats to the platform conversation id for shared user connectors', () => {
    const key = connectorConversationKey({
      connectorId: 'feishu-users',
      conversationId: 'oc_group',
      conversationKind: 'group',
      groupConversationMode: 'shared',
      access: userAccess,
    })
    expect(key).toBe('oc_group')
    expect(connectorConversationKey({
      connectorId: 'feishu-users',
      conversationId: 'oc_group',
      conversationKind: 'group',
      groupConversationMode: 'shared',
      access: otherAccess,
    })).toBe('oc_group')
  })

  it('keeps per-user isolation for DMs and for the default per-user mode', () => {
    const sharedDm = connectorConversationKey({
      connectorId: 'feishu-users',
      conversationId: 'oc_dm',
      conversationKind: 'dm',
      groupConversationMode: 'shared',
      access: userAccess,
    })
    const sharedDmOther = connectorConversationKey({
      connectorId: 'feishu-users',
      conversationId: 'oc_dm',
      conversationKind: 'dm',
      groupConversationMode: 'shared',
      access: otherAccess,
    })
    expect(sharedDm).not.toBe(sharedDmOther)
    expect(sharedDm).toContain('ou_alice')

    const perUserGroup = connectorConversationKey({
      connectorId: 'feishu-users',
      conversationId: 'oc_group',
      conversationKind: 'group',
      groupConversationMode: 'per-user',
      access: userAccess,
    })
    expect(perUserGroup).toContain('ou_alice')
    expect(perUserGroup).not.toBe('oc_group')
  })
})
