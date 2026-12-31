/** Pure Connector form/draft mapping helpers shared by the Gateway panel. */

import type {
  ConnectorEnvStatus,
  ConnectorInstanceView,
  ConnectorRegistryView,
  TaskProgressMode,
  WorkerTaskDisplay,
} from './api'
import type { ConnectorChannel, ConnectorSetupDefaults } from './connector-setup'

export type ConnectorAccessRole = 'owner' | 'user'
export type ConnectorAccessMode = 'owner-only' | 'allowlist' | 'open' | 'legacy-grant'

export interface EditableConnector {
  id: string
  channel: ConnectorChannel
  label: string
  groupId: string
  /** Initial/default Agent for conversations without an active route. */
  agentId: string
  /** Preferred hard Workspace for conversations without an active route. */
  defaultWorkspaceId: string
  /** Default dsh ACP mode for new sessions created through this Connector. */
  agentPreset: '' | 'standard' | 'minimal'
  accessRole: ConnectorAccessRole
  accessMode: ConnectorAccessMode
  allowedPlatformUserIds: string
  ownerPlatformUserId: string
  allowUserAccess: boolean
  groupConversationMode: '' | 'per-user' | 'shared'
  statusEndpoint: string
  processMode: 'companion-managed' | 'external'
  envFile: string
  /** Optional explicit companion launcher executable (for dws). */
  command: string
  restartPolicy: 'never' | 'on-failure'
  restartDelayMs: string
  capabilities: string
  enabled: boolean
  /** Feishu credential fields. */
  appId: string
  appSecret: string
  domain: 'feishu' | 'lark'
  allowedOpenIds: string
  allowedChatIds: string
  /** DingTalk credential fields. */
  clientId: string
  clientSecret: string
  robotCode: string
  progressMode: TaskProgressMode
  workerTaskDisplay: WorkerTaskDisplay
  allowedSenderIds: string
  allowedConversationIds: string
  /** DingTalk (dws) fields. */
  unifiedAppId: string
  allowedUsers: string
  allowedGroups: string
  actorId: string
  conversationKey: string
  compactTimeoutMs: string
  /** Fields shared by both channels. */
  requireMention: boolean
  envConfigured: boolean
  envSecretConfigured: boolean
  envError: string
}

export function parsePlatformUserIds(value: string): string[] {
  return [...new Set(value.split(/[\n,]/).map(item => item.trim()).filter(Boolean))]
}

export function editableFromView(connector: ConnectorInstanceView, env: ConnectorEnvStatus | undefined): EditableConnector {
  const channel: ConnectorChannel = connector.channel === 'dws'
    ? 'dws'
    : connector.channel === 'dingtalk' ? 'dingtalk' : 'feishu'
  return {
    id: connector.id,
    channel,
    label: connector.label,
    groupId: connector.groupId ?? '',
    agentId: connector.defaultAgentId ?? connector.agentId ?? '',
    defaultWorkspaceId: connector.defaultWorkspaceId ?? '',
    agentPreset: connector.agentPreset === 'minimal' || connector.agentPreset === 'standard' ? connector.agentPreset : '',
    accessRole: connector.accessRole ?? (connector.ownerPlatformUserId === undefined ? 'user' : 'owner'),
    accessMode: connector.accessMode ?? (connector.allowUserAccess === true
      ? 'legacy-grant'
      : connector.ownerPlatformUserId === undefined ? 'allowlist' : 'owner-only'),
    allowedPlatformUserIds: (connector.allowedPlatformUserIds ?? []).join('\n'),
    ownerPlatformUserId: connector.ownerPlatformUserId ?? '',
    allowUserAccess: connector.allowUserAccess === true,
    groupConversationMode: connector.groupConversationMode ?? '',
    statusEndpoint: connector.statusEndpoint ?? '',
    processMode: connector.processMode ?? 'external',
    envFile: connector.envFile ?? '',
    command: connector.command ?? '',
    restartPolicy: connector.restartPolicy ?? 'never',
    restartDelayMs: connector.restartDelayMs === undefined ? '2000' : String(connector.restartDelayMs),
    capabilities: connector.capabilities.join(', '),
    enabled: connector.enabled,
    appId: env?.appIdConfigured === true ? (env.appId ?? '') : '',
    appSecret: '',
    domain: env?.domain ?? 'feishu',
    allowedOpenIds: env?.allowedOpenIds ?? '',
    allowedChatIds: env?.allowedChatIds ?? '',
    clientId: env?.clientIdConfigured === true ? (env.clientId ?? '') : '',
    clientSecret: '',
    robotCode: env?.robotCode ?? '',
    progressMode: env?.progressMode ?? 'collapse',
    workerTaskDisplay: env?.workerTaskDisplay ?? 'summary-only',
    allowedSenderIds: env?.allowedSenderIds ?? '',
    allowedConversationIds: env?.allowedConversationIds ?? '',
    unifiedAppId: env?.unifiedAppId ?? '',
    allowedUsers: env?.allowedUsers ?? '',
    allowedGroups: env?.allowedGroups ?? '',
    actorId: env?.actorId ?? '',
    conversationKey: env?.conversationKey ?? '',
    compactTimeoutMs: env?.compactTimeoutMs === undefined || env?.compactTimeoutMs === null ? '' : String(env.compactTimeoutMs),
    requireMention: env?.requireMention ?? true,
    envConfigured: env?.credentialsConfigured === true,
    envSecretConfigured: channel === 'dws'
      ? (env?.clientSecretConfigured === true || env?.unifiedAppIdConfigured === true)
      : channel === 'dingtalk' ? env?.clientSecretConfigured === true : env?.appSecretConfigured === true,
    envError: '',
  }
}

