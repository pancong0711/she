/** Host-side implementation of the Flat Team MCP tools exposed to agent runtimes. */

import type {
  AgentHostToolHandler,
  AgentHostToolInvocationContext,
  AgentHostToolRequest,
} from '@she/agent-sdk'
import type {
  Clock,
  EventStore,
  IdGenerator,
  Task,
  TaskRepository,
  Team,
  TeamMember,
  TeamRepository,
  Topic,
  TopicRepository,
  UnitOfWork,
} from '@she/core'
import type { AgentInstanceView, SubmitTaskResponse, TaskDetailView } from '@she/protocol'
import { topicTaskView } from './topic-query-service.js'
import type { TaskLifecycleService } from './task-lifecycle-service.js'
import type { TaskSubmissionService } from './task-submission-service.js'

export type TeamToolErrorCode = 'invalid_request' | 'not_found' | 'conflict' | 'forbidden'

export class TeamToolError extends Error {
  readonly code: TeamToolErrorCode

  constructor(code: TeamToolErrorCode, message: string) {
    super(message)
    this.name = 'TeamToolError'
    this.code = code
  }
}

export interface TeamMessageWakeInput {
  readonly teamId: string
  readonly topicId: string
  readonly messageId: string
  readonly senderAgentId: string
  readonly recipientAgentId: string
  readonly text: string
}

export type TeamMessageWakeReason =
  | 'topic_inactive'
  | 'topic_not_team_bound'
  | 'team_mismatch'
  | 'recipient_not_member'
  | 'recipient_cannot_execute'
  | 'recipient_busy'
  | 'no_active_lead'
  | 'lead_is_child_agent'
  | 'submit_failed'

export type TeamMessageWakeOutcome =
  | { readonly state: 'queued'; readonly taskId: string; readonly agentId: string }
  | { readonly state: 'already_queued'; readonly taskId: string; readonly agentId: string }
  | { readonly state: 'skipped'; readonly reason: TeamMessageWakeReason; readonly detail?: string }

export interface TeamToolServiceDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly teams: TeamRepository
  readonly topics: TopicRepository
  readonly tasks: TaskRepository
  readonly events: EventStore
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly taskSubmission: TaskSubmissionService
  readonly taskLifecycle: TaskLifecycleService
  readonly wakeAgent?: (input: TeamMessageWakeInput) => Promise<TeamMessageWakeOutcome>
  readonly unitOfWork?: UnitOfWork
}

export interface TeamToolMessageView {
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

interface MessageCursor {
  readonly createdAt: number
  readonly messageId: string
}

const MAX_MESSAGE_CHARS = 8_000
const MAX_FANOUT = 3
const MAX_MESSAGE_PAGE = 50

function stringInput(input: Readonly<Record<string, unknown>>, key: string, required = true): string | undefined {
  const value = input[key]
  if (value === undefined || value === null) {
    if (required) throw new TeamToolError('invalid_request', `${key} is required`)
    return undefined
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TeamToolError('invalid_request', `${key} must be a non-empty string`)
  }
  return value.trim()
}

function numberInput(input: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new TeamToolError('invalid_request', `${key} must be a positive integer`)
  }
  return value
}

function messageOf(event: { readonly event: { readonly payload: unknown } }): TeamToolMessageView | undefined {
  const payload = event.event.payload
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined
  const record = payload as Record<string, unknown>
  if (
    typeof record.messageId !== 'string'
    || typeof record.teamId !== 'string'
    || typeof record.senderAgentId !== 'string'
    || typeof record.recipientAgentId !== 'string'
    || typeof record.text !== 'string'
  ) return undefined
  return {
    messageId: record.messageId,
    teamId: record.teamId,
    ...(typeof record.topicId === 'string' ? { topicId: record.topicId } : {}),
    ...(typeof record.taskId === 'string' ? { taskId: record.taskId } : {}),
    senderAgentId: record.senderAgentId,
    recipientAgentId: record.recipientAgentId,
    text: record.text,
    createdAt: typeof record.createdAt === 'number' ? record.createdAt : 0,
    ...(typeof record.idempotencyKey === 'string' ? { idempotencyKey: record.idempotencyKey } : {}),
  }
}

