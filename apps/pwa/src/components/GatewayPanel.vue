<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { hasEffectiveCoordinatorCapability } from '@she/protocol'
import {
  loadAgentGroups,
  loadAgentRegistry,
  loadConnectorDefaults,
  loadConnectorEnv,
  loadConnectorStatuses,
  loadConnectors,
  loadFeishu4dshConnectorStatus,
  loadGatewayHealth,
  loadTeamLeadGrants,
  loadUserAgentGrants,
  checkFeishu4dshConnectorLatest,
  installFeishu4dshConnector,
  restartConnector,
  saveConnectorEnv,
  saveConnectors,
  startConnector,
  stopConnector,
  streamJobEvents,
  type AgentGroupView,
  type AgentInstanceView,
  type ConnectorInstanceView,
  type ConnectorStatusView,
  type ConnectorRegistryView,
  type ConnectorEnvStatus,
  type Feishu4dshConnectorLatestCheck,
  type Feishu4dshConnectorStatus,
  type GatewayHealth,
  type JobEvent,
  type TeamLeadGrantView,
  type UserAgentGrantView,
} from '../api'
import ConversationRoutesPanel from './ConversationRoutesPanel.vue'
import {
  normalizeConnectorDrafts,
  type ConnectorChannel,
  type ConnectorSetupDefaults,
} from '../connector-setup'
import {
  connectorInstallNeedsUpdate,
  connectorInstallStatusLabel,
} from '../connector-install'

type ConnectorAccessRole = 'owner' | 'user'
type ConnectorAccessMode = 'owner-only' | 'allowlist' | 'open' | 'legacy-grant'

interface EditableConnector {
  id: string
  channel: ConnectorChannel
  label: string
  groupId: string
  /** Initial/default Agent for conversations without an active route. */
  agentId: string
  /** Default dsh ACP mode for new sessions created through this Connector. */
  agentPreset: '' | 'standard' | 'minimal'
  accessRole: ConnectorAccessRole
  accessMode: ConnectorAccessMode
  allowedPlatformUserIds: string
  ownerPlatformUserId: string
  allowUserAccess: boolean
  statusEndpoint: string
  processMode: 'companion-managed' | 'external'
  envFile: string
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
  allowedSenderIds: string
  allowedConversationIds: string
  /** Fields shared by both channels. */
  requireMention: boolean
  envConfigured: boolean
  envSecretConfigured: boolean
  envError: string
}

const controlPlaneHealth = ref<GatewayHealth | null>(null)
const controlPlaneReachable = ref(false)
const controlPlaneError = ref('')
const agentRegistry = ref<readonly AgentInstanceView[]>([])
const agentGroups = ref<readonly AgentGroupView[]>([])
const teamLeadGrants = ref<readonly TeamLeadGrantView[]>([])
const userAgentGrants = ref<readonly UserAgentGrantView[]>([])
const connectors = ref<readonly ConnectorInstanceView[]>([])
const connectorStatuses = ref<readonly ConnectorStatusView[]>([])
const feishu4dshConnector = ref<Feishu4dshConnectorStatus | null>(null)
const connectorDefaults = ref<ConnectorSetupDefaults | null>(null)
const feishu4dshInstalling = ref(false)
const feishu4dshLatestChecking = ref(false)
const feishu4dshLatest = ref<Feishu4dshConnectorLatestCheck | null>(null)
const feishu4dshInstallError = ref('')
const feishu4dshInstallNotice = ref('')
const feishu4dshInstallEvents = ref<JobEvent[]>([])
const editableConnectors = ref<EditableConnector[]>([])
const connectorsSaving = ref(false)
const connectorActionBusy = ref('')
const connectorsError = ref('')
const connectorsMessage = ref('')
const loading = ref(false)
let liveRefreshTimer: ReturnType<typeof setInterval> | undefined

const controlCapabilities = computed(() => controlPlaneHealth.value?.capabilities.values ?? [])

const healthyAgents = computed(() => agentRegistry.value.filter(agent => agent.enabled))
const exclusiveAgentIds = computed(() => new Set(
  userAgentGrants.value
    .filter(grant => grant.enabled
      && grant.revokedAt === undefined
      && grant.exclusive !== false
      && (grant.expiresAt === undefined || grant.expiresAt > Date.now()))
    .map(grant => grant.agentId),
))
const entryAgentOptions = computed(() => {
  const entryAgents = healthyAgents.value.filter(agent =>
    agent.capabilityProfile === undefined
      ? agent.agentRole === undefined || agent.agentRole === 'secretary'
      : agent.capabilityProfile.canBeEntry,
  )
  const byId = new Map(entryAgents.map(agent => [agent.id, agent]))
  for (const connector of editableConnectors.value) {
    const agentId = connector.agentId.trim()
    if (agentId === '' || byId.has(agentId)) continue
    const known = agentRegistry.value.find(agent => agent.id === agentId)
    if (known !== undefined) byId.set(known.id, known)
  }
  return [...byId.values()].sort((left, right) => left.displayName.localeCompare(right.displayName))
})

function connectorAgentOptionsFor(connector: EditableConnector): readonly AgentInstanceView[] {
  if (connector.accessMode === 'legacy-grant') return entryAgentOptions.value
  if (connector.accessRole === 'owner') {
    // The owner connector only selects the bot's conversation entry Agent.
    // Team coordination authorization is owned by TeamLeadGrant in Teams.
    return entryAgentOptions.value.filter(agent => !exclusiveAgentIds.value.has(agent.id))
  }
  return entryAgentOptions.value.filter(agent =>
    agent.capabilityProfile === undefined
      ? agent.agentRole === undefined || agent.agentRole === 'worker'
      : !hasEffectiveCoordinatorCapability(agent.capabilityProfile),
  )
}

function activeTeamCoordinator(connector: EditableConnector): TeamLeadGrantView | undefined {
  if (connector.groupId.trim() === '') return undefined
  return teamLeadGrants.value.find(grant =>
    grant.scope.kind === 'team'
    && grant.scope.teamGroupId === connector.groupId
    && grant.revokedAt === undefined
    && (grant.expiresAt === undefined || grant.expiresAt > Date.now()),
  )
}

function connectorEntryIsTeamCoordinator(connector: EditableConnector): boolean {
  const coordinator = activeTeamCoordinator(connector)
  return coordinator !== undefined && coordinator.leaderAgentId === connector.agentId.trim()
}

function accessSummary(connector: EditableConnector): string {
  if (connector.accessMode === 'legacy-grant') return '旧版共享（UserAgentGrant）'
  if (connector.accessRole === 'owner') return '仅 Owner'
  if (connector.accessMode === 'open') return '任意平台用户（direct）'
  const count = parsePlatformUserIds(connector.allowedPlatformUserIds).length
  return `访问名单 ${String(count)} 人（direct）`
}

function parsePlatformUserIds(value: string): string[] {
  return [...new Set(value.split(/[\n,]/).map(item => item.trim()).filter(Boolean))]
}

function agentSupportsDshMode(agentId: string): boolean {
  const agent = agentRegistry.value.find(item => item.id === agentId.trim())
  return agent !== undefined && agent.kind === 'dsh' && agent.capabilities.includes('agent.session.resume')
}

function onConnectorAgentChange(connector: EditableConnector): void {
  if (!agentSupportsDshMode(connector.agentId)) connector.agentPreset = ''
}

