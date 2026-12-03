import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { GatewayMessageEvent } from '@she/protocol'
import { parseSecretaryRoutesConfig, SecretaryRouter, writeSecretaryRoutesConfig } from '../src/secretary-routing.js'

function message(input: {
  actorId?: string
  conversationId?: string
  connectorId?: string
  extensions?: Record<string, unknown>
} = {}): GatewayMessageEvent {
  return {
    kind: 'message',
    requestId: 'req-1',
    actor: { id: input.actorId ?? 'ou_user_a', kind: 'user' },
    conversation: { id: input.conversationId ?? 'oc_chat_a', kind: 'dm' },
    text: 'hello',
    ...(input.connectorId === undefined ? {} : { connectorId: input.connectorId }),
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
    expect(() => parseSecretaryRoutesConfig({
      schema: 1,
      routes: [
        { channel: 'feishu', externalUserId: 'ou_a', agentId: 'same-agent' },
        { channel: 'feishu', externalUserId: 'ou_b', agentId: 'same-agent' },
      ],
    })).toThrow(/active app connection/)
    expect(() => parseSecretaryRoutesConfig({
      schema: 1,
      routes: [
        { channel: 'feishu', externalUserId: 'ou_a', agentId: 'same-agent' },
        { channel: 'feishu', externalUserId: 'ou_b', agentId: 'same-agent', enabled: false },
      ],
    })).not.toThrow()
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

  it('prefers connector-scoped routes and disambiguates identical external ids', () => {
    const router = new SecretaryRouter(parseSecretaryRoutesConfig({
      schema: 1,
      routes: [
        { id: 'channel-fallback', channel: 'feishu', externalUserId: 'ou_same', agentId: 'agent-fallback' },
        { id: 'connector-a', connectorId: 'feishu-owner', channel: 'feishu', externalUserId: 'ou_same', agentId: 'agent-owner' },
        { id: 'connector-b', connectorId: 'feishu-tenant', channel: 'feishu', externalUserId: 'ou_same', agentId: 'agent-tenant' },
      ],
    }))
    expect(router.resolve(message({ connectorId: 'feishu-owner', actorId: 'ou_same', extensions: { feishu: {} } }))).toEqual({
      agentId: 'agent-owner', routeId: 'connector-a',
    })
    expect(router.resolve(message({ connectorId: 'feishu-tenant', actorId: 'ou_same', extensions: { feishu: {} } }))).toEqual({
      agentId: 'agent-tenant', routeId: 'connector-b',
    })
    expect(router.resolve(message({ actorId: 'ou_same', extensions: { feishu: {} } }))).toEqual({
      agentId: 'agent-fallback', routeId: 'channel-fallback',
    })
  })
})


describe('secretary route persistence', () => {
  it('writes an atomic 0600 route table and can replace the live router', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-secretary-routes-'))
    const path = join(dir, 'secretary-routes.json')
    try {
      const config = await writeSecretaryRoutesConfig(path, {
        schema: 1,
        routes: [{ channel: 'feishu', externalUserId: 'ou_1', agentId: 'secretary-1' }],
      })
      const info = await stat(path)
      expect(info.mode & 0o777).toBe(0o600)
      expect(await readFile(path, 'utf8')).toContain('secretary-1')
      const router = new SecretaryRouter({ schema: 1, routes: [] })
      router.replace(config)
      expect(router.resolve(message({ actorId: 'ou_1', extensions: { feishu: {} } }))).toEqual({
        agentId: 'secretary-1',
        routeId: 'route-1',
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects invalid updates without touching the file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-secretary-routes-'))
    const path = join(dir, 'secretary-routes.json')
    try {
      await expect(writeSecretaryRoutesConfig(path, {
        schema: 1,
        routes: [{ agentId: '' }],
      })).rejects.toThrow()
      await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
