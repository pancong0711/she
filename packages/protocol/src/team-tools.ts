/** Contracts for SHE Team MCP tools exposed to agent runtimes. */

import type { AnyApprovalView } from './approval.js'
import type {
  CommunicationMessageDetailView,
  CommunicationMessageView,
  TaskDetailView,
} from './management.js'
import type { GatewayTaskSnapshot } from './gateway.js'
import type { GroupBackupJobView, GroupBackupPreviewView, GroupRestoreView } from './backup.js'

/** Canonical host-mediated SHE Team MCP tool names. */
export const SHE_TEAM_TOOL_NAMES = [
  'team_context',
  'team_list_members',
  'team_send_message',
  'team_send_file',
  'team_shared_workspace',
  'task_publish_artifact',
  'team_reply_message',
  'team_list_messages',
  'team_get_message',
  'team_delegate_task',
  'team_get_task',
  'team_read_result',
  'team_cancel_child_task',
  'team_send_federated_message',
  'team_backup_preview',
  'team_backup_run',
  'team_backup_status',
  'team_backup_list',
  'team_restore_request',
  'team_list_pending_approvals',
  'team_decide_permission',
  'team_escalate_to_coordinator',
] as const

export type TeamToolName = typeof SHE_TEAM_TOOL_NAMES[number]

export type TeamToolRole = 'secretary' | 'worker'

export interface TeamToolActorContext {
  /** Stable id for this host-mediated MCP tool invocation. */
  readonly requestId: string
  readonly agentId: string
  readonly sessionId: string
  readonly promptId?: string
  /** Current SHE Task id when the tool is invoked from a task turn. */
  readonly taskId?: string
  /** Current SHE Topic id when known; a tag only, never an authorization boundary. */
  readonly topicId?: string
  /** Additive hard project/file scope when known. */
  readonly workspaceId?: string
}

export interface TeamToolTeamContextView {
  readonly teamId: string
  readonly name: string
  readonly role: TeamToolRole
  readonly secretaryAgentId?: string
  readonly topicId?: string
  /** Present only for coordinator callers; omitted from worker-scoped context. */
  readonly memberCount?: number
  readonly allowedActions: readonly string[]
  readonly federationPeers: readonly {
    readonly linkId: string
    readonly sourceGroupId: string
    readonly teamId: string
    readonly name: string
    readonly direction: 'outbound' | 'inbound'
    readonly allowedKinds: readonly ('coordination.request' | 'coordination.response' | 'coordination.notice')[]
    readonly secretaryAgentId?: string
  }[]
}

export interface TeamToolContextView {
  readonly self: {
    readonly agentId: string
    readonly displayName: string
    /** Owner-managed short alias when configured; read-only to agents. */
    readonly alias?: string
    readonly role: TeamToolRole
  }
  readonly teams: readonly TeamToolTeamContextView[]
}

export interface TeamToolMemberView {
  readonly agentId: string
  readonly displayName: string
  /** Owner-managed short alias when configured; visible to the Coordinator. */
  readonly alias?: string
  readonly role: TeamToolRole
  readonly enabled: boolean
  /** Runtime routing health only; does not imply a deliverable Team session. */
  readonly online: boolean
  /** True when the agent has any non-closed SHE AgentSession. */
  readonly hasActiveSession: boolean
  /** True when the agent has a non-closed Team-scoped session (metadata.teamGroupId). */
  readonly hasTeamSession: boolean
  /** @deprecated Compatibility alias for `hasTeamSession`; retained for older clients. */
  readonly hasTeamTopicSession: boolean
  /** True when one of the agent's sessions is currently busy/occupied by a turn. */
  readonly busy: boolean
}

export interface TeamToolListMembersInput {
  readonly teamId?: string
}

export interface TeamToolListMembersResult {
  readonly teamId: string
  readonly members: readonly TeamToolMemberView[]
}

export type TeamToolRecipient =
  | { readonly kind: 'agent'; readonly agentId: string }
  | { readonly kind: 'coordinator' }
  | { readonly kind: 'workers' }

export interface TeamToolSendMessageInput {
  readonly teamId: string
  readonly recipient: TeamToolRecipient
  readonly kind: 'coordination.request' | 'coordination.response' | 'coordination.notice'
  readonly text: string
  /** Broker-managed shared workspace ids the recipient can read directly under /shared/<id>. */
  readonly sharedWorkspaces?: readonly string[]
  readonly replyToMessageId?: string
  /** Defaults: request/response=true, notice=false. */
  readonly wake?: boolean
  /** Defaults: request=true, response/notice=false. */
  readonly replyExpected?: boolean
}

