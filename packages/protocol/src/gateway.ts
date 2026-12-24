/** gateway protocol v1: channel adapters <-> SHE control plane. */

import type {
  ArtifactRef,
  AttachmentRef,
  CapabilitySet,
  ConversationRef,
  ExtensionBag,
  ProtocolHello,
  ProtocolVersion,
  ProtocolWelcome,
  ReplyContext,
  RequestMeta,
  SheError,
} from './common.js'
import { GATEWAY_PROTOCOL_VERSION } from './common.js'
import type { AnyApprovalView, ApprovalDecisionView, ApprovalKindView, ApprovalPrincipalView } from './approval.js'
import type { TaskTerminalEnvelope } from './task-terminal.js'

export type GatewayProtocolVersion = typeof GATEWAY_PROTOCOL_VERSION

/** Canonical channel capability names for gateway.v1. Never rename existing names. */
export const CHANNEL_CAPABILITIES_V1 = [
  'text.inbound',
  'text.outbound',
  'markdown.outbound',
  'stream.outbound',
  'card.outbound',
  'form.outbound',
  'selector.outbound',
  'approval.interactive',
  'file.inbound',
  'file.outbound',
  'thread.reply',
  'mention',
  'reaction',
] as const

export type ChannelCapabilityV1 = (typeof CHANNEL_CAPABILITIES_V1)[number]
export type KnownGatewayCapability = ChannelCapabilityV1

export type GatewayCapability = KnownGatewayCapability | (string & {})

export interface GatewayHello extends ProtocolHello {
  readonly protocolVersions: readonly [GatewayProtocolVersion, ...ProtocolVersion[]]
}


export interface GatewayWelcome extends ProtocolWelcome {
  readonly protocolVersion: GatewayProtocolVersion
  readonly capabilities: CapabilitySet
}

export type InteractionValue = string | number | boolean | readonly string[]

export interface GatewayMessageEvent extends RequestMeta {
  readonly kind: 'message'
  readonly text: string
  /**
   * Stable SHE connector instance ID. It disambiguates platform-scoped actor
   * and conversation IDs across multiple apps/bots of the same channel.
   */
  readonly connectorId?: string
  readonly workspaceKey?: string
  readonly attachments?: readonly AttachmentRef[]
}

export interface GatewayCommandInvocation extends RequestMeta {
  readonly kind: 'command'
  /** Full command text, e.g. `/she sandbox list`. */
  readonly rawCommand: string
  /** Stable SHE connector instance ID, see GatewayMessageEvent.connectorId. */
  readonly connectorId?: string
  readonly workspaceKey?: string
  readonly attachments?: readonly AttachmentRef[]
}

export interface GatewayInteractionResponse extends RequestMeta {
  readonly kind: 'interaction'
  readonly interactionId: string
  readonly values: Readonly<Record<string, InteractionValue>>
}

export type GatewayInboundEvent =
  | GatewayMessageEvent
  | GatewayCommandInvocation
  | GatewayInteractionResponse

export interface RenderTarget {
  readonly conversation: ConversationRef
  readonly replyTo?: ReplyContext
}

/** Request wrapper for an ordinary inbound message (no command semantics). */
export interface GatewayMessageRequest {
  readonly protocolVersion: GatewayProtocolVersion
  readonly message: GatewayMessageEvent
}

/**
 * Acknowledgement for an ordinary inbound message.
 *
 * A message is asynchronous: SHE returns once the task has been accepted and
 * emits further output through the event stream. The optional task/topic ids
 * let channel adapters correlate later task events with the original render
 * target, without owning any SHE business routing state.
 */
export interface GatewayMessageResult {
  readonly accepted: boolean
  readonly requestId: string
  readonly taskId?: string
  readonly topicId?: string
  /**
   * Principal-scoped conversation key persisted as the task origin. Channel
   * adapters may use it to correlate later task/approval events with the
   * original render target without falling back to the shared Topic label.
   */
  readonly conversationKey?: string
}

/**
 * Result of uploading one inbound attachment to the control plane before a
 * gateway message references it. The returned ref is server-owned metadata;
 * callers must pass it back unchanged in `GatewayMessageEvent.attachments`
 * (or `GatewayCommandInvocation.attachments`).
 */
