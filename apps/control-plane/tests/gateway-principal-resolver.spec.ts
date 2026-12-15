import { describe, expect, it } from 'vitest'
import type { AgentInstanceView, ConnectorInstanceView } from '@she/protocol'
import { GatewayPrincipalResolver } from '../src/gateway-principal-resolver.js'

function connector(input: Partial<ConnectorInstanceView> = {}): ConnectorInstanceView {
  return {
    id: 'feishu-owner',
    channel: 'feishu',
    label: 'Owner bot',
    agentId: 'agent-worker',
    ownerPlatformUserId: 'owner-open-id',
    allowUserAccess: true,
    capabilities: [],
    enabled: true,
    updatedAt: 1,
    ...input,
  }
}

function agent(id: string, canCoordinate = false): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    health: 'healthy',
    enabled: true,
    agentRole: canCoordinate ? 'secretary' : 'worker',
    capabilities: [],
    capabilityProfile: {
      canExecute: true,
      canBeEntry: true,
      canCoordinate,
      teamTools: canCoordinate ? 'full' : 'none',
      source: 'probe',
    },
  }
}

function setup(input: { connector?: ConnectorInstanceView; userGrant?: { agentId: string; grantId: string }; userAgent?: AgentInstanceView } = {}) {
  const agents = new Map<string, AgentInstanceView>([
    ['agent-worker', agent('agent-worker')],
    ['agent-coordinator', agent('agent-coordinator', true)],
    ...(input.userAgent === undefined ? [] : [[input.userAgent.id, input.userAgent] as const]),
  ])
  return new GatewayPrincipalResolver({
    getConnector: () => input.connector ?? connector(),
    grants: {
      resolveUserAccess: async (principalId, connectorId) =>
        principalId === 'user-open-id' && connectorId === 'feishu-owner' ? input.userGrant : undefined,
    },
    getAgent: async id => agents.get(id),
  })
}

describe('GatewayPrincipalResolver', () => {
  it('recognizes the configured owner platform user on a shared bot', async () => {
    const resolver = setup()
    await expect(resolver.resolve({ connectorId: 'feishu-owner', actorId: 'owner-open-id' })).resolves.toEqual({
      kind: 'owner',
      principalId: 'owner-open-id',
      connectorId: 'feishu-owner',
    })
  })

  it('recognizes another platform user as a user only when an exclusive grant exists', async () => {
    const resolver = setup({ userGrant: { agentId: 'agent-worker', grantId: 'grant-1' } })
    await expect(resolver.resolve({ connectorId: 'feishu-owner', actorId: 'user-open-id' })).resolves.toMatchObject({
      kind: 'user',
      principalId: 'user-open-id',
      boundAgentId: 'agent-worker',
      grantId: 'grant-1',
    })
  })

  it('fails closed for unknown users and disabled user access', async () => {
    await expect(setup().resolve({ connectorId: 'feishu-owner', actorId: 'unknown' }))
      .rejects.toMatchObject({ code: 'forbidden' })
    await expect(setup({ connector: connector({ allowUserAccess: false }) }).resolve({ connectorId: 'feishu-owner', actorId: 'user-open-id' }))
      .rejects.toMatchObject({ code: 'forbidden' })
  })

  it('rejects a user-bound Agent that still has team coordination capability', async () => {
    const resolver = setup({
      userGrant: { agentId: 'agent-coordinator', grantId: 'grant-1' },
    })
    await expect(resolver.resolve({ connectorId: 'feishu-owner', actorId: 'user-open-id' }))
      .rejects.toMatchObject({ code: 'conflict' })
  })

  it('rejects non-owner users on a strict owner connector even if a legacy grant exists', async () => {
    const resolver = setup({
      connector: connector({ accessRole: 'owner', accessMode: 'owner-only', allowUserAccess: true }),
      userGrant: { agentId: 'agent-worker', grantId: 'grant-1' },
    })
    await expect(resolver.resolve({ connectorId: 'feishu-owner', actorId: 'user-open-id' }))
      .rejects.toMatchObject({ code: 'forbidden', message: expect.stringMatching(/仅允许 owner/) })
  })

  it('allows an allowlisted user connector without a UserAgentGrant', async () => {
    const resolver = setup({
      connector: connector({
        accessRole: 'user',
        accessMode: 'allowlist',
        allowedPlatformUserIds: ['user-open-id'],
        ownerPlatformUserId: undefined,
        allowUserAccess: undefined,
      }),
    })
    await expect(resolver.resolve({ connectorId: 'feishu-owner', actorId: 'user-open-id' })).resolves.toEqual({
      kind: 'user',
      principalId: 'user-open-id',
      connectorId: 'feishu-owner',
      boundAgentId: 'agent-worker',
    })
    await expect(resolver.resolve({ connectorId: 'feishu-owner', actorId: 'stranger' }))
      .rejects.toMatchObject({ code: 'forbidden', message: expect.stringMatching(/访问名单/) })
  })

  it('allows explicit open user connectors and rejects coordinator agents', async () => {
    const resolver = setup({
      connector: connector({
        accessRole: 'user',
        accessMode: 'open',
        ownerPlatformUserId: undefined,
        allowUserAccess: undefined,
      }),
    })
    await expect(resolver.resolve({ connectorId: 'feishu-owner', actorId: 'any-user' })).resolves.toMatchObject({
      kind: 'user',
      boundAgentId: 'agent-worker',
    })
    const bad = setup({
      connector: connector({
        accessRole: 'user',
        accessMode: 'open',
        defaultAgentId: 'agent-coordinator',
        ownerPlatformUserId: undefined,
        allowUserAccess: undefined,
      }),
    })
    await expect(bad.resolve({ connectorId: 'feishu-owner', actorId: 'any-user' }))
      .rejects.toMatchObject({ code: 'conflict' })
  })

  it('allows legacy coordinator policy when effective Team tools are absent', async () => {
    const dshCommandWorker = {
      ...agent('agent-worker'),
      capabilityProfile: {
        canExecute: true,
        canBeEntry: true,
        canCoordinate: false,
        teamTools: 'none' as const,
        teamToolsPolicy: 'coordinator' as const,
        source: 'probe' as const,
      },
    }
    const resolver = setup({
      connector: connector({
        accessRole: 'user',
        accessMode: 'allowlist',
        allowedPlatformUserIds: ['user-open-id'],
        ownerPlatformUserId: undefined,
        allowUserAccess: undefined,
      }),
      userAgent: dshCommandWorker,
    })
    await expect(resolver.resolve({ connectorId: 'feishu-owner', actorId: 'user-open-id' })).resolves.toMatchObject({
      kind: 'user',
      boundAgentId: 'agent-worker',
    })
  })

  it('allows a user connector worker to keep coordinator-only Team tools', async () => {
    const worker = {
      ...agent('agent-worker'),
      capabilityProfile: {
        canExecute: true,
        canBeEntry: true,
        canCoordinate: false,
        teamTools: 'readonly' as const,
        teamToolsPolicy: 'worker' as const,
        source: 'probe' as const,
      },
    }
    const resolver = setup({
      connector: connector({
        accessRole: 'user',
        accessMode: 'allowlist',
        allowedPlatformUserIds: ['user-open-id'],
        ownerPlatformUserId: undefined,
        allowUserAccess: undefined,
      }),
      userAgent: worker,
    })
    await expect(resolver.resolve({ connectorId: 'feishu-owner', actorId: 'user-open-id' })).resolves.toMatchObject({
      kind: 'user',
      boundAgentId: 'agent-worker',
    })
  })
})
