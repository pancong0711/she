import { describe, expect, it } from 'vitest'
import type { CommunicationMessageView } from '@she/protocol'
import { groupMessageThreads } from '../src/team-thread.js'

function message(overrides: Partial<CommunicationMessageView> & Pick<CommunicationMessageView, 'id'>): CommunicationMessageView {
  return {
    id: overrides.id,
    kind: 'coordination.notice',
    deliveryClass: 'inbox',
    state: 'queued',
    priority: 'normal',
    createdAt: 1_000,
    attempt: 0,
    ...overrides,
  }
}

describe('groupMessageThreads', () => {
  it('groups replies by thread, orders messages and aggregates participants/states', () => {
    const threads = groupMessageThreads([
      message({ id: 'reply', threadId: 'coordination:root', parentMessageId: 'root', senderAgentId: 'worker-a', recipientAgentId: 'secretary-a', createdAt: 2_000, state: 'acked' }),
      message({ id: 'root', threadId: 'coordination:root', senderAgentId: 'secretary-a', recipientAgentId: 'worker-a', createdAt: 1_000 }),
      message({ id: 'standalone', senderAgentId: 'secretary-a', recipientAgentId: 'worker-b', createdAt: 1_500 }),
    ])
    expect(threads).toHaveLength(2)
    expect(threads[0]).toMatchObject({
      id: 'coordination:root',
      participants: ['secretary-a', 'worker-a'],
      states: ['queued', 'acked'],
      lastAt: 2_000,
    })
    expect(threads[0]?.messages.map(item => item.id)).toEqual(['root', 'reply'])
    expect(threads[1]).toMatchObject({
      id: 'message:standalone',
      participants: ['secretary-a', 'worker-b'],
    })
  })
})
