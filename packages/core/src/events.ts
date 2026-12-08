/** Durable control-plane event model with monotonic cursor semantics. */

import type { TaskPriority, TaskStatus } from './domain.js'
import type { AgentEvent } from '@she/protocol'

export type DomainAggregateType = 'topic' | 'task' | 'artifact' | 'schedule' | 'team'

export interface DomainEvent<TType extends string = string, TPayload = unknown> {
  readonly eventId: string
  readonly aggregateType: DomainAggregateType
  readonly aggregateId: string
  readonly type: TType
  readonly occurredAt: number
  readonly idempotencyKey?: string
  readonly payload: TPayload
}

export interface StoredEvent<TEvent extends DomainEvent = DomainEvent> {
  readonly cursor: string
  readonly sequence: number
  readonly event: TEvent
}

export interface TaskEnqueuedPayload {
  readonly taskId: string
  readonly topicId: string
  readonly seq: number
  readonly priority: TaskPriority
  readonly queuePosition: number
  readonly agentSessionId?: string
}

export interface TaskStatusChangedPayload {
  readonly taskId: string
  readonly topicId: string
  readonly from: TaskStatus
  readonly to: TaskStatus
  readonly reason?: string
  readonly agentSessionId?: string
}

export interface TopicCreatedPayload {
  readonly topicId: string
  readonly conversationKey: string
  readonly workspaceKey: string
  readonly displayNo: string | null
}

export interface ArtifactCreatedPayload {
  readonly artifactId: string
  readonly taskId: string
  readonly kind: 'report' | 'output' | 'diff'
  readonly fileName: string
  readonly bytes: number
}

export interface TopicUpdatedPayload {
  readonly topicId: string
  readonly status: string
  readonly changedFields: readonly string[]
}

export interface ConversationBindingChangedPayload {
  readonly bindingId: string
  readonly topicId: string
  readonly conversationKey: string
  readonly channel: string
  readonly active: boolean
}

export interface AgentSessionChangedPayload {
  readonly sessionId: string
  readonly topicId: string
  readonly agentId: string
  readonly state: string
}

export interface AgentSessionHistoryClearedPayload {
  readonly sessionId: string
  readonly topicId: string
  readonly clearedAt: number
}

export interface TopicHistoryClearedPayload {
  readonly topicId: string
  readonly clearedAt: number
  readonly sessionIds: readonly string[]
}

export interface TaskAgentEventPayload {
  readonly taskId: string
  readonly topicId: string
  readonly agentSessionId?: string
  readonly event: AgentEvent
}

export interface TaskUserMessagePayload {
  readonly taskId: string
  readonly topicId: string
  readonly agentSessionId?: string
  readonly agentId?: string
  readonly text: string
}

export interface TaskInteractionRepliedPayload {
  readonly taskId: string
  readonly topicId: string
  readonly agentSessionId?: string
  readonly interactionId: string
}

export interface ScheduleCreatedPayload {
  readonly scheduleId: string
  readonly topicId: string
  readonly triggerKind: string
  readonly nextRunAt: number | null
}

export interface ScheduleUpdatedPayload {
  readonly scheduleId: string
  readonly topicId: string
  readonly status: string
  readonly changedFields: readonly string[]
}

export interface ScheduleRunEventPayload {
  readonly scheduleId: string
  readonly runId: string
  readonly scheduledFor: number
  readonly cause: string
  readonly status: string
  readonly taskId?: string
  readonly error?: string
}

export type TaskEvent =
  | DomainEvent<'task.enqueued', TaskEnqueuedPayload>
  | DomainEvent<'task.status_changed', TaskStatusChangedPayload>
  | DomainEvent<'task.agent_event', TaskAgentEventPayload>
  | DomainEvent<'task.user_message', TaskUserMessagePayload>
  | DomainEvent<'task.interaction_replied', TaskInteractionRepliedPayload>