function encodeMessageCursor(message: Pick<TeamToolMessageView, 'createdAt' | 'messageId'>): string {
  return Buffer.from(`${String(message.createdAt)}|${message.messageId}`, 'utf8').toString('base64url')
}

function decodeMessageCursor(value: string | undefined): MessageCursor | undefined {
  if (value === undefined) return undefined
  try {
    const decoded = Buffer.from(value, 'base64url').toString('utf8')
    const separator = decoded.indexOf('|')
    if (separator <= 0) throw new Error('invalid cursor')
    const createdAt = Number(decoded.slice(0, separator))
    const messageId = decoded.slice(separator + 1)
    if (!Number.isFinite(createdAt) || messageId === '') throw new Error('invalid cursor')
    return { createdAt, messageId }
  } catch {
    throw new TeamToolError('invalid_request', 'cursor is invalid')
  }
}

function ackOf(event: { readonly event: { readonly payload: unknown } }): { readonly messageId: string; readonly recipientAgentId: string } | undefined {
  const payload = event.event.payload
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined
  const record = payload as Record<string, unknown>
  if (typeof record.messageId !== 'string' || typeof record.recipientAgentId !== 'string') return undefined
  return { messageId: record.messageId, recipientAgentId: record.recipientAgentId }
}

export class TeamToolService implements AgentHostToolHandler {
  readonly enabled = true

  constructor(private readonly deps: TeamToolServiceDeps) {}

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  async handleToolRequest(request: AgentHostToolRequest, context: AgentHostToolInvocationContext): Promise<unknown> {
    switch (request.toolName) {
      case 'team_context':
        return await this.teamContext(context)
      case 'team_list_members':
        return await this.listMembers(request.input, context)
      case 'team_send_message':
        return await this.sendMessage(request.input, context)
      case 'team_list_messages':
        return await this.listMessages(request.input, context)
      case 'team_ack_messages':
        return await this.ackMessages(request.input, context)
      case 'team_delegate_task':
        return await this.delegateTask(request.input, context)
      case 'team_get_task':
        return await this.getTask(request.input, context, false)
      case 'team_read_result':
        return await this.getTask(request.input, context, true)
      case 'team_cancel_child_task':
        return await this.cancelChildTask(request.input, context)
      default:
        throw new TeamToolError('invalid_request', `unknown team tool: ${request.toolName}`)
    }
  }

  private async requireTeam(teamId: string): Promise<Team> {
    const team = await this.deps.teams.get(teamId)
    if (team === undefined) throw new TeamToolError('not_found', `team not found: ${teamId}`)
    return team
  }

  private async requireMember(teamId: string, agentId: string): Promise<TeamMember> {
    const member = await this.deps.teams.getMember(teamId, agentId)
    if (member === undefined) throw new TeamToolError('forbidden', `agent ${agentId} is not a member of team ${teamId}`)
    return member
  }

  private async requireContextTopic(context: AgentHostToolInvocationContext): Promise<Topic> {
    if (context.topicId === undefined || context.topicId === '') {
      throw new TeamToolError('invalid_request', 'this team tool requires a current Topic context')
    }
    const topic = await this.deps.topics.get(context.topicId)
    if (topic === undefined) throw new TeamToolError('not_found', `topic not found: ${context.topicId}`)
    if (topic.teamId === undefined) throw new TeamToolError('conflict', 'topic is not attached to a Flat Team')
    return topic
  }

  private async requireContextMember(context: AgentHostToolInvocationContext): Promise<{ topic: Topic; member: TeamMember }> {
    const topic = await this.requireContextTopic(context)
    const member = await this.requireMember(topic.teamId!, context.agentId)
    return { topic, member }
  }

  private async resolveTeamId(input: Readonly<Record<string, unknown>>, context: AgentHostToolInvocationContext): Promise<string> {
    const explicit = stringInput(input, 'teamId', false)
    if (explicit !== undefined) return explicit
    return (await this.requireContextTopic(context)).teamId!
  }

