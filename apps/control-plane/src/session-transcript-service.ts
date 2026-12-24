/** Rebuild a durable Chat transcript for one SHE AgentSession from task events. */

import type { AgentSessionRepository, EventStore, Task, TaskRepository } from '@she/core'
import type { ApprovalRecord } from '@she/approval'
import {
  buildTaskTerminalEnvelope,
  taskTerminalMessageText,
  type AgentEvent,
  type SessionInteractionView,
  type SessionMessageView,
  type SessionTranscriptView,
  type TaskTerminalStatus,
} from '@she/protocol'
import { approvalRecordToView } from '@she/control'
import { topicSessionView, topicTaskView } from './topic-query-service.js'

export interface SessionTranscriptApprovalSource {
  listByTask(taskId: string): Promise<readonly ApprovalRecord[]>
}

export interface SessionTranscriptDeps {
  readonly sessions: AgentSessionRepository
  readonly tasks: TaskRepository
  readonly events: EventStore
  readonly approvals?: SessionTranscriptApprovalSource
}

export interface SessionTranscriptOptions {
  readonly limit?: number
}

function boundedLimit(value: number | undefined): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? Math.min(value, 500) : 200
}

function textOfTask(task: Task): string {
  return task.requestExcerpt.trim() === '' ? '（历史请求摘要不可用）' : task.requestExcerpt
}

function approvalTranscriptStatus(status: ApprovalRecord['status']): SessionMessageView['status'] {
  if (status === 'pending') return 'running'
  if (status === 'approved') return 'completed'
  if (status === 'cancelled') return 'interrupted'
  return 'failed'
}

function terminalStatusOf(status: Task['status']): TaskTerminalStatus | undefined {
  if (status === 'succeeded') return 'succeeded'
  if (status === 'failed') return 'failed'
  if (status === 'needs_attention') return 'needs_attention'
  if (status === 'interrupted') return 'interrupted'
  if (status === 'cancelled') return 'cancelled'
  return undefined
}

function statusText(task: Task): string | undefined {
  const status = terminalStatusOf(task.status)
  if (status === undefined) return undefined
  const envelope = buildTaskTerminalEnvelope({
    taskId: task.id,
    status,
    ...(task.title === undefined ? {} : { title: task.title }),
    seq: task.seq,
    ...(task.parentTaskId === undefined ? {} : { parentTaskId: task.parentTaskId }),
    ...(task.rootTaskId === undefined ? {} : { rootTaskId: task.rootTaskId }),
    ...(task.resultPath === undefined ? {} : { resultPath: task.resultPath }),
    ...(task.error === null ? {} : { summary: task.error.message }),
  })
  const detail = status === 'failed'
    ? (task.error?.message ?? 'unknown error')
    : status === 'needs_attention'
      ? (task.error?.message ?? '等待补充信息')
      : undefined
  return taskTerminalMessageText(envelope, detail)
}

