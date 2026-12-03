/** PWA gateway command/event transport. */

import type { GatewayCommandInvocation, GatewayCommandRequest, GatewayCommandResult, GatewayServerEvent } from '@she/protocol'
import { GATEWAY_PROTOCOL_VERSION } from '@she/protocol'
import { apiBase, getResult, mutateResult } from './http.js'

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
  readonly sheConnected?: boolean
  readonly reconnecting?: boolean
  readonly processState?: string
  readonly lastEventAt?: number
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