export interface GatewayAttachmentUploadResult {
  readonly attachment: AttachmentRef
}

export interface RenderIntentBase {
  /** Stable identifier for one logical render target/stream. */
  readonly renderId: string
  readonly sequence: number
  readonly final?: boolean
  readonly extensions?: ExtensionBag
}

export interface TextRenderIntent extends RenderIntentBase {
  readonly kind: 'text'
  readonly format: 'plain' | 'markdown'
  readonly text: string
}

export interface ProgressRenderIntent extends RenderIntentBase {
  readonly kind: 'progress'
  readonly stage: string
  readonly label?: string
  readonly detail?: string
  readonly done?: boolean
}

export interface StatusRenderIntent extends RenderIntentBase {
  readonly kind: 'status'
  readonly status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'attention'
  readonly label: string
  readonly detail?: string
}

export interface FormOption {
  readonly value: string
  readonly label: string
  readonly description?: string
}

export type FormField =
  | {
      readonly type: 'text'
      readonly id: string
      readonly label: string
      readonly required?: boolean
      readonly placeholder?: string
      readonly defaultValue?: string
    }
  | {
      readonly type: 'select'
      readonly id: string
      readonly label: string
      readonly required?: boolean
      readonly multiple?: boolean
      readonly options: readonly FormOption[]
    }

export interface FormRenderIntent extends RenderIntentBase {
  readonly kind: 'form'
  readonly interactionId: string
  readonly title: string
  readonly description?: string
  readonly fields: readonly FormField[]
  readonly submitLabel?: string
}

export interface ApprovalRenderIntent extends RenderIntentBase {
  readonly kind: 'approval'
  readonly interactionId: string
  readonly title: string
  readonly body?: string
  readonly approveLabel?: string
  readonly denyLabel?: string
  readonly timeoutMs?: number
}

export interface FileRenderIntent extends RenderIntentBase {
  readonly kind: 'file'
  readonly artifact: ArtifactRef
  readonly caption?: string
  /** Channel policy decides how approval is presented. */
  readonly approval?: 'channel-policy' | 'always' | 'never'
}

export interface CardTextBlock {
  readonly type: 'text'
  readonly text: string
  readonly format?: 'plain' | 'markdown'
}

export interface CardField {
  readonly label: string
  readonly value: string
}

export interface CardFieldsBlock {
  readonly type: 'fields'
  readonly fields: readonly CardField[]
}

export interface CardListItem {
  readonly id: string
  readonly primary: string
  readonly secondary?: string
  readonly selected?: boolean
}

export interface CardListBlock {
  readonly type: 'list'
  readonly items: readonly CardListItem[]
}

export interface CardDividerBlock {
  readonly type: 'divider'
}

export type CardBlock = CardTextBlock | CardFieldsBlock | CardListBlock | CardDividerBlock

export interface CardAction {
  readonly id: string
  readonly label: string
  readonly style?: 'default' | 'primary' | 'danger'
  readonly interactionId?: string
  readonly value?: string
}

/**
 * Platform-neutral semantic card. Gateway adapters decide how to render this
 * into Feishu/Lark card JSON or another platform's native widget.
 */
export interface CardRenderIntent extends RenderIntentBase {
  readonly kind: 'card'
  readonly title?: string
  readonly subtitle?: string
  readonly blocks: readonly CardBlock[]
  readonly actions?: readonly CardAction[]
}

export type RenderIntent =
  | TextRenderIntent
  | ProgressRenderIntent
  | StatusRenderIntent
  | FormRenderIntent
  | ApprovalRenderIntent
  | FileRenderIntent
  | CardRenderIntent

/**
 * Machine-readable task progress stages emitted by SHE gateway.v1.
 *
 * `task.accepted` is a separate event and is not a progress stage. Connectors
 * must tolerate unknown future stage strings, but the human-readable labels
 * and visual mapping are connector-local.
 */
export const GATEWAY_TASK_PROGRESS_STAGES_V1 = [
  'queued',
  'dispatching',
  'submitted',
  'running',
] as const

