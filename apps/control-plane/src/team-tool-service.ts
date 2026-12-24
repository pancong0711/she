/** Actor-scoped Team communication tools exposed to agent runtimes over MCP. */

import type {
  AgentGroup,
  AgentGroupMember,
  AgentGroupRepository,
  AgentSessionRepository,
  Clock,
  CommunicationMessage,
  CommunicationRepository,
  EventStore,
  IdGenerator,
  Task,
  TaskRepository,
  TeamLeadPermission,
} from '@she/core'
import { TopicManagementError, approvalRecordToView, summarizeToolActivity } from '@she/control'
import { communicationReplyExpected, communicationUnread, communicationWake } from '@she/core'
import type { ApprovalDecisionAuthorizer, ApprovalGrantRepository, ApprovalService, ApprovalPrincipal } from '@she/approval'
import { isAgentCoordinatorCapable } from '@she/protocol'
import type {
  AgentInstanceView,
  CommunicationMessageDetailView,
  CommunicationMessageView,
  TeamToolActorContext,
  TeamToolCancelChildTaskInput,
  TeamToolContextView,
  TeamToolDelegateTaskInput,
  TeamToolDelegateTaskResult,
  TeamToolDecidePermissionInput,
  TeamToolDecidePermissionResult,
  TeamToolEscalateToCoordinatorInput,
  TeamToolEscalateToCoordinatorResult,
  TeamToolListMembersInput,
  TeamToolListPendingApprovalsInput,
  TeamToolListPendingApprovalsResult,
  TeamToolListMembersResult,
  TeamToolListMessagesInput,
  TeamToolListMessagesResult,
  TeamToolMemberView,
  TeamToolMessageDetailView,
  TeamToolMessageView,
  TeamToolName,
  TeamToolRecipient,
  TeamToolReplyMessageInput,
  TeamToolRole,
  TeamToolSendFederatedMessageInput,
  TeamToolSendFederatedMessageResult,
  TeamToolSendMessageInput,
  TeamToolSkippedRecipientView,
  TeamToolSendMessageResult,
  TeamToolSharedWorkspaceInput,
  TeamToolSharedWorkspaceResult,
  TeamToolSharedWorkspaceView,
  SharedWorkspaceView,
  UpdateSharedWorkspaceBindingRequest,
  TaskPublishArtifactFileInput,
  TaskPublishArtifactInput,
  TaskPublishArtifactResult,
  TeamToolTaskInput,
  TeamToolTaskResultView,
  TeamToolWaitTaskInput,
  TeamToolWaitTaskResultView,
  TeamToolBackupPreviewInput,
  TeamToolBackupRunInput,
  TeamToolBackupJobInput,
  TeamToolBackupListInput,
  TeamToolBackupPreviewResult,
  TeamToolBackupRunResult,
  TeamToolBackupJobResult,
  TeamToolBackupListResult,
  TeamToolRestoreRequestInput,
  TeamToolRestoreRequestResult,
} from '@she/protocol'
import { communicationDetailView, communicationView } from './communication-view.js'
import type { CoordinationService } from './coordination-service.js'
import type { FederationService } from './federation-service.js'
import type { TaskLifecycleService } from './task-lifecycle-service.js'
import type { TaskSubmissionService } from './task-submission-service.js'
import type { TeamLeadGrantService } from './team-lead-grant-service.js'
import { topicTaskView } from './topic-query-service.js'
import type { TaskWaitService } from './task-wait-service.js'
import { personalSharedMountPath, personalTaskDirAtMountPath } from './agent-shared-folder-service.js'
import { pickTeamSession, stampTeamSessionGroup, teamSessionGroupId } from './team-session-scope.js'
import { teamSessionEpochMetadata } from './team-session-rotation.js'
import type { TeamMutationLock } from './team-mutation-lock.js'

export interface TeamToolLimits {
  readonly maxMessagesPerMinute?: number
  readonly maxTextBytes?: number
  readonly maxWorkers?: number
}

export interface TeamToolGroupBackupHandlers {
  preview(groupId: string, actor: { readonly kind: 'agent'; readonly id: string; readonly channel: 'agent' }): Promise<TeamToolBackupPreviewResult>
  start(groupId: string, input: { readonly previewId: string; readonly scopeDigest: string }, actor: { readonly kind: 'agent'; readonly id: string; readonly channel: 'agent' }): Promise<TeamToolBackupRunResult>
  list(groupId: string): Promise<TeamToolBackupListResult>
  get(groupId: string, jobId: string): Promise<TeamToolBackupJobResult | undefined>
  requestRestore(groupId: string, input: { readonly snapshotId: string; readonly mode?: 'download-only' | 'restore-to-new-path' }, actor: { readonly kind: 'agent'; readonly id: string; readonly channel: 'agent' }): Promise<TeamToolRestoreRequestResult>
}

export interface TeamToolSharedWorkspaceAccess {
  list(): Promise<readonly SharedWorkspaceView[]>
  bind(resourceId: string, agentId: string, input: UpdateSharedWorkspaceBindingRequest): Promise<SharedWorkspaceView>
  unbind(resourceId: string, agentId: string, options: { readonly rebind?: boolean }): Promise<SharedWorkspaceView>
}

export interface TeamToolServiceDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly groups: AgentGroupRepository
  readonly sessions: AgentSessionRepository
  readonly communications: CommunicationRepository
  readonly coordinations: CoordinationService
  readonly federation?: FederationService
  readonly tasks?: TaskRepository
  readonly taskSubmission?: TaskSubmissionService
  readonly taskLifecycle?: TaskLifecycleService
  readonly teamLeadGrants?: TeamLeadGrantService
  readonly events: EventStore
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  /** Optional Agent ID -> owner-managed alias map for Coordinator visibility and target resolution. */
  readonly agentAliasMap?: () => Promise<ReadonlyMap<string, string>> | ReadonlyMap<string, string>
  readonly approvals?: ApprovalService
  readonly approvalGrants?: ApprovalGrantRepository
  readonly approvalAuthorizer?: ApprovalDecisionAuthorizer
  readonly resolvePermissionApproval?: (input: {
    readonly approvalId: string
    readonly decision: 'approve' | 'reject'
    readonly optionId: string
    readonly reason?: string
    readonly principal: ApprovalPrincipal
  }) => Promise<import('@she/protocol').AnyApprovalView>
  readonly limits?: TeamToolLimits
  readonly groupBackup?: TeamToolGroupBackupHandlers
  /** Durable wait engine used by team_wait_for_task. */
  readonly taskWaits?: TaskWaitService
  /** Host-mediated user-facing artifact publisher bound to the actor's current task. */
  readonly publishTaskArtifact?: (input: {
    readonly taskId: string
    readonly agentId: string
    readonly files: readonly TaskPublishArtifactFileInput[]
    readonly caption?: string
    readonly delivery?: TaskPublishArtifactInput['delivery']
  }) => Promise<TaskPublishArtifactResult>
  /** Broker-backed shared workspace listing and Team-scoped grant/revoke operations. */
  readonly sharedWorkspaces?: TeamToolSharedWorkspaceAccess
  /** Shared per-Team lock with TeamLeadGrantService coordinator mutations. */
  readonly teamLock?: TeamMutationLock
}

interface TeamMembership {
  readonly group: AgentGroup
  readonly members: readonly AgentGroupMember[]
  readonly actorRole: TeamToolRole
  readonly coordinatorAgentId?: string
}



function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TopicManagementError('invalid_request', `${field} is required`)
  }
  return value.trim()
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new TopicManagementError('invalid_request', `${field} must be a string`)
  return value.trim() || undefined
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw new TopicManagementError('invalid_request', `${field} must be a boolean`)
  return value
}

function optionalStringArray(value: unknown, field: string, maxItems = 16): readonly string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new TopicManagementError('invalid_request', `${field} must be an array of strings`)
  if (value.length > maxItems) throw new TopicManagementError('invalid_request', `${field} must contain at most ${String(maxItems)} entries`)
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new TopicManagementError('invalid_request', `${field} entries must be non-empty strings`)
    }
    const normalized = item.trim()
    if (!result.includes(normalized)) result.push(normalized)
  }
  return result
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TopicManagementError('invalid_request', `${field} must be an object`)
  }
  return value as Record<string, unknown>
}

function recipientOf(value: unknown): TeamToolRecipient {
  const input = record(value, 'recipient')
  if (input.kind === 'agent') {
    return { kind: 'agent', agentId: text(input.agentId, 'recipient.agentId') }
  }
  if (input.kind === 'coordinator') return { kind: 'coordinator' }
  if (input.kind === 'workers') return { kind: 'workers' }
  throw new TopicManagementError('invalid_request', 'recipient.kind must be agent, coordinator or workers')
}

function messageSummary(message: CommunicationMessage): string {
  if (message.payload.type === 'text') return message.payload.text.slice(0, 500)
  if (message.payload.type === 'task-report') return message.payload.summary.slice(0, 500)
  return JSON.stringify(message.payload.json).slice(0, 500)
}

export class TeamToolService {
  private readonly sendWindows = new Map<string, number[]>()
  private readonly maxMessagesPerMinute: number
  private readonly maxTextBytes: number
  private readonly maxWorkers: number

  constructor(private readonly deps: TeamToolServiceDeps) {
    this.maxMessagesPerMinute = deps.limits?.maxMessagesPerMinute ?? 20
    this.maxTextBytes = deps.limits?.maxTextBytes ?? 16 * 1024
    this.maxWorkers = deps.limits?.maxWorkers ?? 3
  }

  async execute(name: TeamToolName, actor: TeamToolActorContext, input: unknown): Promise<unknown> {
    let teamId: string | undefined
    if (typeof input === 'object' && input !== null && 'teamId' in input && typeof input.teamId === 'string') {
      teamId = input.teamId
    }
    try {
      const result = await this.dispatch(name, actor, input)
      if (typeof result === 'object' && result !== null && 'teamId' in result && typeof result.teamId === 'string') {
        teamId = result.teamId
      } else if (typeof input === 'object' && input !== null && 'teamId' in input && typeof input.teamId === 'string') {
        teamId = input.teamId
      } else if (typeof result === 'object' && result !== null && 'messages' in result && Array.isArray(result.messages)) {
        const first = result.messages.find(item => typeof item === 'object' && item !== null && 'recipientGroupId' in item)
        if (first !== undefined && typeof first === 'object' && first !== null && 'recipientGroupId' in first && typeof first.recipientGroupId === 'string') {
          teamId = first.recipientGroupId
        }
      } else if (typeof result === 'object' && result !== null && 'message' in result
        && typeof result.message === 'object' && result.message !== null && 'recipientGroupId' in result.message
        && typeof result.message.recipientGroupId === 'string') {
        teamId = result.message.recipientGroupId
      } else if (typeof result === 'object' && result !== null && 'task' in result
        && typeof result.task === 'object' && result.task !== null && 'teamGroupId' in result.task
        && typeof result.task.teamGroupId === 'string') {
        teamId = result.task.teamGroupId
      } else if (typeof result === 'object' && result !== null && 'teamGroupId' in result && typeof result.teamGroupId === 'string') {
        teamId = result.teamGroupId
      }
      await this.appendToolEvent(actor, name, teamId, true, result)
      return result
    } catch (error) {
      const mapped = error instanceof TopicManagementError
        ? error
        : new TopicManagementError('conflict', error instanceof Error ? error.message : String(error))
      await this.appendToolEvent(actor, name, teamId, false, undefined, mapped.code, mapped.message).catch(() => undefined)
      throw mapped
    }
  }

