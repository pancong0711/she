/** agent protocol v1: SHE control plane <-> agent adapters. */

import type {
  AttachmentRef,
  CapabilitySet,
  ExtensionBag,
  ProtocolHello,
  ProtocolVersion,
  ProtocolWelcome,
  SheError,
  WorkspaceRef,
} from './common.js'
import { AGENT_PROTOCOL_VERSION } from './common.js'

export type AgentProtocolVersion = typeof AGENT_PROTOCOL_VERSION

export type KnownAgentCapability =
  | 'agent.session.create'
  | 'agent.session.resume'
  | 'agent.session.dispose'
  | 'agent.prompt'
  | 'agent.cancel'
  | 'agent.event.stream'
  | 'agent.status'
  | 'agent.health'

export type AgentCapability = KnownAgentCapability | (string & {})

export interface AgentHello extends ProtocolHello {
  readonly protocolVersions: readonly [AgentProtocolVersion, ...ProtocolVersion[]]
}

export interface AgentWelcome extends ProtocolWelcome {
  readonly protocolVersion: AgentProtocolVersion
  readonly capabilities: CapabilitySet
}

export interface AgentModelRef {
  /** Credential/provider route selected in SHE. Optional for legacy adapters. */
  readonly routeId?: string
  readonly providerId: string
  readonly modelId: string
  readonly variant?: string
  readonly effort?: string
}

export interface AgentSessionSpec {
  readonly adapterId: string
  readonly sessionKey: string
  readonly workspace: WorkspaceRef
  readonly model?: AgentModelRef
  /**
   * Agent composition preset selected at session creation (e.g. `standard` or
   * `minimal` for dsh ACP). Fixed for the lifetime of the session; runtime
   * resume restores the recorded composition.
   */
  readonly agentPreset?: string
  /**
   * Optional host-computed Team MCP tool allowlist for this runtime session.
   * Omitted means legacy/unrestricted full tool surface.
   */
  readonly allowedTeamTools?: readonly string[]
  readonly metadata?: Readonly<Record<string, string>>
  readonly extensions?: ExtensionBag
}

/** Optional host hints when resuming an existing runtime session. */
export interface AgentSessionResumeSpec {
  /** Re-evaluated Team MCP tool allowlist for the resumed session. */
  readonly allowedTeamTools?: readonly string[]
}

export interface AgentSessionRef {
  readonly adapterId: string
  readonly sessionId: string
  readonly sessionKey: string
  readonly workspace: WorkspaceRef
  readonly createdAt: number
}

export type AgentSessionState = 'starting' | 'ready' | 'busy' | 'idle' | 'failed' | 'closed'

export interface AgentSessionStatus {
  readonly sessionId: string
  readonly state: AgentSessionState
  readonly lastActivityAt?: number
  readonly detail?: string
  readonly extensions?: ExtensionBag
}

export interface AgentPromptRequest {
  readonly promptId: string
  readonly sessionId: string
  readonly text: string
  readonly attachments?: readonly AttachmentRef[]
  readonly idempotencyKey?: string
  /** Optional model override applied before this turn starts. */
  readonly model?: AgentModelRef
  /** Adapter-defined scalar metadata (for example `reportPath`). */
  readonly metadata?: Readonly<Record<string, string>>
  readonly signal?: AbortSignal
  readonly extensions?: ExtensionBag
}

export type AgentEventKind = 'text-delta' | 'reasoning-delta' | 'tool-call' | 'interaction-request' | 'permission-request' | 'usage' | 'task-report' | 'turn-end' | 'error'

export interface AgentTextDeltaEvent {
  readonly kind: 'text-delta'
  readonly text: string
  readonly messageId?: string
}

export interface AgentReasoningDeltaEvent {
  readonly kind: 'reasoning-delta'
  readonly text: string
}

export interface AgentToolCallEvent {
  readonly kind: 'tool-call'
  readonly toolName: string
  readonly status: 'started' | 'completed' | 'failed'
  readonly detail?: string
  /** Stable host/runtime tool-call identity used to merge update events. */
  readonly toolCallId?: string
  /** First-seen timestamp for the logical call. */
  readonly startedAt?: number
  /** Terminal timestamp; absent while still running. */
  readonly endedAt?: number
  /** Host-computed or runtime-reported elapsed duration. */
  readonly durationMs?: number
}

export interface AgentInteractionOption {
  readonly value: string
  readonly label: string
  readonly description?: string
}

export interface AgentInteractionField {
  readonly key: string
  readonly title: string
  readonly description?: string
  readonly type: 'text' | 'select' | 'multiselect'
  readonly required?: boolean
  readonly options?: readonly AgentInteractionOption[]
}

/** Agent asks the human for input while the turn remains active. */
export interface AgentInteractionRequestEvent {
  readonly kind: 'interaction-request'
  readonly interactionId: string
  readonly title: string
  readonly body?: string
  readonly fields: readonly AgentInteractionField[]
}

export type AgentInteractionAnswer = Readonly<Record<string, string | readonly string[]>>

