import { describe, expect, it } from 'vitest'
import type { AgentInstanceView, ConnectorRegistryView } from '@she/protocol'
import { assertConnectorAgentBindingsImmutable, resolveConnectorAgentRoute, resolveOwnerEntryAgentFallback } from '../src/connector-routing.js'

function registry(connectors: ConnectorRegistryView['connectors']): ConnectorRegistryView {
  return { schema: 1, connectors }
}

function agent(id: string, input: Partial<AgentInstanceView> = {}): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    health: 'healthy',
    enabled: true,
    agentRole: 'secretary',
    capabilities: ['agent.prompt'],
    ...input,
  }
}

describe('connector agent routing', () => {
  it('resolves the dedicated agent bound to a connector', async () => {
    await expect(resolveConnectorAgentRoute(
      registry([{ id: 'feishu-owner', channel: 'feishu', label: 'Owner', agentId: 'sandbox:sbx-owner:dsh', capabilities: [], enabled: true, updatedAt: 1 }]),
      'feishu-owner',
      id => id === 'sandbox:sbx-owner:dsh' ? agent(id) : undefined,
    )).resolves.toEqual({
      agentId: 'sandbox:sbx-owner:dsh',
      connectorId: 'feishu-owner',
      routeId: 'connector:feishu-owner',
    })
  })

  it('exposes the Connector default dsh mode for new sessions', async () => {
    await expect(resolveConnectorAgentRoute(
      registry([{
        id: 'feishu-owner', channel: 'feishu', label: 'Owner',
        agentId: 'sandbox:sbx-owner:dsh', agentPreset: 'minimal',
        capabilities: [], enabled: true, updatedAt: 1,
      }]),
      'feishu-owner',
      id => id === 'sandbox:sbx-owner:dsh' ? agent(id) : undefined,
    )).resolves.toMatchObject({
      agentId: 'sandbox:sbx-owner:dsh',
      agentPreset: 'minimal',
    })
  })

  it('resolves a dedicated agent for a DingTalk connector without channel-specific branching', async () => {
    await expect(resolveConnectorAgentRoute(
      registry([{ id: 'dingtalk-owner', channel: 'dingtalk', label: 'DingTalk Owner', agentId: 'sandbox:sbx-dingtalk:dsh', capabilities: ['text.inbound', 'text.outbound'], enabled: true, updatedAt: 1 }]),
      'dingtalk-owner',
      id => id === 'sandbox:sbx-dingtalk:dsh' ? agent(id) : undefined,
    )).resolves.toEqual({
      agentId: 'sandbox:sbx-dingtalk:dsh',
      connectorId: 'dingtalk-owner',
      routeId: 'connector:dingtalk-owner',
    })
  })

  it('fails closed when a connector is unbound, disabled or points at an unavailable agent', async () => {
    const unbound = registry([{ id: 'feishu-owner', channel: 'feishu', label: 'Owner', capabilities: [], enabled: true, updatedAt: 1 }])
    await expect(resolveConnectorAgentRoute(unbound, 'feishu-owner', () => undefined))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/no default Agent/) })

    const disabled = registry([{ id: 'feishu-owner', channel: 'feishu', label: 'Owner', agentId: 'agent-a', capabilities: [], enabled: false, updatedAt: 1 }])
    await expect(resolveConnectorAgentRoute(disabled, 'feishu-owner', () => agent('agent-a')))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/disabled/) })

    const unavailable = registry([{ id: 'feishu-owner', channel: 'feishu', label: 'Owner', agentId: 'agent-a', capabilities: [], enabled: true, updatedAt: 1 }])
    await expect(resolveConnectorAgentRoute(unavailable, 'feishu-owner', () => agent('agent-a', { enabled: false })))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/unavailable/) })

    await expect(resolveConnectorAgentRoute(unavailable, 'feishu-owner', () => undefined))
      .rejects.toMatchObject({ code: 'not_found', message: expect.stringMatching(/unknown Agent/) })
  })

  it('keeps an existing agent binding immutable but allows one-time migration of legacy connectors', () => {
    const current = registry([
      { id: 'feishu-owner', channel: 'feishu', label: 'Owner', agentId: 'agent-a', capabilities: [], enabled: true, updatedAt: 1 },
      { id: 'feishu-legacy', channel: 'feishu', label: 'Legacy', capabilities: [], enabled: true, updatedAt: 1 },
    ])
    expect(() => assertConnectorAgentBindingsImmutable(current, registry([
      { id: 'feishu-owner', channel: 'feishu', label: 'Owner', agentId: 'agent-b', capabilities: [], enabled: true, updatedAt: 2 },
      { id: 'feishu-legacy', channel: 'feishu', label: 'Legacy', capabilities: [], enabled: true, updatedAt: 2 },
    ]))).toThrow(/fixed at creation/)

    expect(() => assertConnectorAgentBindingsImmutable(current, registry([
      { id: 'feishu-owner', channel: 'feishu', label: 'Owner', agentId: 'agent-a', capabilities: [], enabled: true, updatedAt: 2 },
      { id: 'feishu-legacy', channel: 'feishu', label: 'Legacy', agentId: 'agent-b', capabilities: [], enabled: true, updatedAt: 2 },
    ]))).not.toThrow()
  })


  it('allows a profiled direct-only worker as a connector entry when canBeEntry is true', async () => {
    const bound = registry([{ id: 'feishu-owner', channel: 'feishu', label: 'Owner', agentId: 'agent-direct', capabilities: [], enabled: true, updatedAt: 1 }])
    await expect(resolveConnectorAgentRoute(bound, 'feishu-owner', () => agent('agent-direct', {
      agentRole: 'worker',
      capabilityProfile: {
        canExecute: true,
        canBeEntry: true,
        canCoordinate: false,
        teamTools: 'none',
        source: 'probe',
      },
    }))).resolves.toMatchObject({ agentId: 'agent-direct' })
  })

  it('rejects a profiled agent that is not entry-capable', async () => {
    const bound = registry([{ id: 'feishu-owner', channel: 'feishu', label: 'Owner', agentId: 'agent-command', capabilities: [], enabled: true, updatedAt: 1 }])
    await expect(resolveConnectorAgentRoute(bound, 'feishu-owner', () => agent('agent-command', {
      capabilityProfile: {
        canExecute: true,
        canBeEntry: false,
        canCoordinate: false,
        teamTools: 'none',
        source: 'probe',
      },
    }))).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/entry/) })
  })

  it('rejects legacy non-entry agents as connector bindings unless a capability profile allows entry', async () => {
    const bound = registry([{ id: 'feishu-owner', channel: 'feishu', label: 'Owner', agentId: 'agent-worker', capabilities: [], enabled: true, updatedAt: 1 }])
    await expect(resolveConnectorAgentRoute(bound, 'feishu-owner', () => agent('agent-worker', { agentRole: 'worker' })))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/conversation entry/) })
  })

  it('falls back to the connector default entry Agent when a /connect-selected Agent was deleted', () => {
    const defaultCoordinator = agent('coordinator-a', {
      agentRole: 'secretary',
      capabilityProfile: {
        canExecute: true,
        canBeEntry: true,
        canCoordinate: true,
        teamTools: 'full',
        source: 'probe',
      },
    })
    expect(resolveOwnerEntryAgentFallback({
      selectedAgentId: 'sandbox:sbx-deleted:claude-code',
      defaultAgentId: 'coordinator-a',
      teamCoordinatorMode: true,
      fallbackAgent: defaultCoordinator,
      fallbackExclusive: false,
    })).toBe('coordinator-a')
    expect(resolveOwnerEntryAgentFallback({
      selectedAgentId: 'sandbox:sbx-deleted:claude-code',
      defaultAgentId: 'coordinator-a',
      teamCoordinatorMode: true,
      fallbackAgent: defaultCoordinator,
      fallbackExclusive: true,
    })).toBeUndefined()
    expect(resolveOwnerEntryAgentFallback({
      selectedAgentId: 'sandbox:sbx-deleted:claude-code',
      defaultAgentId: 'worker-a',
      teamCoordinatorMode: true,
      fallbackAgent: agent('worker-a', {
        agentRole: 'worker',
        capabilityProfile: {
          canExecute: true,
          canBeEntry: true,
          canCoordinate: false,
          teamTools: 'none',
          source: 'probe',
        },
      }),
      fallbackExclusive: false,
    })).toBeUndefined()
  })

  it('accepts an enabled entry-capable Agent as the connector default and exposes the Group', async () => {
    const bound = registry([{ id: 'feishu-owner', channel: 'feishu', label: 'Owner', groupId: 'team-owner', defaultAgentId: 'agent-worker', capabilities: [], enabled: true, updatedAt: 1 }])
    await expect(resolveConnectorAgentRoute(bound, 'feishu-owner', () => agent('agent-worker', {
      agentRole: 'worker',
      capabilityProfile: {
        canExecute: true,
        canBeEntry: true,
        canCoordinate: false,
        teamTools: 'none',
        source: 'probe',
      },
    }))).resolves.toEqual({
      agentId: 'agent-worker',
      connectorId: 'feishu-owner',
      groupId: 'team-owner',
      routeId: 'connector:feishu-owner',
    })
  })
})
