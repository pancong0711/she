import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryConversationBindingRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTeamRepository,
  InMemoryTopicAgentSessionPreferenceRepository,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
  TopicManagementService,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { TaskLifecycleService } from '../src/task-lifecycle-service.js'
import { TaskSubmissionService } from '../src/task-submission-service.js'
import { TeamCoordinationService } from '../src/team-coordination-service.js'
import { TeamToolService } from '../src/team-tool-service.js'

function agent(id: string, displayName: string): AgentInstanceView {
  return {
    id,
    displayName,
    kind: 'qoder',
    adapterId: 'qoder',
    runtime: 'sandbox',
    sandboxName: id.split(':')[1]!,
    workspaceKey: 'workspace',
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt'],
  }
}

async function harness() {
  const clock = new SystemClock()
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const events = new InMemoryEventStore()
  const bindings = new InMemoryConversationBindingRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const preferences = new InMemoryTopicAgentSessionPreferenceRepository()
  const teams = new InMemoryTeamRepository()
  const lead = agent('sandbox:lead:qoder', 'Lead Qoder')
  const worker = agent('sandbox:worker:qoder', 'Worker Qoder')
  const agents = new Map([lead, worker].map(item => [item.id, item]))
  const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
  const topicManagement = new TopicManagementService({ clock, ids, topics, tasks, bindings, sessions, events })
  const taskSubmission = new TaskSubmissionService({
    commands,
    topics,
    tasks,
    sessions,
    preferences,
    topicManagement,
    getAgent: async agentId => agents.get(agentId),
    getTeamMember: async (teamId, agentId) => {
      const member = await teams.getMember(teamId, agentId)
      return member === undefined ? undefined : { canExecute: member.capabilities.canExecute }
    },
    now: () => clock.now(),
  })
  const taskLifecycle = new TaskLifecycleService({
    commands,
    taskSubmission,
    topics,
    tasks,
    sessions,
    artifacts,
    leases: { findByTaskId: async () => undefined } as never,
    requests,
    events,
  })
  const teamCoordination = new TeamCoordinationService({ topics, teams, tasks, taskSubmission })
  const toolService = new TeamToolService({
    clock,
    ids,
    teams,
    topics,
    tasks,
    events,
    getAgent: async agentId => agents.get(agentId),
    taskSubmission,
    taskLifecycle,
    wakeAgent: input => teamCoordination.wakeForMessage(input),
  })
  return { toolService, teams, topics, tasks, taskSubmission, lead, worker }
}

async function seedTeam() {
  const h = await harness()
  const team = await h.teams.save({ id: 'team-1', name: 'Flat Team', createdAt: 1, updatedAt: 1 })
  void team
  await h.teams.saveMember({
    teamId: 'team-1', agentId: h.lead.id,
    capabilities: { canExecute: true, canDelegate: true, canReadTeamResults: true, canCancelOwnChildren: true },
    allowedDelegateTargets: [h.worker.id], createdAt: 1, updatedAt: 1,
  })
  await h.teams.saveMember({
    teamId: 'team-1', agentId: h.worker.id,
    capabilities: { canExecute: true, canDelegate: false, canReadTeamResults: true, canCancelOwnChildren: false },
    allowedDelegateTargets: [],
    modelPolicy: {
      defaultModel: { providerId: 'qwen', modelId: 'coder' },
      allowedModels: [{ providerId: 'qwen', modelId: 'coder' }],
      maxCreditsPerTask: 10_000,
    },
    createdAt: 1, updatedAt: 1,
  })
  const topic = await h.topics.save({
    id: 'topic-1', conversationKey: 'local:topic-1', displayNo: null, title: 'Project',
    workspaceKey: 'default', status: 'active', activeTaskId: null,
    teamId: 'team-1', defaultAgentId: h.lead.id, createdAt: 1, updatedAt: 1, lastActiveAt: 1,
  }).then(async () => (await h.topics.get('topic-1'))!)
  void topic
  return h
}

const invocation = {
  agentId: '', sessionId: 'session-1', promptId: 'task-1', requestId: 'request-1', topicId: 'topic-1', taskId: '',
}