export type GatewayTaskProgressStageV1 = (typeof GATEWAY_TASK_PROGRESS_STAGES_V1)[number]

export type GatewayArtifactKind = 'report' | 'output' | 'diff'

/** How a connector should handle an artifact by default. */
export type ArtifactDeliveryView = 'auto' | 'on-demand' | 'inline'

/**
 * Artifact metadata exposed to gateways. Fields beyond the base ArtifactRef are
 * additive and optional so older adapters remain compatible.
 */
export interface GatewayArtifactRef extends ArtifactRef {
  readonly kind?: GatewayArtifactKind
  /** Optional user-facing caption; gateways own final platform formatting. */
  readonly caption?: string
  /** True when the artifact belongs to the task's final output. */
  readonly final?: boolean
  /** Default delivery policy. `on-demand` artifacts are not auto-pushed as chat messages. */
  readonly delivery?: ArtifactDeliveryView
}

/**
 * Explicit outcome for the backward-compatible `task.failed` envelope.
 * Omitted `outcome` means `failed`.
 */
export type GatewayTaskFailureOutcome = 'failed' | 'cancelled' | 'interrupted' | 'needs_attention'

export interface GatewayTaskEventBase {
  readonly eventId: string
  readonly sequence: number
  readonly cursor: string
  readonly emittedAt: number
  readonly taskId: string
  /** Host-owned task title, used for terminal headers and progress cards. */
  readonly title?: string
  /** Monotonic host task sequence; display form `#<seq>`. */
  readonly seq?: number
  /** Parent/root task identity for delegated task trees. */
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  /** Agent-visible shared result path for delegated tasks. */
  readonly resultPath?: string
  /** Agent that produced this event and its role in the task tree. */
  readonly sourceAgentId?: string
  readonly sourceAgentRole?: 'coordinator' | 'worker'
  /** Optional Topic label; Topic is only a tag. */
  readonly topicId?: string
  /** Hard project/file scope. */
  readonly workspaceId?: string
  /** Optional Team collaboration scope for delegated tasks. */
  readonly teamGroupId?: string
  /** Delivery scope metadata, when the host can resolve it. */
  readonly connectorId?: string
  readonly principalId?: string
  readonly conversationKey?: string
  /** SHE AgentSession that owns this task when known. */
  readonly agentSessionId?: string
  readonly extensions?: ExtensionBag
}

export interface GatewayTaskAcceptedEvent extends GatewayTaskEventBase {
  readonly type: 'task.accepted'
  readonly taskRef: string
  readonly queuePosition: number
}

export interface GatewayTaskProgressEvent extends GatewayTaskEventBase {
  readonly type: 'task.progress'
  /** Known v1 stages are exported as GATEWAY_TASK_PROGRESS_STAGES_V1. */
  readonly stage: GatewayTaskProgressStageV1 | (string & {})
  readonly label?: string
  readonly detail?: string
}

export interface GatewayAgentDeltaEvent extends GatewayTaskEventBase {
  readonly type: 'agent.delta'
  readonly text: string
  readonly channel: 'text' | 'reasoning'
}

export interface GatewayToolCallEvent extends GatewayTaskEventBase {
  readonly type: 'tool.call'
  readonly toolName: string
  readonly status: 'started' | 'completed' | 'failed'
  readonly detail?: string
  readonly toolCallId?: string
  readonly startedAt?: number
  readonly endedAt?: number
  readonly durationMs?: number
}

export interface GatewayUserMessageEvent extends GatewayTaskEventBase {
  readonly type: 'user.message'
  readonly text: string
}

export interface GatewayAgentInteractionEvent extends GatewayTaskEventBase {
  readonly type: 'interaction.requested'
  readonly interactionId: string
  readonly title: string
  readonly body?: string
  readonly fields: readonly import('./agent.js').AgentInteractionField[]
}

export interface GatewayApprovalRequestedEvent extends GatewayTaskEventBase {
  readonly type: 'approval.requested'
  /** Backward-compatible alias for approval.approvalId. */
  readonly interactionId: string
  readonly title: string
  readonly body?: string
  /** Additive approval-aware fields; legacy connectors may ignore them. */
  readonly approvalKind?: ApprovalKindView
  readonly approval?: AnyApprovalView
}

