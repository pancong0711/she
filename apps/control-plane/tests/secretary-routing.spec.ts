import { describe, expect, it } from 'vitest'
import type { GatewayMessageEvent } from '@she/protocol'
import { parseSecretaryRoutesConfig, SecretaryRouter } from '../src/secretary-routing.js'

function message(input: {
  actorId?: string
  conversationId?: string
  extensions?: Record<string, unknown>
} = {}): GatewayMessageEvent {
  return {
    kind: 'message',
    requestId: 'req-1',
    actor: { id: input.actorId ?? 'ou_user_a', kind: 'user' },
    conversation: { id: input.conversationId ?? 'oc_chat_a', kind: 'dm' },
    text: 'hello',
    ...(input.extensions === undefined ? {} : { extensions: input.extensions }),
  }
}

describe('secretary routing', () => {
  it('parses a validated route table and resolves channel + external user', () => {
    const config = parseSecretaryRoutesConfig({
      schema: 1,
      defaultAgentId: 'host:opencode-default',
      defaultWorkspaceKey: 'default',
      routes: [
        {
          id: 'feishu-user-a',
          channel: 'feishu',
          externalUserId: 'ou_user_a',
          agentId: 'sandbox:secretary-a:opencode',
          workspaceKey: 'tenant-a',
        },
        {
          id: 'feishu-chat-b',
          conversationKey: 'oc_chat_b',
          agentId: 'sandbox:secretary-b:opencode',
        },
      ],
    })
    const router = new SecretaryRouter(config)
    expect(router.resolve(message({ extensions: { feishu: { chatId: 'oc_chat_a' } } }))).toEqual({
      agentId: 'sandbox:secretary-a:opencode',
      workspaceKey: 'tenant-a',
      routeId: 'feishu-user-a',
    })
    expect(router.resolve(message({ actorId: 'ou_unknown', conversationId: 'oc_chat_b' }))).toEqual({
      agentId: 'sandbox:secretary-b:opencode',
      routeId: 'feishu-chat-b',
    })
    expect(router.resolve(message({ actorId: 'ou_other', conversationId: 'oc_chat_other' }))).toEqual({
      agentId: 'host:opencode-default',
      workspaceKey: 'default',
    })
  })

  it('rejects malformed or ambiguous route tables', () => {
    expect(() => parseSecretaryRoutesConfig({ schema: 1, routes: [{ agentId: 'agent-a' }] }))
      .toThrow(/externalUserId or conversationKey/)
    expect(() => parseSecretaryRoutesConfig({
      schema: 1,
      routes: [
        { channel: 'feishu', externalUserId: 'same', agentId: 'a' },
        { channel: 'feishu', externalUserId: 'same', agentId: 'b' },
      ],
    })).toThrow(/duplicate/)
    expect(() => parseSecretaryRoutesConfig({ schema: 2, routes: [] })).toThrow(/schema/)
  })

  it('does not route by prompt text', () => {
    const router = new SecretaryRouter(parseSecretaryRoutesConfig({
      schema: 1,
      routes: [{ channel: 'feishu', externalUserId: 'ou_expected', agentId: 'agent-a' }],
    }))
    expect(router.resolve({
      ...message({ actorId: 'ou_other' }),
      text: '/agent agent-a please handle this',
    })).toEqual({})
  })
})