export type AgentPermissionOptionEffect = 'approve' | 'reject' | 'cancel' | 'unknown'
export type AgentPermissionOptionScope = 'once' | 'session'

export interface AgentPermissionOption {
  readonly optionId: string
  readonly effect: AgentPermissionOptionEffect
  readonly scope: AgentPermissionOptionScope
  readonly label: string
}

export type AgentPermissionActionKind =
  | 'shell'
  | 'file-read'
  | 'file-write'
  | 'network'
  | 'mcp-tool'
  | 'unknown'

export interface AgentPermissionAction {
  readonly kind: AgentPermissionActionKind
  readonly toolName: string
  readonly command?: string
  readonly path?: string
  readonly hosts?: readonly string[]
  readonly detail?: string
  /** Host-mediated MCP server identity, when the runtime exposes it. */
  readonly mcpServer?: string
  /** Upstream MCP tool name inside `mcpServer`, when known. */
  readonly mcpTool?: string
}

/**
 * Adapter-originated structured tool-permission request. Control-plane adds
 * task/topic/team/agent/session context; adapters must not send a generic
 * interaction-request for permission decisions.
 */
export interface AgentPermissionRequestEvent {
  readonly kind: 'permission-request'
  /** Stable upstream permission request id used for runtime reply. */
  readonly requestId: string
  readonly toolName: string
  readonly toolKind?: string
  readonly runtimeId?: string
  readonly action?: AgentPermissionAction
  readonly options: readonly AgentPermissionOption[]
  readonly rawInputDigest?: string
}

/** Adapter-originated intermediate task report for the owning secretary. */
export interface AgentTaskReportEvent {
  readonly kind: 'task-report'
  readonly reportKind: 'progress' | 'input-required' | 'blocked'
  readonly summary: string
  /** Stable id supplied by the adapter when one report is retried. */
  readonly reportId?: string
}

export interface AgentUsageEvent {
  readonly kind: 'usage'
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly totalTokens?: number
}

export interface AgentTurnEndEvent {
  readonly kind: 'turn-end'
  readonly reason: 'completed' | 'cancelled' | 'error' | 'max-tokens'
  readonly detail?: string
}

export interface AgentErrorEvent {
  readonly kind: 'error'
  readonly error: SheError
}

export type AgentEvent =
  | AgentTextDeltaEvent
  | AgentReasoningDeltaEvent
  | AgentToolCallEvent
  | AgentInteractionRequestEvent
  | AgentPermissionRequestEvent
  | AgentUsageEvent
  | AgentTaskReportEvent
  | AgentTurnEndEvent
  | AgentErrorEvent

export interface AgentEventEnvelope {
  readonly eventId: string
  readonly sessionId: string
  readonly sequence: number
  readonly emittedAt: number
  readonly event: AgentEvent
  readonly extensions?: ExtensionBag
}

export interface AgentHealth {
  readonly adapterId: string
  readonly ok: boolean
  readonly version?: string
  readonly detail?: string
  readonly checkedAt: number
  /** Runtime sidecar process identity; absent for in-process/host adapters. */
  readonly pid?: number
  /** Opaque per-sidecar-process id; changes whenever the sidecar restarts. */
  readonly instanceId?: string
  /** Sidecar process start epoch (ms), when known. */
  readonly startedAt?: number
  /** Backend child/transport generation; changes when the harness child restarts. */
  readonly transportGeneration?: number
}

export interface WorkspaceAccessView {
  readonly key: string
  readonly path: string
  readonly realPath?: string
  readonly source: string
  readonly exists: boolean
  readonly isDirectory: boolean
  readonly readable: boolean
  readonly writable: boolean
  readonly executable: boolean
  readonly readOnly: boolean
  /** A leaf workspace must not be a filesystem root or the user home itself. */
  readonly leafAuthorized: boolean
  readonly warnings: readonly string[]
}

export interface AgentRuntimeStatus {
  readonly configured: boolean
  readonly adapterId: string
  readonly displayName: string
  readonly url: string
  readonly username: string
  /** File path only. Credential contents are never returned. */
  readonly credentialFile: string
  readonly model?: AgentModelRef
  readonly health: AgentHealth
  readonly workspace: WorkspaceAccessView
}

export interface AgentAdapterDescriptor {
  readonly adapterId: string
  readonly displayName: string
  readonly version: string
  readonly capabilities: CapabilitySet
  readonly extensions?: ExtensionBag
}

export interface AgentApi {
  hello(hello: AgentHello): Promise<AgentWelcome>
  createSession(spec: AgentSessionSpec): Promise<AgentSessionRef>
  resumeSession(sessionId: string, spec?: AgentSessionResumeSpec): Promise<AgentSessionRef>
  prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope>
  cancel(sessionId: string, reason?: string): Promise<void>
  status(sessionId: string): Promise<AgentSessionStatus>
  dispose(sessionId: string): Promise<void>
  health(): Promise<AgentHealth>
}
