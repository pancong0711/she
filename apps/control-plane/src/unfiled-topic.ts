/** Reserved system Topic used while Topic remains a NOT NULL storage column. */

import type { Clock, EventStore, IdGenerator, Topic, TopicRepository } from '@she/core'

export const UNFILED_TOPIC_ID = 'topic-system-unfiled'
export const UNFILED_TOPIC_CONVERSATION_KEY = '__unfiled__'
export const UNFILED_TOPIC_TITLE = '未归类'

export interface EnsureUnfiledTopicDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly topics: TopicRepository
  readonly events: EventStore
}

/**
 * Find or create the hidden system Topic that satisfies the legacy NOT NULL
 * topic_id during the Expand/Dual-write phases. The final Contract phase
 * replaces this with nullable topic_id.
 */
export async function ensureUnfiledTopic(deps: EnsureUnfiledTopicDeps): Promise<Topic> {
  const existing = await deps.topics.get(UNFILED_TOPIC_ID)
  if (existing !== undefined) {
    if (existing.status === 'active') return existing
    const now = deps.clock.now()
    const reactivated: Topic = { ...existing, status: 'active', updatedAt: now, lastActiveAt: now }
    await deps.topics.save(reactivated)
    return reactivated
  }
  const now = deps.clock.now()
  const topic: Topic = {
    id: UNFILED_TOPIC_ID,
    conversationKey: UNFILED_TOPIC_CONVERSATION_KEY,
    displayNo: null,
    title: UNFILED_TOPIC_TITLE,
    workspaceKey: 'default',
    status: 'active',
    activeTaskId: null,
    concurrencyPolicy: 'per-session',
    createdAt: now,
    updatedAt: now,
    lastActiveAt: now,
  }
  await deps.topics.save(topic)
  await deps.events.append([{
    eventId: deps.ids.next('event'),
    aggregateType: 'topic',
    aggregateId: topic.id,
    type: 'topic.created',
    occurredAt: now,
    payload: {
      topicId: topic.id,
      conversationKey: topic.conversationKey,
      workspaceKey: topic.workspaceKey,
      displayNo: null,
    },
  }])
  return topic
}