function onAccessRoleChange(connector: EditableConnector): void {
  if (connector.accessRole === 'owner') {
    connector.accessMode = 'owner-only'
    connector.allowedPlatformUserIds = ''
    return
  }
  connector.ownerPlatformUserId = ''
  connector.allowUserAccess = false
  connector.accessMode = 'allowlist'
}

function connectorPersisted(connectorId: string): boolean {
  return connectors.value.some(connector => connector.id === connectorId)
}

function connectorAgentLabel(agentId: string): string {
  if (agentId.trim() === '') return '未绑定'
  const agent = agentRegistry.value.find(item => item.id === agentId)
  return agent === undefined ? agentId : `${agent.displayName} · ${agent.id}`
}

const connectorEnvStatuses = ref<Record<string, ConnectorEnvStatus>>({})

function connectorStatusFor(id: string): ConnectorStatusView | undefined {
  return connectorStatuses.value.find(item => item.id === id)
}

function connectorChannelName(channel: string | undefined): string {
  return channel === 'dingtalk' ? 'DingTalk' : 'Feishu'
}

function connectorIssue(status: ConnectorStatusView | undefined): string {
  if (status === undefined) return ''
  if (!status.reachable) return '与 connector /status 端点不可达'
  // A recovered connector may retain a historical lastError; readiness is the
  // authoritative current state and must win over stale diagnostic text.
  if (status.ready) return ''
  if (status.platformReconnecting || status.reconnecting) {
    return `${connectorChannelName(status.channel)} transport 正在重连；重连完成前 status 会保持 not ready`
  }
  const error = status.error
    ?? status.platformError?.message
    ?? status.sheError?.message
    ?? status.startupFailure?.message
  if (error !== undefined && error !== '') return error
  if (!status.platformConnected) return `${connectorChannelName(status.channel)} transport 未连接`
  if (!status.sheConnected) return `SHE runtime 状态：${status.sheState ?? 'unknown'}`
  return 'Connector 尚未完全就绪：需要 transport 已连接、未处于重连、SHE runtime ready，且必需能力齐全'
}

function editableFromView(connector: ConnectorInstanceView): EditableConnector {
  const env = connectorEnvStatuses.value[connector.id]
  const channel: ConnectorChannel = connector.channel === 'dingtalk' ? 'dingtalk' : 'feishu'
  return {
    id: connector.id,
    channel,
    label: connector.label,
    groupId: connector.groupId ?? '',
    agentId: connector.defaultAgentId ?? connector.agentId ?? '',
    agentPreset: connector.agentPreset === 'minimal' || connector.agentPreset === 'standard' ? connector.agentPreset : '',
    accessRole: connector.accessRole ?? (connector.ownerPlatformUserId === undefined ? 'user' : 'owner'),
    accessMode: connector.accessMode ?? (connector.allowUserAccess === true
      ? 'legacy-grant'
      : connector.ownerPlatformUserId === undefined ? 'allowlist' : 'owner-only'),
    allowedPlatformUserIds: (connector.allowedPlatformUserIds ?? []).join('\n'),
    ownerPlatformUserId: connector.ownerPlatformUserId ?? '',
    allowUserAccess: connector.allowUserAccess === true,
    statusEndpoint: connector.statusEndpoint ?? '',
    processMode: connector.processMode ?? 'external',
    envFile: connector.envFile ?? '',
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
    allowedSenderIds: env?.allowedSenderIds ?? '',
    allowedConversationIds: env?.allowedConversationIds ?? '',
    requireMention: env?.requireMention ?? true,
    envConfigured: env?.credentialsConfigured === true,
    envSecretConfigured: channel === 'dingtalk' ? env?.clientSecretConfigured === true : env?.appSecretConfigured === true,
    envError: '',
  }
}

