/** Same-TeamGroup Secretary/Worker coordination over the durable Communication Log. */

import type {
  AgentGroupRepository,
  AgentSessionRepository,
  Clock,
  CommunicationMessage,
  CommunicationRepository,
  EventStore,
  IdGenerator,
} from '@she/core'
import type {
  AgentInstanceView,
  CoordinationSkippedRecipientView,
  SendCoordinationRequest,
  SendCoordinationResult,
} from '@she/protocol'
import { isAgentCoordinatorCapable } from '@she/protocol'
import { TopicManagementError } from '@she/control'
import { communicationView } from './communication-view.js'
import { DEFAULT_DEFERRED_MESSAGE_TTL_MS } from './deferred-delivery.js'

export interface CoordinationServiceDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly groups: AgentGroupRepository
  readonly sessions: AgentSessionRepository
  readonly communications: CommunicationRepository
  readonly events: EventStore
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  /** Single authority for the Team's current Coordinator (defaults to group field in isolated tests). */
  readonly resolveCoordinator?: (teamGroupId: string) => Promise<string | undefined> | string | undefined
  readonly maxTextBytes?: number
  readonly deferredTtlMs?: number
}

interface ResolvedRecipient {
  readonly agent: AgentInstanceView
  readonly sessionId?: string
}

function actorRole(agent: AgentInstanceView, coordinatorAgentId: string | undefined): 'secretary' | 'worker' {
  // TeamGroup.coordinatorAgentId is the only role fact, and the Agent must
  // still have an effective coordinator capability. Every other member is a
  // worker regardless of deprecated agentRole metadata.
  return coordinatorAgentId !== undefined
    && coordinatorAgentId === agent.id
    && isAgentCoordinatorCapable(agent)
    ? 'secretary'
    : 'worker'
}

function directionAllowed(senderRole: 'secretary' | 'worker', recipientRole: 'secretary' | 'worker'): boolean {
  if (senderRole === 'worker' && recipientRole === 'worker') return false
  return true
}

export class CoordinationService {
  constructor(private readonly deps: CoordinationServiceDeps) {}

