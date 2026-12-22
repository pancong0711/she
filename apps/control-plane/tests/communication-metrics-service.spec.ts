import { describe, expect, it } from 'vitest'
import {
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  InMemoryTaskWaitRepository,
  SequentialIdGenerator,
  SystemClock,
} from '@she/control'
import type { CommunicationMessage } from '@she/core'
import { CommunicationMetricsService } from '../src/communication-metrics-service.js'

function communication(id: string, input: {
  readonly taskId?: string
  readonly threadId?: string
  readonly kind?: CommunicationMessage['kind']
  readonly text?: string
  readonly senderAgentId?: string
  readonly recipientAgentId?: string
  readonly createdAt: number
}): CommunicationMessage {
  const text = input.text ?? `message ${id}`
  return {
    id,
    schema: 1,
    kind: input.kind ?? 'coordination.request',
    deliveryClass: 'inbox',
    sender: { role: 'worker', ...(input.senderAgentId === undefined ? {} : { agentId: input.senderAgentId }) },
    recipient: { role: 'secretary', ...(input.recipientAgentId === undefined ? {} : { agentId: input.recipientAgentId }) },
    correlation: {
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
    },
    idempotencyKey: `idem-${id}`,
    priority: 'normal',
    payload: input.kind === 'task.report'
      ? { type: 'task-report', reportKind: 'completed', summary: text }
      : { type: 'text', text },
    createdAt: input.createdAt,
    state: 'queued',
    attempt: 0,
  }
}

describe('CommunicationMetricsService', () => {
  it('aggregates message volume, task reports and task usage into top task/thread views', async () => {
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const taskWaits = new InMemoryTaskWaitRepository()
    const base = { senderAgentId: 'worker-1', recipientAgentId: 'secretary-1' }
    await communications.save(communication('m-1', { ...base, taskId: 'task-1', threadId: 'thread-1', text: 'one', createdAt: 1 }))
    await communications.save(communication('m-2', {
      ...base, taskId: 'task-1', threadId: 'thread-1', kind: 'task.report', text: 'final task one report body', createdAt: 2,
    }))
    await communications.save(communication('m-3', {
      ...base, taskId: 'task-1', threadId: 'thread-1', text: 'three', createdAt: 3,
    }))
    await communications.save(communication('m-4', {
      ...base, taskId: 'task-2', threadId: 'thread-2', text: 'short', createdAt: 4,
    }))
    await events.append([
      {
        eventId: ids.next('event'),
        aggregateType: 'task',
        aggregateId: 'task-1',
        type: 'task.agent_event',
        occurredAt: 1,
        payload: { taskId: 'task-1', topicId: 'topic-1', event: { kind: 'usage', inputTokens: 100, outputTokens: 50, totalTokens: 150 } },
      },
      {
        eventId: ids.next('event'),
        aggregateType: 'task',
        aggregateId: 'task-2',
        type: 'task.agent_event',
        occurredAt: 2,
        payload: { taskId: 'task-2', topicId: 'topic-1', event: { kind: 'usage', inputTokens: 10, outputTokens: 5 } },
      },
    ])
    const service = new CommunicationMetricsService({
      communications,
      events,
      clock,
      deliveryStatus: () => ({
        state: 'idle',
        maxBatchSize: 20,
        batchWindowMs: 25,
        batchesDelivered: 3,
        mailboxTurns: 3,
        messagesDelivered: 5,
        passiveMessagesStored: 1,
        duplicateReportsSuppressed: 2,
        controlMessagesDelivered: 1,
      }),
      taskWaits,
      modelProxySummary: () => ({ capabilities: 2, requests: 7, totalTokens: 900, estimatedCostUsd: 0.12 }),
    })
    await taskWaits.save({
      id: 'wait-1', taskId: 'task-1', agentId: 'worker-1', agentSessionId: 'session-1',
      kind: 'approval', refId: 'approval-1', sessionOccupied: true, status: 'resolved',
      createdAt: 1_000, resolvedAt: 1_400, updatedAt: 1_400,
    })
    await taskWaits.save({
      id: 'wait-2', taskId: 'task-2', agentId: 'worker-2', agentSessionId: 'session-2',
      kind: 'reply', refId: 'comm-1', sessionOccupied: true, status: 'active',
      createdAt: 1_500, deadlineAt: 2_000, updatedAt: 1_500,
    })
    const snapshot = await service.snapshot({ limit: 5 })
    expect(snapshot.scannedMessages).toBe(4)
    expect(snapshot.totals).toMatchObject({
      messages: 4,
      taskReports: 1,
      inputTokens: 110,
      outputTokens: 55,
      totalTokens: 165,
    })
    expect(snapshot.topTasks[0]).toMatchObject({
      taskId: 'task-1',
      messages: 3,
      reports: 1,
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
    })
    expect(snapshot.topTasks[1]).toMatchObject({ taskId: 'task-2', messages: 1, totalTokens: 15 })
    expect(snapshot.topThreads[0]).toMatchObject({ threadId: 'thread-1', messages: 3 })
    expect(snapshot.topAgents[0]).toMatchObject({ agentId: 'worker-1', sent: 4, received: 0 })
    expect(snapshot.topAgents.find(agent => agent.agentId === 'secretary-1')).toMatchObject({ sent: 0, received: 4 })
    expect(snapshot.delivery).toMatchObject({ batchesDelivered: 3, duplicateReportsSuppressed: 2 })
    expect(snapshot.modelProxy).toEqual({ capabilities: 2, requests: 7, totalTokens: 900, estimatedCostUsd: 0.12 })
    expect(snapshot.waits).toMatchObject({
      active: 1,
      resolved: 1,
      averageWaitMs: 400,
      byKind: {
        approval: { resolved: 1, averageWaitMs: 400 },
        reply: { active: 1, averageWaitMs: 0 },
      },
    })
  })
})
