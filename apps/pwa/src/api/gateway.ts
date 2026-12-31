/** PWA gateway command/event transport. */

import type {
  ConnectorInstanceView,
  ConnectorRegistryView,
  GatewayCommandInvocation,
  GatewayCommandRequest,
  GatewayCommandResult,
  GatewayServerEvent,
} from '@she/protocol'
export type { ConnectorInstanceView, ConnectorRegistryView } from '@she/protocol'
import { GATEWAY_PROTOCOL_VERSION } from '@she/protocol'
import { apiBase, getJson, getResult, localActionHeaders, mutateResult } from './http.js'
import type { ConnectorSetupDefaults } from '../connector-setup.js'
import { startJob, type JobSummary } from './jobs.js'

export const PWA_CONVERSATION_ID = 'pwa:local'

export async function sendTaskToShe(text: string): Promise<GatewayCommandResult> {
  const command: GatewayCommandInvocation = {
    kind: 'command',
    requestId: crypto.randomUUID(),
    actor: { id: 'pwa:local-user', kind: 'user' },
    conversation: { id: PWA_CONVERSATION_ID, kind: 'api' },
    workspaceKey: 'pwa',
    rawCommand: `/submit ${text}`,
  }
  const body: GatewayCommandRequest = { protocolVersion: GATEWAY_PROTOCOL_VERSION, command }
  const response = await fetch(`${apiBase()}/v1/commands`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(body),
  })
  const payload = await response.json() as { ok: boolean; value?: GatewayCommandResult; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `command failed: HTTP ${response.status}`)
  }
  return payload.value
}

const EVENT_CURSOR_KEY = 'she.gateway.events.cursor'

function readEventCursor(): string | undefined {
  try {
    const value = localStorage.getItem(EVENT_CURSOR_KEY)?.trim()
    return value === undefined || value === '' ? undefined : value
  } catch {
    return undefined
  }
}

function writeEventCursor(cursor: string): void {
  try {
    localStorage.setItem(EVENT_CURSOR_KEY, cursor)
  } catch {
    // Private browsing/storage failures must not break live events.
  }
}

function clearEventCursor(): void {
  try {
    localStorage.removeItem(EVENT_CURSOR_KEY)
  } catch {
    // ignore
  }
}

export interface GatewayEventSubscriptionOptions {
  readonly cursor?: string
  /** Used when no cursor has been persisted yet. */
  readonly tail?: 'latest' | 'earliest'
}

export async function* subscribeGatewayEvents(
  signal?: AbortSignal,
  options: GatewayEventSubscriptionOptions = {},
): AsyncIterable<GatewayServerEvent> {
  let cursor = options.cursor ?? readEventCursor()
  let retriedExpiredCursor = false
  while (true) {
    const query = new URLSearchParams()
    if (cursor !== undefined) query.set('cursor', cursor)
    else query.set('tail', options.tail ?? 'latest')
    const response = await fetch(`${apiBase()}/v1/events?${query.toString()}`, {
      headers: { accept: 'application/x-ndjson' },
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) {
      const detail = await response.text()
      if (response.status === 409 && cursor !== undefined && !retriedExpiredCursor) {
        // The replay window moved while the PWA was closed: drop the stale
        // cursor and rejoin at the live tail instead of replaying stale deltas.
        clearEventCursor()
        cursor = undefined
        retriedExpiredCursor = true
        continue
      }
      throw new Error(`event stream HTTP ${response.status}: ${detail}`)
    }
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
          if (line !== '') {
            const event = JSON.parse(line) as GatewayServerEvent
            if (event.type === 'task' || event.type === 'approval') {
              cursor = event.event.cursor
              writeEventCursor(event.event.cursor)
            }
            yield event
          }
          newline = buffer.indexOf('\n')
        }
      }
      const tailLine = buffer.trim()
      if (tailLine !== '') yield JSON.parse(tailLine) as GatewayServerEvent
    } finally {
      reader.releaseLock()
    }
    return
  }
}




export type TaskProgressMode = 'collapse' | 'compact' | 'verbose'
export type WorkerTaskDisplay = 'summary-only' | 'visible'