describe('TeamToolService', () => {
  it('exposes team context and members with capability details', async () => {
    const h = await seedTeam()
    const parent = await h.taskSubmission.submit({
      request: 'lead parent task', topicId: 'topic-1', agentId: h.lead.id, sessionMode: 'new',
    })
    const context = { ...invocation, agentId: h.lead.id, taskId: parent.task.taskId }
    const teamContext = await h.toolService.handleToolRequest({ requestId: 'r1', toolName: 'team_context', input: {} }, context) as Record<string, unknown>
    expect(teamContext).toMatchObject({
      self: { agentId: h.lead.id, displayName: 'Lead Qoder' },
      currentTopic: { topicId: 'topic-1', teamId: 'team-1', isActiveLead: true },
    })
    const members = await h.toolService.handleToolRequest({ requestId: 'r2', toolName: 'team_list_members', input: {} }, context) as { members: readonly Record<string, unknown>[] }
    expect(members.members).toHaveLength(2)
    expect(members.members.find(item => item.agentId === h.worker.id)).toMatchObject({
      canExecute: true,
      isActiveLead: false,
      modelPolicy: { defaultModel: { providerId: 'qwen', modelId: 'coder' }, maxCreditsPerTask: 10_000 },
    })
  })

  it('delegates child tasks, reads results and enforces depth/fanout boundaries', async () => {
    const h = await seedTeam()
    const parent = await h.taskSubmission.submit({
      request: 'lead parent task', topicId: 'topic-1', agentId: h.lead.id, sessionMode: 'new',
    })
    const context = { ...invocation, agentId: h.lead.id, taskId: parent.task.taskId }
    const delegated = await h.toolService.handleToolRequest({
      requestId: 'r1', toolName: 'team_delegate_task',
      input: { workerAgentId: h.worker.id, request: 'inspect module', title: 'Inspect' },
    }, context) as { task: { taskId: string; agentId?: string } }
    const child = await h.tasks.get(delegated.task.taskId)
    expect(child).toMatchObject({ parentTaskId: parent.task.taskId, agentId: h.worker.id })
    const result = await h.toolService.handleToolRequest({
      requestId: 'r2', toolName: 'team_read_result', input: { taskId: delegated.task.taskId },
    }, context) as { task: { taskId: string }; artifacts: readonly unknown[] }
    expect(result.task.taskId).toBe(delegated.task.taskId)
    expect(result.artifacts).toEqual([])
    const cancelled = await h.toolService.handleToolRequest({
      requestId: 'r-cancel', toolName: 'team_cancel_child_task', input: { taskId: delegated.task.taskId, reason: 'reassigned' },
    }, context) as { task: { status: string } }
    expect(cancelled.task.status).toBe('cancelled')

    const childContext = { ...context, agentId: h.worker.id, taskId: delegated.task.taskId }
    await expect(h.toolService.handleToolRequest({
      requestId: 'r3', toolName: 'team_delegate_task',
      input: { workerAgentId: h.worker.id, request: 'nested' },
    }, childContext)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('persists direct messages and lists them for the recipient', async () => {
    const h = await seedTeam()
    const leadContext = { ...invocation, agentId: h.lead.id, taskId: 'task-parent' }
    const workerContext = { ...invocation, agentId: h.worker.id, taskId: 'task-child' }
    const sent = await h.toolService.handleToolRequest({
      requestId: 'r1', toolName: 'team_send_message',
      input: { recipientAgentId: h.worker.id, text: 'Please review the API.' },
    }, leadContext) as {
      message: { messageId: string }
      delivery: string
      wake: { state: string; taskId: string }
    }
    expect(sent.message.messageId).toContain('team-message')
    expect(sent.delivery).toBe('mailbox+wake')
    expect(sent.wake).toMatchObject({ state: 'queued' })
    expect((await h.tasks.get(sent.wake.taskId))?.agentId).toBe(h.worker.id)
    const inbox = await h.toolService.handleToolRequest({
      requestId: 'r2', toolName: 'team_list_messages', input: { direction: 'inbox' },
    }, workerContext) as { messages: readonly { text: string; senderAgentId: string }[] }
    expect(inbox.messages).toEqual([expect.objectContaining({ text: 'Please review the API.', senderAgentId: h.lead.id })])
    const outbox = await h.toolService.handleToolRequest({
      requestId: 'r3', toolName: 'team_list_messages', input: { direction: 'outbox' },
    }, leadContext) as { messages: readonly unknown[] }
    expect(outbox.messages).toHaveLength(1)
  })
  it('deduplicates message sends with an idempotency key', async () => {
    const h = await seedTeam()
    const leadContext = { ...invocation, agentId: h.lead.id, taskId: 'task-parent' }
    const workerContext = { ...invocation, agentId: h.worker.id, taskId: 'task-child' }
    const input = { recipientAgentId: h.worker.id, text: 'Exactly once.', idempotencyKey: 'send-once-1' }
    const first = await h.toolService.handleToolRequest({
      requestId: 'idem-1', toolName: 'team_send_message', input,
    }, leadContext) as { message: { messageId: string }; idempotentReplay?: boolean }
    const second = await h.toolService.handleToolRequest({
      requestId: 'idem-2', toolName: 'team_send_message', input,
    }, leadContext) as { message: { messageId: string }; idempotentReplay?: boolean }
    expect(second.message.messageId).toBe(first.message.messageId)
    expect(first.idempotentReplay).toBeUndefined()
    expect(second.idempotentReplay).toBe(true)
    const inbox = await h.toolService.handleToolRequest({
      requestId: 'idem-list', toolName: 'team_list_messages', input: { direction: 'inbox' },
    }, workerContext) as { messages: readonly { messageId: string }[] }
    expect(inbox.messages).toHaveLength(1)
    await expect(h.toolService.handleToolRequest({
      requestId: 'idem-conflict', toolName: 'team_send_message',
      input: { ...input, text: 'Different payload.' },
    }, leadContext)).rejects.toMatchObject({ code: 'conflict' })
  })

  it('paginates messages with a stable cursor', async () => {
    const h = await seedTeam()
    const leadContext = { ...invocation, agentId: h.lead.id, taskId: 'task-parent' }
    const workerContext = { ...invocation, agentId: h.worker.id, taskId: 'task-child' }
    for (const text of ['first', 'second', 'third']) {
      await h.toolService.handleToolRequest({
        requestId: `page-send-${text}`, toolName: 'team_send_message',
        input: { recipientAgentId: h.worker.id, text },
      }, leadContext)
    }
    const firstPage = await h.toolService.handleToolRequest({
      requestId: 'page-1', toolName: 'team_list_messages', input: { direction: 'inbox', limit: 2 },
    }, workerContext) as { messages: readonly { text: string }[]; nextCursor?: string }
    expect(firstPage.messages).toHaveLength(2)
    expect(firstPage.nextCursor).toBeDefined()
    const secondPage = await h.toolService.handleToolRequest({
      requestId: 'page-2', toolName: 'team_list_messages',
      input: { direction: 'inbox', limit: 2, cursor: firstPage.nextCursor },
    }, workerContext) as { messages: readonly { text: string }[]; nextCursor?: string }
    expect(secondPage.messages).toHaveLength(1)
    expect(secondPage.nextCursor).toBeUndefined()
    expect([...firstPage.messages, ...secondPage.messages].map(message => message.text)).toEqual(['third', 'second', 'first'])
  })

  it('tracks unread mailbox messages with explicit acknowledgements', async () => {
    const h = await seedTeam()
    const leadContext = { ...invocation, agentId: h.lead.id, taskId: 'task-parent' }
    const workerContext = { ...invocation, agentId: h.worker.id, taskId: 'task-child' }
    const sent = await h.toolService.handleToolRequest({
      requestId: 'ack-send', toolName: 'team_send_message',
      input: { recipientAgentId: h.worker.id, text: 'Ack me.' },
    }, leadContext) as { message: { messageId: string } }
    const unread = await h.toolService.handleToolRequest({
      requestId: 'ack-list-1', toolName: 'team_list_messages', input: { direction: 'inbox', unreadOnly: true },
    }, workerContext) as { messages: readonly { messageId: string; acked: boolean }[] }
    expect(unread.messages).toEqual([expect.objectContaining({ messageId: sent.message.messageId, acked: false })])
    const acked = await h.toolService.handleToolRequest({
      requestId: 'ack-mark', toolName: 'team_ack_messages', input: { messageIds: [sent.message.messageId] },
    }, workerContext) as { newlyAcked: readonly string[] }
    expect(acked.newlyAcked).toEqual([sent.message.messageId])
    const after = await h.toolService.handleToolRequest({
      requestId: 'ack-list-2', toolName: 'team_list_messages', input: { direction: 'inbox', unreadOnly: true },
    }, workerContext) as { messages: readonly unknown[] }
    expect(after.messages).toHaveLength(0)
    const mixedUnread = await h.toolService.handleToolRequest({
      requestId: 'ack-list-mixed', toolName: 'team_list_messages', input: { direction: 'all', unreadOnly: true },
    }, leadContext) as { messages: readonly unknown[] }
    expect(mixedUnread.messages).toHaveLength(0)
    const all = await h.toolService.handleToolRequest({
      requestId: 'ack-list-3', toolName: 'team_list_messages', input: { direction: 'inbox' },
    }, workerContext) as { messages: readonly { messageId: string; acked: boolean }[] }
    expect(all.messages).toEqual([expect.objectContaining({ messageId: sent.message.messageId, acked: true })])
  })

})