function withEnvStatus(row: EditableConnector, env: ConnectorEnvStatus | undefined): EditableConnector {
  if (env === undefined) {
    return { ...row, envConfigured: false, envSecretConfigured: false }
  }
  if (row.channel === 'dingtalk') {
    return {
      ...row,
      clientId: env.clientIdConfigured === true ? (env.clientId ?? '') : row.clientId,
      robotCode: env.robotCode ?? row.robotCode,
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
    requireMention: env.requireMention ?? row.requireMention,
    envConfigured: env.credentialsConfigured === true,
    envSecretConfigured: env.appSecretConfigured === true,
  }
}

async function hydrateEnvStatuses(rows: readonly EditableConnector[]): Promise<Record<string, ConnectorEnvStatus>> {
  const entries = await Promise.all(rows.map(async row => {
    if (row.id.trim() === '') return undefined
    try {
      return [row.id, await loadConnectorEnv(row.id)] as const
    } catch {
      return undefined
    }
  }))
  return Object.fromEntries(entries.filter((entry): entry is readonly [string, ConnectorEnvStatus] => entry !== undefined))
}

async function refresh(): Promise<void> {
  loading.value = true
  const [gatewayResult, agentsResult, groupsResult, teamLeadGrantsResult, userAgentGrantsResult, connectorsResult, connectorStatusesResult, feishu4dshConnectorResult, defaultsResult] = await Promise.allSettled([
    loadGatewayHealth(),
    loadAgentRegistry(),
    loadAgentGroups(),
    loadTeamLeadGrants(),
    loadUserAgentGrants(),
    loadConnectors(),
    loadConnectorStatuses(),
    loadFeishu4dshConnectorStatus(),
    loadConnectorDefaults(),
  ])
  if (gatewayResult.status === 'fulfilled') {
    controlPlaneHealth.value = gatewayResult.value
    controlPlaneReachable.value = true
    controlPlaneError.value = ''
  } else {
    controlPlaneHealth.value = null
    controlPlaneReachable.value = false
    controlPlaneError.value = gatewayResult.reason instanceof Error ? gatewayResult.reason.message : String(gatewayResult.reason)
  }
  agentRegistry.value = agentsResult.status === 'fulfilled' ? agentsResult.value : []
  agentGroups.value = groupsResult.status === 'fulfilled' ? groupsResult.value.filter(group => group.enabled) : []
  teamLeadGrants.value = teamLeadGrantsResult.status === 'fulfilled' ? teamLeadGrantsResult.value : []
  userAgentGrants.value = userAgentGrantsResult.status === 'fulfilled' ? userAgentGrantsResult.value : []
  connectors.value = connectorsResult.status === 'fulfilled' ? connectorsResult.value.connectors : []
  connectorStatuses.value = connectorStatusesResult.status === 'fulfilled' ? connectorStatusesResult.value.connectors : []
  feishu4dshConnector.value = feishu4dshConnectorResult.status === 'fulfilled' ? feishu4dshConnectorResult.value : null
  connectorDefaults.value = defaultsResult.status === 'fulfilled' ? defaultsResult.value : null
  connectorEnvStatuses.value = await hydrateEnvStatuses(connectors.value.map(editableFromView))
  const envStatuses = connectorEnvStatuses.value
  editableConnectors.value = connectors.value.map(connector => withEnvStatus(editableFromView(connector), envStatuses[connector.id]))
  loading.value = false
}

async function refreshLiveStatuses(): Promise<void> {
  if (loading.value || document.hidden) return
  const [statusesResult, envStatuses] = await Promise.all([
    loadConnectorStatuses().catch(() => undefined),
    hydrateEnvStatuses(editableConnectors.value),
  ])
  if (statusesResult !== undefined) connectorStatuses.value = statusesResult.connectors
  connectorEnvStatuses.value = envStatuses
  editableConnectors.value = editableConnectors.value.map(row => withEnvStatus(row, envStatuses[row.id]))
}

function feishu4dshBinaryState() {
  return {
    installed: feishu4dshConnector.value?.installed === true,
    feishuVersion: feishu4dshConnector.value?.version ?? null,
    dingtalkVersion: feishu4dshConnector.value?.dingtalkVersion ?? null,
    sheClientVersion: feishu4dshConnector.value?.sheClientVersion ?? null,
    sheClientTargetVersion: feishu4dshConnector.value?.sheClientTargetVersion ?? null,
    sheProtocolVersion: feishu4dshConnector.value?.sheProtocolVersion ?? null,
    sheProtocolTargetVersion: feishu4dshConnector.value?.sheProtocolTargetVersion ?? null,
  }
}

function feishu4dshInstallStatus(): string {
  return connectorInstallStatusLabel({
    state: feishu4dshBinaryState(),
    targetVersion: feishu4dshConnector.value?.targetVersion ?? feishu4dshLatest.value?.verifiedVersion ?? null,
    upstreamVersion: feishu4dshLatest.value?.upstreamVersion ?? null,
    upstreamStatus: feishu4dshLatest.value?.status ?? null,
  })
}

function feishu4dshNeedsUpdate(): boolean {
  return connectorInstallNeedsUpdate(
    feishu4dshBinaryState(),
    feishu4dshConnector.value?.targetVersion ?? feishu4dshLatest.value?.verifiedVersion ?? null,
  )
}

async function checkFeishu4dshLatestFromPage(refresh = false): Promise<Feishu4dshConnectorLatestCheck | null> {
  if (feishu4dshLatestChecking.value) return feishu4dshLatest.value
  feishu4dshLatestChecking.value = true
  try {
    const latest = await checkFeishu4dshConnectorLatest(refresh)
    feishu4dshLatest.value = latest
    if (latest.status === 'unavailable' && latest.error !== undefined) feishu4dshInstallError.value = latest.error
    return latest
  } catch (cause) {
    feishu4dshInstallError.value = cause instanceof Error ? cause.message : String(cause)
    return null
  } finally {
    feishu4dshLatestChecking.value = false
  }
}

async function installFeishu4dshConnectorFromPage(): Promise<void> {
  if (feishu4dshInstalling.value || feishu4dshLatestChecking.value) return
  feishu4dshInstalling.value = true
  feishu4dshInstallError.value = ''
  feishu4dshInstallNotice.value = ''
  feishu4dshInstallEvents.value = []
  try {
    const latest = await checkFeishu4dshLatestFromPage(false)
    const targetVersion = latest?.status === 'newer_verified'
      ? latest.upstreamVersion
      : (latest?.verifiedVersion ?? feishu4dshConnector.value?.targetVersion)
    const warning = latest?.status === 'newer_unverified'
      ? `上游最新 ${latest.upstreamVersion} 尚未通过 SHE 验证；本次只安装已验证版本 ${targetVersion ?? '未知'}。`
      : ''
    if (!connectorInstallNeedsUpdate(feishu4dshBinaryState(), targetVersion)) {
      feishu4dshInstallNotice.value = latest?.status === 'newer_unverified'
        ? `当前已是 SHE 已验证版本 ${targetVersion}；上游 ${latest.upstreamVersion} 尚未验证。`
        : `当前已是上游最新已验证版本 ${targetVersion ?? latest?.upstreamVersion ?? ''}。`
      return
    }
    if (warning !== '') feishu4dshInstallNotice.value = warning
    const job = await installFeishu4dshConnector(targetVersion)
    for await (const event of streamJobEvents(job.id)) {
      feishu4dshInstallEvents.value = [...feishu4dshInstallEvents.value, event]
      if (event.type === 'done') break
    }
    await checkFeishu4dshLatestFromPage(true)
    await refresh()
    feishu4dshInstallNotice.value = warning === ''
      ? `已安装通过验证的 feishu4dsh ${targetVersion ?? ''}。`
      : `${warning} 已更新到 ${targetVersion ?? ''}。`
  } catch (cause) {
    feishu4dshInstallError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    feishu4dshInstalling.value = false
  }
}

function feishu4dshInstallLog(): string {
  return feishu4dshInstallEvents.value.map(event => {
    if (event.type === 'log') return `[${event.stream}] ${event.text}`
    if (event.type === 'system') return event.text
    if (event.type === 'done') return `done: ${event.status} exit=${event.exitCode}`
    if (event.type === 'status') return `status: ${event.status}`
    return ''
  }).filter(Boolean).join('\n')
}

function defaultDraft(channel: ConnectorChannel, defaults: ConnectorSetupDefaults): EditableConnector {
  return {
    id: defaults.connectorId,
    channel,
    label: defaults.label,
    groupId: '',
    agentId: '',
    agentPreset: '',
    accessRole: 'owner',
    accessMode: 'owner-only',
    allowedPlatformUserIds: '',
    ownerPlatformUserId: '',
    allowUserAccess: false,
    statusEndpoint: defaults.statusEndpoint,
    processMode: defaults.processMode,
    envFile: defaults.envFile,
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
    allowedSenderIds: '',
    allowedConversationIds: '',
    requireMention: true,
    envConfigured: false,
    envSecretConfigured: false,
    envError: '',
  }
}

async function addConnector(channel: ConnectorChannel = 'feishu'): Promise<void> {
  connectorsError.value = ''
  let defaults = connectorDefaults.value
  if (defaults === null || defaults.channel !== channel) {
    try {
      defaults = await loadConnectorDefaults(channel)
      connectorDefaults.value = defaults
    } catch (cause) {
      connectorsError.value = cause instanceof Error ? cause.message : String(cause)
      return
    }
  }
  const envRoot = defaults.envRoot
  const next = defaultDraft(channel, defaults)
  const rows = normalizeConnectorDrafts([...editableConnectors.value, next], { envRoot })
  editableConnectors.value = rows
  connectorsMessage.value = channel === 'dingtalk'
    ? '已添加钉钉 Connector，并自动分配 dingtalk-owner、9190 起的空闲状态端口和 env 文件。填写 Client ID/Secret 后保存并启动。'
    : '已添加飞书 Connector，并自动分配 feishu-owner、9090 起的空闲状态端口和 env 文件。填写 App ID/Secret 后保存并启动。'
}

async function deleteConnector(index: number): Promise<void> {
  if (connectorActionBusy.value !== '') return
  const row = editableConnectors.value[index]
  if (row === undefined) return
  const persisted = connectors.value.some(connector => connector.id === row.id)
  if (!persisted) {
    editableConnectors.value = editableConnectors.value.filter((_connector, current) => current !== index)
    return
  }
  connectorActionBusy.value = `delete-${row.id}`
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    await stopConnector(row.id).catch(() => undefined)
    const rows = normalizedDrafts().filter((_connector, current) => current !== index)
    await persistRegistry(rows)
    await refresh()
    connectorsMessage.value = `Connector ${row.id} 已删除并停止。再次添加时会重新从 feishu-owner 开始分配空闲 id。`
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    connectorActionBusy.value = ''
  }
}