export function withEnvStatus(row: EditableConnector, env: ConnectorEnvStatus | undefined): EditableConnector {
  if (env === undefined) {
    return { ...row, envConfigured: false, envSecretConfigured: false }
  }
  if (row.channel === 'dws') {
    return {
      ...row,
      clientId: env.clientIdConfigured === true ? (env.clientId ?? '') : row.clientId,
      unifiedAppId: env.unifiedAppIdConfigured === true ? (env.unifiedAppId ?? '') : row.unifiedAppId,
      allowedUsers: env.allowedUsers ?? row.allowedUsers,
      allowedGroups: env.allowedGroups ?? row.allowedGroups,
      actorId: env.actorId ?? row.actorId,
      conversationKey: env.conversationKey ?? row.conversationKey,
      compactTimeoutMs: env.compactTimeoutMs === undefined || env.compactTimeoutMs === null ? row.compactTimeoutMs : String(env.compactTimeoutMs),
      envConfigured: env.credentialsConfigured === true,
      envSecretConfigured: env.clientSecretConfigured === true || env.unifiedAppIdConfigured === true,
    }
  }
  if (row.channel === 'dingtalk') {
    return {
      ...row,
      clientId: env.clientIdConfigured === true ? (env.clientId ?? '') : row.clientId,
      robotCode: env.robotCode ?? row.robotCode,
      progressMode: env.progressMode ?? row.progressMode,
      workerTaskDisplay: env.workerTaskDisplay ?? row.workerTaskDisplay,
      allowedSenderIds: env.allowedSenderIds ?? row.allowedSenderIds,
      allowedConversationIds: env.allowedConversationIds ?? row.allowedConversationIds,
      requireMention: env.requireMention ?? row.requireMention,
      envConfigured: env.credentialsConfigured === true,
      envSecretConfigured: env.clientSecretConfigured === true,
    }
  }
  return {
    ...row,
    appId: env.appIdConfigured === true ? (env.appId ?? '') : row.appId,
    domain: env.domain ?? 'feishu',
    allowedOpenIds: env.allowedOpenIds ?? row.allowedOpenIds,
    allowedChatIds: env.allowedChatIds ?? row.allowedChatIds,
    progressMode: env.progressMode ?? row.progressMode,
    workerTaskDisplay: env.workerTaskDisplay ?? row.workerTaskDisplay,
    requireMention: env.requireMention ?? row.requireMention,
    envConfigured: env.credentialsConfigured === true,
    envSecretConfigured: env.appSecretConfigured === true,
  }
}

