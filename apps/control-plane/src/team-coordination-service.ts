/** Event-driven Flat Team wake-ups and child-result injection. */

import type { Task, TaskRepository, TeamRepository, TopicRepository } from '@she/core'
import { TASK_TERMINAL_STATUSES } from '@she/core'
import type { TaskSubmissionService } from './task-submission-service.js'

// Coalesce only before a wake turn starts; a running wake may already have
// listed the mailbox, so a later message needs its own next wake.
const WAKE_COALESCE_STATUSES = new Set(['queued', 'dispatching'])

export type TeamWakeSkipReason =
  | 'topic_inactive'
  | 'topic_not_team_bound'
  | 'team_mismatch'
  | 'recipient_not_member'
  | 'recipient_cannot_execute'
  | 'no_active_lead'
  | 'lead_is_child_agent'
  | 'submit_failed'

export type TeamWakeOutcome =
  | { readonly state: 'queued'; readonly taskId: string; readonly agentId: string }
  | { readonly state: 'already_queued'; readonly taskId: string; readonly agentId: string }
  | { readonly state: 'skipped'; readonly reason: TeamWakeSkipReason; readonly detail?: string }

export interface TeamWakeServiceDeps {
  readonly topics: TopicRepository
  readonly teams: TeamRepository
  readonly tasks: TaskRepository
  readonly taskSubmission: Pick<TaskSubmissionService, 'submit'>
}

export interface TeamMessageWakeInput {
  readonly teamId: string
  readonly topicId: string
  readonly messageId: string
  readonly senderAgentId: string
  readonly recipientAgentId: string
  readonly text: string
}

export interface TeamWakeAgentInput {
  readonly teamId: string
  readonly topicId: string
  readonly agentId: string
  readonly source: 'message' | 'child-result'
  readonly correlationId: string
  readonly text: string
}

interface SubmitWakeInput {
  readonly teamId: string
  readonly topicId: string
  readonly agentId: string
  readonly idempotencyKey: string
  readonly title: string
  readonly request: string
  /** Coalesce with an active wake task of the same family for the recipient. */
  readonly coalescePrefix?: string
  /** Re-throw wake submit failures so the caller's transaction rolls back. */
  readonly throwOnSubmitFailure?: boolean
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Convert durable Team mailbox/child-task facts into follow-up tasks for the
 * recipient. The runtime remains unaware of the wake-up; routing, sessions and
 * retries stay in the normal TaskSubmissionService path.
 */
export class TeamCoordinationService {
  constructor(private readonly deps: TeamWakeServiceDeps) {}

  /** Wake an idle recipient after a durable team message has been committed. */
  async wakeForMessage(input: TeamMessageWakeInput): Promise<TeamWakeOutcome> {
    const topic = await this.deps.topics.get(input.topicId)
    if (topic === undefined) return { state: 'skipped', reason: 'topic_not_team_bound' }
    if (topic.status !== 'active') return { state: 'skipped', reason: 'topic_inactive' }
    if (topic.teamId !== input.teamId) return { state: 'skipped', reason: 'team_mismatch' }
    const member = await this.deps.teams.getMember(input.teamId, input.recipientAgentId)
    if (member === undefined) return { state: 'skipped', reason: 'recipient_not_member' }
    if (!member.capabilities.canExecute) return { state: 'skipped', reason: 'recipient_cannot_execute' }
    return await this.submitWake({
      teamId: input.teamId,
      topicId: input.topicId,
      agentId: input.recipientAgentId,
      idempotencyKey: `team-message-wake:${input.messageId}`,
      title: `Team message from ${input.senderAgentId}`,
      request: [
        '[SHE Team mailbox wake]',
        `teamId: ${input.teamId}`,
        `topicId: ${input.topicId}`,
        `messageId: ${input.messageId}`,
        `fromAgentId: ${input.senderAgentId}`,
        `message: ${input.text}`,
        '',
        'This wake task was created because a teammate sent you a durable message.',
        'Call team_list_messages with direction="inbox" and unreadOnly=true before continuing, then call team_ack_messages for every message you have processed.',
      ].join('\n'),
      coalescePrefix: 'team-message-wake:',
      throwOnSubmitFailure: true,
    })
  }