function eventPayload(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

interface MutableSessionMessage {
  readonly id: string
  readonly sessionId: string
  readonly topicId?: string
  readonly taskId?: string
  readonly role: SessionMessageView['role']
  text: string
  readonly at: number
  status?: SessionMessageView['status']
  interaction?: SessionInteractionView
  approval?: SessionMessageView['approval']
}

/**
 * Build session history from persisted task lifecycle, user message and Agent
 * delta events. The raw prompt spool is ephemeral, so `task.user_message` is
 * the durable source for user text.
 */
export class SessionTranscriptService {
  constructor(private readonly deps: SessionTranscriptDeps) {}

  async get(sessionId: string, options: SessionTranscriptOptions = {}): Promise<SessionTranscriptView | undefined> {
    const session = await this.deps.sessions.get(sessionId)
    if (session === undefined) return undefined
    const limit = boundedLimit(options.limit)
    // Transcript is keyed by the hard execution context (AgentSession), not
    // by Topic. A session may own tasks whose Topic labels differ or are absent.
    const allTasks = [...await this.deps.tasks.listByAgentSession(session.id)]
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
    const selectedTasks = allTasks.slice(-limit)
    const messages: MutableSessionMessage[] = []
    const clearedAt = Number(session.metadata?.historyClearedAt)
    const clearBoundary = Number.isSafeInteger(clearedAt) && clearedAt > 0 ? clearedAt : 0

    for (const task of selectedTasks) {
      const [taskEvents, taskApprovals] = await Promise.all([
        this.deps.events.listByAggregate('task', task.id, 10_000),
        this.deps.approvals?.listByTask(task.id) ?? Promise.resolve([]),
      ])
      const repliedInteractions = new Set<string>()
      const toolMessages = new Map<string, MutableSessionMessage>()
      let assistantText = ''
      let assistantAt: number | undefined
      for (const stored of taskEvents) {
        if (clearBoundary > 0 && stored.event.occurredAt <= clearBoundary) continue
        const payload = eventPayload(stored.event.payload)
        if (stored.event.type === 'task.user_message') {
          const text = typeof payload.text === 'string' ? payload.text : ''
          if (text !== '') {
            messages.push({
              id: `user:${stored.event.eventId}`,
              sessionId: session.id,
              ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
              taskId: task.id,
              role: 'user',
              text,
              at: stored.event.occurredAt,
            })
          }
          continue
        }
        if (stored.event.type === 'task.interaction_replied') {
          if (typeof payload.interactionId === 'string') repliedInteractions.add(payload.interactionId)
          continue
        }
        if (stored.event.type !== 'task.agent_event') continue
        const agentEvent = payload.event as AgentEvent | undefined
        if (agentEvent === undefined) continue
        if (agentEvent.kind === 'text-delta') {
          assistantText += agentEvent.text
          assistantAt ??= stored.event.occurredAt
          continue
        }
        if (agentEvent.kind === 'tool-call') {
          const toolText = `${agentEvent.toolName}: ${agentEvent.status}${agentEvent.detail === undefined ? '' : ` · ${agentEvent.detail}`}`
          const toolStatus: NonNullable<MutableSessionMessage['status']> = agentEvent.status === 'completed'
            ? 'completed'
            : agentEvent.status === 'failed'
              ? 'failed'
              : 'running'
          const toolCallId = agentEvent.toolCallId?.trim()
          if (toolCallId !== undefined && toolCallId !== '') {
            const existing = toolMessages.get(toolCallId)
            if (existing !== undefined) {
              existing.text = toolText
              existing.status = toolStatus
              continue
            }
            const message: MutableSessionMessage = {
              id: `tool:${toolCallId}`,
              sessionId: session.id,
              ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
              taskId: task.id,
              role: 'tool',
              text: toolText,
              at: stored.event.occurredAt,
              status: toolStatus,
            }
            toolMessages.set(toolCallId, message)
            messages.push(message)
            continue
          }
          messages.push({
            id: `tool:${stored.event.eventId}`,
            sessionId: session.id,
            ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
            taskId: task.id,
            role: 'tool',
            text: toolText,
            at: stored.event.occurredAt,
            status: toolStatus,
          })
          continue
        }
        if (agentEvent.kind === 'interaction-request') {
          messages.push({
            id: `interaction:${stored.event.eventId}`,
            sessionId: session.id,
            ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
            taskId: task.id,
            role: 'interaction',
            text: agentEvent.title,
            at: stored.event.occurredAt,
            status: 'running',
            interaction: {
              interactionId: agentEvent.interactionId,
              title: agentEvent.title,
              ...(agentEvent.body === undefined ? {} : { body: agentEvent.body }),
              fields: agentEvent.fields,
            },
          })
        }
      }
      for (const approval of taskApprovals) {
        if (clearBoundary > 0 && approval.request.requestedAt <= clearBoundary) continue
        const approvalStatus = approvalTranscriptStatus(approval.status)
        messages.push({
          id: `approval:${approval.request.approvalId}`,
          sessionId: session.id,
          ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
          taskId: task.id,
          role: 'approval',
          text: approval.request.summary,
          at: approval.request.requestedAt,
          status: approvalStatus,
          approval: approvalRecordToView(approval),
        })
      }
      if (assistantText.trim() !== '') {
        messages.push({
          id: `assistant:${task.id}`,
          sessionId: session.id,
          ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
          taskId: task.id,
          role: 'assistant',
          text: assistantText.trim(),
          at: assistantAt ?? task.updatedAt,
          status: task.status === 'failed' ? 'failed' : task.status === 'running' ? 'running' : 'completed',
        })
      } else if (taskEvents.every(event => event.event.type !== 'task.user_message') && task.requestExcerpt.trim() !== '') {
        // Legacy tasks created before durable user-message events still have a
        // short excerpt that can anchor the history entry.
        messages.push({
          id: `user:excerpt:${task.id}`,
          sessionId: session.id,
          ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
          taskId: task.id,
          role: 'user',
          text: textOfTask(task),
          at: task.createdAt,
        })
      }
      const terminalTask = !['queued', 'dispatching', 'submitted', 'running'].includes(task.status)
      for (const message of messages) {
        if (message.taskId !== task.id || message.role !== 'interaction' || message.interaction === undefined) continue
        if (repliedInteractions.has(message.interaction.interactionId) || terminalTask) {
          message.status = 'completed'
          message.interaction = { ...message.interaction, resolved: true }
        }
      }
      const status = statusText(task)
      if (status !== undefined) {
        messages.push({
          id: `system:${task.id}:${task.status}`,
          sessionId: session.id,
          ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
          taskId: task.id,
          role: 'system',
          text: status,
          at: task.finishedAt ?? task.updatedAt,
          status: task.status === 'failed' || task.status === 'needs_attention' ? 'failed' : task.status === 'interrupted' ? 'interrupted' : 'completed',
        })
      }
    }

    messages.sort((left, right) => left.at - right.at)
    const activeStatuses = new Set<Task['status']>(['queued', 'dispatching', 'submitted', 'running'])
    const visibleMessages = clearBoundary === 0 ? messages : messages.filter(message => message.at > clearBoundary)
    const visibleTasks = clearBoundary === 0
      ? selectedTasks
      : selectedTasks.filter(task => activeStatuses.has(task.status) || task.updatedAt > clearBoundary || task.createdAt > clearBoundary)
    return {
      session: topicSessionView(session),
      messages: visibleMessages as unknown as readonly SessionMessageView[],
      tasks: visibleTasks.map(topicTaskView),
    }
  }
}
