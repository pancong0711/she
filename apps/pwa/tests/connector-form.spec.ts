import { describe, expect, it } from 'vitest'
import { connectorRegistryFromDrafts, parsePlatformUserIds, withEnvStatus } from '../src/connector-form.js'
import type { ConnectorSetupDefaults } from '../src/connector-setup.js'

const defaults: ConnectorSetupDefaults = {
  connectorId: 'feishu-owner',
  channel: 'feishu',
  label: '飞书 Connector',
  statusEndpoint: 'http://127.0.0.1:9090/status',
  envRoot: '/tmp/connectors',
  envFile: '/tmp/connectors/feishu-owner.env',
  processMode: 'companion-managed',
  restartPolicy: 'on-failure',
  restartDelayMs: 2_000,
  capabilities: ['text.inbound', 'text.outbound'],
  enabled: true,
}

describe('connector form helpers', () => {
  it('normalizes allowlist users and hydrates env state without exposing secrets', () => {
    expect(parsePlatformUserIds('ou_1, ou_2\nou_1')).toEqual(['ou_1', 'ou_2'])
    const row = withEnvStatus({
      id: 'feishu-owner', channel: 'feishu', label: 'Owner', groupId: '', agentId: 'agent-1', defaultWorkspaceId: 'workspace-1', agentPreset: '',
      accessRole: 'owner', accessMode: 'owner-only', allowedPlatformUserIds: '', ownerPlatformUserId: 'ou_owner',
      allowUserAccess: false, statusEndpoint: defaults.statusEndpoint, processMode: 'companion-managed',
      envFile: defaults.envFile, restartPolicy: 'on-failure', restartDelayMs: '2000', capabilities: 'text.inbound',
      enabled: true, appId: '', appSecret: '', domain: 'feishu', allowedOpenIds: '', allowedChatIds: '',
      clientId: '', clientSecret: '', robotCode: '', progressMode: 'collapse', workerTaskDisplay: 'summary-only', allowedSenderIds: '', allowedConversationIds: '',
      requireMention: true, envConfigured: false, envSecretConfigured: false, envError: '',
    }, {
      path: defaults.envFile, exists: true, permissionsOk: true, credentialsConfigured: true,
      appId: 'cli_test', appIdConfigured: true, appSecretConfigured: true, domain: 'lark',
      allowedOpenIds: 'ou_1', allowedChatIds: '', requireMention: false,
      progressMode: 'compact', workerTaskDisplay: 'visible',
    })
    expect(row).toMatchObject({
      appId: 'cli_test', appSecret: '', domain: 'lark', envConfigured: true, envSecretConfigured: true,
      progressMode: 'compact', workerTaskDisplay: 'visible',
    })
  })

  it('builds a Connector registry without leaking UI-only secret fields', () => {
    const registry = connectorRegistryFromDrafts([{
      id: 'feishu-owner', channel: 'feishu', label: 'Owner', groupId: '', agentId: 'agent-1', defaultWorkspaceId: 'workspace-1', agentPreset: '',
      accessRole: 'owner', accessMode: 'owner-only', allowedPlatformUserIds: '', ownerPlatformUserId: 'ou_owner',
      allowUserAccess: false, statusEndpoint: defaults.statusEndpoint, processMode: 'companion-managed',
      envFile: defaults.envFile, restartPolicy: 'on-failure', restartDelayMs: '2000', capabilities: 'text.inbound, text.outbound',
      enabled: true, appId: 'cli_test', appSecret: 'secret', domain: 'feishu', allowedOpenIds: '', allowedChatIds: '',
      clientId: '', clientSecret: '', robotCode: '', progressMode: 'collapse', workerTaskDisplay: 'summary-only', allowedSenderIds: '', allowedConversationIds: '',
      requireMention: true, envConfigured: true, envSecretConfigured: true, envError: '',
    }], () => 123)
    expect(registry.connectors[0]).toMatchObject({
      id: 'feishu-owner', accessRole: 'owner', ownerPlatformUserId: 'ou_owner', defaultWorkspaceId: 'workspace-1', enabled: true, updatedAt: 123,
      capabilities: ['text.inbound', 'text.outbound'],
    })
    expect(JSON.stringify(registry)).not.toContain('appSecret')
  })

  it('hydrates the managed DingTalk progress mode without exposing secrets', () => {
    const row = {
      id: 'dingtalk-owner', channel: 'dingtalk' as const, label: 'Owner', groupId: '', agentId: 'agent-1', defaultWorkspaceId: '', agentPreset: '' as const,
      accessRole: 'owner' as const, accessMode: 'owner-only' as const, allowedPlatformUserIds: '', ownerPlatformUserId: 'staff-owner',
      allowUserAccess: false, statusEndpoint: 'http://127.0.0.1:9190/status', processMode: 'companion-managed' as const,
      envFile: '/tmp/connectors/dingtalk-owner.env', restartPolicy: 'on-failure' as const, restartDelayMs: '2000', capabilities: 'text.inbound',
      enabled: true, appId: '', appSecret: '', domain: 'feishu' as const, allowedOpenIds: '', allowedChatIds: '',
      clientId: 'ding-client', clientSecret: '', robotCode: '', progressMode: 'collapse' as const, workerTaskDisplay: 'summary-only' as const, allowedSenderIds: '', allowedConversationIds: '',
      requireMention: true, envConfigured: true, envSecretConfigured: true, envError: '',
    }
    const hydrated = withEnvStatus(row, {
      path: row.envFile, exists: true, permissionsOk: true, credentialsConfigured: true,
      clientId: 'ding-client', clientIdConfigured: true, clientSecretConfigured: true,
      progressMode: 'verbose', workerTaskDisplay: 'visible', requireMention: false, allowedSenderIds: '', allowedConversationIds: '',
    })
    expect(hydrated).toMatchObject({ progressMode: 'verbose', workerTaskDisplay: 'visible', requireMention: false })
    const legacy = withEnvStatus(row, {
      path: row.envFile, exists: true, permissionsOk: true, credentialsConfigured: true,
      clientId: 'ding-client', clientIdConfigured: true, clientSecretConfigured: true,
    })
    expect(legacy.progressMode).toBe('collapse')
    expect(legacy.workerTaskDisplay).toBe('summary-only')
  })
})