function normalizedDrafts(): EditableConnector[] {
  const envRoot = connectorDefaults.value?.envRoot
  if (envRoot === undefined || envRoot === '') throw new Error('connector env root unavailable; refresh the page first')
  const rows = normalizeConnectorDrafts(editableConnectors.value, { envRoot })
  for (const row of rows) {
    if (row.agentId.trim() === '') {
      throw new Error(`Connector ${row.id} 尚未配置 Entry/默认 Agent。请选择一个已注册的 sandbox Agent。`)
    }
    if (row.agentPreset !== '' && !agentSupportsDshMode(row.agentId)) {
      throw new Error(`Connector ${row.id} 的 dsh 默认模式只能绑定 long-lived dsh ACP Agent。`)
    }
    if (row.accessMode === 'legacy-grant') {
      if (!connectorPersisted(row.id)) {
        throw new Error('旧版共享模式仅用于兼容已有 Connector，不能新建。请创建独立的 Owner Connector 和 User Connector。')
      }
      if (row.ownerPlatformUserId.trim() === '') {
        throw new Error(`Connector ${row.id} 的旧版共享模式需要 Owner 平台用户 ID。`)
      }
      continue
    }
    if (row.accessRole === 'owner') {
      if (row.ownerPlatformUserId.trim() === '') {
        throw new Error(`Owner Connector ${row.id} 必须填写 Owner 平台用户 ID。`)
      }
      const agent = agentRegistry.value.find(item => item.id === row.agentId.trim())
      if (agent?.capabilityProfile !== undefined && !agent.capabilityProfile.canBeEntry) {
        throw new Error(`Owner Connector ${row.id} 必须绑定入口 Agent（canBeEntry）。`)
      }
      if (exclusiveAgentIds.value.has(row.agentId.trim())) {
        throw new Error(`Agent ${row.agentId.trim()} 已被 user 独占绑定，不能再作为 Owner Connector 的入口 Agent。`)
      }
      continue
    }
    if (row.ownerPlatformUserId.trim() !== '') {
      throw new Error(`User Connector ${row.id} 不应填写 Owner 平台用户 ID。`)
    }
    if (row.accessMode === 'allowlist' && parsePlatformUserIds(row.allowedPlatformUserIds).length === 0) {
      throw new Error(`User Connector ${row.id} 的访问名单不能为空；如需允许任意用户，请显式选择 open。`)
    }
    const agent = agentRegistry.value.find(item => item.id === row.agentId.trim())
    if (agent?.capabilityProfile !== undefined && hasEffectiveCoordinatorCapability(agent.capabilityProfile)) {
      throw new Error(`User Connector ${row.id} 绑定的 Agent ${agent.id} 当前具备协调能力（canCoordinate=true / teamTools=full），不能作为 Direct Worker。`)
    }
    if (agent?.capabilityProfile === undefined
      && agent?.agentRole !== undefined
      && agent.agentRole !== 'worker') {
      throw new Error(`User Connector ${row.id} 的 legacy Agent 必须是 Worker 角色。`)
    }
  }
  editableConnectors.value = rows
  return rows
}

function registryFromDrafts(rows: readonly EditableConnector[]): ConnectorRegistryView {
  return {
    schema: 1,
    connectors: rows.map(connector => ({
      id: connector.id.trim(),
      channel: connector.channel.trim(),
      label: connector.label.trim() || connector.id.trim(),
      ...(connector.groupId.trim() === '' ? {} : { groupId: connector.groupId.trim() }),
      defaultAgentId: connector.agentId.trim(),
      agentId: connector.agentId.trim(),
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
          }),
      ...(connector.statusEndpoint.trim() === '' ? {} : { statusEndpoint: connector.statusEndpoint.trim() }),
      processMode: connector.processMode,
      ...(connector.envFile.trim() === '' ? {} : { envFile: connector.envFile.trim() }),
      restartPolicy: connector.restartPolicy,
      ...(connector.restartDelayMs.trim() === '' ? {} : { restartDelayMs: Number(connector.restartDelayMs) }),
      capabilities: connector.capabilities.split(',').map(item => item.trim()).filter(Boolean),
      enabled: connector.enabled,
      updatedAt: Date.now(),
    })),
  }
}

async function persistRegistry(rows: readonly EditableConnector[]): Promise<ConnectorRegistryView> {
  const saved = await saveConnectors(registryFromDrafts(rows))
  connectors.value = saved.connectors
  return saved
}

async function saveConnectorRegistry(): Promise<void> {
  if (connectorsSaving.value) return
  connectorsSaving.value = true
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    const rows = normalizedDrafts()
    await persistRegistry(rows)
    connectorsMessage.value = 'Connector Registry 已保存。'
    connectorEnvStatuses.value = await hydrateEnvStatuses(rows)
    editableConnectors.value = rows.map(row => withEnvStatus(row, connectorEnvStatuses.value[row.id]))
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    connectorsSaving.value = false
  }
}

async function writeEnvIfNeeded(index: number): Promise<void> {
  const row = editableConnectors.value[index]
  if (row === undefined) throw new Error('connector row no longer exists')
  const existing = connectorEnvStatuses.value[row.id]
  if (row.channel === 'dingtalk') {
    const nonSecretChanged = existing !== undefined && (
      (existing.path ?? '') !== row.envFile.trim()
      || (existing.clientId ?? '') !== row.clientId.trim()
      || (existing.robotCode ?? '') !== row.robotCode.trim()
      || (existing.requireMention ?? true) !== row.requireMention
      || (existing.allowedSenderIds ?? '') !== row.allowedSenderIds.trim()
      || (existing.allowedConversationIds ?? '') !== row.allowedConversationIds.trim()
    )
    if (row.clientSecret.trim() === '') {
      if (row.envSecretConfigured && !nonSecretChanged) return
      if (existing?.clientSecretConfigured === true && nonSecretChanged) {
        throw new Error('修改 DingTalk Client ID 或其他凭据配置时，需要重新输入 Client Secret')
      }
      if (row.clientId.trim() === '') throw new Error('首次配置需要填写 DingTalk Client ID 和 Client Secret')
      throw new Error('首次配置需要填写 DingTalk Client Secret')
    }
    if (row.clientId.trim() === '') throw new Error('填写 DingTalk Client Secret 时也必须填写 Client ID')
    const env = await saveConnectorEnv(row.id, {
      channel: 'dingtalk',
      clientId: row.clientId.trim(),
      clientSecret: row.clientSecret,
      robotCode: row.robotCode.trim(),
      instanceLabel: row.label.trim() || row.id,
      requireMention: row.requireMention,
      allowedSenderIds: row.allowedSenderIds,
      allowedConversationIds: row.allowedConversationIds,
    })
    row.clientSecret = ''
    row.envConfigured = env.credentialsConfigured === true
    row.envSecretConfigured = env.clientSecretConfigured === true
    row.envError = ''
    connectorEnvStatuses.value = { ...connectorEnvStatuses.value, [row.id]: env }
    return
  }
  const nonSecretChanged = existing !== undefined && (
    (existing.path ?? '') !== row.envFile.trim()
    || (existing.appId ?? '') !== row.appId.trim()
    || (existing.domain ?? 'feishu') !== row.domain
    || (existing.requireMention ?? true) !== row.requireMention
    || (existing.allowedOpenIds ?? '') !== row.allowedOpenIds.trim()
    || (existing.allowedChatIds ?? '') !== row.allowedChatIds.trim()
  )
  if (row.appSecret.trim() === '') {
    if (row.envSecretConfigured && !nonSecretChanged) return
    if (existing?.appSecretConfigured === true && nonSecretChanged) {
      throw new Error('修改 Feishu App ID 或其他凭据配置时，需要重新输入 App Secret')
    }
    if (row.appId.trim() === '') throw new Error('首次配置需要填写 Feishu App ID 和 App Secret')
    throw new Error('首次配置需要填写 Feishu App Secret')
  }
  if (row.appId.trim() === '') throw new Error('填写 Feishu App Secret 时也必须填写 App ID')
  const env = await saveConnectorEnv(row.id, {
    channel: 'feishu',
    appId: row.appId.trim(),
    appSecret: row.appSecret,
    domain: row.domain,
    requireMention: row.requireMention,
    allowedOpenIds: row.allowedOpenIds,
    allowedChatIds: row.allowedChatIds,
  })
  row.appSecret = ''
  row.envConfigured = env.credentialsConfigured === true
  row.envSecretConfigured = env.appSecretConfigured === true
  row.envError = ''
  connectorEnvStatuses.value = { ...connectorEnvStatuses.value, [row.id]: env }
}