export interface TeamToolReplyMessageInput {
  readonly messageId: string
  readonly text: string
  readonly kind?: 'coordination.request' | 'coordination.response' | 'coordination.notice'
  readonly wake?: boolean
  readonly replyExpected?: boolean
}

export interface TeamToolSkippedRecipientView {
  readonly agentId: string
  readonly reason: string
}

export interface TeamToolSendMessageResult {
  readonly messages: readonly CommunicationMessageView[]
  readonly skipped: readonly TeamToolSkippedRecipientView[]
}

export interface TeamToolSendFileInputItem {
  /** Relative path inside the sender Sandbox's writable `/outbox`. */
  readonly fromOutbox: string
  /** Optional relative destination path inside the recipient's inbox transfer directory. */
  readonly as?: string
}

export interface TeamToolSendFileInput {
  readonly teamId: string
  readonly recipient: TeamToolRecipient
  readonly files: readonly TeamToolSendFileInputItem[]
  /**
   * Optional broker-managed shared workspace id. When supplied, files are
   * published once into the shared workspace and recipients read them
   * directly instead of per-recipient /inbox copies.
   */
  readonly sharedWorkspaceId?: string
  /** Optional note prepended to the recipient notification message. */
  readonly note?: string
  readonly kind?: 'coordination.request' | 'coordination.response' | 'coordination.notice'
  /** File notifications wake by default because the recipient must inspect the inbox. */
  readonly wake?: boolean
  readonly replyExpected?: boolean
}

export interface TeamToolFileTransferView {
  readonly transferId: string
  readonly recipientAgentId: string
  readonly fileName: string
  readonly fromOutbox: string
  /** Container-visible read-only path under the recipient's `/inbox` (fallback copy mode). */
  readonly inboxPath?: string
  /** Shared workspace used for publish-first handoff, when applicable. */
  readonly sharedWorkspaceId?: string
  /** Container-visible path under `/shared/<id>` in a shared workspace. */
  readonly sharedPath?: string
  readonly bytes: number
  readonly sha256: string
}

export interface TeamToolSendFileResult {
  readonly transfers: readonly TeamToolFileTransferView[]
  readonly messages: readonly CommunicationMessageView[]
  readonly skipped: readonly TeamToolSkippedRecipientView[]
}

/** One file exported from the sender sandbox `/outbox` as a user-facing task artifact. */
export interface TaskPublishArtifactFileInput {
  /** Relative path inside the sender Sandbox's writable `/outbox`. */
  readonly fromOutbox: string
  /** Optional user-facing destination file name; paths are reduced to a safe basename. */
  readonly as?: string
}

export interface TaskPublishArtifactInput {
  readonly files: readonly TaskPublishArtifactFileInput[]
  readonly caption?: string
  /** `auto`/`inline` deliver with the task result; `on-demand` only exposes a download link. */
  readonly delivery?: 'auto' | 'inline' | 'on-demand'
}

export interface TaskPublishedArtifactView {
  readonly id: string
  readonly taskId: string
  readonly fileName: string
  readonly bytes: number
  readonly sha256: string
  readonly mediaType?: string
  readonly caption?: string
  readonly delivery: 'auto' | 'inline' | 'on-demand'
  readonly final: boolean
}

export interface TaskPublishArtifactResult {
  readonly taskId: string
  readonly artifacts: readonly TaskPublishedArtifactView[]
}

export interface TeamToolListMessagesInput {
  readonly teamId: string
  readonly direction?: 'inbox' | 'outbox' | 'all'
  readonly state?: string
  readonly threadId?: string
  /** Return only messages newer than this message id, oldest-first. */
  readonly after?: string
  /** Return only queued/claimed/delivered (not yet acknowledged) messages. */
  readonly unreadOnly?: boolean
  readonly limit?: number
}

export interface TeamToolMessageView {
  readonly id: string
  readonly teamId: string
  readonly kind: string
  readonly state: string
  readonly priority: string
  readonly senderAgentId?: string
  readonly recipientAgentId?: string
  readonly threadId?: string
  readonly parentMessageId?: string
  readonly summary: string
  readonly attempt: number
  readonly lastError?: string
  readonly createdAt: number
  readonly wake?: boolean
  readonly replyExpected?: boolean
}

export interface TeamToolListMessagesResult {
  readonly teamId: string
  readonly messages: readonly TeamToolMessageView[]
  /** Latest message id in this page; pass as `after` for incremental reads. */
  readonly nextCursor?: string
  readonly hasMore?: boolean
  readonly unreadCount?: number
}

