import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConnectorRegistry, parseConnectorRegistry, writeConnectorRegistry } from '../src/connector-registry.js'

describe('connector registry', () => {
  it('validates and persists connector identity without secrets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-connectors-'))
    const path = join(dir, 'connectors.json')
    try {
      const written = await writeConnectorRegistry(path, {
        schema: 1,
        connectors: [{
          id: 'feishu-owner',
          channel: 'feishu',
          label: 'Owner Feishu',
          groupId: 'team-owner',
          defaultAgentId: 'sandbox:sbx-secretary:dsh',
          ownerActorId: 'feishu:user-owner',
          statusEndpoint: 'http://127.0.0.1:9090/status',
          processMode: 'external',
          capabilities: ['text.inbound', 'text.outbound', 'text.inbound'],
          enabled: true,
          version: '0.21.1',
          updatedAt: 100,
        }],
      })
      expect(written.connectors[0]).toMatchObject({
        id: 'feishu-owner',
        channel: 'feishu',
        groupId: 'team-owner',
        defaultAgentId: 'sandbox:sbx-secretary:dsh',
        ownerActorId: 'feishu:user-owner',
        capabilities: ['text.inbound', 'text.outbound'],
      })
      expect((await stat(path)).mode & 0o777).toBe(0o600)
      expect(await readFile(path, 'utf8')).not.toMatch(/appSecret|accessToken|tokenValue|clientSecret/i)
      await expect(loadConnectorRegistry(path)).resolves.toMatchObject({
        connectors: [expect.objectContaining({ id: 'feishu-owner' })],
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })


  it('parses owner identity and enforces shared-bot access constraints', () => {
    const parsed = parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'feishu-owner',
        channel: 'feishu',
        label: 'Owner bot',
        agentId: 'sandbox:owner:dsh',
        ownerPlatformUserId: 'ou_owner',
        allowUserAccess: true,
        capabilities: [],
      }],
    })
    expect(parsed.connectors[0]).toMatchObject({
      ownerPlatformUserId: 'ou_owner',
      allowUserAccess: true,
    })
    expect(parseConnectorRegistry({
      schema: 1,
      connectors: [{ id: 'user-only', channel: 'feishu', label: 'A', allowUserAccess: true, capabilities: [] }],
    }).connectors[0]).toMatchObject({ allowUserAccess: true })
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [
        { id: 'one', channel: 'feishu', label: 'A', ownerPlatformUserId: 'ou_owner', capabilities: [] },
        { id: 'two', channel: 'dingtalk', label: 'B', ownerPlatformUserId: 'staff_owner', capabilities: [] },
      ],
    })).toThrow(/only one connector/)
  })

  it('rejects duplicate ids, non-loopback status endpoints and arbitrary process modes', () => {
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [
        { id: 'same', channel: 'feishu', label: 'A', capabilities: [] },
        { id: 'same', channel: 'dingtalk', label: 'B', capabilities: [] },
      ],
    })).toThrow(/duplicate/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{ id: 'remote', channel: 'feishu', label: 'A', capabilities: [], statusEndpoint: 'http://10.0.0.2/status' }],
    })).toThrow(/loopback/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{ id: 'bad', channel: 'feishu', label: 'A', capabilities: [], processMode: 'daemon' }],
    })).toThrow(/processMode/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [
        { id: 'one', channel: 'feishu', label: 'A', capabilities: [], statusEndpoint: 'http://127.0.0.1:9090/status' },
        { id: 'two', channel: 'feishu', label: 'B', capabilities: [], statusEndpoint: 'http://127.0.0.1:9090/status' },
      ],
    })).toThrow(/duplicate connector statusEndpoint/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [
        { id: 'one', channel: 'feishu', label: 'A', capabilities: [], envFile: '/tmp/one.env' },
        { id: 'two', channel: 'feishu', label: 'B', capabilities: [], envFile: '/tmp/one.env' },
      ],
    })).toThrow(/duplicate connector envFile/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [
        { id: 'one', channel: 'feishu', label: 'A', groupId: 'team-same', capabilities: [] },
        { id: 'two', channel: 'feishu', label: 'B', groupId: 'team-same', capabilities: [] },
      ],
    })).toThrow(/duplicate connector groupId binding/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'conflicting', channel: 'feishu', label: 'A',
        agentId: 'agent-a', defaultAgentId: 'agent-b', capabilities: [],
      }],
    })).toThrow(/must match/)
  })
})