  async send(
    input: SendCoordinationRequest,
    options: { readonly allowAllSkipped?: boolean; readonly deferNoSession?: boolean } = {},
  ): Promise<SendCoordinationResult> {
    const requestId = input.requestId?.trim() ?? ''
    if (requestId === '') throw new TopicManagementError('invalid_request', 'requestId is required')
    const senderAgentId = input.senderAgentId?.trim() ?? ''
    if (senderAgentId === '') throw new TopicManagementError('invalid_request', 'senderAgentId is required')
    const groupId = input.groupId?.trim() ?? ''
    if (groupId === '') throw new TopicManagementError('invalid_request', 'groupId is required')
    const text = input.text?.trim() ?? ''
    if (text === '') throw new TopicManagementError('invalid_request', 'coordination text is required')
    const maxBytes = this.deps.maxTextBytes ?? 64 * 1024
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new TopicManagementError('invalid_request', 'coordination text is too large')
    if (input.kind !== 'coordination.request' && input.kind !== 'coordination.response' && input.kind !== 'coordination.notice' && input.kind !== 'user.escalation') {
      throw new TopicManagementError('invalid_request', 'invalid coordination kind')
    }
    const priority = input.priority ?? 'normal'
    if (priority !== 'normal' && priority !== 'high' && priority !== 'urgent') {
      throw new TopicManagementError('invalid_request', 'invalid coordination priority')
    }

    const group = await this.deps.groups.get(groupId)
    if (group === undefined) throw new TopicManagementError('not_found', `agent group not found: ${groupId}`)
    if (group.kind !== 'team') throw new TopicManagementError('conflict', `coordination requires a team group: ${groupId}`)
    if (!group.enabled) throw new TopicManagementError('conflict', `team group is disabled: ${groupId}`)
    const requestedTopicId = input.topicId?.trim() || undefined
    if (group.topicId !== undefined && requestedTopicId !== undefined && requestedTopicId !== group.topicId) {
      throw new TopicManagementError('invalid_request', 'coordination topicId must match the TeamGroup topic association')
    }
    const effectiveTopicId = group.topicId ?? requestedTopicId
    const members = (await this.deps.groups.listMembers(groupId)).filter(member => member.enabled)
    const senderMember = members.find(member => member.agentId === senderAgentId)
    if (senderMember === undefined) throw new TopicManagementError('conflict', `sender is not a member of team group ${groupId}`)
    const sender = await this.deps.getAgent(senderAgentId)
    if (sender === undefined || !sender.enabled) throw new TopicManagementError('conflict', `sender agent is unavailable: ${senderAgentId}`)
    const resolvedCoordinator = this.deps.resolveCoordinator === undefined
      ? group.coordinatorAgentId
      : await this.deps.resolveCoordinator(group.id)
    const coordinatorAgentId = resolvedCoordinator?.trim() || undefined
    const senderRole = actorRole(sender, coordinatorAgentId)
    if (input.senderSessionId !== undefined && input.senderSessionId.trim() !== '') {
      const senderSession = await this.deps.sessions.get(input.senderSessionId.trim())
      if (senderSession === undefined || senderSession.agentId !== senderAgentId) {
        throw new TopicManagementError('conflict', 'senderSessionId does not belong to senderAgentId')
      }
    }

    if (input.target.kind === 'group' && input.target.groupId.trim() !== group.id) {
      throw new TopicManagementError('invalid_request', 'target groupId must match the top-level groupId')
    }
    const replyToMessageId = input.replyToMessageId?.trim() || undefined
    const requestedThreadId = input.threadId?.trim() || undefined
    let parent: CommunicationMessage | undefined
    if (replyToMessageId !== undefined) {
      if (input.target.kind !== 'agent') {
        throw new TopicManagementError('invalid_request', 'coordination replies require a direct agent target')
      }
      parent = await this.deps.communications.get(replyToMessageId)
      if (parent === undefined) throw new TopicManagementError('not_found', `coordination parent message not found: ${replyToMessageId}`)
      if (parent.recipient.agentId !== senderAgentId) {
        throw new TopicManagementError('conflict', 'only the original recipient can reply to a coordination message')
      }
      if (parent.recipient.groupId !== groupId) {
        throw new TopicManagementError('conflict', 'coordination reply parent belongs to another team group')
      }
      if (parent.sender.agentId === undefined || input.target.agentId.trim() !== parent.sender.agentId) {
        throw new TopicManagementError('conflict', 'coordination reply must target the original sender')
      }
      if (parent.correlation.threadId !== undefined && requestedThreadId !== undefined && parent.correlation.threadId !== requestedThreadId) {
        throw new TopicManagementError('conflict', 'coordination reply threadId does not match the parent thread')
      }
    }
    const threadId = parent === undefined
      ? (requestedThreadId ?? `coordination:${requestId}`)
      : (parent.correlation.threadId ?? requestedThreadId ?? `coordination:${parent.id}`)
    const targets = await this.resolveTargets(input, members, sender, senderRole, coordinatorAgentId, effectiveTopicId)
    if (targets.length === 0) throw new TopicManagementError('conflict', 'no eligible recipient for coordination')
    const messages: CommunicationMessage[] = []
    const skipped: CoordinationSkippedRecipientView[] = []
    for (const target of targets) {
      const deferred = target.sessionId === undefined
      if (deferred && options.deferNoSession !== true) {
        skipped.push({ agentId: target.agent.id, reason: 'no active session' })
        continue
      }
      const recipientRole = actorRole(target.agent, coordinatorAgentId)
      const idempotencyKey = `coordination:${requestId}:${target.agent.id}`
      const existing = await this.deps.communications.findByIdempotencyKey(idempotencyKey)
      if (existing !== undefined) {
        messages.push(existing)
        continue
      }
      const now = this.deps.clock.now()
      const message: CommunicationMessage = {
        id: this.deps.ids.next('communication'),
        schema: 1,
        kind: input.kind,
        deliveryClass: 'inbox',
        sender: {
          agentId: senderAgentId,
          ...(input.senderSessionId === undefined || input.senderSessionId.trim() === '' ? {} : { sessionId: input.senderSessionId.trim() }),
          role: senderRole,
        },
        recipient: {
          agentId: target.agent.id,
          ...(target.sessionId === undefined ? {} : { sessionId: target.sessionId }),
          role: recipientRole,
          groupId,
        },
        correlation: {
          threadId,
          ...(parent === undefined ? {} : { parentMessageId: parent.id }),
          ...(effectiveTopicId === undefined ? {} : { topicId: effectiveTopicId }),
          ...(input.taskId === undefined || input.taskId.trim() === '' ? {} : { taskId: input.taskId.trim() }),
        },
        idempotencyKey,
        priority,
        payload: { type: 'text', text },
        createdAt: now,
        ...(deferred ? { expiresAt: now + (this.deps.deferredTtlMs ?? DEFAULT_DEFERRED_MESSAGE_TTL_MS) } : {}),
        state: deferred ? 'deferred' : 'queued',
        attempt: 0,
      }
      await this.deps.communications.save(message)
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'communication',
        aggregateId: message.id,
        type: deferred ? 'communication.deferred' : 'communication.enqueued',
        occurredAt: now,
        payload: {
          communicationId: message.id,
          kind: message.kind,
          deliveryClass: message.deliveryClass,
          recipientAgentId: target.agent.id,
          senderAgentId,
          ...(message.correlation.taskId === undefined ? {} : { taskId: message.correlation.taskId }),
          ...(message.correlation.topicId === undefined ? {} : { topicId: message.correlation.topicId }),
          ...(message.correlation.threadId === undefined ? {} : { threadId: message.correlation.threadId }),
          ...(message.correlation.parentMessageId === undefined ? {} : { parentMessageId: message.correlation.parentMessageId }),
        },
      }])
      messages.push(message)
    }
    if (messages.length === 0 && options.allowAllSkipped !== true) {
      throw new TopicManagementError('conflict', 'all coordination recipients have no active session')
    }
    return { messages: messages.map(communicationView), skipped }
  }

  private async resolveTargets(
    input: SendCoordinationRequest,
    members: readonly { readonly agentId: string }[],
    sender: AgentInstanceView,
    senderRole: 'secretary' | 'worker',
    coordinatorAgentId: string | undefined,
    topicId: string | undefined,
  ): Promise<readonly ResolvedRecipient[]> {
    const recipients: ResolvedRecipient[] = []
    if (input.target.kind === 'agent') {
      const targetAgentId = input.target.agentId.trim()
      if (!members.some(member => member.agentId === targetAgentId)) {
        throw new TopicManagementError('conflict', `target agent is not a member of team group ${input.groupId}`)
      }
      if (targetAgentId === sender.id) throw new TopicManagementError('conflict', 'cannot send coordination to self')
      const target = await this.deps.getAgent(targetAgentId)
      if (target === undefined || !target.enabled) throw new TopicManagementError('conflict', `target agent is unavailable: ${targetAgentId}`)
      const targetRole = actorRole(target, coordinatorAgentId)
      if (!directionAllowed(senderRole, targetRole)) {
        throw new TopicManagementError('conflict', 'worker-to-worker coordination is not allowed')
      }
      const sessionId = await this.resolveSession(target.id, input, topicId)
      recipients.push({ agent: target, ...(sessionId === undefined ? {} : { sessionId }) })
      return recipients
    }
    for (const member of members) {
      if (member.agentId === sender.id) continue
      const target = await this.deps.getAgent(member.agentId)
      if (target === undefined || !target.enabled) continue
      const targetRole = actorRole(target, coordinatorAgentId)
      if (!directionAllowed(senderRole, targetRole)) continue
      const sessionId = await this.resolveSession(target.id, input, topicId)
      recipients.push({ agent: target, ...(sessionId === undefined ? {} : { sessionId }) })
    }
    return recipients
  }

  private async resolveSession(agentId: string, input: SendCoordinationRequest, topicId: string | undefined): Promise<string | undefined> {
    if (input.target.kind === 'agent' && input.target.sessionId !== undefined && input.target.sessionId.trim() !== '') {
      const session = await this.deps.sessions.get(input.target.sessionId.trim())
      if (session === undefined || session.agentId !== agentId) {
        throw new TopicManagementError('conflict', `target session does not belong to agent ${agentId}`)
      }
      return session.id
    }
    const sessions = topicId === undefined
      ? await this.deps.sessions.listByAgent(agentId)
      : (await this.deps.sessions.listByTopic(topicId)).filter(session => session.agentId === agentId)
    return sessions
      .filter(session => session.state !== 'closed')
      .sort((left, right) => right.updatedAt - left.updatedAt)[0]?.id
  }
}