export function defaultConnectorDraft(channel: ConnectorChannel, defaults: ConnectorSetupDefaults): EditableConnector {
  return {
    id: defaults.connectorId,
    channel,
    label: defaults.label,
    groupId: '',
    agentId: '',
    defaultWorkspaceId: '',
    agentPreset: '',
    accessRole: 'owner',
    accessMode: 'owner-only',
    allowedPlatformUserIds: '',
    ownerPlatformUserId: '',
    allowUserAccess: false,
    groupConversationMode: '',
    statusEndpoint: defaults.statusEndpoint ?? '',
    processMode: defaults.processMode,
    envFile: defaults.envFile,
    command: '',
    restartPolicy: defaults.restartPolicy,
    restartDelayMs: String(defaults.restartDelayMs),
    capabilities: defaults.capabilities.join(', '),
    enabled: defaults.enabled,
    appId: '',
    appSecret: '',
    domain: 'feishu',
    allowedOpenIds: '',
    allowedChatIds: '',
    clientId: '',
    clientSecret: '',
    robotCode: '',
    progressMode: 'collapse',
    workerTaskDisplay: 'summary-only',
    allowedSenderIds: '',
    allowedConversationIds: '',
    unifiedAppId: '',
    allowedUsers: '',
    allowedGroups: '',
    actorId: '',
    conversationKey: '',
    compactTimeoutMs: '',
    requireMention: true,
    envConfigured: false,
    envSecretConfigured: false,
    envError: '',
  }
}

export function connectorRegistryFromDrafts(
  rows: readonly EditableConnector[],
  now: () => number = Date.now,
): ConnectorRegistryView {
  return {
    schema: 1,
    connectors: rows.map(connector => ({
      id: connector.id.trim(),
      channel: connector.channel.trim(),
      label: connector.label.trim() || connector.id.trim(),
      ...(connector.groupId.trim() === '' ? {} : { groupId: connector.groupId.trim() }),
      defaultAgentId: connector.agentId.trim(),
      agentId: connector.agentId.trim(),
      ...(connector.defaultWorkspaceId.trim() === '' ? {} : { defaultWorkspaceId: connector.defaultWorkspaceId.trim() }),
      ...(connector.agentPreset === '' ? {} : { agentPreset: connector.agentPreset }),
      ...(connector.accessMode === 'legacy-grant'
        ? {
            accessMode: 'legacy-grant' as const,
            ...(connector.ownerPlatformUserId.trim() === '' ? {} : { ownerPlatformUserId: connector.ownerPlatformUserId.trim() }),
            allowUserAccess: true,
          }
        : {
            accessRole: connector.accessRole,
            accessMode: connector.accessMode,
            ...(connector.accessRole === 'owner'
              ? { ownerPlatformUserId: connector.ownerPlatformUserId.trim() }
              : {}),
            ...(connector.accessRole === 'user' && connector.accessMode === 'allowlist'
              ? { allowedPlatformUserIds: parsePlatformUserIds(connector.allowedPlatformUserIds) }
              : {}),
            ...(connector.accessRole === 'user' && (connector.groupConversationMode === 'per-user' || connector.groupConversationMode === 'shared')
              ? { groupConversationMode: connector.groupConversationMode === 'shared' ? 'shared' as const : 'per-user' as const }
              : {}),
          }),
      ...(connector.statusEndpoint.trim() === '' ? {} : { statusEndpoint: connector.statusEndpoint.trim() }),
      processMode: connector.processMode,
      ...(connector.envFile.trim() === '' ? {} : { envFile: connector.envFile.trim() }),
      ...((connector.command ?? '').trim() === '' ? {} : { command: connector.command.trim() }),
      restartPolicy: connector.restartPolicy,
      ...(connector.restartDelayMs.trim() === '' ? {} : { restartDelayMs: Number(connector.restartDelayMs) }),
      capabilities: connector.capabilities.split(',').map(item => item.trim()).filter(Boolean),
      enabled: connector.enabled,
      updatedAt: now(),
    })),
  }
}
