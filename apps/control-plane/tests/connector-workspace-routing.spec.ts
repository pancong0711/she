import { describe, expect, it, vi } from 'vitest'
import { resolveConnectorWorkspace } from '../src/connector-workspace-routing.js'

function deps(overrides: Partial<Parameters<typeof resolveConnectorWorkspace>[1]> = {}) {
  const ensureConnectorDefault = vi.fn(async (input: { connectorId: string; defaultAgentId?: string }) => ({
    id: `workspace-auto-${input.connectorId}`,
  }))
  return {
    ensureConnectorDefault,
    resolveWorkspaceIdForTopicId: vi.fn(async (topicId: string) => `workspace-legacy-${topicId}`),
    getWorkspace: vi.fn(async (workspaceId: string) => ({ id: workspaceId, status: 'active' as const })),
    getGroupTopicId: vi.fn(async () => undefined as string | undefined),
    ...overrides,
  }
}

describe('connector workspace routing', () => {
  it('keeps an existing ConversationRoute Workspace even when the Agent changes', async () => {
    const d = deps()
    const resolved = await resolveConnectorWorkspace({
      connector: { id: 'dingtalk-owner', label: 'DingTalk', defaultWorkspaceId: 'workspace-explicit' },
      agentId: 'agent-new',
      route: { workspaceId: 'workspace-route', topicId: 'topic-1' },
    }, d)
    expect(resolved).toEqual({ workspaceId: 'workspace-route', source: 'route' })
    expect(d.resolveWorkspaceIdForTopicId).not.toHaveBeenCalled()
    expect(d.ensureConnectorDefault).not.toHaveBeenCalled()
  })

  it('derives a legacy route Workspace from its Topic label', async () => {
    const d = deps()
    const resolved = await resolveConnectorWorkspace({
      connector: { id: 'feishu-owner', label: 'Feishu' },
      agentId: 'agent-1',
      route: { topicId: 'topic-legacy' },
    }, d)
    expect(resolved).toEqual({ workspaceId: 'workspace-legacy-topic-legacy', source: 'route-topic' })
    expect(d.ensureConnectorDefault).not.toHaveBeenCalled()
  })

  it('uses an explicitly configured Connector default Workspace', async () => {
    const d = deps()
    const resolved = await resolveConnectorWorkspace({
      connector: { id: 'dingtalk-owner', label: 'DingTalk', defaultWorkspaceId: 'workspace-explicit' },
      agentId: 'agent-1',
    }, d)
    expect(resolved).toEqual({ workspaceId: 'workspace-explicit', source: 'connector-default' })
    expect(d.getWorkspace).toHaveBeenCalledWith('workspace-explicit')
    expect(d.ensureConnectorDefault).not.toHaveBeenCalled()
  })

  it('fails clearly when an explicit Connector default Workspace is missing or archived', async () => {
    const missing = deps({ getWorkspace: vi.fn(async () => undefined) })
    await expect(resolveConnectorWorkspace({
      connector: { id: 'dingtalk-owner', label: 'DingTalk', defaultWorkspaceId: 'workspace-missing' },
      agentId: 'agent-1',
    }, missing)).rejects.toThrow(/default Workspace not found/)

    const archived = deps({ getWorkspace: vi.fn(async workspaceId => ({ id: workspaceId, status: 'archived' as const })) })
    await expect(resolveConnectorWorkspace({
      connector: { id: 'dingtalk-owner', label: 'DingTalk', defaultWorkspaceId: 'workspace-archived' },
      agentId: 'agent-1',
    }, archived)).rejects.toThrow(/not active/)
  })

  it('falls back to a legacy TeamGroup Topic before auto-creating a Workspace', async () => {
    const d = deps({ getGroupTopicId: vi.fn(async () => 'topic-team') })
    const resolved = await resolveConnectorWorkspace({
      connector: { id: 'dingtalk-owner', label: 'DingTalk', groupId: 'team-1' },
      agentId: 'agent-1',
    }, d)
    expect(resolved).toEqual({ workspaceId: 'workspace-legacy-topic-team', source: 'team-topic' })
    expect(d.ensureConnectorDefault).not.toHaveBeenCalled()
  })

  it('creates/reuses the deterministic Connector default Workspace for first messages', async () => {
    const d = deps()
    const resolved = await resolveConnectorWorkspace({
      connector: { id: 'dingtalk-owner', label: 'DingTalk' },
      agentId: 'sandbox:sbx-dsh:dsh',
    }, d)
    expect(resolved).toEqual({ workspaceId: 'workspace-auto-dingtalk-owner', source: 'connector-auto-default' })
    expect(d.ensureConnectorDefault).toHaveBeenCalledWith({
      connectorId: 'dingtalk-owner',
      connectorLabel: 'DingTalk',
      defaultAgentId: 'sandbox:sbx-dsh:dsh',
    })
  })

  it('passes a principal isolation scope when user connectors auto-create a default Workspace', async () => {
    const d = deps()
    await resolveConnectorWorkspace({
      connector: { id: 'dingtalk-user', label: 'DingTalk user' },
      agentId: 'agent-worker',
      fallbackScopeKey: 'principal:ou_alice',
    }, d)
    expect(d.ensureConnectorDefault).toHaveBeenCalledWith({
      connectorId: 'dingtalk-user',
      connectorLabel: 'DingTalk user',
      defaultAgentId: 'agent-worker',
      scopeKey: 'principal:ou_alice',
    })
  })
})
