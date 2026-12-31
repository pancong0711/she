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
          defaultWorkspaceId: 'workspace-1',
          agentPreset: 'minimal',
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
        defaultWorkspaceId: 'workspace-1',
        agentPreset: 'minimal',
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



  it('preserves an explicit companion launcher command for dws connectors', () => {
    const parsed = parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'dws-owner',
        channel: 'dws',
        label: '钉钉 (dws)',
        ownerPlatformUserId: 'staff-owner',
        accessRole: 'owner',
        accessMode: 'owner-only',
        processMode: 'companion-managed',
        command: '/opt/dws/bin/dws',
        envFile: '/tmp/20261231-dws-owner.env',
        capabilities: ['text.inbound', 'text.outbound'],
      }],
    })
    expect(parsed.connectors[0]).toMatchObject({
      id: 'dws-owner',
      channel: 'dws',
      command: '/opt/dws/bin/dws',
      envFile: '/tmp/20261231-dws-owner.env',
    })
  })

  it('parses simplified owner/user connector profiles without a global owner limit', () => {
    const parsed = parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'feishu-owner',
        channel: 'feishu',
        label: 'Owner bot',
        defaultAgentId: 'sandbox:owner:dsh',
        ownerPlatformUserId: 'ou_owner',
        accessRole: 'owner',
        accessMode: 'owner-only',
        capabilities: [],
      }],
    })
    expect(parsed.connectors[0]).toMatchObject({
      ownerPlatformUserId: 'ou_owner',
      accessRole: 'owner',
      accessMode: 'owner-only',
    })
    expect(parseConnectorRegistry({
      schema: 1,
      connectors: [
        { id: 'one', channel: 'feishu', label: 'A', ownerPlatformUserId: 'ou_owner', capabilities: [] },
        { id: 'two', channel: 'dingtalk', label: 'B', ownerPlatformUserId: 'staff_owner', capabilities: [] },
      ],
    }).connectors).toHaveLength(2)
    expect(parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'feishu-users',
        channel: 'feishu',
        label: 'Users',
        accessRole: 'user',
        accessMode: 'allowlist',
        allowedPlatformUserIds: ['ou_a', 'ou_b', 'ou_a'],
        capabilities: [],
      }],
    }).connectors[0]).toMatchObject({
      accessRole: 'user',
      accessMode: 'allowlist',
      allowedPlatformUserIds: ['ou_a', 'ou_b'],
    })
    expect(parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'legacy',
        channel: 'feishu',
        label: 'Legacy',
        ownerPlatformUserId: 'ou_owner',
        allowUserAccess: true,
        accessMode: 'legacy-grant',
        capabilities: [],
      }],
    }).connectors[0]).toMatchObject({ allowUserAccess: true, accessMode: 'legacy-grant' })
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{ id: 'user', channel: 'feishu', label: 'A', accessRole: 'user', accessMode: 'allowlist', capabilities: [] }],
    })).toThrow(/allowedPlatformUserIds/)
    expect(parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'group-shared',
        channel: 'feishu',
        label: 'Shared groups',
        accessRole: 'user',
        accessMode: 'allowlist',
        allowedPlatformUserIds: ['ou_a', 'ou_b'],
        groupConversationMode: 'shared',
        capabilities: [],
      }],
    }).connectors[0]).toMatchObject({ groupConversationMode: 'shared' })
    expect(parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'group-default',
        channel: 'feishu',
        label: 'Default groups',
        accessRole: 'user',
        accessMode: 'open',
        groupConversationMode: 'per-user',
        capabilities: [],
      }],
    }).connectors[0]).toMatchObject({ groupConversationMode: 'per-user' })
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'bad-mode',
        channel: 'feishu',
        label: 'Bad',
        accessRole: 'user',
        accessMode: 'open',
        groupConversationMode: 'channel',
        capabilities: [],
      }],
    })).toThrow(/groupConversationMode/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'owner-shared',
        channel: 'feishu',
        label: 'Owner',
        accessRole: 'owner',
        ownerPlatformUserId: 'ou_owner',
        groupConversationMode: 'shared',
        capabilities: [],
      }],
    })).toThrow(/accessRole user/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{ id: 'owner', channel: 'feishu', label: 'A', accessRole: 'owner', capabilities: [] }],
    })).toThrow(/ownerPlatformUserId/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'user', channel: 'feishu', label: 'A', accessRole: 'user', accessMode: 'open',
        ownerPlatformUserId: 'ou_owner', capabilities: [],
      }],
    })).toThrow(/must not define ownerPlatformUserId/)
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
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{
        id: 'bad-mode', channel: 'feishu', label: 'A',
        defaultAgentId: 'agent-a', agentPreset: 'turbo', capabilities: [],
      }],
    })).toThrow(/agentPreset must be standard or minimal/)
  })
})
