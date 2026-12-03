/** PWA gateway command/event transport. */

import type { GatewayCommandInvocation, GatewayCommandRequest, GatewayCommandResult, GatewayServerEvent } from '@she/protocol'
import { GATEWAY_PROTOCOL_VERSION } from '@she/protocol'
import { apiBase, getJson, getResult, localActionHeaders, mutateResult } from './http.js'
import type { ConnectorSetupDefaults } from '../connector-setup.js'

export const PWA_CONVERSATION_ID = 'pwa:local'

export async function sendTaskToShe(text: string): Promise<GatewayCommandResult> {
  const command: GatewayCommandInvocation = {
    kind: 'command',
    requestId: crypto.randomUUID(),
    actor: { id: 'pwa:local-user', kind: 'user' },
    conversation: { id: PWA_CONVERSATION_ID, kind: 'api' },
    workspaceKey: 'pwa',
    rawCommand: `/she submit ${text}`,
  }
  const body: GatewayCommandRequest = { protocolVersion: GATEWAY_PROTOCOL_VERSION, command }
  const response = await fetch(`${apiBase()}/v1/commands`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = await response.json() as { ok: boolean; value?: GatewayCommandResult; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `command failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function* subscribeGatewayEvents(signal?: AbortSignal): AsyncIterable<GatewayServerEvent> {
  const response = await fetch(`${apiBase()}/v1/events`, {
    headers: { accept: 'application/x-ndjson' },
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) throw new Error(`event stream HTTP ${response.status}: ${await response.text()}`)
  if (response.body === null) return
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line !== '') yield JSON.parse(line) as GatewayServerEvent
        newline = buffer.indexOf('\n')
      }
    }
    const tail = buffer.trim()
    if (tail !== '') yield JSON.parse(tail) as GatewayServerEvent
  } finally {
    reader.releaseLock()
  }
}


/** Conversation/user -> secretary agent routing configuration. */
export interface SecretaryRouteView {
  readonly id: string
  readonly connectorId?: string
  readonly channel?: string
  readonly externalUserId?: string
  readonly conversationKey?: string
  readonly workspaceKey?: string
  readonly agentId: string
  readonly enabled?: boolean
}

export interface SecretaryRoutesConfig {
  readonly schema: 1
  readonly defaultAgentId?: string
  readonly defaultWorkspaceKey?: string
  readonly routes: readonly SecretaryRouteView[]
}

export interface ConnectorInstanceView {
  readonly id: string
  readonly channel: string
  readonly label: string
  /** Dedicated SHE Agent bound to this connector. */
  readonly agentId?: string
  readonly statusEndpoint?: string
  readonly processMode?: 'companion-managed' | 'external'
  readonly envFile?: string
  readonly restartPolicy?: 'never' | 'on-failure'
  readonly restartDelayMs?: number
  readonly capabilities: readonly string[]
  readonly enabled: boolean
  readonly version?: string
  readonly updatedAt: number
}

export interface ConnectorRegistryView {
  readonly schema: 1
  readonly connectors: readonly ConnectorInstanceView[]
}


export interface FeishuConnectorEnvInput {
  readonly channel: 'feishu'
  readonly appId: string
  readonly appSecret: string
  readonly domain?: 'feishu' | 'lark'
  readonly requireMention?: boolean
  readonly allowedOpenIds?: string
  readonly allowedChatIds?: string
}

export interface DingTalkConnectorEnvInput {
  readonly channel: 'dingtalk'
  readonly clientId: string
  readonly clientSecret: string
  readonly robotCode?: string
  readonly instanceLabel?: string
  readonly requireMention?: boolean
  readonly allowedSenderIds?: string
  readonly allowedConversationIds?: string
}

export type ConnectorEnvInput = FeishuConnectorEnvInput | DingTalkConnectorEnvInput

export interface ConnectorEnvStatus {
  readonly path: string
  readonly exists: boolean
  readonly mode?: number
  readonly permissionsOk: boolean
  readonly channel?: 'feishu' | 'dingtalk' | null
  readonly connectorId?: string | null
  readonly healthPort?: number | null
  readonly credentialsConfigured?: boolean
  /** Feishu fields. */
  readonly appId?: string
  readonly appIdConfigured?: boolean
  readonly appSecretConfigured?: boolean
  readonly domain?: 'feishu' | 'lark'
  readonly allowedOpenIds?: string
  readonly allowedChatIds?: string
  /** DingTalk fields. */
  readonly clientId?: string
  readonly clientIdConfigured?: boolean
  readonly clientSecretConfigured?: boolean
  readonly robotCode?: string
  readonly robotCodeConfigured?: boolean
  readonly allowedSenderIds?: string
  readonly allowedConversationIds?: string
  readonly requireMention?: boolean
  readonly sheControlSocketConfigured?: boolean
  readonly sheTokenFileConfigured?: boolean
  readonly secretFields?: readonly string[]
}

export async function loadConnectorDefaults(channel: 'feishu' | 'dingtalk' = 'feishu', signal?: AbortSignal): Promise<ConnectorSetupDefaults> {
  const payload = await getJson<{ ok: boolean; value?: ConnectorSetupDefaults; error?: { message?: string } }>(`/api/connectors/defaults?channel=${encodeURIComponent(channel)}`, signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'connector defaults unavailable')
  return payload.value
}

export async function loadConnectorEnv(id: string, signal?: AbortSignal): Promise<ConnectorEnvStatus> {
  const payload = await getJson<{ ok: boolean; value?: ConnectorEnvStatus; error?: { message?: string } }>(`/api/connectors/${encodeURIComponent(id)}/env`, signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'connector env unavailable')
  return payload.value
}

export async function saveConnectorEnv(id: string, input: ConnectorEnvInput): Promise<ConnectorEnvStatus> {
  const response = await fetch(`${apiBase()}/api/connectors/${encodeURIComponent(id)}/env`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(input),
  })
  const payload = await response.json() as { ok: boolean; value?: ConnectorEnvStatus; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `connector env save failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function loadConnectors(signal?: AbortSignal): Promise<ConnectorRegistryView> {
  return await getResult<ConnectorRegistryView>('/v1/connectors', signal)
}

export interface ConnectorStatusView {
  readonly id: string
  readonly channel: string
  readonly label: string
  readonly enabled: boolean
  readonly configured: boolean
  readonly reachable: boolean
  readonly ready: boolean
  readonly httpStatus?: number
  readonly error?: string
  readonly connectorId?: string
  readonly version?: string
  readonly platformConnected?: boolean
  readonly platformReconnecting?: boolean
  readonly platformError?: { readonly code?: string; readonly message?: string; readonly remediation?: string }
  readonly transportConnected?: boolean
  readonly sheReachable?: boolean
  readonly sheConnected?: boolean
  readonly sheState?: string
  readonly sheProtocolVersion?: string
  readonly sheServerVersion?: string
  readonly sheError?: { readonly code?: string; readonly message?: string; readonly remediation?: string }
  readonly reconnecting?: boolean
  readonly processState?: string
  readonly lastEventAt?: number
  readonly startupFailure?: { readonly code?: string; readonly message?: string }
  readonly capabilities: readonly string[]
  readonly process?: ConnectorProcessView
}

export interface ConnectorProcessView {
  readonly id: string
  readonly running: boolean
  readonly pid: number | null
  readonly startedAt: number | null
  readonly lastExitCode: number | null
  readonly lastSignal: string | null
  readonly lastError: string | null
  readonly restartPolicy?: 'never' | 'on-failure'
  readonly restartScheduled?: boolean
  readonly logs: readonly { readonly at: number; readonly stream: string; readonly text: string }[]
}

export interface ConnectorStatusesView {
  readonly schema: 1
  readonly checkedAt: number
  readonly connectors: readonly ConnectorStatusView[]
}

export async function saveConnectors(input: ConnectorRegistryView): Promise<ConnectorRegistryView> {
  return await mutateResult<ConnectorRegistryView>('PUT', '/v1/connectors', input)
}

export async function startConnector(id: string): Promise<ConnectorProcessView> {
  const response = await fetch(`${apiBase()}/api/connectors/${encodeURIComponent(id)}/start`, {
    method: 'POST',
    headers: { accept: 'application/json', 'x-she-local-action': '1' },
  })
  const payload = await response.json() as { ok: boolean; value?: ConnectorProcessView; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? `connector start failed: HTTP ${response.status}`)
  return payload.value
}

export async function restartConnector(id: string): Promise<ConnectorProcessView> {
  const response = await fetch(`${apiBase()}/api/connectors/${encodeURIComponent(id)}/restart`, {
    method: 'POST',
    headers: { accept: 'application/json', 'x-she-local-action': '1' },
  })
  const payload = await response.json() as { ok: boolean; value?: ConnectorProcessView; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? `connector restart failed: HTTP ${response.status}`)
  return payload.value
}

export async function stopConnector(id: string): Promise<ConnectorProcessView> {
  const response = await fetch(`${apiBase()}/api/connectors/${encodeURIComponent(id)}/stop`, {
    method: 'POST',
    headers: { accept: 'application/json', 'x-she-local-action': '1' },
  })
  const payload = await response.json() as { ok: boolean; value?: ConnectorProcessView; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? `connector stop failed: HTTP ${response.status}`)
  return payload.value
}

export async function loadConnectorStatuses(signal?: AbortSignal): Promise<ConnectorStatusesView> {
  const response = await fetch(`${apiBase()}/api/connectors/status`, {
    headers: { accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  })
  const payload = await response.json() as { ok: boolean; value?: ConnectorStatusesView; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `connector status failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function loadSecretaryRoutes(signal?: AbortSignal): Promise<SecretaryRoutesConfig> {
  return await getResult<SecretaryRoutesConfig>('/v1/secretary-routes', signal)
}

export async function saveSecretaryRoutes(input: SecretaryRoutesConfig): Promise<SecretaryRoutesConfig> {
  return await mutateResult<SecretaryRoutesConfig>('PUT', '/v1/secretary-routes', input)
}