export type TopicEvent =
  | DomainEvent<'topic.created', TopicCreatedPayload>
  | DomainEvent<'topic.updated', TopicUpdatedPayload>
  | DomainEvent<'conversation_binding.changed', ConversationBindingChangedPayload>
  | DomainEvent<'agent_session.changed', AgentSessionChangedPayload>
  | DomainEvent<'agent_session.history_cleared', AgentSessionHistoryClearedPayload>
  | DomainEvent<'topic.history_cleared', TopicHistoryClearedPayload>
export type ArtifactEvent = DomainEvent<'artifact.created', ArtifactCreatedPayload>
export type ScheduleEvent =
  | DomainEvent<'schedule.created', ScheduleCreatedPayload>
  | DomainEvent<'schedule.updated', ScheduleUpdatedPayload>
  | DomainEvent<'schedule.run', ScheduleRunEventPayload>

export interface TeamCreatedPayload {
  readonly teamId: string
  readonly name: string
}

export interface TeamMemberChangedPayload {
  readonly teamId: string
  readonly agentId: string
  readonly action: 'added' | 'updated' | 'removed'
  readonly canDelegate: boolean
}

export interface TeamMessageSentPayload {
  readonly messageId: string
  readonly teamId: string
  readonly topicId?: string
  readonly taskId?: string
  readonly senderAgentId: string
  readonly recipientAgentId: string
  readonly text: string
  readonly createdAt: number
  readonly idempotencyKey?: string
}

export interface TeamMessageAckPayload {
  readonly teamId: string
  readonly messageId: string
  readonly recipientAgentId: string
  readonly ackedAt: number
}

export interface TeamTaskDelegatedPayload {
  readonly teamId: string
  readonly topicId: string
  readonly parentTaskId: string
  readonly childTaskId: string
  readonly fromAgentId: string
  readonly toAgentId: string
  readonly depth: number
}

export interface TopicActiveAgentChangedPayload {
  readonly topicId: string
  readonly teamId: string
  readonly previousAgentId?: string
  readonly activeAgentId: string
}

export type TeamEvent =
  | DomainEvent<'team.created', TeamCreatedPayload>
  | DomainEvent<'team.member_changed', TeamMemberChangedPayload>
  | DomainEvent<'team.message_sent', TeamMessageSentPayload>
  | DomainEvent<'team.message_ack', TeamMessageAckPayload>
  | DomainEvent<'team.task_delegated', TeamTaskDelegatedPayload>
  | DomainEvent<'topic.active_agent_changed', TopicActiveAgentChangedPayload>

export type SheDomainEvent = TaskEvent | TopicEvent | ArtifactEvent | ScheduleEvent | TeamEvent

export interface EventPage {
  readonly events: readonly StoredEvent<SheDomainEvent>[]
  readonly nextCursor: string | null
  readonly hasMore: boolean
}

export interface EventStoreBounds {
  readonly oldestSequence: number | null
  readonly newestSequence: number | null
  readonly oldestOccurredAt: number | null
  readonly count: number
}

export interface EventStore {
  append(events: readonly SheDomainEvent[]): Promise<readonly StoredEvent<SheDomainEvent>[]>
  readAfter(cursor: string | null, limit?: number): Promise<EventPage>
  /** Read events for one aggregate in sequence order. */
  listByAggregate(aggregateType: string, aggregateId: string, limit?: number): Promise<readonly StoredEvent<SheDomainEvent>[]>
  bounds(): Promise<EventStoreBounds>
  /** Remove events with sequence below the given sequence. Returns deleted count. */
  pruneBefore(sequence: number): Promise<number>
}

export function eventCursor(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error(`invalid event sequence: ${sequence}`)
  return `evt:${sequence}`
}

export function parseEventCursor(cursor: string): number {
  const match = /^evt:([1-9][0-9]*)$/.exec(cursor)
  if (match === null) throw new Error(`invalid event cursor: ${cursor}`)
  const sequence = Number(match[1])
  if (!Number.isSafeInteger(sequence)) throw new Error(`invalid event cursor: ${cursor}`)
  return sequence
}