async function saveAndStart(index: number): Promise<void> {
  if (connectorActionBusy.value !== '') return
  connectorActionBusy.value = `save-${String(index)}`
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    const rows = normalizedDrafts()
    const row = rows[index]
    if (row === undefined) throw new Error('connector row no longer exists')
    if (row.agentId.trim() === '') throw new Error(`Connector ${row.id} 尚未配置 Entry/默认 Agent，已取消启动。`)
    await persistRegistry(rows)
    await writeEnvIfNeeded(index)
    const writtenEnv = await loadConnectorEnv(row.id)
    if (!writtenEnv.exists || writtenEnv.credentialsConfigured !== true) {
      throw new Error(`Connector ${row.id} 的 env 文件尚未配置，已取消启动。请填写平台凭据后重试。`)
    }
    connectorEnvStatuses.value = { ...connectorEnvStatuses.value, [row.id]: writtenEnv }
    await startConnector(row.id)
    connectorsMessage.value = `Connector ${row.id} 已保存并启动；正在等待 ${connectorChannelName(row.channel)} 与 SHE 状态。`
    await new Promise(resolvePromise => setTimeout(resolvePromise, 1_200))
    await refresh()
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    connectorActionBusy.value = ''
  }
}

async function startConnectorProcess(id: string): Promise<void> {
  if (connectorActionBusy.value !== '') return
  connectorActionBusy.value = `start-${id}`
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    const current = connectors.value.find(connector => connector.id === id)
    if (current?.agentId === undefined || current.agentId.trim() === '') {
      throw new Error(`Connector ${id} 尚未配置 Entry/默认 Agent，无法启动。请先在 Connector 表单中选择 Agent。`)
    }
    await startConnector(id)
    connectorsMessage.value = `Connector ${id} 已启动。`
    await new Promise(resolvePromise => setTimeout(resolvePromise, 800))
    await refresh()
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    connectorActionBusy.value = ''
  }
}

async function restartConnectorProcess(id: string): Promise<void> {
  if (connectorActionBusy.value !== '') return
  connectorActionBusy.value = `restart-${id}`
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    const current = connectors.value.find(connector => connector.id === id)
    if (current?.agentId === undefined || current.agentId.trim() === '') {
      throw new Error(`Connector ${id} 尚未配置 Entry/默认 Agent，无法重启。`)
    }
    const env = await loadConnectorEnv(id)
    if (!env.exists || env.credentialsConfigured !== true) {
      throw new Error(`Connector ${id} 的 env 文件尚未配置。请填写平台凭据并点击“保存并启动”。`)
    }
    connectorEnvStatuses.value = { ...connectorEnvStatuses.value, [id]: env }
    await restartConnector(id)
    connectorsMessage.value = `Connector ${id} 已重启。`
    await new Promise(resolvePromise => setTimeout(resolvePromise, 800))
    await refresh()
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    connectorActionBusy.value = ''
  }
}

async function stopConnectorProcess(id: string): Promise<void> {
  if (connectorActionBusy.value !== '') return
  connectorActionBusy.value = `stop-${id}`
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    await stopConnector(id)
    connectorsMessage.value = `Connector ${id} 已停止。`
    await refresh()
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    connectorActionBusy.value = ''
  }
}

onMounted(() => {
  void refresh()
  liveRefreshTimer = setInterval(() => { void refreshLiveStatuses() }, 4_000)
})

onBeforeUnmount(() => {
  if (liveRefreshTimer !== undefined) clearInterval(liveRefreshTimer)
})
</script>