  /** Wake the active topic lead after a delegated child task becomes terminal. */
  async injectChildResult(task: Task): Promise<TeamWakeOutcome> {
    if (!TASK_TERMINAL_STATUSES.has(task.status) || task.parentTaskId === undefined) {
      return { state: 'skipped', reason: 'no_active_lead' }
    }
    const parent = await this.deps.tasks.get(task.parentTaskId)
    if (parent === undefined) return { state: 'skipped', reason: 'no_active_lead' }
    const topic = await this.deps.topics.get(parent.topicId)
    if (topic === undefined) return { state: 'skipped', reason: 'topic_not_team_bound' }
    if (topic.status !== 'active') return { state: 'skipped', reason: 'topic_inactive' }
    if (topic.teamId === undefined) return { state: 'skipped', reason: 'topic_not_team_bound' }
    const leadAgentId = topic.defaultAgentId?.trim()
    if (leadAgentId === undefined || leadAgentId === '') return { state: 'skipped', reason: 'no_active_lead' }
    if (leadAgentId === task.agentId) return { state: 'skipped', reason: 'lead_is_child_agent' }
    const member = await this.deps.teams.getMember(topic.teamId, leadAgentId)
    if (member === undefined) return { state: 'skipped', reason: 'recipient_not_member' }
    if (!member.capabilities.canExecute) return { state: 'skipped', reason: 'recipient_cannot_execute' }
    return await this.submitWake({
      teamId: topic.teamId,
      topicId: topic.id,
      agentId: leadAgentId,
      idempotencyKey: `team-child-result:${task.id}`,
      title: `Child task ${task.id} ${task.status}`,
      request: [
        '[SHE Team child task result]',
        `teamId: ${topic.teamId}`,
        `topicId: ${topic.id}`,
        `parentTaskId: ${task.parentTaskId}`,
        `childTaskId: ${task.id}`,
        `childAgentId: ${task.agentId ?? 'unknown'}`,
        `status: ${task.status}`,
        ...(task.error === null ? [] : [`error: ${task.error.code}: ${task.error.message}`]),
        '',
        'This wake task was created automatically when a delegated child task reached a terminal state.',
        'Call team_read_result with childTaskId to read its artifacts and timeline, then decide the next step.',
      ].join('\n'),
      // Child results are independently correlated facts. Do not coalesce
      // them: a queued prompt only names one childTaskId, so merging would lose
      // the second result until a restart-time reconciliation.
    })
  }

  /**
   * Recover child-result wake tasks after a worker/process restart. Only
   * terminal child tasks without an existing per-child wake are considered.
   */
  async reconcileChildResults(limit = 200): Promise<{ readonly scanned: number; readonly queued: number; readonly skipped: number }> {
    const terminalChildren = (await this.deps.tasks.listAll())
      .filter(task => task.parentTaskId !== undefined && TASK_TERMINAL_STATUSES.has(task.status))
      .slice(-Math.max(1, limit))
    let queued = 0
    let skipped = 0
    for (const task of terminalChildren) {
      const existing = await this.deps.tasks.findByIdempotencyKey(`team-child-result:${task.id}`)
      if (existing !== undefined) {
        skipped += 1
        continue
      }
      const outcome = await this.injectChildResult(task)
      if (outcome.state === 'queued' || outcome.state === 'already_queued') queued += 1
      else skipped += 1
    }
    return { scanned: terminalChildren.length, queued, skipped }
  }

  private async submitWake(input: SubmitWakeInput): Promise<TeamWakeOutcome> {
    const existing = await this.deps.tasks.findByIdempotencyKey(input.idempotencyKey)
    if (existing !== undefined) {
      return { state: 'already_queued', taskId: existing.id, agentId: input.agentId }
    }
    const activeWake = input.coalescePrefix === undefined
      ? undefined
      : (await this.deps.tasks.listByTopic(input.topicId))
          .find(task => task.agentId === input.agentId
            && WAKE_COALESCE_STATUSES.has(task.status)
            && task.idempotencyKey?.startsWith(input.coalescePrefix!) === true)
    if (activeWake !== undefined) {
      return { state: 'already_queued', taskId: activeWake.id, agentId: input.agentId }
    }
    try {
      const submitted = await this.deps.taskSubmission.submit({
        topicId: input.topicId,
        agentId: input.agentId,
        request: input.request,
        title: input.title,
        sessionMode: 'reuse',
        idempotencyKey: input.idempotencyKey,
      })
      return {
        state: submitted.deduplicated ? 'already_queued' : 'queued',
        taskId: submitted.task.taskId,
        agentId: input.agentId,
      }
    } catch (error) {
      if (input.throwOnSubmitFailure === true) throw error
      return { state: 'skipped', reason: 'submit_failed', detail: errorMessage(error) }
    }
  }
}
