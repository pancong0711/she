/** Queue one control message waking the Coordinator for a routed permission approval. */

import type {
  AgentSessionRepository,
  Clock,
  CommunicationMessage,
  CommunicationRepository,
  EventStore,
  IdGenerator,
} from '@she/core'
import type { ApprovalRequest, PermissionApprovalPayload } from '@she/approval'

export interface ApprovalRoutingNotifierDeps {
  readonly communications: CommunicationRepository
  readonly sessions: AgentSessionRepository
  readonly events: EventStore
  readonly ids: IdGenerator
  readonly clock: Clock
  /** Resolve the current Coordinator's Team session without relying on task.topicId. */
  readonly resolveTeamSession?: (teamGroupId: string, agentId: string) => Promise<string | undefined> | string | undefined
}

export interface QueueCoordinatorApprovalNoticeInput {
  readonly task: {
    readonly id: string
    readonly topicId?: string
    readonly createdByAgentSessionId?: string
  }
  readonly approvalId: string
  readonly request: ApprovalRequest<'permission', PermissionApprovalPayload>
  readonly autoResolved: boolean
}

/**
 * A Coordinator-routed permission approval must wake the Coordinator through a
 * durable inbox delivery. The message is deduplicated by approvalId and fails
 * closed (returns false) when the Coordinator has no live Team-scoped session.
 */
export async function queueCoordinatorApprovalNotice(
  deps: ApprovalRoutingNotifierDeps,
  input: QueueCoordinatorApprovalNoticeInput,
): Promise<boolean> {
  if (input.autoResolved) return false
  const routing = input.request.routing
  if (routing?.target !== 'coordinator') return false
  const teamGroupId = input.request.context?.teamGroupId
  const coordinatorAgentId = routing.coordinatorAgentId ?? input.request.context?.delegatedByAgentId
  if (teamGroupId === undefined || coordinatorAgentId === undefined) return false

  let sessionId = input.task.createdByAgentSessionId
  if (sessionId !== undefined) {
    const session = await deps.sessions.get(sessionId)
    if (session === undefined || session.agentId !== coordinatorAgentId || session.state === 'closed') {
      sessionId = undefined
    }
  }
  if (sessionId === undefined && deps.resolveTeamSession !== undefined) {
    sessionId = await deps.resolveTeamSession(teamGroupId, coordinatorAgentId)
  }
  if (sessionId === undefined) {
    // Team-scoped sessions are identified by metadata, never by task.topicId.
    sessionId = (await deps.sessions.listAll())
      .filter(session => session.agentId === coordinatorAgentId
        && session.state !== 'closed'
        && session.metadata?.teamGroupId === teamGroupId)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0]?.id
  }
  if (sessionId === undefined) return false

  const idempotencyKey = `approval-routed:${input.approvalId}`
  if (await deps.communications.findByIdempotencyKey(idempotencyKey) !== undefined) return false

  const now = deps.clock.now()
  const text = [
    '[SHE approval routed to Coordinator]',
    `approvalId: ${input.approvalId}`,
    `taskId: ${input.task.id}`,
    `requesterAgentId: ${input.request.payload.agentId}`,
    `tool: ${input.request.payload.toolName}`,
    `risk: ${input.request.risk}`,
    `grantId: ${routing.grantId ?? '-'}`,
    `expiresAt: ${input.request.expiresAt ?? '-'}`,
    'Use team_list_pending_approvals to inspect and team_decide_permission to approve or reject. Do not ask the Owner to approve this request while the Team ApprovalGrant remains valid.',
  ].join('\n')
  const message: CommunicationMessage = {
    id: deps.ids.next('communication'),
    schema: 1,
    kind: 'system.notice',
    deliveryClass: 'inbox',
    sender: { role: 'system', groupId: teamGroupId },
    recipient: { agentId: coordinatorAgentId, sessionId, role: 'secretary', groupId: teamGroupId },
    correlation: {
      taskId: input.task.id,
      ...(input.task.topicId === undefined ? {} : { topicId: input.task.topicId }),
      threadId: `approval:${input.approvalId}`,
    },
    idempotencyKey,
    priority: 'high',
    payload: { type: 'text', text },
    wake: true,
    replyExpected: false,
    batchable: false,
    createdAt: now,
    state: 'queued',
    attempt: 0,
  }
  await deps.communications.save(message)
  await deps.events.append([{
    eventId: deps.ids.next('event'),
    aggregateType: 'communication',
    aggregateId: message.id,
    type: 'communication.enqueued',
    occurredAt: now,
    payload: {
      communicationId: message.id,
      kind: message.kind,
      deliveryClass: message.deliveryClass,
      recipientAgentId: coordinatorAgentId,
      taskId: input.task.id,
      ...(input.task.topicId === undefined ? {} : { topicId: input.task.topicId }),
      wake: true,
      replyExpected: false,
      batchable: false,
    },
  }])
  return true
}