<template>
  <section class="gateway-page">
    <div class="card gateway-hero">
      <div class="section-head">
        <div>
          <p class="eyebrow">GATEWAY / CONNECTIONS</p>
          <h2>飞书 / 钉钉连接、Owner/User Connector 与 Team</h2>
          <p class="muted">
            Connector 分为 Owner Connector 和 User Connector：Owner Connector 只路由给它配置的 Entry Agent；User Connector 通过访问名单或显式 open 路由给 Direct Worker Agent。Team Coordinator 在 Teams 页面设置，Gateway 只读展示。
            平台消息先经过身份与访问检查，再进入 Topic/Task。
          </p>
        </div>
        <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '刷新中…' : '刷新状态' }}</button>
      </div>
      <div class="status-strip">
        <span :class="['pill', controlPlaneReachable ? 'succeeded' : 'failed']">
          control plane {{ controlPlaneReachable ? 'reachable' : 'offline' }}
        </span>
        <span class="pill pill-muted">{{ connectors.length }} connectors</span>
        <span class="pill pill-muted">{{ controlCapabilities.length }} gateway capabilities</span>
        <span class="pill pill-muted">状态每 4 秒自动刷新；平台发消息后无需手动刷新</span>
      </div>
    </div>

    <div class="grid">
      <article class="card connector-card">
        <div class="section-head">
          <div>
            <h2>Connector 实例</h2>
            <p class="muted">一个飞书 App 或钉钉机器人对应一个 Connector 进程。推荐一个 Owner Connector 只服务一个 owner，一个 User Connector 服务固定 1~2 个 user。</p>
          </div>
          <div class="job-actions">
            <span class="pill pill-muted">{{ connectors.length }} registered</span>
            <button class="secondary" :disabled="connectorsSaving || loading" @click="addConnector('feishu')">添加飞书 Connector</button>
            <button class="secondary" :disabled="connectorsSaving || loading" @click="addConnector('dingtalk')">添加钉钉 Connector</button>
            <button class="primary" :disabled="connectorsSaving || loading" @click="saveConnectorRegistry">
              {{ connectorsSaving ? '保存中…' : '保存 Registry' }}
            </button>
          </div>
        </div>
        <p v-if="connectorsError" class="error-text">{{ connectorsError }}</p>
        <p v-if="connectorsMessage" class="success-text">{{ connectorsMessage }}</p>

        <div class="connector-installer">
          <div class="health-grid compact-health">
            <div><span>feishu4dsh-gateway</span><b>{{ feishu4dshConnector?.installed && feishu4dshConnector?.version ? `installed ${feishu4dshConnector.version}` : 'not installed' }}</b></div>
            <div><span>dingtalk4dsh-gateway</span><b>{{ feishu4dshConnector?.dingtalkInstalled && feishu4dshConnector?.dingtalkVersion ? `installed ${feishu4dshConnector.dingtalkVersion}` : 'not installed' }}</b></div>
            <div><span>SHE 已验证版本</span><b>{{ feishu4dshConnector?.targetVersion ?? '-' }}</b></div>
            <div><span>@she/client</span><b :class="feishu4dshConnector?.sheClientVersion !== feishu4dshConnector?.sheClientTargetVersion ? 'warn-text' : ''">{{ feishu4dshConnector?.sheClientVersion ?? 'unknown' }} / target {{ feishu4dshConnector?.sheClientTargetVersion ?? '-' }}</b></div>
            <div><span>@she/protocol</span><b :class="feishu4dshConnector?.sheProtocolVersion !== feishu4dshConnector?.sheProtocolTargetVersion ? 'warn-text' : ''">{{ feishu4dshConnector?.sheProtocolVersion ?? 'unknown' }} / target {{ feishu4dshConnector?.sheProtocolTargetVersion ?? '-' }}</b></div>
            <div><span>上游最新</span><b>{{ feishu4dshLatest?.upstreamVersion ?? '未检查' }}</b></div>
            <div><span>安装状态</span><b :class="feishu4dshNeedsUpdate() ? 'warn-text' : ''">{{ feishu4dshInstallStatus() }}</b></div>
            <div><span>安装目录</span><b class="path-text">{{ feishu4dshConnector?.installRoot ?? '-' }}</b></div>
            <div v-if="feishu4dshConnector?.detail"><span>Feishu detail</span><b class="error-text">{{ feishu4dshConnector.detail }}</b></div>
            <div v-if="feishu4dshConnector?.dingtalkDetail"><span>DingTalk detail</span><b class="error-text">{{ feishu4dshConnector.dingtalkDetail }}</b></div>
          </div>
          <div class="job-actions">
            <button class="primary" :disabled="feishu4dshInstalling || feishu4dshLatestChecking" @click="installFeishu4dshConnectorFromPage">
              {{ feishu4dshInstalling ? '检查并安装中…' : feishu4dshConnector?.installed ? '检查上游并更新' : '检查上游并安装' }}
            </button>
            <button class="secondary" :disabled="feishu4dshInstalling || feishu4dshLatestChecking" @click="checkFeishu4dshLatestFromPage(true)">
              {{ feishu4dshLatestChecking ? '检查中…' : '检查上游最新版' }}
            </button>
            <span class="muted small-note">只自动安装 SHE 已验证并固定 SHA-256 的版本；发现未验证新版本时会明确提示，不会静默安装。</span>
          </div>
          <p v-if="feishu4dshInstallNotice" class="success-text">{{ feishu4dshInstallNotice }}</p>
          <p v-if="feishu4dshInstallError" class="error-text">{{ feishu4dshInstallError }}</p>
          <pre v-if="feishu4dshInstallLog()" class="job-log">{{ feishu4dshInstallLog() }}</pre>
        </div>

        <div v-if="editableConnectors.length === 0" class="empty-routes">
          还没有 Connector。点击“添加飞书 Connector”或“添加钉钉 Connector”，页面会自动填入可用的 connectorId、状态端口和带日期前缀的 env 文件路径。
        </div>

        <article v-for="(connector, index) in editableConnectors" :key="`${connector.id}-${index}`" class="connector-instance">
          <div class="connector-instance-head">
            <div class="connector-title">
              <code class="connector-id">{{ connector.id || 'new connector' }}</code>
              <span class="muted small-note">{{ connector.label || '未命名 Connector' }}</span>
            </div>
            <div class="status-strip compact-strip">
              <span :class="['pill', connector.envConfigured ? 'succeeded' : 'warn']">
                env {{ connector.envConfigured ? 'configured' : 'missing' }}
              </span>
              <span :class="['pill', connector.agentId.trim() ? 'succeeded' : 'failed']">
                agent {{ connector.agentId.trim() ? 'bound' : 'missing' }}
              </span>
              <span :class="['pill', connector.accessMode === 'legacy-grant' ? 'warn' : 'pill-muted']">
                {{ accessSummary(connector) }}
              </span>
              <span :class="['pill', connectorStatusFor(connector.id)?.process?.running ? 'succeeded' : 'pill-muted']">
                process {{ connectorStatusFor(connector.id)?.process?.running ? 'running' : 'stopped' }}
              </span>
              <span :class="['pill', connectorStatusFor(connector.id)?.platformConnected ? 'succeeded' : (connectorStatusFor(connector.id)?.lastEventAt ? 'warn' : 'pill-muted')]">
                {{ connector.channel }} {{ connectorStatusFor(connector.id)?.platformConnected ? 'connected' : connectorStatusFor(connector.id)?.platformReconnecting ? 'reconnecting' : connectorStatusFor(connector.id)?.lastEventAt ? 'events received' : 'not connected' }}
              </span>
              <span :class="['pill', connectorStatusFor(connector.id)?.sheConnected ? 'succeeded' : (connectorStatusFor(connector.id)?.sheState === 'ready' ? 'warn' : 'pill-muted')]">
                SHE {{ connectorStatusFor(connector.id)?.sheConnected ? 'connected' : connectorStatusFor(connector.id)?.sheState ? `state: ${connectorStatusFor(connector.id)?.sheState}` : 'not connected' }}
              </span>
              <span :class="['pill', connectorStatusFor(connector.id)?.ready ? 'succeeded' : 'warn']">
                {{ connectorStatusFor(connector.id)?.ready ? 'ready' : 'not ready' }}
              </span>
            </div>
          </div>

          <div class="connector-form-grid">
            <label>
              显示名称
              <input v-model="connector.label" :placeholder="connector.channel === 'dingtalk' ? '钉钉 Connector' : '飞书 Connector'" />
            </label>
            <label>
              Connector 类型
              <select v-model="connector.accessRole" @change="onAccessRoleChange(connector)">
                <option value="owner">Owner Connector（仅 Owner）</option>
                <option value="user">User Connector（访问名单/open）</option>
              </select>
              <small class="muted small-note">
                Owner Connector 只服务 owner；User Connector 只服务访问名单/open user。一个 bot/app 对应一个 Connector，不要新建混合模式。
              </small>
            </label>
            <label v-if="connector.accessRole === 'owner'">
              Owner 访问模式
              <select v-model="connector.accessMode">
                <option value="owner-only">仅 Owner（推荐）</option>
                <option v-if="connector.accessMode === 'legacy-grant'" value="legacy-grant">旧版共享模式（已有 Connector 兼容）</option>
              </select>
            </label>
            <label v-else>
              User 访问模式
              <select v-model="connector.accessMode">
                <option value="allowlist">访问名单（推荐）</option>
                <option value="open">任意平台用户（显式 open）</option>
              </select>
            </label>
            <label>
              Team
              <select v-model="connector.groupId">
                <option value="">未关联 Team（legacy）</option>
                <option v-for="group in agentGroups" :key="group.id" :value="group.id">
                  {{ group.name }} · {{ group.kind }} · {{ group.id }}
                </option>
              </select>
            </label>
            <label>
              {{ connector.accessRole === 'owner' ? 'Entry Agent（入口 Agent）' : 'Direct Worker Agent' }}
              <select v-model="connector.agentId" @change="onConnectorAgentChange(connector)">
                <option value="" disabled>选择已注册的 sandbox Agent</option>
                <option v-for="agent in connectorAgentOptionsFor(connector)" :key="agent.id" :value="agent.id">
                  {{ agent.displayName }} · {{ agent.agentRole ?? 'legacy' }} · {{ agent.runtime }} · {{ agent.health }} · {{ agent.capabilityProfile === undefined ? 'legacy profile' : `team tools ${agent.capabilityProfile.teamTools} / ${hasEffectiveCoordinatorCapability(agent.capabilityProfile) ? 'coordinator-capable' : 'direct only'}` }}
                </option>
              </select>
              <small class="muted small-note">
                Owner Connector 只选择此 bot 的消息入口 Agent，不在这里设置 Team Coordinator；入口 Agent 只需 canBeEntry。User Connector 仍只能绑定不能协调/委派的 Worker Agent。
              </small>
            </label>
            <label>
              dsh 新会话默认模式
              <select v-model="connector.agentPreset" :disabled="!agentSupportsDshMode(connector.agentId)">
                <option value="">跟随 Agent 默认</option>
                <option value="standard">standard · 完整工具面</option>
                <option value="minimal">minimal · 仅持久 shell</option>
              </select>
              <small class="muted small-note">
                <template v-if="agentSupportsDshMode(connector.agentId)">
                  仅影响该 Connector 之后新建的 dsh ACP Session；优先级：Session 显式模式 &gt; Connector 默认 &gt; Agent 默认 &gt; 运行时默认。已有 Session 不切换，会话内可用 <code>/mode</code> 调整默认值。
                </template>
                <template v-else>当前绑定的 Agent 不是 long-lived dsh ACP，无法设置该模式。</template>
              </small>
            </label>
            <p v-if="connector.groupId.trim() !== ''" class="muted small-note">
              Team Coordinator（只读，在 Teams 页面调整）：
              <b v-if="activeTeamCoordinator(connector)">{{ connectorAgentLabel(activeTeamCoordinator(connector)?.leaderAgentId ?? '') }}</b>
              <b v-else>未设置</b>
              <template v-if="activeTeamCoordinator(connector)">
                · 当前 Connector 入口{{ connectorEntryIsTeamCoordinator(connector) ? '就是该 Coordinator' : '不是该 Coordinator，仅作为 direct 入口' }}
              </template>
            </p>
            <label v-if="connector.accessRole === 'owner' || connector.accessMode === 'legacy-grant'">
              Owner 平台用户 ID
              <input v-model="connector.ownerPlatformUserId" placeholder="例如飞书 open_id ou_xxx / 钉钉 staff id" />
              <small class="muted small-note">必须与入站消息 actor.id 完全一致。Owner 身份与 Team Coordinator 分开：这里只决定谁可以通过该 bot 进入 owner 会话。</small>
            </label>
            <label v-if="connector.accessRole === 'user' && connector.accessMode === 'allowlist'">
              用户访问名单
              <textarea v-model="connector.allowedPlatformUserIds" rows="3" placeholder="每行一个平台用户 ID，例如 ou_alice / ou_bob" />
              <small class="muted small-note">只允许名单中的平台用户；可添加 1~2 个固定 user。留空会阻止保存。</small>
            </label>
            <p v-if="connector.accessMode === 'legacy-grant'" class="muted small-note">
              旧版共享模式继续按 UserAgentGrant 判断非 owner 用户。建议迁移为 Owner Connector + User Connector。
            </p>
            <template v-if="connector.channel === 'feishu'">
              <label>
                Feishu App ID
                <input v-model="connector.appId" autocomplete="off" spellcheck="false" placeholder="cli_xxx" />
              </label>
              <label>
                Feishu App Secret
                <input v-model="connector.appSecret" type="password" autocomplete="new-password" spellcheck="false" :placeholder="connector.envSecretConfigured ? '已配置；留空不修改' : '输入 App Secret'" />
              </label>
            </template>
            <template v-else>
              <label>
                DingTalk Client ID
                <input v-model="connector.clientId" autocomplete="off" spellcheck="false" placeholder="钉钉应用 Client ID" />
              </label>
              <label>
                DingTalk Client Secret
                <input v-model="connector.clientSecret" type="password" autocomplete="new-password" spellcheck="false" :placeholder="connector.envSecretConfigured ? '已配置；留空不修改' : '输入 Client Secret'" />
              </label>
              <label>
                Robot Code（可选）
                <input v-model="connector.robotCode" autocomplete="off" spellcheck="false" placeholder="钉钉机器人 Robot Code" />
              </label>
            </template>
          </div>

          <details class="connector-advanced">
            <summary>高级设置（页面已提供默认值）</summary>
            <div class="connector-form-grid advanced-grid">
              <label>
                Connector ID
                <input v-model="connector.id" :readonly="connectorPersisted(connector.id)" :placeholder="connector.channel === 'dingtalk' ? 'dingtalk-owner' : 'feishu-owner'" />
              </label>
              <label>
                Channel
                <input v-model="connector.channel" readonly />
              </label>
              <label>
                Status endpoint
                <input v-model="connector.statusEndpoint" placeholder="http://127.0.0.1:9090/status" />
              </label>
              <label>
                Env file
                <input v-model="connector.envFile" placeholder="/home/user/.config/feishu4dsh/20261203-feishu-owner.env" />
              </label>
              <label>
                Process mode
                <select v-model="connector.processMode">
                  <option value="companion-managed">companion-managed</option>
                  <option value="external">external</option>
                </select>
              </label>
              <label>
                Restart policy
                <select v-model="connector.restartPolicy">
                  <option value="never">never</option>
                  <option value="on-failure">on-failure</option>
                </select>
              </label>
              <label>
                Restart delay ms
                <input v-model="connector.restartDelayMs" inputmode="numeric" placeholder="2000" />
              </label>
              <label>
                Capabilities
                <input v-model="connector.capabilities" placeholder="text.inbound, text.outbound, card.outbound" />
              </label>
              <label v-if="connector.channel === 'feishu'">
                开放平台
                <select v-model="connector.domain">
                  <option value="feishu">飞书 Feishu</option>
                  <option value="lark">Lark</option>
                </select>
              </label>
              <label class="check-field">
                <input v-model="connector.requireMention" type="checkbox" />
                群聊必须 @ 机器人
              </label>
              <template v-if="connector.channel === 'feishu'">
                <label>
                  Allowed open IDs
                  <input v-model="connector.allowedOpenIds" placeholder="ou_xxx,ou_yyy（留空不限制）" />
                </label>
                <label>
                  Allowed chat IDs
                  <input v-model="connector.allowedChatIds" placeholder="oc_xxx（留空不限制）" />
                </label>
              </template>
              <template v-else>
                <label>
                  Allowed sender IDs
                  <input v-model="connector.allowedSenderIds" placeholder="staff-1,staff-2（留空不限制）" />
                </label>
                <label>
                  Allowed conversation IDs
                  <input v-model="connector.allowedConversationIds" placeholder="cid-xxx（留空不限制）" />
                </label>
              </template>
            </div>
            <p class="muted small-note">修改 env 文件或凭据后，请重新点击“保存并启动”。平台 Secret 只写入本地 0600 env 文件，不进入 Connector Registry。</p>
          </details>

          <div class="health-grid compact-health">
            <div><span>Team</span><b>{{ connector.groupId.trim() || 'legacy' }}</b></div>
            <div><span>访问策略</span><b>{{ accessSummary(connector) }}</b></div>
            <div><span>{{ connector.accessRole === 'owner' ? 'Entry Agent' : 'Direct Worker Agent' }}</span><b :class="connector.agentId.trim() ? '' : 'error-text'">{{ connectorAgentLabel(connector.agentId) }}</b></div>
            <div><span>status endpoint</span><b class="path-text">{{ connector.statusEndpoint || '-' }}</b></div>
            <div><span>env file</span><b class="path-text">{{ connector.envFile || '-' }}</b></div>
            <div><span>pid</span><b>{{ connectorStatusFor(connector.id)?.process?.pid ?? '-' }}</b></div>
            <div><span>last event</span><b>{{ connectorStatusFor(connector.id)?.lastEventAt ? new Date(connectorStatusFor(connector.id)!.lastEventAt!).toLocaleString() : '-' }}</b></div>
            <div><span>SHE state</span><b>{{ connectorStatusFor(connector.id)?.sheState ?? '-' }}</b></div>
            <div><span>SHE protocol</span><b>{{ connectorStatusFor(connector.id)?.sheProtocolVersion ?? '-' }}</b></div>
            <div><span>SHE server</span><b>{{ connectorStatusFor(connector.id)?.sheServerVersion ?? '-' }}</b></div>
            <div><span>{{ connectorChannelName(connector.channel) }} transport</span><b>{{ connectorStatusFor(connector.id)?.transportConnected === true ? 'connected' : 'not connected' }}</b></div>
            <div v-if="connectorStatusFor(connector.id)?.platformError"><span>{{ connectorChannelName(connector.channel) }} error</span><b class="error-text">{{ connectorStatusFor(connector.id)?.platformError?.message }}</b></div>
            <div v-if="connectorStatusFor(connector.id)?.sheError"><span>SHE error</span><b class="error-text">{{ connectorStatusFor(connector.id)?.sheError?.message }}</b></div>
            <div v-if="connectorStatusFor(connector.id)?.startupFailure"><span>startup failure</span><b class="error-text">{{ connectorStatusFor(connector.id)?.startupFailure?.message }}</b></div>
            <div v-if="connectorIssue(connectorStatusFor(connector.id))"><span>诊断</span><b class="warn-text">{{ connectorIssue(connectorStatusFor(connector.id)) }}</b></div>
          </div>

          <div class="job-actions connector-actions">
            <button class="primary" :disabled="connectorActionBusy !== '' || connector.processMode !== 'companion-managed'" @click="saveAndStart(index)">
              {{ connectorActionBusy === `save-${String(index)}` ? '保存启动中…' : '保存并启动' }}
            </button>
            <button class="secondary" :disabled="connectorActionBusy !== '' || connector.processMode !== 'companion-managed'" @click="restartConnectorProcess(connector.id)">重启</button>
            <button class="secondary" :disabled="connectorActionBusy !== '' || connector.processMode !== 'companion-managed'" @click="stopConnectorProcess(connector.id)">停止</button>
            <button class="danger" :disabled="connectorActionBusy !== ''" @click="deleteConnector(index)">{{ connectorActionBusy === `delete-${connector.id}` ? '删除中…' : '删除并停止' }}</button>
            <details class="inline-details">
              <summary>查看进程日志</summary>
              <pre class="job-log">{{ (connectorStatusFor(connector.id)?.process?.logs ?? []).map(line => `[${line.stream}] ${line.text}`).join('\n') || '暂无日志' }}</pre>
            </details>
          </div>

          <ConversationRoutesPanel :connector-id="connector.id" :connector-label="connector.label" :access-role="connector.accessRole" />
        </article>
      </article>

      <article class="card control-card">
        <div class="section-head">
          <div>
            <h2>Control plane gateway.v1</h2>
            <p class="muted">Connector 通过 Unix socket 向 control plane 提交消息和命令；此处只显示 core 连通状态。</p>
          </div>
          <span :class="['pill', controlPlaneReachable ? 'succeeded' : 'failed']">
            {{ controlPlaneReachable ? 'reachable' : 'offline' }}
          </span>
        </div>
        <div v-if="controlPlaneHealth" class="health-grid">
          <div><span>HTTP</span><b>200</b></div>
          <div><span>protocol</span><b>{{ controlPlaneHealth?.protocolVersion ?? '-' }}</b></div>
          <div><span>capabilities</span><b>{{ controlCapabilities.length }}</b></div>
          <div v-if="controlPlaneError"><span>error</span><b class="error-text">{{ controlPlaneError }}</b></div>
        </div>
        <p v-if="!controlPlaneReachable" class="warn-text">
          请先启动 companion/core。Gateway 页面不会启动 control plane。
        </p>
      </article>
    </div>


    <article class="card">
      <h2>Secret boundary</h2>
      <ul class="gateway-boundary-list">
        <li>PWA 只在 loopback 将飞书或钉钉凭据提交给本地 companion；companion 写入 0600 env 文件。</li>
        <li>Connector Registry 只保存 connectorId、statusEndpoint、envFile 路径和路由信息，不保存平台 Secret。</li>
        <li>feishu4dsh / dingtalk4dsh connector 进程读取自己的 env 文件；agent 不接收平台 Secret。</li>
        <li>一个飞书 App 或钉钉机器人使用一个 connector 进程和一个唯一 connectorId。</li>
      </ul>
    </article>
  </section>
