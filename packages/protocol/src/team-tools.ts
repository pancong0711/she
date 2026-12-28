/** Contracts for SHE Team MCP tools exposed to agent runtimes. */

import type { AnyApprovalView } from './approval.js'
import type {
  CommunicationMessageDetailView,
  CommunicationMessageView,
  TaskDetailView,
  TaskToolActivitySummary,
} from './management.js'
import type { GatewayTaskSnapshot } from './gateway.js'
import type { GroupBackupJobView, GroupBackupPreviewView, GroupRestoreView } from './backup.js'

/**
 * Shared delegation policy for Coordinator task prompts and the model-facing
 * team_delegate_task description. Kept in one place so prompt and tool copy
 * cannot drift.
 */
export const TEAM_DELEGATION_BOUNDARY =
  'Delegation is for work that needs another Agent\'s independent execution. Handle greetings, status/connectivity checks (e.g. "ping", "is worker-a online"), and other work you can do directly. Do not interpret a vague "test" as Worker/Team testing; "test this change" means run the project tests yourself. Delegate only when the user explicitly asks to test named Workers/the Team, or the deliverable genuinely requires it. For explicit Worker tests, use only the named Worker(s), one bounded task each; never fan out to every available Worker for short or ambiguous requests.'

export const TEAM_CONTEXT_DESCRIPTION =
  'Return the current agent TeamGroup memberships and allowed team actions. Use team_list_members when the full member list/status is needed; full member lists are not injected into every mailbox turn.'

export const TEAM_SEND_MESSAGE_DESCRIPTION =
  'Send a short coordination pointer to an EXISTING active Team session (taskId, title, status, /shared/... paths); never paste file contents, logs, or base64. Use for missing files, decisions, or actionable pointers; final results return automatically as task.report. team_send_message reaches active sessions only; use team_delegate_task only for genuinely delegated new work, and never broadcast all Workers for short/ambiguous requests. notice defaults wake=false; unsendable recipients are skipped.'

export const TEAM_DELEGATE_TASK_DESCRIPTION =
  'Delegate one bounded child task to a Worker only when the user explicitly asks to run a test on named Workers/the Team, or the deliverable genuinely requires independent Worker execution. Do not use for greetings, status/connectivity checks, vague "test"/"ping" requests, or direct work; never fan out to every Worker: use only the Worker(s) the user named, one task each. Creates a child task + Team session. Write brief.md/inputs in your shared folder and pass title + briefPath/inputPaths; omit resultPath (SHE generates it; never reuse your own task id as the Worker folder). After delegating, call team_wait_for_task with a bounded timeout before ending the turn while child tasks are running. Path pointers only: never paste history, file contents, logs, or base64. Do not ask Workers to write execution_log.md or tool_call_details.md; SHE records tool activity by toolCallId.'

/** Canonical host-mediated SHE Team MCP tool names. */
export const SHE_TEAM_TOOL_NAMES = [
  'team_context',
  'team_list_members',
  'team_send_message',
  'team_shared_workspace',
  'task_publish_artifact',
  'team_list_messages',
  'team_delegate_task',
  'team_read_result',
  'team_wait_for_task',
  'team_cancel_child_task',
  'team_send_federated_message',
  'team_backup_preview',
  'team_backup_run',
  'team_backup_status',
  'team_restore_request',
  'team_list_pending_approvals',
  'team_decide_permission',
  'team_escalate_to_coordinator',
] as const

/**
 * Deprecated aliases retained as a narrow internal/backward-compatible
 * dispatch surface only. They are intentionally absent from
 * `SHE_TEAM_TOOL_NAMES`, so model-facing MCP tool lists never advertise them;
 * `team_send_message` (with replyToMessageId) and `team_read_result` cover the
 * same operations.
 */
export type LegacyTeamToolName = 'team_reply_message' | 'team_get_message' | 'team_get_task' | 'team_backup_list'

export type TeamToolName = typeof SHE_TEAM_TOOL_NAMES[number] | LegacyTeamToolName