export interface TeamToolMessageDetailView extends CommunicationMessageDetailView {
  readonly teamId: string
}


export interface TeamToolDelegateTaskInput {
  readonly teamId: string
  readonly workerAgentId: string
  readonly request: string
  readonly title?: string
  /** Broker-managed shared workspace ids the Worker must already have mounted. */
  readonly sharedWorkspaces?: readonly string[]
}

export interface TeamToolDelegateTaskResult {
  readonly task: GatewayTaskSnapshot
  readonly delegationDepth: number
}

export interface TeamToolEscalateToCoordinatorInput {
  readonly teamId: string
  readonly summary: string
  readonly text: string
  readonly needsOwner?: boolean
}

export interface TeamToolEscalateToCoordinatorResult {
  readonly message: CommunicationMessageView
  readonly coordinatorAgentId: string
  readonly needsOwner: boolean
}

export interface TeamToolTaskInput {
  readonly taskId: string
}

export interface TeamToolTaskResultView {
  readonly task: TaskDetailView['task']
  readonly artifacts: TaskDetailView['artifacts']
  readonly reports: readonly CommunicationMessageView[]
}

export interface TeamToolCancelChildTaskInput extends TeamToolTaskInput {
  readonly reason?: string
}


export interface TeamToolSendFederatedMessageInput {
  readonly sourceTeamId: string
  readonly targetTeamId: string
  readonly kind: 'coordination.request' | 'coordination.response' | 'coordination.notice'
  readonly text: string
  readonly replyToMessageId?: string
}

export interface TeamToolSendFederatedMessageResult {
  readonly message: CommunicationMessageView
}


export interface TeamToolBackupPreviewInput {
  readonly teamId?: string
}

export interface TeamToolBackupRunInput {
  readonly teamId?: string
  readonly previewId: string
  readonly scopeDigest: string
}

export interface TeamToolBackupJobInput {
  readonly teamId?: string
  readonly jobId: string
}

export interface TeamToolBackupListInput {
  readonly teamId?: string
}

export type TeamToolBackupPreviewResult = GroupBackupPreviewView
export type TeamToolBackupRunResult = GroupBackupJobView
export type TeamToolBackupJobResult = GroupBackupJobView
export type TeamToolBackupListResult = readonly GroupBackupJobView[]


export interface TeamToolRestoreRequestInput {
  readonly teamId?: string
  readonly snapshotId: string
  readonly mode?: 'download-only' | 'restore-to-new-path'
}

export type TeamToolRestoreRequestResult = GroupRestoreView

export interface TeamToolListPendingApprovalsInput {
  readonly teamId: string
  readonly limit?: number
}

export interface TeamToolListPendingApprovalsResult {
  readonly teamId: string
  readonly approvals: readonly AnyApprovalView[]
}

export interface TeamToolDecidePermissionInput {
  readonly teamId: string
  readonly approvalId: string
  readonly decision: 'approve' | 'reject'
  readonly optionId?: string
  readonly reason?: string
  /** Optional explicit ApprovalGrant id; otherwise the first active matching grant is used. */
  readonly grantId?: string
}

export interface TeamToolDecidePermissionResult {
  readonly teamId: string
  readonly approval: AnyApprovalView
}


export type TeamToolSharedWorkspaceAction = 'list' | 'grant' | 'revoke'

export interface TeamToolSharedWorkspaceInput {
  readonly teamId: string
  readonly action: TeamToolSharedWorkspaceAction
  readonly resourceId?: string
  readonly targetAgentId?: string
  /** Defaults to ro for grant. rw is only valid for the resource owner. */
  readonly mode?: 'ro' | 'rw'
  /**
   * Permit the control plane to stop/recreate an idle target sandbox so the
   * mount takes effect. Defaults to true for grant/revoke. A busy target
   * fails closed with a conflict.
   */
  readonly rebind?: boolean
}

export interface TeamToolSharedWorkspaceBindingView {
  readonly agentId: string
  readonly mode: 'ro' | 'rw'
  readonly sandboxStatus: string
}

export interface TeamToolSharedWorkspaceView {
  readonly resourceId: string
  readonly name: string
  readonly ownerAgentId?: string
  readonly mountPath: string
  readonly bindings: readonly TeamToolSharedWorkspaceBindingView[]
}

export interface TeamToolSharedWorkspaceResult {
  readonly teamId: string
  readonly action: TeamToolSharedWorkspaceAction
  readonly workspaces: readonly TeamToolSharedWorkspaceView[]
}