  private async teamContext(context: AgentHostToolInvocationContext): Promise<unknown> {
    const self = await this.deps.getAgent(context.agentId)
    const teams = await this.deps.teams.listAll()
    const topics = await this.deps.topics.listAll()
    const memberships: unknown[] = []
    for (const team of teams) {
      const member = await this.deps.teams.getMember(team.id, context.agentId)
      if (member === undefined) continue
      memberships.push({
        teamId: team.id,
        name: team.name,
        canExecute: member.capabilities.canExecute,
        canDelegate: member.capabilities.canDelegate,
        canReadTeamResults: member.capabilities.canReadTeamResults,
        canCancelOwnChildren: member.capabilities.canCancelOwnChildren,
        allowedDelegateTargets: member.allowedDelegateTargets,
        ...(member.modelPolicy === undefined ? {} : { modelPolicy: member.modelPolicy }),
        topics: topics
          .filter(topic => topic.teamId === team.id)
          .map(topic => ({
            topicId: topic.id,
            title: topic.title,
            status: topic.status,
            activeAgentId: topic.defaultAgentId,
            isCurrentTopic: topic.id === context.topicId,
            isActiveLead: topic.defaultAgentId === context.agentId,
          })),
      })
    }
    const currentTopic = context.topicId === undefined
      ? undefined
      : topics.find(topic => topic.id === context.topicId)
    return {
      self: {
        agentId: context.agentId,
        displayName: self?.displayName ?? context.agentId,
        health: self?.health ?? 'unknown',
        enabled: self?.enabled ?? false,
      },
      ...(currentTopic === undefined ? {} : {
        currentTopic: {
          topicId: currentTopic.id,
          title: currentTopic.title,
          teamId: currentTopic.teamId,
          activeAgentId: currentTopic.defaultAgentId,
          isActiveLead: currentTopic.defaultAgentId === context.agentId,
        },
      }),
      teams: memberships,
    }
  }

  private async listMembers(input: Readonly<Record<string, unknown>>, context: AgentHostToolInvocationContext): Promise<unknown> {
    const teamId = await this.resolveTeamId(input, context)
    await this.requireTeam(teamId)
    await this.requireMember(teamId, context.agentId)
    const topic = context.topicId === undefined ? undefined : await this.deps.topics.get(context.topicId)
    const members = await this.deps.teams.listMembers(teamId)
    const result = []
    for (const member of members) {
      const agent = await this.deps.getAgent(member.agentId)
      result.push({
        agentId: member.agentId,
        displayName: agent?.displayName ?? member.agentId,
        enabled: agent?.enabled ?? false,
        health: agent?.health ?? 'unknown',
        canExecute: member.capabilities.canExecute,
        canDelegate: member.capabilities.canDelegate,
        canReadTeamResults: member.capabilities.canReadTeamResults,
        canCancelOwnChildren: member.capabilities.canCancelOwnChildren,
        allowedDelegateTargets: member.allowedDelegateTargets,
        ...(member.modelPolicy === undefined ? {} : { modelPolicy: member.modelPolicy }),
        isSelf: member.agentId === context.agentId,
        isActiveLead: topic?.teamId === teamId && topic.defaultAgentId === member.agentId,
      })
    }
    return { teamId, members: result }
  }

