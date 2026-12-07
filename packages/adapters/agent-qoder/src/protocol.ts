/** HTTP/NDJSON contract between the in-sandbox Qoder bridge and the SHE adapter. */

import type { AgentModelRef } from '@she/protocol'

export const QODER_BRIDGE_VERSION = '0.1.0'
/** Stable HTTP/NDJSON bridge contract. Bump major only for breaking changes. */
export const QODER_BRIDGE_PROTOCOL_VERSION = '1.0'

export interface QoderBridgeHealth {
  readonly ok: boolean
  readonly bridgeVersion: string
  readonly protocolVersion: string
  /** Capability names the host adapter can negotiate against. */
  readonly features: readonly string[]
  readonly sdkLoaded: boolean
  readonly sdkVersion?: string
  readonly qoderCliVersion?: string
  readonly detail?: string
  readonly checkedAt: number
}

export interface QoderBridgeSessionCreateRequest {
  /** Stable bridge/SHE session id. Reusing it allows resume after a bridge restart. */
  readonly sessionId?: string
  readonly sessionKey?: string
  readonly workspacePath?: string
  /** Agent-native model id passed through to qoderclicn. */
  readonly model?: string
  readonly permissionMode?: string
  readonly allowedTools?: readonly string[]
  /** Register the host-mediated SHE Team MCP tools for this session. */
  readonly teamTools?: boolean
  /** Ask qoderclicn to resume the same qoder session id when it is called again. */
  readonly resume?: boolean
}

export interface QoderBridgeSessionView {
  readonly sessionId: string
  readonly sessionKey: string
  readonly workspacePath: string
  readonly status: 'ready' | 'busy' | 'idle' | 'failed' | 'closed'
  readonly qoderSessionId?: string
  readonly createdAt: number
  readonly lastActivityAt?: number
  readonly detail?: string
  readonly messageCount?: number
}

export interface QoderBridgeRecordedMessage {
  readonly sequence: number
  readonly at: number
  readonly message: unknown
}

export interface QoderBridgeMessagesView {
  readonly sessionId: string
  readonly messages: readonly QoderBridgeRecordedMessage[]
  readonly lastSequence: number
}

export interface QoderBridgeModel {
  readonly id: string
  readonly name?: string
  readonly description?: string
}

export interface QoderBridgeModelsView {
  readonly models: readonly QoderBridgeModel[]
  readonly source: 'configured' | 'unsupported'
}

export interface QoderBridgePermissionRequest {
  readonly type: 'permission-request'
  readonly interactionId: string
  readonly toolName: string
  readonly input: Readonly<Record<string, unknown>>
  readonly toolUseId?: string
  readonly title?: string
  readonly displayName?: string
  readonly description?: string
  readonly blockedPath?: string
  readonly decisionReason?: string
  readonly permissionKind?: string
}

export interface QoderBridgeInteractionReply {
  readonly decision: 'allow' | 'deny'
  readonly message?: string
  /** Optional JSON object string used as updatedInput when allowing. */
  readonly input?: string
}

export interface QoderBridgePromptRequest {
  readonly promptId: string
  readonly text: string
  /** Optional agent-native model override for this prompt. */
  readonly model?: string
}

/** Host-mediated MCP tool request emitted on the active prompt stream. */
export interface QoderBridgeToolRequest {
  readonly type: 'tool-request'
  readonly requestId: string
  readonly toolName: string
  readonly input: Readonly<Record<string, unknown>>
  readonly expiresAt: number
}

export interface QoderBridgeToolReply {
  readonly ok: boolean
  readonly result?: unknown
  readonly error?: {
    readonly code: string
    readonly message: string
  }
}

/** NDJSON line emitted by `POST /v1/sessions/:id/prompt`. */
export type QoderBridgeStreamEvent =
  | { readonly type: 'sdk'; readonly message: unknown }
  | QoderBridgePermissionRequest
  | QoderBridgeToolRequest
  | { readonly type: 'bridge-error'; readonly message: string }
  | { readonly type: 'bridge-end' }

export interface QoderBridgeConfig {
  readonly baseUrl: string
  readonly fetchImpl?: typeof fetch
}

export type QoderBridgePromptEvent = QoderBridgeStreamEvent

export interface QoderBridgeSessionSpec {
  readonly adapterId: string
  readonly sessionKey: string
  readonly workspace: { readonly key: string; readonly path?: string }
  readonly model?: AgentModelRef
}