export interface FeishuConnectorEnvInput {
  readonly channel: 'feishu'
  readonly appId: string
  readonly appSecret: string
  readonly domain?: 'feishu' | 'lark'
  readonly requireMention?: boolean
  readonly progressMode?: TaskProgressMode
  readonly workerTaskDisplay?: WorkerTaskDisplay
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
  readonly progressMode?: TaskProgressMode
  readonly workerTaskDisplay?: WorkerTaskDisplay
  readonly allowedSenderIds?: string
  readonly allowedConversationIds?: string
}

export interface DwsConnectorEnvInput {
  readonly channel: 'dws'
  readonly clientId: string
  readonly clientSecret: string
  readonly unifiedAppId?: string
  readonly allowedUsers?: string
  readonly allowedGroups?: string
  readonly actorId?: string
  readonly conversationKey?: string
  readonly compactTimeoutMs?: string
}

export type ConnectorEnvInput = FeishuConnectorEnvInput | DingTalkConnectorEnvInput | DwsConnectorEnvInput

export interface ConnectorEnvStatus {
  readonly path: string
  readonly exists: boolean
  readonly mode?: number
  readonly permissionsOk: boolean
  readonly channel?: 'feishu' | 'dingtalk' | 'dws' | null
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
  /** DingTalk (dws) fields. */
  readonly unifiedAppId?: string
  readonly unifiedAppIdConfigured?: boolean
  readonly allowedUsers?: string
  readonly allowedGroups?: string
  readonly actorId?: string
  readonly conversationKey?: string
  readonly compactTimeoutMs?: number | null
  readonly progressMode?: TaskProgressMode
  readonly workerTaskDisplay?: WorkerTaskDisplay
  readonly requireMention?: boolean
  readonly sheControlSocketConfigured?: boolean
  readonly sheTokenFileConfigured?: boolean
  readonly secretFields?: readonly string[]
}

export async function loadConnectorDefaults(channel: 'feishu' | 'dingtalk' | 'dws' = 'feishu', signal?: AbortSignal): Promise<ConnectorSetupDefaults> {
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
  /** DingTalk (dws) daemon health (`dws dev connect status --json`). */
  readonly dwsState?: string
  readonly dwsPid?: number | null
  readonly dwsSupervised?: boolean
  readonly dwsDetail?: string
  readonly dwsLastError?: string
  readonly dwsError?: string
  readonly dwsUptimeSec?: number | null
  readonly dwsConnectedAgoSec?: number | null
  readonly dwsLastPushAgoSec?: number | null
  readonly dwsLastReplyAgoSec?: number | null
  readonly dwsLogPath?: string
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
    headers: localActionHeaders(),
  })
  const payload = await response.json() as { ok: boolean; value?: ConnectorProcessView; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? `connector start failed: HTTP ${response.status}`)
  return payload.value
}

export async function restartConnector(id: string): Promise<ConnectorProcessView> {
  const response = await fetch(`${apiBase()}/api/connectors/${encodeURIComponent(id)}/restart`, {
    method: 'POST',
    headers: localActionHeaders(),
  })
  const payload = await response.json() as { ok: boolean; value?: ConnectorProcessView; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? `connector restart failed: HTTP ${response.status}`)
  return payload.value
}

export async function stopConnector(id: string): Promise<ConnectorProcessView> {
  const response = await fetch(`${apiBase()}/api/connectors/${encodeURIComponent(id)}/stop`, {
    method: 'POST',
    headers: localActionHeaders(),
  })
  const payload = await response.json() as { ok: boolean; value?: ConnectorProcessView; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? `connector stop failed: HTTP ${response.status}`)
  return payload.value
}

export interface DwsCliStatus {
  readonly installed: boolean
  readonly command: string | null
  readonly version: string | null
  readonly targetVersion?: string
  readonly installRoot?: string
  readonly managed?: boolean
  readonly needsUpdate?: boolean
  readonly error: string
  readonly installHint: string
}

export async function loadDwsCliStatus(signal?: AbortSignal): Promise<DwsCliStatus> {
  return await getResult<DwsCliStatus>('/api/dws/status', signal)
}

/** Install/update the pinned host-side dws CLI through the companion job runner. */
export async function installDwsCli(version?: string): Promise<JobSummary> {
  return await startJob('dws-cli-install', version === undefined || version.trim() === '' ? {} : { version: version.trim() })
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
