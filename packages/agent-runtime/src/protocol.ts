/** SHE Agent Runtime WebService protocol v1: stable host <-> sandbox-sidecar contract. */

import type {
  AgentEvent,
  AgentInteractionAnswer,
  AgentModelOptionView,
  AgentModelRef,
  AgentSessionState,
  AttachmentRef,
  SheError,
  WorkspaceRef,
} from '@she/protocol'

export const SHE_AGENT_RUNTIME_PROTOCOL_VERSION = 'she-agent-runtime.v1' as const
export const SHE_AGENT_RUNTIME_NDJSON_CONTENT_TYPE = 'application/x-ndjson; charset=utf-8' as const

export type RuntimeCapability =
  | 'session.create'
  | 'session.resume'
  | 'session.dispose'
  | 'prompt.stream'
  | 'prompt.cancel'
  | 'prompt.concurrent'
  | 'events.live'
  | 'events.replay'
  | 'interaction.question'
  | 'interaction.permission'
  | 'tools.host-mediated'
  | 'models.list'
  | 'models.prompt-override'
  | 'workspace.attachments'
  /** Runtime supports per-session Agent composition presets (e.g. standard/minimal). */
  | 'session.agent-preset'

export interface RuntimeCapabilities {
  readonly protocolVersion: typeof SHE_AGENT_RUNTIME_PROTOCOL_VERSION
  readonly adapterId: string
  readonly displayName: string
  readonly runtimeVersion?: string
  readonly capabilities: readonly RuntimeCapability[]
}

export interface RuntimeHealth {
  readonly ok: boolean
  readonly adapterId: string
  readonly protocolVersion: typeof SHE_AGENT_RUNTIME_PROTOCOL_VERSION
  readonly version?: string
  readonly detail?: string
  readonly checkedAt: number
  /** Sidecar host-process id. Filled by RuntimeSidecarServer when omitted. */
  readonly pid?: number
  /** Opaque id for one sidecar process incarnation; changes on restart. */
  readonly instanceId?: string
  /** Sidecar process start timestamp (epoch ms). */
  readonly startedAt?: number
  /** Backend transport/child generation; changes when the ACP child restarts. */
  readonly transportGeneration?: number
}

export interface RuntimeSessionCreateRequest {
  readonly sessionKey: string
  readonly workspace: WorkspaceRef
  readonly model?: AgentModelRef
  /** Agent composition preset for the new session (runtime-specific). */
  readonly agentPreset?: string
  /**
   * Optional Team MCP tool allowlist computed by the host for this session.
   * Omitted preserves the legacy full tool surface.
   */
  readonly allowedTeamTools?: readonly string[]
  readonly metadata?: Readonly<Record<string, string>>
  readonly title?: string
}

export interface RuntimeSessionResumeRequest {
  /** Re-evaluated Team MCP tool allowlist for the resumed session. */
  readonly allowedTeamTools?: readonly string[]
}

export interface RuntimeSessionView {
  readonly sessionId: string
  readonly sessionKey: string
  readonly workspace: WorkspaceRef
  readonly state: AgentSessionState
  readonly createdAt: number
  readonly lastActivityAt?: number
  readonly detail?: string
  readonly model?: AgentModelRef
  /** Effective Agent composition preset for this session, when applicable. */
  readonly agentPreset?: string
}

export interface RuntimePromptRequest {
  readonly promptId: string
  readonly text: string
  readonly attachments?: readonly AttachmentRef[]
  readonly idempotencyKey?: string
  readonly metadata?: Readonly<Record<string, string>>
  readonly model?: AgentModelRef
}

export interface RuntimeCancelRequest {
  readonly reason?: string
}

export interface RuntimeInteractionReplyRequest {
  readonly answer: AgentInteractionAnswer
}

/** Host-mediated tool request emitted on the active prompt stream. */
export interface RuntimeToolRequest {
  readonly requestId: string
  readonly toolName: string
  readonly input: Readonly<Record<string, unknown>>
  readonly expiresAt: number
}

export type RuntimeToolReply =
  | { readonly ok: true; readonly result?: unknown }
  | { readonly ok: false; readonly error: SheError }

export type RuntimeStreamLine =
  | { readonly type: 'event'; readonly event: AgentEvent }
  | { readonly type: 'tool-request'; readonly request: RuntimeToolRequest }
  | { readonly type: 'end' }

export interface RuntimeEventSubscriptionLine {
  readonly type: 'event'
  readonly cursor?: string
  readonly event: AgentEvent
}

export interface RuntimeConformanceReport {
  readonly ok: boolean
  readonly checks: readonly RuntimeConformanceCheck[]
}

export interface RuntimeConformanceCheck {
  readonly id: string
  readonly ok: boolean
  readonly detail?: string
}