export interface GatewayApprovalResolvedEvent extends GatewayTaskEventBase {
  readonly type: 'approval.resolved'
  readonly approvalId: string
  readonly approvalKind: ApprovalKindView
  readonly decision: ApprovalDecisionView
  readonly resolvedBy: ApprovalPrincipalView
  readonly resolvedAt: number
  readonly reason?: string
  /** Optional full approval projection for card refresh and audit display. */
  readonly approval?: AnyApprovalView
}

export interface GatewayArtifactCreatedEvent extends GatewayTaskEventBase {
  readonly type: 'artifact.created'
  readonly artifact: GatewayArtifactRef
}

export interface GatewayTaskCompletedEvent extends GatewayTaskEventBase {
  readonly type: 'task.completed'
  readonly summary?: string
  /** Host-built terminal envelope; connectors may render it directly. */
  readonly terminalEnvelope?: TaskTerminalEnvelope
}

export interface GatewayTaskFailedEvent extends GatewayTaskEventBase {
  readonly type: 'task.failed'
  /**
   * Explicit lifecycle outcome. Omitted means `failed`.
   * `needs_attention` is not terminal: the task may resume after clarification.
   */
  readonly outcome?: GatewayTaskFailureOutcome
  /**
   * Whether this outcome ends the current task lifecycle. Omitted means
   * `outcome !== 'needs_attention'`.
   */
  readonly terminal?: boolean
  /** Host-built terminal envelope; connectors may render it directly. */
  readonly terminalEnvelope?: TaskTerminalEnvelope
  readonly error: SheError
}

export type GatewayTaskEvent =
  | GatewayTaskAcceptedEvent
  | GatewayTaskProgressEvent
  | GatewayAgentDeltaEvent
  | GatewayToolCallEvent
  | GatewayUserMessageEvent
  | GatewayAgentInteractionEvent
  | GatewayApprovalRequestedEvent
  | GatewayApprovalResolvedEvent
  | GatewayArtifactCreatedEvent
  | GatewayTaskCompletedEvent
  | GatewayTaskFailedEvent

export interface GatewayApprovalEventBase {
  readonly eventId: string
  readonly sequence: number
  readonly cursor: string
  readonly emittedAt: number
  readonly approvalId: string
  readonly approvalKind: ApprovalKindView
  readonly taskId?: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentSessionId?: string
  /** Delivery scope metadata, when the host can resolve it. */
  readonly connectorId?: string
  readonly principalId?: string
  readonly conversationKey?: string
}

export type GatewayApprovalEvent =
  | (GatewayApprovalEventBase & {
      readonly type: 'approval.requested' | 'approval.evaluated'
      readonly approval: AnyApprovalView
    })
  | (GatewayApprovalEventBase & {
      readonly type: 'approval.resolved'
      readonly approval: AnyApprovalView
      readonly decision: ApprovalDecisionView
    })
  | (GatewayApprovalEventBase & {
      readonly type: 'approval.cancelled' | 'approval.expired' | 'approval.reply_failed'
      readonly approval: AnyApprovalView
    })

/** Top-level approval stream item, independent of task lifecycle. */
export interface GatewayApprovalServerEvent {
  readonly type: 'approval'
  readonly event: GatewayApprovalEvent
}

export interface RenderServerEvent {
  readonly type: 'render'
  readonly target: RenderTarget
  readonly render: RenderIntent
}

export interface TaskServerEvent {
  readonly type: 'task'
  readonly event: GatewayTaskEvent
}

export interface HeartbeatServerEvent {
  readonly type: 'heartbeat'
  readonly at: number
}

export type GatewayServerEvent = RenderServerEvent | TaskServerEvent | GatewayApprovalServerEvent | HeartbeatServerEvent

export interface GatewayApi {
  hello(hello: GatewayHello): Promise<GatewayWelcome>
  invoke(event: GatewayInboundEvent): Promise<void>
  message?(message: GatewayMessageEvent): Promise<GatewayMessageResult>
  subscribe(input: { readonly cursor?: string; readonly signal?: AbortSignal }): AsyncIterable<GatewayServerEvent>
}

