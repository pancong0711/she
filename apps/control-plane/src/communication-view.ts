/** Shared HTTP projections for the durable Communication Log. */

import type { CommunicationMessage } from '@she/core'
import type { CommunicationMessageDetailView, CommunicationMessageView, CommunicationPayloadView } from '@she/protocol'

function summary(message: CommunicationMessage): string {
  if (message.payload.type === 'text') return message.payload.text.slice(0, 500)
  if (message.payload.type === 'task-report') return message.payload.summary.slice(0, 500)
  return JSON.stringify(message.payload.json).slice(0, 500)
}

function payloadView(message: CommunicationMessage): CommunicationPayloadView {
  if (message.payload.type === 'text') return { type: 'text', text: message.payload.text }
  if (message.payload.type === 'task-report') {
    return {
      type: 'task-report',
      reportKind: message.payload.reportKind,
      summary: message.payload.summary,
      ...(message.payload.artifactIds === undefined ? {} : { artifactIds: message.payload.artifactIds }),
    }
  }
  return { type: 'structured', json: message.payload.json }
}

export function communicationView(message: CommunicationMessage): CommunicationMessageView {
  return {
    id: message.id,
    kind: message.kind,
    deliveryClass: message.deliveryClass,
    state: message.state,
    priority: message.priority,
    createdAt: message.createdAt,
    ...(message.correlation.taskId === undefined ? {} : { taskId: message.correlation.taskId }),
    ...(message.correlation.topicId === undefined ? {} : { topicId: message.correlation.topicId }),
    ...(message.sender.agentId === undefined ? {} : { senderAgentId: message.sender.agentId }),
    ...(message.sender.groupId === undefined ? {} : { senderGroupId: message.sender.groupId }),
    ...(message.recipient.agentId === undefined ? {} : { recipientAgentId: message.recipient.agentId }),
    ...(message.recipient.groupId === undefined ? {} : { recipientGroupId: message.recipient.groupId }),
    ...(message.correlation.threadId === undefined ? {} : { threadId: message.correlation.threadId }),
    ...(message.correlation.parentMessageId === undefined ? {} : { parentMessageId: message.correlation.parentMessageId }),
    summary: summary(message),
    ...(message.attachmentRefs === undefined || message.attachmentRefs.length === 0 ? {} : { attachmentRefs: message.attachmentRefs }),
    attempt: message.attempt,
    ...(message.lastError === undefined ? {} : { lastError: message.lastError }),
    ...(message.expiresAt === undefined ? {} : { expiresAt: message.expiresAt }),
    ...(message.deliveredAt === undefined ? {} : { deliveredAt: message.deliveredAt }),
    ...(message.ackedAt === undefined ? {} : { ackedAt: message.ackedAt }),
    ...(message.wake === undefined ? {} : { wake: message.wake }),
    ...(message.replyExpected === undefined ? {} : { replyExpected: message.replyExpected }),
    ...(message.batchable === undefined ? {} : { batchable: message.batchable }),
  }
}

export function communicationDetailView(message: CommunicationMessage): CommunicationMessageDetailView {
  return {
    ...communicationView(message),
    schema: 1,
    idempotencyKey: message.idempotencyKey,
    senderRole: message.sender.role,
    recipientRole: message.recipient.role,
    ...(message.sender.sessionId === undefined ? {} : { senderSessionId: message.sender.sessionId }),
    ...(message.recipient.sessionId === undefined ? {} : { recipientSessionId: message.recipient.sessionId }),
    ...(message.sender.principalId === undefined ? {} : { senderPrincipalId: message.sender.principalId }),
    ...(message.ownerId === undefined ? {} : { ownerId: message.ownerId }),
    ...(message.tenantId === undefined ? {} : { tenantId: message.tenantId }),
    ...(message.claimedAt === undefined ? {} : { claimedAt: message.claimedAt }),
    correlation: {
      ...(message.correlation.threadId === undefined ? {} : { threadId: message.correlation.threadId }),
      ...(message.correlation.taskId === undefined ? {} : { taskId: message.correlation.taskId }),
      ...(message.correlation.topicId === undefined ? {} : { topicId: message.correlation.topicId }),
      ...(message.correlation.parentMessageId === undefined ? {} : { parentMessageId: message.correlation.parentMessageId }),
    },
    payload: payloadView(message),
  }
}