/**
 * Coordinator-visible Team MCP surface. `team_escalate_to_coordinator` is
 * Worker-only (calling it as Coordinator always fails), so it is intentionally
 * omitted from the Coordinator tool list.
 */
export const SHE_COORDINATOR_TEAM_TOOL_NAMES = [
  'team_context',
  'team_list_members',
  'team_send_message',
  'team_shared_workspace',
  'task_publish_artifact',
  'team_list_messages',
  'team_delegate_task',
  'team_read_result',
  'team_wait_for_task',
  'team_cancel_child_task',
  'team_send_federated_message',
  'team_backup_preview',
  'team_backup_run',
  'team_backup_status',
  'team_restore_request',
  'team_list_pending_approvals',
  'team_decide_permission',
] as const satisfies readonly TeamToolName[]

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
  /** Optional short pointer or note; details belong in shared-folder documents. */
  readonly text?: string
  /** Optional task id/title rendered into a compact message header. */
  readonly taskId?: string
  readonly title?: string
  /** Optional shared-folder pointer paths (/shared/...). */
  readonly paths?: readonly string[]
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
  /**
   * Backward-compatible short request/note. New callers should prefer
   * `briefPath` + `inputPaths` so task details stay in shared files and the
   * assignment message remains a compact pointer.
   */
  readonly request?: string
  readonly title?: string
  /** Requirements document under `/shared/...` (for example a brief.md path). */
  readonly briefPath?: string
  /** Related input files/directories under `/shared/...`. */
  readonly inputPaths?: readonly string[]
  /** Preferred Worker result document path under `/shared/...`. */
  readonly resultPath?: string
  /** Broker-managed shared workspace ids the Worker must already have mounted. */
  readonly sharedWorkspaces?: readonly string[]
  /**
   * Controlled Workspace write scope for the delegated Worker task.
   * Defaults to `personal-shared-folder`; set `workspace-root` only when the
   * Worker intentionally writes the shared Workspace project root.
   */
  readonly workspaceWriteIntent?: 'workspace-root' | 'personal-shared-folder'
}

export interface TeamToolDelegateTaskResult {
  readonly task: GatewayTaskSnapshot
  readonly delegationDepth: number
  /** Host-owned identity fields repeated at top level for easy model use. */
  readonly taskId: string
  readonly title?: string
  readonly seq?: number
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  /** The resolved Worker shared-folder mount root. */
  readonly workerSharedPath: string
  /** Exact result document the Worker must create. */
  readonly resultPath: string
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
  /** Include bounded per-call activity rows in team_read_result. */
  readonly includeActivity?: boolean
  /** Maximum calls returned when includeActivity=true (1..100). */
  readonly activityLimit?: number
}

export interface TeamToolTaskResultView {
  readonly task: TaskDetailView['task']
  readonly artifacts: TaskDetailView['artifacts']
  readonly reports: readonly CommunicationMessageView[]
  readonly activity?: TaskToolActivitySummary
}

export interface TeamToolWaitTaskInput {
  readonly taskId: string
  /** Bounded wait timeout. Defaults to 120000ms, max 600000ms. */
  readonly timeoutMs?: number
}

export interface TeamToolWaitTaskResultView {
  readonly task: TaskDetailView['task']
  readonly timedOut: boolean
  readonly waitId?: string
  readonly resultPath?: string
  /** Compact pointer from the latest task.report, when one exists. */
  readonly reportSummary?: string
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
  /** Omit to list all backup jobs for the Team. */
  readonly jobId?: string
}

export interface TeamToolBackupListInput {
  readonly teamId?: string
}

export type TeamToolBackupPreviewResult = GroupBackupPreviewView
export type TeamToolBackupRunResult = GroupBackupJobView
export type TeamToolBackupListResult = readonly GroupBackupJobView[]
export type TeamToolBackupJobResult = GroupBackupJobView | TeamToolBackupListResult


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