</template>

<style scoped>
.gateway-page { display: grid; gap: 16px; min-width: 0; }
.gateway-hero { background: linear-gradient(135deg, #0c4a6e33, #0f172acc); }
.status-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.compact-strip { margin-top: 0; }
.pill-muted { opacity: 0.7; }
.gateway-form { display: grid; gap: 12px; margin: 14px 0; }
.gateway-form label { display: grid; gap: 6px; }
.gateway-boundary-list { color: #94a3b8; line-height: 1.8; }
.small-note { font-size: 0.88rem; }
.empty-routes { padding: 16px; border: 1px dashed #475569; border-radius: 10px; color: #94a3b8; }

.connector-card { grid-column: span 2; min-width: 0; }
.control-card { min-width: 0; }
.connector-installer { margin: 16px 0; padding: 14px; border: 1px solid #334155; border-radius: 12px; background: #0f172a55; min-width: 0; }
.connector-instance { margin-top: 16px; padding: 14px; border: 1px solid #334155; border-radius: 12px; background: #0b1220aa; min-width: 0; overflow: hidden; }
.connector-instance-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
.connector-title { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.connector-id { overflow-wrap: anywhere; }
.connector-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 12px; margin-top: 14px; min-width: 0; }
.connector-form-grid label { display: grid; gap: 6px; min-width: 0; }
.connector-form-grid input, .connector-form-grid select { width: 100%; min-width: 0; box-sizing: border-box; }
.check-field { display: flex !important; align-items: center; gap: 8px !important; align-self: end; min-height: 40px; }
.check-field input { width: auto !important; }
.connector-advanced { margin-top: 14px; border: 1px solid #334155; border-radius: 10px; padding: 10px 12px; }
.connector-advanced summary, .inline-details summary { cursor: pointer; color: #93c5fd; }
.advanced-grid { margin-top: 10px; }
.connector-actions { align-items: flex-start; }
.inline-details { flex: 1 1 100%; min-width: 0; }
.path-text { overflow-wrap: anywhere; word-break: break-word; }
.health-grid { min-width: 0; }
.health-grid > div { min-width: 0; }
.health-grid b { overflow-wrap: anywhere; }
.job-log { max-height: 260px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 900px) {
  .route-grid, .route-defaults { grid-template-columns: 1fr; }
  .connector-card { grid-column: auto; }
}
</style>
