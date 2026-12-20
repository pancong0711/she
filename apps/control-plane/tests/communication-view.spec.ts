import { describe, expect, it } from 'vitest'
import type { CommunicationMessage } from '@she/core'
import { communicationDetailView, communicationView } from '../src/communication-view.js'

const message: CommunicationMessage = {
  id: 'comm-1',
  schema: 1,
  kind: 'coordination.request',
  deliveryClass: 'inbox',
  ownerId: 'owner-a',
  tenantId: 'tenant-a',
  sender: { role: 'secretary', agentId: 'secretary-a', sessionId: 'session-s', principalId: 'user-a' },
  recipient: { role: 'worker', agentId: 'worker-a', sessionId: 'session-w', groupId: 'team-a' },
  correlation: { topicId: 'topic-a', threadId: 'group:team-a', parentMessageId: 'comm-parent' },
  idempotencyKey: 'coordination:req-1:worker-a',
  priority: 'high',
  payload: { type: 'text', text: 'Please prepare the build plan.' },
  attachmentRefs: [{
    id: 'att-00000000-0000-0000-0000-000000000001',
    fileName: 'brief.pdf',
    mediaType: 'application/pdf',
    bytes: 42,
    sha256: 'a'.repeat(64),
    source: 'upload',
  }],
  createdAt: 1_000,
  expiresAt: 61_000,
  state: 'dead-letter',
  attempt: 3,
  lastError: 'recipient session missing',
  claimedAt: 1_100,
  deliveredAt: 1_200,
  ackedAt: 1_300,
}

describe('communication views', () => {
  it('projects list metadata and full detail without losing delivery diagnostics', () => {
    expect(communicationView(message)).toMatchObject({
      id: 'comm-1',
      recipientGroupId: 'team-a',
      threadId: 'group:team-a',
      parentMessageId: 'comm-parent',
      summary: 'Please prepare the build plan.',
      attachmentRefs: [expect.objectContaining({ fileName: 'brief.pdf' })],
      attempt: 3,
      lastError: 'recipient session missing',
      deliveredAt: 1_200,
      ackedAt: 1_300,
    })
    expect(communicationDetailView(message)).toMatchObject({
      idempotencyKey: 'coordination:req-1:worker-a',
      senderRole: 'secretary',
      recipientRole: 'worker',
      senderSessionId: 'session-s',
      recipientSessionId: 'session-w',
      claimedAt: 1_100,
      correlation: {
        threadId: 'group:team-a',
        topicId: 'topic-a',
        parentMessageId: 'comm-parent',
      },
      payload: { type: 'text', text: 'Please prepare the build plan.' },
    })
  })
})