  private async dispatch(name: TeamToolName, actor: TeamToolActorContext, input: unknown): Promise<unknown> {
    if (name === 'team_context') return await this.context(actor)
    if (name === 'team_list_members') return await this.listMembers(actor, this.parseListMembers(input))
    if (name === 'team_send_message') return await this.sendMessage(actor, this.parseSendMessage(input))
    if (name === 'team_shared_workspace') return await this.sharedWorkspace(actor, this.parseSharedWorkspace(input))
    if (name === 'team_reply_message') return await this.replyMessage(actor, this.parseReplyMessage(input))
    if (name === 'team_get_message') return await this.getMessage(actor, text(record(input, 'input').messageId, 'messageId'))
    if (name === 'task_publish_artifact') return await this.publishArtifact(actor, this.parsePublishArtifact(input))
    if (name === 'team_list_messages') return await this.listMessages(actor, this.parseListMessages(input))
    if (name === 'team_delegate_task') return await this.delegateTask(actor, this.parseDelegateTask(input))
    if (name === 'team_get_task') return await this.getTask(actor, this.parseTaskInput(input))
    if (name === 'team_read_result') return await this.readResult(actor, this.parseTaskInput(input))
    if (name === 'team_wait_for_task') return await this.waitTask(actor, this.parseWaitTaskInput(input))
    if (name === 'team_cancel_child_task') return await this.cancelChildTask(actor, this.parseCancelTask(input))
    if (name === 'team_send_federated_message') return await this.sendFederatedMessage(actor, this.parseFederatedSend(input))
    if (name === 'team_backup_preview') return await this.previewBackup(actor, this.parseBackupPreview(input))
    if (name === 'team_backup_run') return await this.runBackup(actor, this.parseBackupRun(input))
    if (name === 'team_backup_status') return await this.getBackupJob(actor, this.parseBackupJob(input))
    if (name === 'team_backup_list') return await this.listBackups(actor, this.parseBackupList(input))
    if (name === 'team_restore_request') return await this.requestRestore(actor, this.parseRestoreRequest(input))
    if (name === 'team_list_pending_approvals') return await this.listPendingApprovals(actor, this.parseListPendingApprovals(input))
    if (name === 'team_decide_permission') return await this.decidePermission(actor, this.parseDecidePermission(input))
    if (name === 'team_escalate_to_coordinator') return await this.escalateToCoordinator(actor, this.parseEscalateToCoordinator(input))
    throw new TopicManagementError('invalid_request', `unknown team tool: ${name}`)
  }

  private parseListMembers(input: unknown): TeamToolListMembersInput {
    const raw = input === undefined || input === null ? {} : record(input, 'input')
    return { ...(optionalText(raw.teamId, 'teamId') === undefined ? {} : { teamId: optionalText(raw.teamId, 'teamId') as string }) }
  }

  private parseSharedWorkspace(input: unknown): TeamToolSharedWorkspaceInput {
    const raw = record(input, 'input')
    const teamId = text(raw.teamId, 'teamId')
    if (raw.action !== 'list' && raw.action !== 'grant' && raw.action !== 'revoke') {
      throw new TopicManagementError('invalid_request', 'action must be list, grant or revoke')
    }
    const resourceId = optionalText(raw.resourceId, 'resourceId')
    const targetAgentId = optionalText(raw.targetAgentId, 'targetAgentId')
    if (raw.action !== 'list' && (resourceId === undefined || targetAgentId === undefined)) {
      throw new TopicManagementError('invalid_request', 'grant/revoke requires resourceId and targetAgentId')
    }
    if (raw.mode !== undefined && raw.mode !== 'ro' && raw.mode !== 'rw') {
      throw new TopicManagementError('invalid_request', 'mode must be ro or rw')
    }
    const rebind = optionalBoolean(raw.rebind, 'rebind')
    return {
      teamId,
      action: raw.action,
      ...(resourceId === undefined ? {} : { resourceId }),
      ...(targetAgentId === undefined ? {} : { targetAgentId }),
      ...(raw.mode === undefined ? {} : { mode: raw.mode }),
      ...(rebind === undefined ? {} : { rebind }),
    }
  }

  private parseSendMessage(input: unknown): TeamToolSendMessageInput {
    const raw = record(input, 'input')
    const kind = raw.kind
    if (kind !== 'coordination.request' && kind !== 'coordination.response' && kind !== 'coordination.notice') {
      throw new TopicManagementError('invalid_request', 'kind must be coordination.request, coordination.response or coordination.notice')
    }
    const body = optionalText(raw.text, 'text')
    const taskId = optionalText(raw.taskId, 'taskId')
    const title = optionalText(raw.title, 'title')
    const rawPaths = optionalStringArray(raw.paths, 'paths', 32)
    const paths = rawPaths?.map((item, index) => this.normalizeSharedReference(item, `paths[${String(index)}]`))
    if (body === undefined && taskId === undefined && title === undefined && (paths === undefined || paths.length === 0)) {
      throw new TopicManagementError('invalid_request', 'text or taskId/title/paths is required')
    }
    if (body !== undefined) this.assertTextSize(body)
    const sharedWorkspaces = optionalStringArray(raw.sharedWorkspaces, 'sharedWorkspaces')
    return {
      teamId: text(raw.teamId, 'teamId'),
      recipient: recipientOf(raw.recipient),
      kind,
      ...(body === undefined ? {} : { text: body }),
      ...(taskId === undefined ? {} : { taskId }),
      ...(title === undefined ? {} : { title }),
      ...(paths === undefined ? {} : { paths }),
      ...(sharedWorkspaces === undefined ? {} : { sharedWorkspaces }),
      ...(optionalText(raw.replyToMessageId, 'replyToMessageId') === undefined
        ? {}
        : { replyToMessageId: optionalText(raw.replyToMessageId, 'replyToMessageId') as string }),
      ...(optionalBoolean(raw.wake, 'wake') === undefined ? {} : { wake: optionalBoolean(raw.wake, 'wake') as boolean }),
      ...(optionalBoolean(raw.replyExpected, 'replyExpected') === undefined
        ? {}
        : { replyExpected: optionalBoolean(raw.replyExpected, 'replyExpected') as boolean }),
    }
  }

  /** Validate a shared-folder path pointer; A2A messages never carry raw file content. */
  private normalizeSharedReference(value: string, field: string): string {
    const normalized = value.trim().replace(/\\/g, '/').replace(/\/+$/, '')
    if (!normalized.startsWith('/shared/') || normalized.length <= '/shared/'.length) {
      throw new TopicManagementError('invalid_request', `${field} must be an absolute path under /shared/`)
    }
    if (normalized.length > 512) {
      throw new TopicManagementError('invalid_request', `${field} is too long`)
    }
    const segments = normalized.slice('/shared/'.length).split('/')
    if (segments.some(segment =>
      segment === '' || segment === '.' || segment === '..' || /[\x00-\x1f\\]/.test(segment))) {
      throw new TopicManagementError('invalid_request', `${field} contains an unsafe path segment`)
    }
    return normalized
  }

  private composeDelegateRequest(input: TeamToolDelegateTaskInput, resourceText?: string): string {
    const hasPointer = input.briefPath !== undefined || input.inputPaths !== undefined || input.resultPath !== undefined
    if (!hasPointer) {
      if (input.request === undefined) {
        throw new TopicManagementError('invalid_request', 'request or briefPath/inputPaths is required')
      }
      return resourceText === undefined ? input.request : `${input.request}\n\n${resourceText}`
    }
    const lines = ['[SHE delegated task]']
    if (input.title !== undefined) lines.push(`title: ${input.title}`)
    if (input.briefPath !== undefined) lines.push(`brief: ${input.briefPath}`)
    if (input.inputPaths !== undefined && input.inputPaths.length > 0) {
      lines.push('inputs:', ...input.inputPaths.map(path => `- ${path}`))
    }
    if (input.resultPath !== undefined) {
      lines.push(`result: ${input.resultPath}`)
    } else {
      lines.push('result: write result.md under your own shared-folder task directory (shown in Team context); report only its path.')
    }
    if (input.request !== undefined) lines.push(`note: ${input.request}`)
    if (resourceText !== undefined) lines.push('', resourceText)
    return lines.join('\n')
  }

  private derivedDelegationTitle(input: TeamToolDelegateTaskInput): string {
    const explicit = input.title?.trim()
    if (explicit !== undefined && explicit !== '') return explicit
    const requestLine = input.request?.split(/\r?\n/).map(line => line.trim()).find(line => line !== '')
    if (requestLine !== undefined) return Array.from(requestLine).slice(0, 80).join('')
    if (input.briefPath !== undefined) {
      const segment = input.briefPath.split('/').filter(Boolean).at(-1) ?? ''
      const stem = segment.replace(/\.md$/i, '').trim()
      if (stem !== '') return stem
    }
    return 'Delegated task'
  }