export interface GatewayWorkerHealth {
  readonly enabled: boolean
  readonly state: 'disabled' | 'idle' | 'running' | 'stopped' | 'error'
  readonly lastTaskId?: string
  readonly lastError?: string
  readonly updatedAt: number
}

export interface GatewaySchedulerHealth {
  readonly enabled: boolean
  readonly leader: boolean
  readonly ownerId?: string
  readonly lastTickAt?: number
  readonly lastError?: string
  readonly updatedAt: number
}

export interface GatewayHealth {
  readonly status: 'ok' | 'degraded'
  readonly service: 'she-control-plane'
  readonly version: string
  readonly protocolVersion: GatewayProtocolVersion
  readonly capabilities: CapabilitySet
  readonly checkedAt: number
  readonly worker?: GatewayWorkerHealth
  readonly scheduler?: GatewaySchedulerHealth
}

export interface GatewayCommandRequest {
  readonly protocolVersion: GatewayProtocolVersion
  readonly command: GatewayCommandInvocation
}

export interface GatewayCommandOutput {
  readonly renderIntents: readonly RenderIntent[]
}

export interface GatewayCommandResult {
  readonly accepted: boolean
  readonly requestId: string
  readonly taskId?: string
  readonly topicId?: string
  /** Immediate semantic output for read-only commands; write commands use the event stream. */
  readonly commandResult?: GatewayCommandOutput
}

export interface GatewayInteractionRequest {
  readonly protocolVersion: GatewayProtocolVersion
  readonly interaction: GatewayInteractionResponse
}

export interface GatewayInteractionResult {
  readonly accepted: boolean
  readonly interactionId: string
  readonly commandResult?: GatewayCommandOutput
}

export interface GatewayTaskSnapshot {
  readonly taskId: string
  /** Optional human-readable task title for UI/notification headers. */
  readonly title?: string
  /** Optional Topic label; absent when the task is workspace-scoped only. */
  readonly topicId?: string
  /** Hard project/file scope; absent on legacy rows before backfill. */
  readonly workspaceId?: string
  /** Explicit Workspace write intent; omitted means workspace-root compatibility. */
  readonly workspaceWriteIntent?: 'workspace-root' | 'personal-shared-folder'
  readonly seq: number
  readonly status: string
  readonly priority: string
  readonly risk: string
  readonly excerpt: string
  readonly attachments?: readonly AttachmentRef[]
  readonly agentSessionId?: string
  readonly agentId?: string
  /** Host-owned shared-folder result path for delegated tasks. */
  readonly resultPath?: string
  readonly sandboxName?: string
  readonly scheduleId?: string
  readonly parentTaskId?: string
  /** Root task of this task tree. */
  readonly rootTaskId?: string
  /** Agent coordinating this task tree. */
  readonly coordinatorAgentId?: string
  /** WorkerGroup selected for this task, when routing used a group. */
  readonly targetGroupId?: string
  /** TeamGroup that owns a delegated child task. */
  readonly teamGroupId?: string
  /** Delegation depth from the root task. */
  readonly delegationDepth?: number
  readonly laneKey?: string
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
  readonly error?: SheError
  readonly createdAt: number
  readonly updatedAt: number
  readonly startedAt?: number
  readonly finishedAt?: number
}

/**
 * Read-only snapshot used when an event cursor has expired or a gateway needs
 * to rebuild task state after reconnecting.
 */
export interface ArtifactListItem extends ArtifactRef {
  /** Safe local control-plane download path. */
  readonly downloadPath: string
}

export interface GatewaySnapshotTaskSummary {
  readonly total: number
  readonly running: number
  readonly failed: number
  readonly needsAttention: number
}

export interface GatewaySnapshot {
  readonly protocolVersion: GatewayProtocolVersion
  readonly generatedAt: number
  readonly cursor: string | null
  /** Bounded newest-first task window (not the whole task history). */
  readonly tasks: readonly GatewayTaskSnapshot[]
  /** Unbounded status counts so dashboards do not fill the window just to count. */
  readonly taskSummary?: GatewaySnapshotTaskSummary
}
