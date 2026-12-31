import { describe, expect, it } from 'vitest'
import { connectorRegistryFromDrafts, defaultConnectorDraft, editableFromView, parsePlatformUserIds, withEnvStatus } from '../src/connector-form.js'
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


  it('maps DingTalk (dws) drafts, groupConversationMode and redacted env status', () => {
    const dwsDefaults: ConnectorSetupDefaults = {
      connectorId: 'dws-owner',
      channel: 'dws',
      label: '钉钉 (dws) Connector',
      envRoot: '/tmp/connectors',
      envFile: '/tmp/connectors/20261231-dws-owner.env',
      processMode: 'companion-managed',
      restartPolicy: 'on-failure',
      restartDelayMs: 2_000,
      capabilities: ['text.inbound', 'text.outbound'],
      enabled: true,
    }
    const row = defaultConnectorDraft('dws', dwsDefaults)
    expect(row).toMatchObject({ id: 'dws-owner', channel: 'dws', statusEndpoint: '', command: '' })
    row.agentId = 'sandbox:sbx:codex'
    row.accessRole = 'user'
    row.accessMode = 'allowlist'
    row.groupConversationMode = 'shared'
    row.allowedPlatformUserIds = 'staff-a, staff-b'
    row.clientId = 'dws-client'
    row.clientSecret = 'dws-secret'
    row.allowedUsers = 'staff-a,staff-b'
    row.allowedGroups = 'group-1'
    row.actorId = 'staff-owner'
    row.conversationKey = 'dws:custom'
    row.compactTimeoutMs = '240000'
    row.command = '/opt/dws/bin/dws'

    const registry = connectorRegistryFromDrafts([row], () => 456)
    expect(registry.connectors[0]).toMatchObject({
      id: 'dws-owner', channel: 'dws', accessRole: 'user', accessMode: 'allowlist',
      allowedPlatformUserIds: ['staff-a', 'staff-b'], groupConversationMode: 'shared',
      command: '/opt/dws/bin/dws', updatedAt: 456,
    })
    expect(JSON.stringify(registry)).not.toContain('dws-secret')
    expect(JSON.stringify(registry)).not.toContain('clientSecret')

    const view = {
      id: 'dws-owner', channel: 'dws', label: 'dws', groupId: 'team-1', defaultAgentId: 'agent-1',
      accessRole: 'user' as const, accessMode: 'allowlist' as const, allowedPlatformUserIds: ['staff-a'],
      groupConversationMode: 'shared' as const, statusEndpoint: undefined, processMode: 'companion-managed' as const,
      envFile: dwsDefaults.envFile, command: '/opt/dws/bin/dws', restartPolicy: 'on-failure' as const,
      capabilities: ['text.inbound'], enabled: true, updatedAt: 1,
    }
    const editable = editableFromView(view, {
      path: dwsDefaults.envFile, exists: true, permissionsOk: true, channel: 'dws',
      clientId: 'dws-client', clientIdConfigured: true, clientSecretConfigured: true,
      unifiedAppId: 'unified-1', unifiedAppIdConfigured: true,
      allowedUsers: 'staff-a,staff-b', allowedGroups: 'group-1', actorId: 'staff-owner',
      conversationKey: 'dws:custom', compactTimeoutMs: 240000, credentialsConfigured: true,
    })
    expect(editable).toMatchObject({
      channel: 'dws', groupConversationMode: 'shared', command: '/opt/dws/bin/dws',
      clientId: 'dws-client', unifiedAppId: 'unified-1', allowedUsers: 'staff-a,staff-b',
      allowedGroups: 'group-1', actorId: 'staff-owner', conversationKey: 'dws:custom',
      compactTimeoutMs: '240000', envConfigured: true, envSecretConfigured: true,
    })
    expect(editable.statusEndpoint).toBe('')
    expect(editable.clientSecret).toBe('')

    const hydrated = withEnvStatus({ ...row, clientSecret: '', envConfigured: false, envSecretConfigured: false }, {
      path: dwsDefaults.envFile, exists: true, permissionsOk: true, channel: 'dws',
      clientId: 'dws-client-2', clientIdConfigured: true, clientSecretConfigured: false,
      unifiedAppId: 'unified-2', unifiedAppIdConfigured: true,
      allowedUsers: 'staff-c', allowedGroups: 'group-2', actorId: 'staff-owner-2',
      conversationKey: 'dws:from-env', compactTimeoutMs: 300000, credentialsConfigured: true,
    })
    expect(hydrated).toMatchObject({
      clientId: 'dws-client-2', unifiedAppId: 'unified-2', allowedUsers: 'staff-c',
      allowedGroups: 'group-2', actorId: 'staff-owner-2', conversationKey: 'dws:from-env',
      compactTimeoutMs: '300000', envConfigured: true, envSecretConfigured: true,
    })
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