  private normalizeTransferPath(value: string, field: string): string {
    const normalized = value.trim().replace(/\\/g, '/')
    if (normalized === '') throw new TopicManagementError('invalid_request', `${field} is required`)
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
      throw new TopicManagementError('invalid_request', `${field} must be a relative path`)
    }
    const segments = normalized.split('/')
    if (normalized.length > 240 || segments.length > 12 || segments.some(segment =>
      segment === '' || segment === '.' || segment === '..' || /[\x00-\x1f]/.test(segment))) {
      throw new TopicManagementError('invalid_request', `${field} contains an unsafe path segment`)
    }
    return segments.join('/')
  }

  private parsePublishArtifact(input: unknown): TaskPublishArtifactInput {
    const raw = record(input, 'input')
    if (!Array.isArray(raw.files) || raw.files.length === 0) {
      throw new TopicManagementError('invalid_request', 'files must be a non-empty array')
    }
    if (raw.files.length > 32) {
      throw new TopicManagementError('invalid_request', 'files must contain at most 32 entries')
    }
    const files = raw.files.map((item, index) => {
      const row = record(item, `files[${index}]`)
      const fromOutbox = this.normalizeTransferPath(text(row.fromOutbox, `files[${index}].fromOutbox`), `files[${index}].fromOutbox`)
      const as = optionalText(row.as, `files[${index}].as`)
      return {
        fromOutbox,
        ...(as === undefined ? {} : { as: this.normalizeTransferPath(as, `files[${index}].as`) }),
      }
    })
    const caption = optionalText(raw.caption, 'caption')
    if (caption !== undefined) this.assertTextSize(caption)
    const delivery = raw.delivery
    if (delivery !== undefined && delivery !== 'auto' && delivery !== 'inline' && delivery !== 'on-demand') {
      throw new TopicManagementError('invalid_request', 'delivery must be auto, inline or on-demand')
    }
    return {
      files,
      ...(caption === undefined ? {} : { caption }),
      ...(delivery === undefined ? {} : { delivery }),
    }
  }

  private parseReplyMessage(input: unknown): TeamToolReplyMessageInput {
    const raw = record(input, 'input')
    const kind = raw.kind
    if (kind !== undefined && kind !== 'coordination.request' && kind !== 'coordination.response' && kind !== 'coordination.notice') {
      throw new TopicManagementError('invalid_request', 'invalid coordination kind')
    }
    const body = text(raw.text, 'text')
    this.assertTextSize(body)
    return {
      messageId: text(raw.messageId, 'messageId'),
      text: body,
      ...(kind === undefined ? {} : { kind }),
      ...(optionalBoolean(raw.wake, 'wake') === undefined ? {} : { wake: optionalBoolean(raw.wake, 'wake') as boolean }),
      ...(optionalBoolean(raw.replyExpected, 'replyExpected') === undefined
        ? {}
        : { replyExpected: optionalBoolean(raw.replyExpected, 'replyExpected') as boolean }),
    }
  }

  private parseListMessages(input: unknown): TeamToolListMessagesInput {
    const raw = record(input, 'input')
    const direction = raw.direction
    if (direction !== undefined && direction !== 'inbox' && direction !== 'outbox' && direction !== 'all') {
      throw new TopicManagementError('invalid_request', 'direction must be inbox, outbox or all')
    }
    const limit = raw.limit === undefined ? 20 : raw.limit
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new TopicManagementError('invalid_request', 'limit must be between 1 and 50')
    }
    const unreadOnly = optionalBoolean(raw.unreadOnly, 'unreadOnly')
    return {
      teamId: text(raw.teamId, 'teamId'),
      ...(direction === undefined ? {} : { direction }),
      ...(optionalText(raw.state, 'state') === undefined ? {} : { state: optionalText(raw.state, 'state') as string }),
      ...(optionalText(raw.threadId, 'threadId') === undefined ? {} : { threadId: optionalText(raw.threadId, 'threadId') as string }),
      ...(optionalText(raw.after, 'after') === undefined ? {} : { after: optionalText(raw.after, 'after') as string }),
      ...(unreadOnly === undefined ? {} : { unreadOnly }),
      limit,
    }
  }

  private parseEscalateToCoordinator(input: unknown): TeamToolEscalateToCoordinatorInput {
    const raw = record(input, 'input')
    const body = text(raw.text, 'text')
    this.assertTextSize(body)
    if (raw.needsOwner !== undefined && typeof raw.needsOwner !== 'boolean') {
      throw new TopicManagementError('invalid_request', 'needsOwner must be a boolean')
    }
    return {
      teamId: text(raw.teamId, 'teamId'),
      summary: text(raw.summary, 'summary'),
      text: body,
      ...(raw.needsOwner === undefined ? {} : { needsOwner: raw.needsOwner }),
    }
  }

  private parseDelegateTask(input: unknown): TeamToolDelegateTaskInput {
    const raw = record(input, 'input')
    const sharedWorkspaces = optionalStringArray(raw.sharedWorkspaces, 'sharedWorkspaces')
    const workspaceWriteIntent = raw.workspaceWriteIntent
    if (workspaceWriteIntent !== undefined
      && workspaceWriteIntent !== 'workspace-root'
      && workspaceWriteIntent !== 'personal-shared-folder') {
      throw new TopicManagementError('invalid_request', 'workspaceWriteIntent must be workspace-root or personal-shared-folder')
    }
    const request = optionalText(raw.request, 'request')
    const briefRaw = optionalText(raw.briefPath, 'briefPath')
    const resultRaw = optionalText(raw.resultPath, 'resultPath')
    const inputPathsRaw = optionalStringArray(raw.inputPaths, 'inputPaths', 32)
    const briefPath = briefRaw === undefined ? undefined : this.normalizeSharedReference(briefRaw, 'briefPath')
    const resultPath = resultRaw === undefined ? undefined : this.normalizeSharedReference(resultRaw, 'resultPath')
    const inputPaths = inputPathsRaw?.map((item, index) =>
      this.normalizeSharedReference(item, `inputPaths[${String(index)}]`))
    if (request === undefined && briefPath === undefined && inputPaths === undefined && resultPath === undefined) {
      throw new TopicManagementError('invalid_request', 'request or briefPath/inputPaths is required')
    }
    if (request !== undefined) {
      this.assertTextSize(request)
      if ((briefPath !== undefined || inputPaths !== undefined || resultPath !== undefined)
        && Array.from(request).length > 300) {
        throw new TopicManagementError(
          'invalid_request',
          'request note must be at most 300 characters when briefPath/inputPaths is provided; put detailed requirements in brief.md',
        )
      }
    }
    return {
      teamId: text(raw.teamId, 'teamId'),
      workerAgentId: text(raw.workerAgentId, 'workerAgentId'),
      ...(request === undefined ? {} : { request }),
      ...(optionalText(raw.title, 'title') === undefined ? {} : { title: optionalText(raw.title, 'title') as string }),
      ...(briefPath === undefined ? {} : { briefPath }),
      ...(inputPaths === undefined ? {} : { inputPaths }),
      ...(resultPath === undefined ? {} : { resultPath }),
      ...(sharedWorkspaces === undefined ? {} : { sharedWorkspaces }),
      ...(workspaceWriteIntent === undefined ? {} : { workspaceWriteIntent }),
    }
  }

  private parseListPendingApprovals(input: unknown): TeamToolListPendingApprovalsInput {
    const raw = record(input, 'input')
    const limit = raw.limit === undefined ? 50 : raw.limit
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new TopicManagementError('invalid_request', 'limit must be between 1 and 100')
    }
    return { teamId: text(raw.teamId, 'teamId'), limit }
  }

  private parseDecidePermission(input: unknown): TeamToolDecidePermissionInput {
    const raw = record(input, 'input')
    if (raw.decision !== 'approve' && raw.decision !== 'reject') {
      throw new TopicManagementError('invalid_request', 'decision must be approve or reject')
    }
    return {
      teamId: text(raw.teamId, 'teamId'),
      approvalId: text(raw.approvalId, 'approvalId'),
      decision: raw.decision,
      ...(optionalText(raw.optionId, 'optionId') === undefined ? {} : { optionId: optionalText(raw.optionId, 'optionId') as string }),
      ...(optionalText(raw.reason, 'reason') === undefined ? {} : { reason: optionalText(raw.reason, 'reason') as string }),
      ...(optionalText(raw.grantId, 'grantId') === undefined ? {} : { grantId: optionalText(raw.grantId, 'grantId') as string }),
    }
  }

  private parseFederatedSend(input: unknown): TeamToolSendFederatedMessageInput {
    const raw = record(input, 'input')
    const kind = raw.kind
    if (kind !== 'coordination.request' && kind !== 'coordination.response' && kind !== 'coordination.notice') {
      throw new TopicManagementError('invalid_request', 'invalid federation message kind')
    }
    const body = text(raw.text, 'text')
    this.assertTextSize(body)
    return {
      sourceTeamId: text(raw.sourceTeamId, 'sourceTeamId'),
      targetTeamId: text(raw.targetTeamId, 'targetTeamId'),
      kind,
      text: body,
      ...(optionalText(raw.replyToMessageId, 'replyToMessageId') === undefined
        ? {}
        : { replyToMessageId: optionalText(raw.replyToMessageId, 'replyToMessageId') as string }),
    }
  }

  private parseBackupPreview(input: unknown): TeamToolBackupPreviewInput {
    const raw = input === undefined || input === null ? {} : record(input, 'input')
    return { ...(optionalText(raw.teamId, 'teamId') === undefined ? {} : { teamId: optionalText(raw.teamId, 'teamId') as string }) }
  }

  private parseBackupRun(input: unknown): TeamToolBackupRunInput {
    const raw = record(input, 'input')
    return {
      ...(optionalText(raw.teamId, 'teamId') === undefined ? {} : { teamId: optionalText(raw.teamId, 'teamId') as string }),
      previewId: text(raw.previewId, 'previewId'),
      scopeDigest: text(raw.scopeDigest, 'scopeDigest'),
    }
  }

  private parseBackupJob(input: unknown): TeamToolBackupJobInput {
    const raw = record(input, 'input')
    return {
      ...(optionalText(raw.teamId, 'teamId') === undefined ? {} : { teamId: optionalText(raw.teamId, 'teamId') as string }),
      ...(optionalText(raw.jobId, 'jobId') === undefined ? {} : { jobId: optionalText(raw.jobId, 'jobId') as string }),
    }
  }

  private parseBackupList(input: unknown): TeamToolBackupListInput {
    const raw = input === undefined || input === null ? {} : record(input, 'input')
    return { ...(optionalText(raw.teamId, 'teamId') === undefined ? {} : { teamId: optionalText(raw.teamId, 'teamId') as string }) }
  }

  private parseRestoreRequest(input: unknown): TeamToolRestoreRequestInput {
    const raw = record(input, 'input')
    const mode = raw.mode === 'download-only' ? 'download-only' : raw.mode === 'restore-to-new-path' ? 'restore-to-new-path' : undefined
    return {
      ...(optionalText(raw.teamId, 'teamId') === undefined ? {} : { teamId: optionalText(raw.teamId, 'teamId') as string }),
      snapshotId: text(raw.snapshotId, 'snapshotId'),
      ...(mode === undefined ? {} : { mode }),
    }
  }

  private parseTaskInput(input: unknown): TeamToolTaskInput {
    const raw = record(input, 'input')
    const includeActivity = optionalBoolean(raw.includeActivity, 'includeActivity')
    if (raw.activityLimit !== undefined && raw.activityLimit !== null) {
      if (typeof raw.activityLimit !== 'number' || !Number.isInteger(raw.activityLimit)
        || raw.activityLimit < 1 || raw.activityLimit > 100) {
        throw new TopicManagementError('invalid_request', 'activityLimit must be an integer between 1 and 100')
      }
    }
    return {
      taskId: text(raw.taskId, 'taskId'),
      ...(includeActivity === undefined ? {} : { includeActivity }),
      ...(raw.activityLimit === undefined || raw.activityLimit === null
        ? {}
        : { activityLimit: raw.activityLimit }),
    }
  }

  private parseWaitTaskInput(input: unknown): TeamToolWaitTaskInput {
    const raw = record(input, 'input')
    const taskId = text(raw.taskId, 'taskId')
    if (raw.timeoutMs !== undefined && raw.timeoutMs !== null) {
      if (typeof raw.timeoutMs !== 'number' || !Number.isInteger(raw.timeoutMs)
        || raw.timeoutMs < 100 || raw.timeoutMs > 600_000) {
        throw new TopicManagementError('invalid_request', 'timeoutMs must be an integer between 100 and 600000')
      }
    }
    return {
      taskId,
      ...(raw.timeoutMs === undefined || raw.timeoutMs === null ? {} : { timeoutMs: raw.timeoutMs }),
    }
  }

  private parseCancelTask(input: unknown): TeamToolCancelChildTaskInput {
    const raw = record(input, 'input')
    return {
      taskId: text(raw.taskId, 'taskId'),
      ...(optionalText(raw.reason, 'reason') === undefined ? {} : { reason: optionalText(raw.reason, 'reason') as string }),
    }
  }

  private async agentAliases(): Promise<ReadonlyMap<string, string>> {
    return this.deps.agentAliasMap === undefined ? new Map() : await this.deps.agentAliasMap()
  }

  /** Resolve a Coordinator-supplied agentId or alias within the same TeamGroup. */
  private async resolveTeamMemberReference(membership: TeamMembership, reference: string): Promise<string> {
    const normalized = reference.trim()
    if (normalized === '' || membership.members.some(member => member.agentId === normalized)) return normalized
    const aliases = await this.agentAliases()
    for (const [agentId, alias] of aliases) {
      if (alias === normalized && membership.members.some(member => member.agentId === agentId)) return agentId
    }
    return normalized
  }

  async sharedWorkspace(actor: TeamToolActorContext, input: TeamToolSharedWorkspaceInput): Promise<TeamToolSharedWorkspaceResult> {
    if (this.deps.sharedWorkspaces === undefined) {
      throw new TopicManagementError('conflict', 'team shared workspace management is not configured')
    }
    const membership = await this.membership(actor, input.teamId)
    const memberIds = new Set(membership.members.map(member => member.agentId))
    const toView = (view: SharedWorkspaceView): TeamToolSharedWorkspaceView => ({
      resourceId: view.id,
      name: view.name,
      ...(view.ownerAgentId === undefined ? {} : { ownerAgentId: view.ownerAgentId }),
      mountPath: view.mountPath,
      bindings: view.bindings.map(binding => ({
        agentId: binding.agentId,
        mode: binding.mode,
        sandboxStatus: binding.sandboxStatus,
      })),
    })

    if (input.action === 'list') {
      const workspaces = await this.deps.sharedWorkspaces.list()
      const visible = workspaces.filter(workspace => {
        if (membership.actorRole === 'worker') {
          return workspace.bindings.some(binding => binding.agentId === actor.agentId)
        }
        if (workspace.ownerAgentId !== undefined && memberIds.has(workspace.ownerAgentId)) return true
        return workspace.bindings.some(binding => memberIds.has(binding.agentId))
      })
      return { teamId: input.teamId, action: 'list', workspaces: visible.map(toView) }
    }

    if (membership.actorRole !== 'secretary') {
      throw new TopicManagementError('conflict', 'only the current Team Coordinator can grant or revoke shared workspaces')
    }
    await this.assertCoordinatorPermission(membership.group.id, 'team.message_workers')
    const resourceId = input.resourceId
    if (resourceId === undefined) throw new TopicManagementError('invalid_request', 'resourceId is required')
    const targetRef = input.targetAgentId
    if (targetRef === undefined) throw new TopicManagementError('invalid_request', 'targetAgentId is required')
    const targetAgentId = await this.resolveTeamMemberReference(membership, targetRef)
    if (!memberIds.has(targetAgentId)) {
      throw new TopicManagementError('conflict', 'targetAgentId is not a member of the same team group')
    }
    if (targetAgentId === actor.agentId) {
      throw new TopicManagementError('conflict', 'coordinator cannot rebind its own sandbox from inside an active turn')
    }
    const workspaces = await this.deps.sharedWorkspaces.list()
    const resource = workspaces.find(workspace => workspace.id === resourceId)
    if (resource === undefined) throw new TopicManagementError('not_found', `shared workspace not found: ${resourceId}`)
    const teamRelevant = (resource.ownerAgentId !== undefined && memberIds.has(resource.ownerAgentId))
      || resource.bindings.some(binding => memberIds.has(binding.agentId))
    if (!teamRelevant) {
      throw new TopicManagementError('forbidden', `shared workspace ${resourceId} belongs to another team`)
    }

    if (input.action === 'grant') {
      const updated = await this.deps.sharedWorkspaces.bind(resourceId, targetAgentId, {
        mode: input.mode ?? 'ro',
        rebind: input.rebind ?? true,
      })
      return { teamId: input.teamId, action: 'grant', workspaces: [toView(updated)] }
    }
    const updated = await this.deps.sharedWorkspaces.unbind(resourceId, targetAgentId, {
      rebind: input.rebind ?? true,
    })
    return { teamId: input.teamId, action: 'revoke', workspaces: [toView(updated)] }
  }

  async context(actor: TeamToolActorContext): Promise<TeamToolContextView> {
    const agent = await this.requireActor(actor)
    const alias = (await this.agentAliases()).get(agent.id)
    const teams = (await this.deps.groups.listGroupsForAgent(actor.agentId))
      .filter(group => group.kind === 'team' && group.enabled)
    const result: Array<TeamToolContextView['teams'][number]> = []
    let role: TeamToolRole = 'worker'
    for (const group of teams) {
      const membership = await this.membership(actor, group.id)
      role = membership.actorRole
      const coordinator = membership.coordinatorAgentId
      result.push({
        teamId: group.id,
        name: group.name,
        role: membership.actorRole,
        ...(coordinator === undefined ? {} : { secretaryAgentId: coordinator }),
        ...(group.topicId === undefined ? {} : { topicId: group.topicId }),
        ...(membership.actorRole === 'secretary' ? { memberCount: membership.members.length } : {}),
        allowedActions: membership.actorRole === 'secretary'
          ? ['send_to_agent', 'send_to_workers', 'reply_message', 'list_messages', 'get_message', 'delegate_task', 'read_team_task', 'cancel_child_task', 'send_federated_message', 'backup_preview', 'backup_run', 'backup_status', 'backup_list', 'restore_request', 'list_pending_approvals', 'decide_permission', 'shared_workspace_list', 'shared_workspace_grant', 'shared_workspace_revoke']
          : ['send_to_secretary', 'escalate_to_coordinator', 'reply_message', 'list_messages', 'get_message', 'read_own_task', 'shared_workspace_list'],
        // Federation peers expose other Team ids; workers must not discover
        // peers or members beyond their own identity and current coordinator.
        federationPeers: membership.actorRole !== 'secretary' || this.deps.federation === undefined
          ? []
          : (await this.deps.federation.listPeers(actor.agentId))
            .filter(peer => peer.sourceGroupId === group.id)
            .map(peer => ({
              linkId: peer.linkId,
              sourceGroupId: peer.sourceGroupId,
              teamId: peer.teamId,
              name: peer.name,
              direction: peer.direction,
              allowedKinds: peer.allowedKinds,
              ...(peer.secretaryAgentId === undefined ? {} : { secretaryAgentId: peer.secretaryAgentId }),
            })),
      })
    }
    return {
      self: {
        agentId: agent.id,
        displayName: agent.displayName,
        ...(alias === undefined ? {} : { alias }),
        role,
      },
      teams: result,
    }
  }

  async listMembers(actor: TeamToolActorContext, input: TeamToolListMembersInput = {}): Promise<TeamToolListMembersResult> {
    const teamId = await this.resolveTeamId(actor, input.teamId)
    const membership = await this.membership(actor, teamId)
    if (membership.actorRole !== 'secretary') {
      throw new TopicManagementError('conflict', 'only a coordinator can list all team members')
    }
    const coordinator = membership.coordinatorAgentId
    const aliases = await this.agentAliases()
    const members: TeamToolMemberView[] = []
    for (const member of membership.members) {
      const agent = await this.deps.getAgent(member.agentId)
      if (agent === undefined) continue
      const sessions = await this.deps.sessions.listByAgent(member.agentId)
      const activeSessions = sessions.filter(session => session.state !== 'closed')
      const hasTeamSession = pickTeamSession(sessions, membership.group, member.agentId) !== undefined
      const agentTasks = this.deps.tasks === undefined
        ? []
        : this.deps.tasks.listByAgent !== undefined
          ? await this.deps.tasks.listByAgent(member.agentId, { limit: 200 })
          : (await this.deps.tasks.listAll()).filter(task => task.agentId === member.agentId)
      const hasActiveTask = agentTasks.some(task =>
        task.status === 'dispatching'
        || task.status === 'submitted'
        || task.status === 'running'
        || task.status === 'waiting_reply'
        || task.status === 'waiting_approval'
        || task.status === 'waiting_resource'
        || task.status === 'waiting_job')
      const alias = aliases.get(agent.id)
      members.push({
        agentId: agent.id,
        displayName: agent.displayName,
        ...(alias === undefined ? {} : { alias }),
        role: coordinator === agent.id && isAgentCoordinatorCapable(agent) ? 'secretary' : 'worker',
        enabled: agent.enabled,
        online: agent.enabled && agent.health !== 'unhealthy',
        hasActiveSession: activeSessions.length > 0,
        hasTeamSession,
        hasTeamTopicSession: hasTeamSession,
        busy: activeSessions.some(session => session.state === 'busy') || hasActiveTask,
      })
    }
    return { teamId, members }
  }

  private async sharedWorkspaceReferenceText(
    resourceIds: readonly string[] | undefined,
    recipientAgentIds: readonly string[],
  ): Promise<string | undefined> {
    if (resourceIds === undefined || resourceIds.length === 0) return undefined
    if (this.deps.sharedWorkspaces === undefined) {
      throw new TopicManagementError('conflict', 'team shared workspace management is not configured')
    }
    const available = await this.deps.sharedWorkspaces.list()
    const lines: string[] = []
    for (const resourceId of resourceIds) {
      const workspace = available.find(item => item.id === resourceId)
      if (workspace === undefined) {
        throw new TopicManagementError('not_found', `shared workspace not found: ${resourceId}`)
      }
      for (const recipientAgentId of recipientAgentIds) {
        if (!workspace.bindings.some(binding => binding.agentId === recipientAgentId)) {
          throw new TopicManagementError(
            'conflict',
            `recipient ${recipientAgentId} does not have shared workspace ${resourceId} mounted; call team_shared_workspace grant first`,
          )
        }
      }
      lines.push(`- ${workspace.id}: ${workspace.mountPath} (read directly; copy only when modifying)`)
    }
    return ['[SHE shared workspaces]', ...lines].join('\n')
  }

  async sendMessage(actor: TeamToolActorContext, input: TeamToolSendMessageInput): Promise<TeamToolSendMessageResult> {
    const membership = await this.membership(actor, input.teamId)
    if (membership.actorRole === 'secretary') {
      await this.assertCoordinatorPermission(membership.group.id, 'team.message_workers')
    }
    const targets = await this.resolveRecipients(membership, actor.agentId, input.recipient)
    this.assertRateLimit(actor.agentId)
    const actorSession = actor.sessionId === '' ? undefined : await this.deps.sessions.get(actor.sessionId)
    const senderSessionId = actorSession?.agentId === actor.agentId ? actor.sessionId : undefined
    const resourceText = await this.sharedWorkspaceReferenceText(input.sharedWorkspaces, targets.map(target => target.id))
    const pointerLines: string[] = []
    if (input.taskId !== undefined || input.title !== undefined) {
      pointerLines.push(`task: ${input.taskId ?? '-'}${input.title === undefined ? '' : ` · ${input.title}`}`)
    }
    if (input.paths !== undefined && input.paths.length > 0) {
      pointerLines.push('paths:', ...input.paths.map(path => `- ${path}`))
    }
    if (input.text !== undefined) pointerLines.push(input.text)
    const baseText = pointerLines.join('\n')
    const messageText = resourceText === undefined ? baseText : `${baseText}\n\n${resourceText}`
    this.assertTextSize(messageText)
    const messages: CommunicationMessageView[] = []
    const skipped: TeamToolSendMessageResult['skipped'][number][] = []
    for (const target of targets) {
      const result = await this.deps.coordinations.send({
        requestId: actor.requestId,
        senderAgentId: actor.agentId,
        ...(senderSessionId === undefined ? {} : { senderSessionId }),
        groupId: membership.group.id,
        target: { kind: 'agent', agentId: target.id },
        kind: input.kind,
        text: messageText,
        ...(membership.group.topicId === undefined ? {} : { topicId: membership.group.topicId }),
        ...(actor.taskId === undefined ? {} : { taskId: actor.taskId }),
        ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
        ...(input.wake === undefined ? {} : { wake: input.wake }),
        ...(input.replyExpected === undefined ? {} : { replyExpected: input.replyExpected }),
      }, { allowAllSkipped: true })
      messages.push(...result.messages)
      skipped.push(...result.skipped)
    }
    return { messages, skipped }
  }

  async publishArtifact(
    actor: TeamToolActorContext,
    input: TaskPublishArtifactInput,
  ): Promise<TaskPublishArtifactResult> {
    if (actor.taskId === undefined || actor.taskId.trim() === '') {
      throw new TopicManagementError('conflict', 'task_publish_artifact requires an active task')
    }
    if (this.deps.publishTaskArtifact === undefined) {
      throw new TopicManagementError('conflict', 'task artifact publishing is not configured')
    }
    this.assertRateLimit(actor.agentId)
    return await this.deps.publishTaskArtifact({
      taskId: actor.taskId,
      agentId: actor.agentId,
      files: input.files,
      ...(input.caption === undefined ? {} : { caption: input.caption }),
      ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    })
  }

  async replyMessage(actor: TeamToolActorContext, input: TeamToolReplyMessageInput): Promise<TeamToolSendMessageResult> {
    const parent = await this.deps.communications.get(input.messageId)
    if (parent === undefined) throw new TopicManagementError('not_found', `coordination message not found: ${input.messageId}`)
    if (parent.recipient.agentId !== actor.agentId) {
      throw new TopicManagementError('conflict', 'only the original recipient can reply to a coordination message')
    }
    const teamId = parent.recipient.groupId
    if (teamId === undefined) throw new TopicManagementError('conflict', 'coordination message has no TeamGroup scope')
    const senderAgentId = parent.sender.agentId
    if (senderAgentId === undefined) throw new TopicManagementError('conflict', 'coordination parent has no sender agent')
    const currentMembership = await this.membership(actor, teamId)
    if (currentMembership.actorRole === 'worker' && senderAgentId !== currentMembership.coordinatorAgentId) {
      throw new TopicManagementError(
        'conflict',
        `Coordinator changed since message ${parent.id} was sent; ${senderAgentId} is no longer the current Coordinator. Send a new message with recipient kind coordinator or use team_escalate_to_coordinator.`,
      )
    }
    const kind = input.kind ?? (parent.kind === 'coordination.request' ? 'coordination.response' : 'coordination.notice')
    if (parent.sender.groupId !== undefined && parent.sender.groupId !== teamId) {
      if (this.deps.federation === undefined) {
        throw new TopicManagementError('conflict', 'team federation is not configured')
      }
      const result = await this.deps.federation.send({
        requestId: actor.requestId,
        senderAgentId: actor.agentId,
        senderSessionId: actor.sessionId,
        sourceGroupId: teamId,
        targetGroupId: parent.sender.groupId,
        kind,
        text: input.text,
        replyToMessageId: parent.id,
      })
      return { messages: [result.message], skipped: [] }
    }
    return await this.sendMessage(actor, {
      teamId,
      recipient: { kind: 'agent', agentId: senderAgentId },
      kind,
      text: input.text,
      replyToMessageId: parent.id,
      ...(input.wake === undefined ? {} : { wake: input.wake }),
      ...(input.replyExpected === undefined ? {} : { replyExpected: input.replyExpected }),
    })
  }

  async listMessages(actor: TeamToolActorContext, input: TeamToolListMessagesInput): Promise<TeamToolListMessagesResult> {
    await this.membership(actor, input.teamId)
    const limit = input.limit ?? 20
    const rows = await this.deps.communications.list({ recipientGroupId: input.teamId, limit: 500 })
    const actorId = actor.agentId
    const visible = rows
      .filter(message => message.sender.agentId === actorId || message.recipient.agentId === actorId)
      .filter(message => input.direction === undefined || input.direction === 'all'
        || (input.direction === 'inbox' ? message.recipient.agentId === actorId : message.sender.agentId === actorId))
      .filter(message => input.state === undefined || message.state === input.state)
      .filter(message => input.threadId === undefined || message.correlation.threadId === input.threadId)
    const unreadCount = visible.filter(message => communicationUnread(message)).length
    if (input.after !== undefined) {
      const anchorIndex = visible.findIndex(message => message.id === input.after)
      if (anchorIndex === -1) {
        throw new TopicManagementError('not_found', `after cursor message not found in this Team: ${input.after}`)
      }
      // Repository rows are newest-first; slice newer messages and return them
      // oldest-first for deterministic incremental consumption.
      const newer = visible.slice(0, anchorIndex).reverse()
      const filtered = input.unreadOnly === true
        ? newer.filter(message => communicationUnread(message))
        : newer
      const page = filtered.slice(0, limit)
      return {
        teamId: input.teamId,
        messages: page.map(message => this.messageView(input.teamId, message)),
        ...(page.length > 0 ? { nextCursor: page[page.length - 1]!.id } : { nextCursor: input.after }),
        hasMore: filtered.length > page.length,
        unreadCount,
      }
    }
    const filtered = input.unreadOnly === true
      ? visible.filter(message => communicationUnread(message))
      : visible
    const sortedDescending = [...filtered].sort((left, right) =>
      right.createdAt - left.createdAt || right.id.localeCompare(left.id))
    const page = sortedDescending.slice(0, limit)
    return {
      teamId: input.teamId,
      messages: page.map(message => this.messageView(input.teamId, message)),
      ...(page.length > 0 ? { nextCursor: page[0]!.id } : {}),
      hasMore: filtered.length > page.length,
      unreadCount,
    }
  }

  private messageView(teamId: string, message: CommunicationMessage): TeamToolMessageView {
    return {
      id: message.id,
      teamId,
      kind: message.kind,
      state: message.state,
      priority: message.priority,
      ...(message.sender.agentId === undefined ? {} : { senderAgentId: message.sender.agentId }),
      ...(message.recipient.agentId === undefined ? {} : { recipientAgentId: message.recipient.agentId }),
      ...(message.correlation.threadId === undefined ? {} : { threadId: message.correlation.threadId }),
      ...(message.correlation.parentMessageId === undefined ? {} : { parentMessageId: message.correlation.parentMessageId }),
      summary: messageSummary(message),
      attempt: message.attempt,
      ...(message.lastError === undefined ? {} : { lastError: message.lastError }),
      createdAt: message.createdAt,
      wake: communicationWake(message),
      replyExpected: communicationReplyExpected(message),
    }
  }

  async getMessage(actor: TeamToolActorContext, messageId: string): Promise<TeamToolMessageDetailView> {
    const message = await this.deps.communications.get(messageId)
    if (message === undefined) throw new TopicManagementError('not_found', `communication not found: ${messageId}`)
    if (message.sender.agentId !== actor.agentId && message.recipient.agentId !== actor.agentId) {
      throw new TopicManagementError('conflict', 'communication is not visible to this agent')
    }
    const teamId = message.recipient.groupId
    if (teamId === undefined) throw new TopicManagementError('conflict', 'communication has no TeamGroup scope')
    await this.membership(actor, teamId)
    return { ...communicationDetailView(message), teamId }
  }

  private pathInsideMount(path: string, mountPath: string): boolean {
    const normalized = path.replace(/\/+$/, '')
    const mount = mountPath.replace(/\/+$/, '')
    return normalized === mount || normalized.startsWith(`${mount}/`)
  }

  /**
   * Resolve the actual shared mounts visible to the Coordinator and Worker.
   * The broker view is authoritative when configured; unit/legacy contexts
   * without it fall back to the deterministic personal-folder contract.
   */
  private async resolveDelegationMountPlan(
    coordinatorAgentId: string,
    workerAgentId: string,
  ): Promise<{
    readonly workerMountPath: string
    readonly workerWritableMounts: readonly string[]
    readonly workerReadableMounts: readonly string[]
    readonly coordinatorReadableMounts: readonly string[]
  }> {
    const fallbackWorkerMount = personalSharedMountPath(workerAgentId)
    const fallbackCoordinatorMount = personalSharedMountPath(coordinatorAgentId)
    const fallback = {
      workerMountPath: fallbackWorkerMount,
      workerWritableMounts: [fallbackWorkerMount],
      workerReadableMounts: [fallbackWorkerMount, fallbackCoordinatorMount],
      coordinatorReadableMounts: [fallbackCoordinatorMount, fallbackWorkerMount],
    }
    if (this.deps.sharedWorkspaces === undefined) return fallback
    const views = await Promise.resolve(this.deps.sharedWorkspaces.list()).catch(() => undefined)
    if (views === undefined) return fallback
    const bindingsFor = (agentId: string) => views.flatMap(view =>
      view.bindings
        .filter(binding => binding.agentId === agentId)
        .map(binding => ({ mountPath: view.mountPath, mode: binding.mode })))
    const workerBindings = bindingsFor(workerAgentId)
    const coordinatorBindings = bindingsFor(coordinatorAgentId)
    if (workerBindings.length === 0 && coordinatorBindings.length === 0) return fallback
    const workerWritableMounts = [...new Set([
      ...workerBindings.filter(binding => binding.mode === 'rw').map(binding => binding.mountPath),
      // The deterministic personal folder remains the canonical Worker write
      // target even when a partial view only lists extra shared resources.
      fallbackWorkerMount,
    ])]
    const workerReadableMounts = [...new Set([
      ...workerBindings.map(binding => binding.mountPath),
      fallbackWorkerMount,
    ])]
    const coordinatorReadableMounts = [...new Set([
      ...coordinatorBindings.map(binding => binding.mountPath),
      fallbackCoordinatorMount,
    ])]
    return {
      workerMountPath: workerBindings.find(binding => binding.mode === 'rw')?.mountPath ?? fallbackWorkerMount,
      workerWritableMounts,
      workerReadableMounts,
      coordinatorReadableMounts,
    }
  }

  private assertPathUnderMounts(
    path: string,
    field: string,
    mounts: readonly string[],
    message: string,
  ): void {
    if (mounts.some(mount => this.pathInsideMount(path, mount))) return
    throw new TopicManagementError(
      'invalid_request',
      `${field} ${message}: ${mounts.length === 0 ? '(none mounted)' : mounts.join(', ')}`,
    )
  }

  async delegateTask(actor: TeamToolActorContext, input: TeamToolDelegateTaskInput): Promise<TeamToolDelegateTaskResult> {
    if (this.deps.teamLock === undefined) return await this.delegateTaskUnlocked(actor, input)
    return await this.deps.teamLock.runExclusive(input.teamId, async () => await this.delegateTaskUnlocked(actor, input))
  }

  private async delegateTaskUnlocked(actor: TeamToolActorContext, input: TeamToolDelegateTaskInput): Promise<TeamToolDelegateTaskResult> {
    const taskServices = this.requireTaskServices()
    const membership = await this.membership(actor, input.teamId)
    if (membership.actorRole !== 'secretary') {
      throw new TopicManagementError('conflict', 'only the current Team Coordinator can delegate team tasks')
    }
    const policy = await this.requireCoordinatorPolicy(membership.group.id, 'team.delegate_task')
    const actorAgent = await this.requireActor(actor)
    if (!isAgentCoordinatorCapable(actorAgent)) {
      throw new TopicManagementError(
        'conflict',
        `agent ${actor.agentId} is not coordinator-capable: ${actorAgent.capabilityProfile?.reason ?? 'team tools unavailable'}`,
      )
    }
    const workerAgentId = await this.resolveTeamMemberReference(membership, input.workerAgentId)
    const member = membership.members.find(item => item.agentId === workerAgentId)
    if (member === undefined) throw new TopicManagementError('conflict', 'worker is not a member of the same team group')
    const worker = await this.deps.getAgent(workerAgentId)
    if (worker === undefined || !worker.enabled) throw new TopicManagementError('conflict', `worker agent is unavailable: ${workerAgentId}`)
    if (worker.id === actor.agentId) throw new TopicManagementError('conflict', 'cannot delegate a task to the same agent')

    let parentTask: Task | undefined
    let delegationDepth = 1
    if (actor.taskId !== undefined && actor.taskId !== '') {
      parentTask = await taskServices.tasks.get(actor.taskId)
      if (parentTask === undefined) throw new TopicManagementError('not_found', `parent task not found: ${actor.taskId}`)
      if (parentTask.agentId !== actor.agentId) {
        throw new TopicManagementError('conflict', 'only the agent executing the parent task can delegate it')
      }
      if (parentTask.teamGroupId !== undefined && parentTask.teamGroupId !== membership.group.id) {
        throw new TopicManagementError('conflict', 'parent task belongs to another TeamGroup')
      }
      delegationDepth = (parentTask.delegationDepth ?? 0) + 1
    }
    if (delegationDepth > policy.maxDelegationDepth) {
      throw new TopicManagementError(
        'conflict',
        `delegation depth ${String(delegationDepth)} exceeds team policy limit ${String(policy.maxDelegationDepth)}`,
      )
    }

    const existingFanout = parentTask === undefined
      ? (taskServices.tasks.countNonCancelledByGroupCreator !== undefined
          ? await taskServices.tasks.countNonCancelledByGroupCreator(membership.group.id, actor.agentId)
          : (await taskServices.tasks.listAll()).filter(task =>
              task.teamGroupId === membership.group.id
              && task.createdByAgentId === actor.agentId
              && task.status !== 'cancelled').length)
      : (taskServices.tasks.countNonCancelledByParent !== undefined
          ? await taskServices.tasks.countNonCancelledByParent(parentTask.id)
          : (await taskServices.tasks.listAll()).filter(task =>
              task.parentTaskId === parentTask!.id && task.status !== 'cancelled').length)
    if (existingFanout >= policy.maxFanout) {
      throw new TopicManagementError(
        'conflict',
        `delegation fanout ${String(existingFanout + 1)} exceeds team policy limit ${String(policy.maxFanout)}`,
      )
    }

    const actorSession = actor.sessionId === '' ? undefined : await this.deps.sessions.get(actor.sessionId)
    const createdByAgentSessionId = actorSession?.agentId === actor.agentId ? actor.sessionId : undefined
    // Topic is an optional label: inherit a parent/Team label when present but
    // never force a hidden placeholder for Workspace/Team scoped delegation.
    const inheritedTopicId = parentTask?.topicId ?? membership.group.topicId
    const inheritedWorkspaceId = parentTask?.workspaceId ?? actor.workspaceId

    // C1: the host owns the Worker result path. If the caller omitted it, we
    // preallocate the child task id so the request, task record, assignment
    // message and Worker prompt all receive the exact same path atomically.
    const mountPlan = await this.resolveDelegationMountPlan(actor.agentId, worker.id)
    if (mountPlan.workerWritableMounts.length === 0) {
      throw new TopicManagementError(
        'conflict',
        `target Worker ${worker.id} has no writable shared mount; run Team shared-folder sync before delegating`,
      )
    }
    const preallocatedTaskId = input.resultPath === undefined ? this.deps.ids.next('task') : undefined
    const resolvedResultPath = input.resultPath
      ?? `${personalTaskDirAtMountPath(mountPlan.workerMountPath, preallocatedTaskId!, inheritedWorkspaceId)}/result.md`
    if (parentTask !== undefined && resolvedResultPath.includes(`/tasks/${parentTask.id}/`)) {
      throw new TopicManagementError(
        'invalid_request',
        'resultPath must use the delegated child task id; omit resultPath to let SHE generate the Worker path',
      )
    }
    this.assertPathUnderMounts(
      resolvedResultPath,
      'resultPath',
      mountPlan.workerWritableMounts,
      "must be inside the target Worker's writable shared mount",
    )
    for (const [index, briefPath] of (input.briefPath === undefined ? [] : [input.briefPath]).entries()) {
      this.assertPathUnderMounts(
        briefPath,
        index === 0 ? 'briefPath' : `briefPath[${String(index)}]`,
        mountPlan.coordinatorReadableMounts,
        'must be readable by the Coordinator',
      )
      this.assertPathUnderMounts(
        briefPath,
        'briefPath',
        mountPlan.workerReadableMounts,
        'must be readable by the target Worker',
      )
    }
    for (const [index, inputPath] of (input.inputPaths ?? []).entries()) {
      this.assertPathUnderMounts(
        inputPath,
        `inputPaths[${String(index)}]`,
        mountPlan.coordinatorReadableMounts,
        'must be readable by the Coordinator',
      )
      this.assertPathUnderMounts(
        inputPath,
        `inputPaths[${String(index)}]`,
        mountPlan.workerReadableMounts,
        'must be readable by the target Worker',
      )
    }

    const resourceText = await this.sharedWorkspaceReferenceText(input.sharedWorkspaces, [worker.id])
    const title = this.derivedDelegationTitle({ ...input, resultPath: resolvedResultPath })
    const requestText = this.composeDelegateRequest({ ...input, title, resultPath: resolvedResultPath }, resourceText)
    this.assertTextSize(requestText)

    const submitted = await taskServices.taskSubmission.submit({
      ...(inheritedTopicId === undefined ? {} : { topicId: inheritedTopicId }),
      ...(inheritedWorkspaceId === undefined ? {} : { workspaceId: inheritedWorkspaceId }),
      request: requestText,
      title,
      target: { kind: 'agent', agentId: worker.id },
      sessionMode: 'new',
      ...(parentTask === undefined ? {} : { parentTaskId: parentTask.id }),
      ...(parentTask === undefined || parentTask.attachments.length === 0 ? {} : { attachments: parentTask.attachments }),
    }, {
      createdByAgentId: actor.agentId,
      ...(createdByAgentSessionId === undefined ? {} : { createdByAgentSessionId }),
      teamGroupId: membership.group.id,
      delegationDepth,
      coordinatorAgentId: policy.agentId,
      // Worker outputs live in the Worker's own personal shared folder even
      // when the task inherits the Team Workspace scope for event/path
      // alignment. Keep the Workspace root write lock for Coordinator /
      // Integrator tasks instead of serializing every Worker behind it.
      // Callers may explicitly request workspace-root through the strictly
      // validated TeamToolDelegateTaskInput enum when root writes are needed.
      workspaceWriteIntent: input.workspaceWriteIntent ?? 'personal-shared-folder',
      resultPath: resolvedResultPath,
      ...(preallocatedTaskId === undefined ? {} : { preallocatedTaskId }),
    })
    if (actorSession !== undefined && actorSession.agentId === actor.agentId) {
      const stamped = stampTeamSessionGroup(actorSession, membership.group.id)
      const epochMetadata = teamSessionEpochMetadata([membership.group])
      const needsEpoch = Object.entries(epochMetadata).some(([key, value]) => stamped.metadata?.[key] !== value)
      if (teamSessionGroupId(actorSession) !== membership.group.id || needsEpoch) {
        await this.deps.sessions.save({
          ...stamped,
          metadata: { ...(stamped.metadata ?? {}), ...epochMetadata },
          updatedAt: this.deps.clock.now(),
        })
      }
    }
    return {
      task: submitted.task,
      delegationDepth,
      taskId: submitted.task.taskId,
      ...(submitted.task.title === undefined ? {} : { title: submitted.task.title }),
      seq: submitted.task.seq,
      ...(submitted.task.parentTaskId === undefined ? {} : { parentTaskId: submitted.task.parentTaskId }),
      ...(submitted.task.rootTaskId === undefined ? {} : { rootTaskId: submitted.task.rootTaskId }),
      workerSharedPath: mountPlan.workerMountPath,
      resultPath: resolvedResultPath,
    }
  }

  async escalateToCoordinator(
    actor: TeamToolActorContext,
    input: TeamToolEscalateToCoordinatorInput,
  ): Promise<TeamToolEscalateToCoordinatorResult> {
    const membership = await this.membership(actor, input.teamId)
    if (membership.actorRole !== 'worker') {
      throw new TopicManagementError('conflict', 'only a worker can escalate a user request to the coordinator')
    }
    const coordinatorAgentId = membership.coordinatorAgentId
    if (coordinatorAgentId === undefined || coordinatorAgentId === '') {
      throw new TopicManagementError('conflict', 'team has no active coordinator for this escalation')
    }
    if (coordinatorAgentId === actor.agentId) {
      throw new TopicManagementError('conflict', 'coordinator cannot escalate to itself')
    }
    this.assertRateLimit(actor.agentId)
    this.assertTextSize(input.text)
    const actorSession = actor.sessionId === '' ? undefined : await this.deps.sessions.get(actor.sessionId)
    const senderSessionId = actorSession?.agentId === actor.agentId ? actor.sessionId : undefined
    const needsOwner = input.needsOwner === true
    const result = await this.deps.coordinations.send({
      requestId: actor.requestId,
      senderAgentId: actor.agentId,
      ...(senderSessionId === undefined ? {} : { senderSessionId }),
      groupId: membership.group.id,
      target: { kind: 'agent', agentId: coordinatorAgentId },
      kind: 'user.escalation',
      wake: true,
      replyExpected: true,
      batchable: true,
      text: [
        '[SHE USER ESCALATION]',
        `summary: ${input.summary}`,
        `needsOwner: ${String(needsOwner)}`,
        `sourceTaskId: ${actor.taskId ?? '-'}`,
        '',
        input.text,
      ].join('\n'),
      ...(membership.group.topicId === undefined ? {} : { topicId: membership.group.topicId }),
    }, { allowAllSkipped: true, deferNoSession: true })
    const message = result.messages[0]
    if (message === undefined) {
      throw new TopicManagementError('conflict', 'coordinator has no available session for the escalation')
    }
    return { message, coordinatorAgentId, needsOwner }
  }

  async getTask(actor: TeamToolActorContext, input: TeamToolTaskInput): Promise<ReturnType<typeof topicTaskView>> {
    this.requireTaskServices()
    const task = await this.requireTaskForActor(actor, input.taskId)
    return topicTaskView(task)
  }

  async readResult(actor: TeamToolActorContext, input: TeamToolTaskInput): Promise<TeamToolTaskResultView> {
    const taskServices = this.requireTaskServices()
    await this.requireTaskForActor(actor, input.taskId)
    const detail = await taskServices.taskLifecycle.get(input.taskId)
    if (detail === undefined) throw new TopicManagementError('not_found', `task not found: ${input.taskId}`)
    const reports = (await this.deps.communications.list({ taskId: input.taskId, limit: 100 }))
      .filter(message => message.kind === 'task.report')
      .map(communicationView)
    const activity = summarizeToolActivity(detail.events, {
      includeCalls: input.includeActivity === true,
      ...(input.activityLimit === undefined ? {} : { limit: input.activityLimit }),
    })
    return { task: detail.task, artifacts: detail.artifacts, reports, activity }
  }

  async waitTask(actor: TeamToolActorContext, input: TeamToolWaitTaskInput): Promise<TeamToolWaitTaskResultView> {
    const taskServices = this.requireTaskServices()
    const child = await this.requireTaskForActor(actor, input.taskId)
    if (child.parentTaskId === undefined) {
      throw new TopicManagementError('conflict', 'team_wait_for_task only waits on a delegated child task')
    }
    if (this.deps.taskWaits === undefined) {
      throw new TopicManagementError('conflict', 'task wait service is not configured')
    }
    const parentTaskId = actor.taskId?.trim() || child.parentTaskId
    if (parentTaskId === child.id) {
      throw new TopicManagementError('conflict', 'a task cannot wait on itself')
    }
    const outcome = await this.deps.taskWaits.waitForChildTask({
      childTaskId: child.id,
      parentTaskId,
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    })
    const latest = outcome.task
    const reports = await this.deps.communications.list({ taskId: child.id, limit: 20 })
    const reportSummary = [...reports]
      .reverse()
      .find(message => message.kind === 'task.report' && message.payload.type === 'task-report')
    return {
      task: topicTaskView(latest),
      timedOut: outcome.timedOut,
      ...(outcome.wait === undefined ? {} : { waitId: outcome.wait.id }),
      ...(latest.resultPath === undefined ? {} : { resultPath: latest.resultPath }),
      ...(reportSummary?.payload.type === 'task-report'
        ? { reportSummary: reportSummary.payload.summary }
        : {}),
    }
  }

  async cancelChildTask(actor: TeamToolActorContext, input: TeamToolCancelChildTaskInput): Promise<TeamToolTaskResultView['task']> {
    const taskServices = this.requireTaskServices()
    const task = await this.requireTaskForActor(actor, input.taskId)
    const membership = await this.membership(actor, task.teamGroupId!)
    if (membership.actorRole !== 'secretary') {
      throw new TopicManagementError('conflict', 'only the current Team Coordinator can cancel a delegated child task')
    }
    await this.assertCoordinatorPermission(membership.group.id, 'team.cancel_child_task')
    if (task.parentTaskId === undefined) {
      throw new TopicManagementError('conflict', 'only delegated child tasks can be cancelled by this tool')
    }
    const detail = await taskServices.taskLifecycle.cancel(task.id, {
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    })
    return detail.task
  }

  private requireTaskServices(): {
    readonly tasks: TaskRepository
    readonly taskSubmission: TaskSubmissionService
    readonly taskLifecycle: TaskLifecycleService
  } {
    if (this.deps.tasks === undefined || this.deps.taskSubmission === undefined || this.deps.taskLifecycle === undefined) {
      throw new TopicManagementError('conflict', 'team task tools are not configured')
    }
    return {
      tasks: this.deps.tasks,
      taskSubmission: this.deps.taskSubmission,
      taskLifecycle: this.deps.taskLifecycle,
    }
  }

  private async requireTaskForActor(actor: TeamToolActorContext, taskId: string): Promise<Task> {
    const taskServices = this.requireTaskServices()
    const task = await taskServices.tasks.get(taskId)
    if (task === undefined) throw new TopicManagementError('not_found', `task not found: ${taskId}`)
    if (task.teamGroupId === undefined) throw new TopicManagementError('conflict', 'task is not owned by a TeamGroup')
    const membership = await this.membership(actor, task.teamGroupId)
    const isCoordinator = membership.actorRole === 'secretary'
    if (!isCoordinator && task.agentId !== actor.agentId) {
      throw new TopicManagementError('conflict', 'worker can only read its own delegated tasks')
    }
    return task
  }

  async previewBackup(actor: TeamToolActorContext, input: TeamToolBackupPreviewInput): Promise<TeamToolBackupPreviewResult> {
    const teamId = await this.resolveTeamId(actor, input.teamId)
    const membership = await this.membership(actor, teamId)
    if (membership.actorRole !== 'secretary') throw new TopicManagementError('conflict', 'only the current leader/secretary can preview group backup')
    if (this.deps.groupBackup === undefined) throw new TopicManagementError('conflict', 'group backup tools are not configured')
    return await this.deps.groupBackup.preview(teamId, { kind: 'agent', id: actor.agentId, channel: 'agent' })
  }

  async runBackup(actor: TeamToolActorContext, input: TeamToolBackupRunInput): Promise<TeamToolBackupRunResult> {
    const teamId = await this.resolveTeamId(actor, input.teamId)
    const membership = await this.membership(actor, teamId)
    if (membership.actorRole !== 'secretary') throw new TopicManagementError('conflict', 'only the current leader/secretary can start group backup')
    if (this.deps.groupBackup === undefined) throw new TopicManagementError('conflict', 'group backup tools are not configured')
    return await this.deps.groupBackup.start(teamId, { previewId: input.previewId, scopeDigest: input.scopeDigest }, { kind: 'agent', id: actor.agentId, channel: 'agent' })
  }

  async getBackupJob(actor: TeamToolActorContext, input: TeamToolBackupJobInput): Promise<TeamToolBackupJobResult> {
    const teamId = await this.resolveTeamId(actor, input.teamId)
    await this.membership(actor, teamId)
    if (this.deps.groupBackup === undefined) throw new TopicManagementError('conflict', 'group backup tools are not configured')
    if (input.jobId === undefined) return await this.deps.groupBackup.list(teamId)
    const job = await this.deps.groupBackup.get(teamId, input.jobId)
    if (job === undefined) throw new TopicManagementError('not_found', `backup job not found: ${input.jobId}`)
    return job
  }

  async listBackups(actor: TeamToolActorContext, input: TeamToolBackupListInput): Promise<TeamToolBackupListResult> {
    const teamId = await this.resolveTeamId(actor, input.teamId)
    await this.membership(actor, teamId)
    if (this.deps.groupBackup === undefined) throw new TopicManagementError('conflict', 'group backup tools are not configured')
    return await this.deps.groupBackup.list(teamId)
  }

  async requestRestore(actor: TeamToolActorContext, input: TeamToolRestoreRequestInput): Promise<TeamToolRestoreRequestResult> {
    const teamId = await this.resolveTeamId(actor, input.teamId)
    const membership = await this.membership(actor, teamId)
    if (membership.actorRole !== 'secretary') throw new TopicManagementError('conflict', 'only the current leader/secretary can request group restore')
    if (this.deps.groupBackup === undefined) throw new TopicManagementError('conflict', 'group backup tools are not configured')
    return await this.deps.groupBackup.requestRestore(teamId, {
      snapshotId: input.snapshotId,
      mode: input.mode ?? 'restore-to-new-path',
    }, { kind: 'agent', id: actor.agentId, channel: 'agent' })
  }

  private async listPendingApprovals(
    actor: TeamToolActorContext,
    input: TeamToolListPendingApprovalsInput,
  ): Promise<TeamToolListPendingApprovalsResult> {
    const membership = await this.membership(actor, input.teamId)
    if (membership.actorRole !== 'secretary') {
      throw new TopicManagementError('conflict', 'only a secretary can list delegated approval requests')
    }
    if (this.deps.approvals === undefined) {
      throw new TopicManagementError('conflict', 'approval service is not configured')
    }
    const records = await this.deps.approvals.list({ kind: 'permission', status: 'pending', teamGroupId: input.teamId })
    const approvals = records
      .filter(record => record.request.context?.delegatedByAgentId === actor.agentId)
      .sort((left, right) => right.request.requestedAt - left.request.requestedAt || left.request.approvalId.localeCompare(right.request.approvalId))
      .slice(0, input.limit ?? 50)
      .map(approvalRecordToView)
    return { teamId: input.teamId, approvals }
  }

  private async decidePermission(
    actor: TeamToolActorContext,
    input: TeamToolDecidePermissionInput,
  ): Promise<TeamToolDecidePermissionResult> {
    const membership = await this.membership(actor, input.teamId)
    if (membership.actorRole !== 'secretary') {
      throw new TopicManagementError('conflict', 'only a secretary can decide delegated permission approvals')
    }
    if (this.deps.approvals === undefined || this.deps.approvalGrants === undefined
      || this.deps.approvalAuthorizer === undefined || this.deps.resolvePermissionApproval === undefined) {
      throw new TopicManagementError('conflict', 'team approval tools are not configured')
    }
    const record = await this.deps.approvals.get(input.approvalId)
    if (record === undefined) throw new TopicManagementError('not_found', `approval not found: ${input.approvalId}`)
    if (record.request.kind !== 'permission') {
      throw new TopicManagementError('conflict', 'team_decide_permission only accepts permission approvals')
    }
    if (record.status !== 'pending') throw new TopicManagementError('conflict', `approval is ${record.status}`)
    if (record.request.context?.teamGroupId !== input.teamId) {
      throw new TopicManagementError('conflict', 'approval belongs to another TeamGroup')
    }
    if (record.request.context?.delegatedByAgentId !== actor.agentId) {
      throw new TopicManagementError('conflict', 'approval was not delegated by this secretary')
    }
    const candidates = input.grantId === undefined
      ? (await this.deps.approvalGrants.listAll())
          .filter(grant =>
            grant.granteeAgentId === actor.agentId
            && grant.teamGroupId === input.teamId
            && grant.revokedAt === undefined
            && grant.expiresAt > this.deps.clock.now()
            && (grant.maxUses === undefined || Math.max(grant.usedCount ?? 0, grant.usedApprovalIds?.length ?? 0) < grant.maxUses))
          .sort((left, right) => left.grantId.localeCompare(right.grantId))
      : [await this.deps.approvalGrants.get(input.grantId)]
          .filter((grant): grant is NonNullable<typeof grant> => grant !== undefined)
    if (candidates.length === 0) {
      throw new TopicManagementError('conflict', 'no active ApprovalGrant covers this secretary and team')
    }

    // A secretary can hold more than one grant. Try all active candidates in a
    // deterministic order instead of rejecting because the first grant happens
    // to be outside the request's tool/path/risk scope.
    let principal: ApprovalPrincipal | undefined
    let grantId: string | undefined
    let denied: { readonly code: string; readonly reason: string } | undefined
    for (const candidate of candidates) {
      const candidatePrincipal: ApprovalPrincipal = { kind: 'leader', id: actor.agentId, grantId: candidate.grantId }
      const authority = await this.deps.approvalAuthorizer.authorize({ record, actor: candidatePrincipal, action: 'resolve' })
      if (authority.allowed) {
        principal = candidatePrincipal
        grantId = authority.grant?.grantId ?? candidate.grantId
        break
      }
      denied = { code: authority.code, reason: authority.reason }
    }
    if (principal === undefined || grantId === undefined) {
      throw new TopicManagementError(
        'forbidden',
        `approval decision denied (${denied?.code ?? 'no_grant'}): ${denied?.reason ?? 'no grant covers this approval'}`,
      )
    }

    const expectedEffect = input.decision === 'approve' ? 'approve' : 'reject'
    const option = input.optionId === undefined
      ? record.request.options.find(candidate => candidate.scope === 'once' && (candidate.effect === expectedEffect || (expectedEffect === 'reject' && candidate.effect === 'cancel')))
      : record.request.options.find(candidate => candidate.optionId === input.optionId)
    if (option === undefined || option.scope !== 'once'
      || (expectedEffect === 'approve' ? option.effect !== 'approve' : option.effect !== 'reject' && option.effect !== 'cancel')) {
      throw new TopicManagementError('invalid_request', 'optionId is not a canonical once-scoped option for this decision')
    }

    // Reserve the use before committing the decision. If resolution fails
    // (expired/race/storage), release the reservation so failed attempts do not
    // burn a bounded grant use.
    const grant = await this.deps.approvalGrants.get(grantId)
    if (grant === undefined) throw new TopicManagementError('conflict', 'selected ApprovalGrant disappeared')
    await this.deps.approvalAuthorizer.consumeGrantUse(grant, record.request.approvalId)
    try {
      const approval = await this.deps.resolvePermissionApproval({
        approvalId: record.request.approvalId,
        decision: input.decision,
        optionId: option.optionId,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        principal,
      })
      return { teamId: input.teamId, approval }
    } catch (error) {
      // Release only when the decision did not commit. If the kernel resolved
      // the approval but a later projection/reply step failed, the grant use is
      // real and must remain charged.
      const latest = await this.deps.approvals.get(record.request.approvalId).catch(() => undefined)
      if (latest === undefined || latest.status === 'pending' || latest.status === 'expired' || latest.status === 'cancelled') {
        await this.deps.approvalAuthorizer.releaseGrantUse(grantId, record.request.approvalId).catch(() => undefined)
      }
      throw error
    }
  }

  async sendFederatedMessage(
    actor: TeamToolActorContext,
    input: TeamToolSendFederatedMessageInput,
  ): Promise<TeamToolSendFederatedMessageResult> {
    const membership = await this.membership(actor, input.sourceTeamId)
    if (membership.actorRole !== 'secretary') {
      throw new TopicManagementError('conflict', 'only the current Team Coordinator can send federated messages')
    }
    await this.assertCoordinatorPermission(input.sourceTeamId, 'team.send_federated_message')
    if (this.deps.federation === undefined) {
      throw new TopicManagementError('conflict', 'team federation is not configured')
    }
    this.assertRateLimit(actor.agentId)
    return await this.deps.federation.send({
      requestId: actor.requestId,
      senderAgentId: actor.agentId,
      senderSessionId: actor.sessionId,
      sourceGroupId: input.sourceTeamId,
      targetGroupId: input.targetTeamId,
      kind: input.kind,
      text: input.text,
      ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
    })
  }

  private async requireActor(actor: TeamToolActorContext): Promise<AgentInstanceView> {
    const agent = await this.deps.getAgent(actor.agentId)
    if (agent === undefined || !agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${actor.agentId}`)
    return agent
  }

  private async membership(actor: TeamToolActorContext, teamId: string): Promise<TeamMembership> {
    const agent = await this.requireActor(actor)
    const group = await this.deps.groups.get(teamId)
    if (group === undefined) throw new TopicManagementError('not_found', `team group not found: ${teamId}`)
    if (group.kind !== 'team') throw new TopicManagementError('conflict', `group is not a team group: ${teamId}`)
    if (!group.enabled) throw new TopicManagementError('conflict', `team group is disabled: ${teamId}`)
    const members = (await this.deps.groups.listMembers(teamId)).filter(member => member.enabled)
    if (!members.some(member => member.agentId === actor.agentId)) {
      throw new TopicManagementError('conflict', `agent is not a member of team group ${teamId}`)
    }
    // Resolve through TeamLeadGrantService so Coordinator expiry/revocation has
    // one authoritative answer everywhere. Fallback keeps isolated unit tests
    // without the grant service consistent with the persisted group field.
    const coordinatorAgentId = this.deps.teamLeadGrants === undefined
      ? group.coordinatorAgentId
      : await this.deps.teamLeadGrants.coordinatorAgentId(group.id)
    const actorRole: TeamToolRole = coordinatorAgentId === actor.agentId && isAgentCoordinatorCapable(agent)
      ? 'secretary'
      : 'worker'
    return {
      group,
      members,
      actorRole,
      ...(coordinatorAgentId === undefined || coordinatorAgentId === '' ? {} : { coordinatorAgentId }),
    }
  }

  private async requireCoordinatorPolicy(teamGroupId: string, permission: TeamLeadPermission) {
    if (this.deps.teamLeadGrants === undefined) {
      throw new TopicManagementError('conflict', 'team coordinator policy is not configured')
    }
    const policy = await this.deps.teamLeadGrants.coordinatorPolicy(teamGroupId)
    if (policy === undefined) {
      throw new TopicManagementError('conflict', `team ${teamGroupId} has no active coordinator`)
    }
    if (!policy.permissions.includes(permission)) {
      throw new TopicManagementError('conflict', `coordinator lacks required permission: ${permission}`)
    }
    return policy
  }

  private async assertCoordinatorPermission(teamGroupId: string, permission: TeamLeadPermission): Promise<void> {
    await this.requireCoordinatorPolicy(teamGroupId, permission)
  }

  private async resolveTeamId(actor: TeamToolActorContext, requested: string | undefined): Promise<string> {
    if (requested !== undefined) {
      await this.membership(actor, requested)
      return requested
    }
    const teams = (await this.deps.groups.listGroupsForAgent(actor.agentId)).filter(group => group.kind === 'team' && group.enabled)
    if (teams.length === 0) throw new TopicManagementError('conflict', 'agent does not belong to an enabled team group')
    if (teams.length > 1) throw new TopicManagementError('invalid_request', 'teamId is required when the agent belongs to multiple teams')
    return teams[0]!.id
  }

  private async resolveRecipients(membership: TeamMembership, actorAgentId: string, recipient: TeamToolRecipient): Promise<readonly AgentInstanceView[]> {
    if (recipient.kind === 'coordinator') {
      const coordinatorAgentId = membership.coordinatorAgentId
      if (coordinatorAgentId === undefined || coordinatorAgentId === '') {
        throw new TopicManagementError('conflict', 'team has no active coordinator')
      }
      if (coordinatorAgentId === actorAgentId) {
        throw new TopicManagementError('conflict', 'coordinator cannot send coordination to itself')
      }
      const coordinator = await this.deps.getAgent(coordinatorAgentId)
      if (coordinator === undefined || !coordinator.enabled) {
        throw new TopicManagementError('conflict', `current coordinator is unavailable: ${coordinatorAgentId}`)
      }
      return [coordinator]
    }
    if (recipient.kind === 'agent') {
      const targetAgentId = await this.resolveTeamMemberReference(membership, recipient.agentId)
      if (targetAgentId === actorAgentId) {
        throw new TopicManagementError('conflict', 'cannot send coordination to self')
      }
      const member = membership.members.find(item => item.agentId === targetAgentId)
      if (member === undefined) throw new TopicManagementError('conflict', 'recipient is not a member of the same team group')
      const target = await this.deps.getAgent(targetAgentId)
      if (target === undefined || !target.enabled) throw new TopicManagementError('conflict', `recipient agent is unavailable: ${targetAgentId}`)
      if (membership.actorRole === 'worker') {
        if (membership.coordinatorAgentId === undefined) {
          throw new TopicManagementError('conflict', 'team has no active coordinator')
        }
        if (membership.coordinatorAgentId !== target.id) {
          throw new TopicManagementError(
            'conflict',
            'worker can only message the current Coordinator; use recipient {"kind":"coordinator"} instead of a stale agent id',
          )
        }
      }
      return [target]
    }
    if (membership.actorRole !== 'secretary') {
      throw new TopicManagementError('conflict', 'only a coordinator can send to all team members')
    }
    const workers: AgentInstanceView[] = []
    for (const member of membership.members) {
      if (member.agentId === actorAgentId) continue
      const target = await this.deps.getAgent(member.agentId)
      if (target === undefined || !target.enabled) continue
      workers.push(target)
    }
    if (workers.length === 0) throw new TopicManagementError('conflict', 'team has no enabled members')
    if (workers.length > this.maxWorkers) {
      throw new TopicManagementError('conflict', `team has more than ${String(this.maxWorkers)} enabled members`)
    }
    return workers
  }

  private assertTextSize(body: string): void {
    if (Buffer.byteLength(body, 'utf8') > this.maxTextBytes) {
      throw new TopicManagementError('invalid_request', `text exceeds ${String(this.maxTextBytes)} bytes`)
    }
  }

  private assertRateLimit(agentId: string): void {
    const now = this.deps.clock.now()
    const windowStart = now - 60_000
    const recent = (this.sendWindows.get(agentId) ?? []).filter(timestamp => timestamp > windowStart)
    if (recent.length >= this.maxMessagesPerMinute) {
      throw new TopicManagementError('conflict', `agent ${agentId} exceeded ${String(this.maxMessagesPerMinute)} messages per minute`)
    }
    recent.push(now)
    this.sendWindows.set(agentId, recent)
  }

  private async appendToolEvent(
    actor: TeamToolActorContext,
    toolName: TeamToolName,
    teamId: string | undefined,
    ok: boolean,
    result: unknown,
    errorCode?: string,
    error?: string,
  ): Promise<void> {
    const messageIds = typeof result === 'object' && result !== null && 'messages' in result && Array.isArray(result.messages)
      ? result.messages.flatMap(item => typeof item === 'object' && item !== null && 'id' in item && typeof item.id === 'string' ? [item.id] : [])
      : typeof result === 'object' && result !== null && 'message' in result
        && typeof result.message === 'object' && result.message !== null && 'id' in result.message && typeof result.message.id === 'string'
        ? [result.message.id]
        : typeof result === 'object' && result !== null && 'id' in result && typeof result.id === 'string' ? [result.id] : []
    const taskIds = typeof result === 'object' && result !== null && 'task' in result
      && typeof result.task === 'object' && result.task !== null && 'taskId' in result.task && typeof result.task.taskId === 'string'
      ? [result.task.taskId]
      : typeof result === 'object' && result !== null && 'taskId' in result && typeof result.taskId === 'string'
        ? [result.taskId]
        : []
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: teamId === undefined ? 'team_tool' : 'agent_group',
      aggregateId: teamId ?? actor.requestId,
      type: ok ? 'team_tool.invoked' : 'team_tool.failed',
      occurredAt: this.deps.clock.now(),
      payload: {
        requestId: actor.requestId,
        toolName,
        actorAgentId: actor.agentId,
        ...(teamId === undefined ? {} : { teamId }),
        ok,
        ...(messageIds.length === 0 ? {} : { messageIds }),
        ...(taskIds.length === 0 ? {} : { taskIds }),
        ...(errorCode === undefined ? {} : { errorCode }),
        ...(error === undefined ? {} : { error }),
      },
    }])
  }
}
