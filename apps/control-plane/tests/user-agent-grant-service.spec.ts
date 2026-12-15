import { describe, expect, it } from 'vitest'
import { InMemoryUserAgentGrantRepository } from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { UserAgentGrantService } from '../src/user-agent-grant-service.js'

function agent(id: string, canCoordinate: boolean): AgentInstanceView {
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

function setup() {
  const grants = new InMemoryUserAgentGrantRepository()
  const agents = new Map<string, AgentInstanceView>([
    ['direct', agent('direct', false)],
    ['coordinator', agent('coordinator', true)],
    ['dsh-command', {
      ...agent('dsh-command', false),
      capabilityProfile: {
        canExecute: true,
        canBeEntry: true,
        canCoordinate: false,
        teamTools: 'none' as const,
        teamToolsPolicy: 'coordinator' as const,
        source: 'probe' as const,
      },
    }],
  ])
  let now = 1_000
  let seq = 0
  const service = new UserAgentGrantService({
    grants,
    clock: { now: () => now },
    ids: { next: prefix => `${prefix}-${String(++seq)}` },
    getAgent: async id => agents.get(id),
  })
  return { service, grants, advance: (ms: number) => { now += ms } }
}

describe('UserAgentGrantService', () => {
  it('creates direct grants for direct-only agents and rejects coordinator mode', async () => {
    const { service } = setup()
    const direct = await service.create({
      principalId: 'user-a',
      agentId: 'direct',
      connectorId: 'feishu-owner',
      allowedModes: ['direct'],
      expiresAt: 10_000,
    }, 'owner')
    expect(direct).toMatchObject({ principalId: 'user-a', agentId: 'direct', allowedModes: ['direct'] })
    await expect(service.create({
      principalId: 'user-b',
      agentId: 'direct',
      connectorId: 'feishu-owner',
      allowedModes: ['team-coordinator'],
      expiresAt: 10_000,
    }, 'owner')).rejects.toMatchObject({ code: 'forbidden' })
  })


  it('prevents two users from exclusively binding the same Agent on one connector', async () => {
    const { service } = setup()
    await service.create({
      principalId: 'user-a',
      agentId: 'direct',
      connectorId: 'feishu-owner',
      allowedModes: ['direct'],
      expiresAt: 10_000,
    }, 'owner')
    await expect(service.create({
      principalId: 'user-b',
      agentId: 'direct',
      connectorId: 'feishu-owner',
      allowedModes: ['direct'],
      expiresAt: 10_000,
    }, 'owner')).rejects.toMatchObject({ code: 'conflict' })
  })

  it('allows a legacy coordinator policy when the effective Team tools are absent', async () => {
    const { service } = setup()
    await expect(service.create({
      principalId: 'user-a',
      agentId: 'dsh-command',
      connectorId: 'dingtalk-owner',
      allowedModes: ['direct'],
      expiresAt: 10_000,
    }, 'owner')).resolves.toMatchObject({
      principalId: 'user-a',
      agentId: 'dsh-command',
      allowedModes: ['direct'],
    })
  })

  it('rejects coordinator-capable Agents for external user bindings', async () => {
    const { service } = setup()
    await expect(service.create({
      principalId: 'user-a',
      agentId: 'coordinator',
      connectorId: 'feishu-owner',
      allowedModes: ['direct'],
      expiresAt: 10_000,
    }, 'owner')).rejects.toMatchObject({ code: 'conflict' })
  })

  it('authorizes by principal, agent, connector and mode and honors revoke/expiry', async () => {
    const { service, advance } = setup()
    const grant = await service.create({
      principalId: 'user-a',
      agentId: 'direct',
      connectorId: 'feishu-owner',
      allowedModes: ['direct'],
      expiresAt: 10_000,
    }, 'owner')
    await expect(service.authorize({
      principalId: 'user-a', agentId: 'direct', connectorId: 'feishu-owner', mode: 'direct',
    })).resolves.toMatchObject({ allowed: true, grantId: grant.id })
    await expect(service.authorize({
      principalId: 'user-a', agentId: 'direct', connectorId: 'dingtalk-owner', mode: 'direct',
    })).resolves.toMatchObject({ allowed: false })
    await expect(service.resolveUserAccess('user-a', 'feishu-owner')).resolves.toMatchObject({ agentId: 'direct', grantId: grant.id })
    await expect(service.isAgentExclusive('direct', 'feishu-owner')).resolves.toBe(true)

    await service.revoke(grant.id, 'owner', 'test revoke')
    await expect(service.authorize({
      principalId: 'user-a', agentId: 'direct', connectorId: 'feishu-owner', mode: 'direct',
    })).resolves.toMatchObject({ allowed: false })

    const expiring = await service.create({
      principalId: 'user-b',
      agentId: 'direct',
      allowedModes: ['direct'],
      expiresAt: 2_000,
    }, 'owner')
    expect(expiring.id).toBeDefined()
    advance(2_000)
    await expect(service.authorize({ principalId: 'user-b', agentId: 'direct', mode: 'direct' }))
      .resolves.toMatchObject({ allowed: false })
  })
})