  private async sendMessage(input: Readonly<Record<string, unknown>>, context: AgentHostToolInvocationContext): Promise<unknown> {
    const sent = await this.atomic(async () => {
      const teamId = await this.resolveTeamId(input, context)
      await this.requireTeam(teamId)
      await this.requireMember(teamId, context.agentId)
      const topic = context.topicId === undefined ? undefined : await this.deps.topics.get(context.topicId)
      if (topic !== undefined && topic.teamId !== teamId) {
        throw new TeamToolError('forbidden', 'current topic belongs to another team')
      }
      const recipientAgentId = stringInput(input, 'recipientAgentId')!
      if (recipientAgentId === context.agentId) {
        throw new TeamToolError('invalid_request', 'recipientAgentId must not be the sender')
      }
      await this.requireMember(teamId, recipientAgentId)
      const text = stringInput(input, 'text')!
      if (text.length > MAX_MESSAGE_CHARS) {
        throw new TeamToolError('invalid_request', `message text must not exceed ${MAX_MESSAGE_CHARS} characters`)
      }
      const idempotencyKey = stringInput(input, 'idempotencyKey', false)
      if (idempotencyKey !== undefined && idempotencyKey.length > 200) {
        throw new TeamToolError('invalid_request', 'idempotencyKey must not exceed 200 characters')
      }
      if (idempotencyKey !== undefined) {
        const existing = (await this.deps.events.listByAggregate('team', teamId, 2_000))
          .flatMap(event => event.event.type === 'team.message_sent' ? [messageOf(event)] : [])
          .find(message => message !== undefined
            && message.senderAgentId === context.agentId
            && message.idempotencyKey === idempotencyKey)
        if (existing !== undefined) {
          if (existing.recipientAgentId !== recipientAgentId || existing.text !== text) {
            throw new TeamToolError('conflict', 'idempotencyKey was already used with a different message payload')
          }
          return { message: existing, teamId, ...(topic?.id === undefined ? {} : { topicId: topic.id }), replay: true }
        }
      }
      const messageId = this.deps.ids.next('team-message')
      const createdAt = this.deps.clock.now()
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: teamId,
        type: 'team.message_sent',
        occurredAt: createdAt,
        payload: {
          messageId,
          teamId,
          ...(topic?.id === undefined ? {} : { topicId: topic.id }),
          ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
          senderAgentId: context.agentId,
          recipientAgentId,
          text,
          createdAt,
          ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        },
      }])
      const message: TeamToolMessageView = {
        messageId,
        teamId,
        ...(topic?.id === undefined ? {} : { topicId: topic.id }),
        ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
        senderAgentId: context.agentId,
        recipientAgentId,
        text,
        createdAt,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      }
      const wake = this.deps.wakeAgent === undefined || topic?.id === undefined
        ? undefined
        : await this.deps.wakeAgent({
            teamId,
            topicId: topic.id,
            messageId: message.messageId,
            senderAgentId: context.agentId,
            recipientAgentId: message.recipientAgentId,
            text: message.text,
          })
      return { message, teamId, ...(topic?.id === undefined ? {} : { topicId: topic.id }), ...(wake === undefined ? {} : { wake }), replay: false }
    })
    if (sent.replay === true) {
      return {
        message: sent.message,
        delivery: 'mailbox',
        idempotentReplay: true,
        note: 'This message was already accepted under the same idempotencyKey; no duplicate wake was created.',
      }
    }
    if (sent.wake === undefined) {
      return {
        message: sent.message,
        delivery: 'mailbox',
        note: 'The recipient can read this message with team_list_messages during its next agent turn.',
      }
    }
    const wake = sent.wake
    return {
      message: sent.message,
      delivery: wake.state === 'queued' || wake.state === 'already_queued' ? 'mailbox+wake' : 'mailbox',
      wake,
      note: wake.state === 'queued' || wake.state === 'already_queued'
        ? 'The recipient has a queued wake task; it will read the mailbox through team_list_messages.'
        : 'The recipient can read this message with team_list_messages during its next agent turn.',
    }
  }

  private async listMessages(input: Readonly<Record<string, unknown>>, context: AgentHostToolInvocationContext): Promise<unknown> {
    const teamId = await this.resolveTeamId(input, context)
    await this.requireTeam(teamId)
    await this.requireMember(teamId, context.agentId)
    const directionRaw = input.direction
    const direction = directionRaw === undefined ? 'all' : directionRaw
    if (direction !== 'inbox' && direction !== 'outbox' && direction !== 'all') {
      throw new TeamToolError('invalid_request', 'direction must be inbox, outbox or all')
    }
    const unreadOnly = input.unreadOnly === true
    if (input.unreadOnly !== undefined && typeof input.unreadOnly !== 'boolean') {
      throw new TeamToolError('invalid_request', 'unreadOnly must be a boolean')
    }
    const limit = Math.min(numberInput(input, 'limit') ?? 20, MAX_MESSAGE_PAGE)
    const cursor = decodeMessageCursor(stringInput(input, 'cursor', false))
    const stored = await this.deps.events.listByAggregate('team', teamId, 2_000)
    const acked = new Set(stored.flatMap(event => {
      if (event.event.type !== 'team.message_ack') return []
      const ack = ackOf(event)
      return ack !== undefined && ack.recipientAgentId === context.agentId ? [ack.messageId] : []
    }))
    const messages = stored
      .filter(event => event.event.type === 'team.message_sent')
      .flatMap(event => {
        const message = messageOf(event)
        if (message === undefined) return []
        if (direction === 'inbox' && message.recipientAgentId !== context.agentId) return []
        if (direction === 'outbox' && message.senderAgentId !== context.agentId) return []
        if (direction === 'all' && message.senderAgentId !== context.agentId && message.recipientAgentId !== context.agentId) return []
        // Unread is an inbox concept. In mixed/outbox views, only unacked
        // inbox messages remain visible when unreadOnly=true.
        if (unreadOnly && (message.recipientAgentId !== context.agentId || acked.has(message.messageId))) return []
        return [{ ...message, acked: acked.has(message.messageId) }]
      })
      .sort((left, right) => right.createdAt - left.createdAt || right.messageId.localeCompare(left.messageId))
      .filter(message => cursor === undefined
        || message.createdAt < cursor.createdAt
        || (message.createdAt === cursor.createdAt && message.messageId < cursor.messageId))
    const page = messages.slice(0, limit + 1)
    const hasMore = page.length > limit
    const visible = page.slice(0, limit)
    const last = visible.at(-1)
    return {
      teamId,
      messages: visible,
      ...(hasMore && last !== undefined ? { nextCursor: encodeMessageCursor(last) } : {}),
    }
  }

  private async ackMessages(input: Readonly<Record<string, unknown>>, context: AgentHostToolInvocationContext): Promise<unknown> {
    return await this.atomic(async () => {
      const teamId = await this.resolveTeamId(input, context)
      await this.requireTeam(teamId)
      await this.requireMember(teamId, context.agentId)
      const raw = input.messageIds
      if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MESSAGE_PAGE) {
        throw new TeamToolError('invalid_request', `messageIds must contain 1-${MAX_MESSAGE_PAGE} ids`)
      }
      const messageIds = [...new Set(raw.flatMap(value => {
        if (typeof value !== 'string' || value.trim() === '') throw new TeamToolError('invalid_request', 'messageIds must contain non-empty strings')
        return [value.trim()]
      }))]
      const stored = await this.deps.events.listByAggregate('team', teamId, 2_000)
      const incoming = new Map(stored.flatMap(event => {
        if (event.event.type !== 'team.message_sent') return []
        const message = messageOf(event)
        return message !== undefined && message.recipientAgentId === context.agentId ? [[message.messageId, message] as const] : []
      }))
      const alreadyAcked = new Set(stored.flatMap(event => {
        if (event.event.type !== 'team.message_ack') return []
        const ack = ackOf(event)
        return ack !== undefined && ack.recipientAgentId === context.agentId ? [ack.messageId] : []
      }))
      const missing = messageIds.filter(messageId => !incoming.has(messageId))
      if (missing.length > 0) throw new TeamToolError('not_found', `inbox messages not found: ${missing.join(', ')}`)
      const now = this.deps.clock.now()
      const pending = messageIds.filter(messageId => !alreadyAcked.has(messageId))
      await this.deps.events.append(pending.map(messageId => ({
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: teamId,
        type: 'team.message_ack',
        occurredAt: now,
        payload: { teamId, messageId, recipientAgentId: context.agentId, ackedAt: now },
      })))
      return { teamId, ackedMessageIds: messageIds, newlyAcked: pending }
    })
  }

  private async delegateTask(input: Readonly<Record<string, unknown>>, context: AgentHostToolInvocationContext): Promise<unknown> {
    return await this.atomic(async () => {
      const { topic, member } = await this.requireContextMember(context)
      const requestedTeamId = stringInput(input, 'teamId', false)
      if (requestedTeamId !== undefined && requestedTeamId !== topic.teamId) {
        throw new TeamToolError('invalid_request', 'delegation must use the current topic team')
      }
      if (!member.capabilities.canDelegate) {
        throw new TeamToolError('forbidden', 'current agent does not have canDelegate capability')
      }
      if (topic.defaultAgentId !== context.agentId) {
        throw new TeamToolError('forbidden', 'only the current active lead may delegate tasks for this topic')
      }
      if (context.taskId === undefined) {
        throw new TeamToolError('invalid_request', 'delegation requires a parent task context')
      }
      const parentTask = await this.deps.tasks.get(context.taskId)
      if (parentTask === undefined) throw new TeamToolError('not_found', `parent task not found: ${context.taskId}`)
      if (parentTask.topicId !== topic.id) throw new TeamToolError('conflict', 'parent task belongs to another topic')
      if (parentTask.parentTaskId !== undefined) {
        throw new TeamToolError('conflict', 'max delegation depth is 1 for this MVP')
      }
      const workerAgentId = stringInput(input, 'workerAgentId')!
      if (!member.allowedDelegateTargets.includes(workerAgentId)) {
        throw new TeamToolError('forbidden', `delegate target is not allowed: ${workerAgentId}`)
      }
      const worker = await this.requireMember(topic.teamId!, workerAgentId)
      if (!worker.capabilities.canExecute) throw new TeamToolError('conflict', `delegate target cannot execute: ${workerAgentId}`)
      const request = stringInput(input, 'request')!
      const title = stringInput(input, 'title', false)
      const children = (await this.deps.tasks.listByTopic(topic.id)).filter(task => task.parentTaskId === parentTask.id)
      if (children.length >= MAX_FANOUT) {
        throw new TeamToolError('conflict', `max fanout ${MAX_FANOUT} reached for task ${parentTask.id}`)
      }
      const submitted: SubmitTaskResponse = await this.deps.taskSubmission.submit({
        request,
        topicId: topic.id,
        agentId: workerAgentId,
        sessionMode: 'new',
        ...(title === undefined ? {} : { title }),
      }, { parentTaskId: parentTask.id })
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'team',
        aggregateId: topic.teamId!,
        type: 'team.task_delegated',
        occurredAt: this.deps.clock.now(),
        payload: {
          teamId: topic.teamId!,
          topicId: topic.id,
          parentTaskId: parentTask.id,
          childTaskId: submitted.task.taskId,
          fromAgentId: context.agentId,
          toAgentId: workerAgentId,
          depth: 1,
        },
      }])
      return {
        task: submitted.task,
        delegationDepth: 1,
        note: 'Poll team_get_task or team_read_result for worker completion.',
      }
    })
  }

  private async requireVisibleTask(
    input: Readonly<Record<string, unknown>>,
    context: AgentHostToolInvocationContext,
  ): Promise<{ task: Task; topic: Topic; member: TeamMember }> {
    const { topic, member } = await this.requireContextMember(context)
    if (!member.capabilities.canReadTeamResults) {
      throw new TeamToolError('forbidden', 'current agent does not have canReadTeamResults capability')
    }
    const taskId = stringInput(input, 'taskId')!
    const task = await this.deps.tasks.get(taskId)
    if (task === undefined) throw new TeamToolError('not_found', `task not found: ${taskId}`)
    if (task.topicId !== topic.id) throw new TeamToolError('forbidden', 'task belongs to another topic')
    return { task, topic, member }
  }

  private async getTask(input: Readonly<Record<string, unknown>>, context: AgentHostToolInvocationContext, detail: boolean): Promise<unknown> {
    const { task } = await this.requireVisibleTask(input, context)
    if (!detail) return { task: topicTaskView(task) }
    const view: TaskDetailView | undefined = await this.deps.taskLifecycle.get(task.id)
    if (view === undefined) throw new TeamToolError('not_found', `task not found: ${task.id}`)
    return {
      task: view.task,
      artifacts: view.artifacts,
      events: view.events.slice(-100),
      note: 'Tasks are asynchronous; poll this tool until the task reaches a terminal status.',
    }
  }

  private async cancelChildTask(input: Readonly<Record<string, unknown>>, context: AgentHostToolInvocationContext): Promise<unknown> {
    return await this.atomic(async () => {
      const { topic, member } = await this.requireContextMember(context)
      if (topic.defaultAgentId !== context.agentId) {
        throw new TeamToolError('forbidden', 'only the current active lead may cancel a delegated child task')
      }
      if (!member.capabilities.canCancelOwnChildren) {
        throw new TeamToolError('forbidden', 'current agent does not have canCancelOwnChildren capability')
      }
      const taskId = stringInput(input, 'taskId')!
      const task = await this.deps.tasks.get(taskId)
      if (task === undefined) throw new TeamToolError('not_found', `task not found: ${taskId}`)
      if (task.topicId !== topic.id) throw new TeamToolError('forbidden', 'task belongs to another topic')
      if (task.parentTaskId === undefined || (context.taskId !== undefined && task.parentTaskId !== context.taskId)) {
        throw new TeamToolError('forbidden', 'only a child task delegated by the current parent task may be cancelled')
      }
      const reason = stringInput(input, 'reason', false) ?? 'cancelled by team lead'
      const detail = await this.deps.taskLifecycle.cancel(task.id, { reason })
      return { task: detail.task }
    })
  }
}
