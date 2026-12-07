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
import { TaskSubmissionService } from '../src/task-submission-service.js'
import { TeamCoordinationService } from '../src/team-coordination-service.js'

function agent(id: string): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'qoder',
    adapterId: 'qoder',
    runtime: 'sandbox',
    sandboxName: id,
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
  const lead = agent('agent-lead')
  const worker = agent('agent-worker')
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
  await teams.save({ id: 'team-1', name: 'Team', createdAt: 1, updatedAt: 1 })
  await teams.saveMember({
    teamId: 'team-1', agentId: lead.id,
    capabilities: { canExecute: true, canDelegate: true, canReadTeamResults: true, canCancelOwnChildren: true },
    allowedDelegateTargets: [worker.id], createdAt: 1, updatedAt: 1,
  })
  await teams.saveMember({
    teamId: 'team-1', agentId: worker.id,
    capabilities: { canExecute: true, canDelegate: false, canReadTeamResults: true, canCancelOwnChildren: false },
    allowedDelegateTargets: [], createdAt: 1, updatedAt: 1,
  })
  await topics.save({
    id: 'topic-1', conversationKey: 'local:topic-1', displayNo: null, title: 'Topic',
    workspaceKey: 'workspace', status: 'active', activeTaskId: null,
    teamId: 'team-1', defaultAgentId: lead.id, createdAt: 1, updatedAt: 1, lastActiveAt: 1,
  })
  const coordination = new TeamCoordinationService({ topics, teams, tasks, taskSubmission })
  return { coordination, topics, tasks, requests, taskSubmission, commands, lead, worker }
}

describe('TeamCoordinationService', () => {
  it('queues one mailbox wake task for an idle recipient and coalesces duplicates', async () => {
    const h = await harness()
    const first = await h.coordination.wakeForMessage({
      teamId: 'team-1', topicId: 'topic-1', messageId: 'message-1',
      senderAgentId: h.lead.id, recipientAgentId: h.worker.id, text: 'Please inspect the API.',
    })
    expect(first).toMatchObject({ state: 'queued', agentId: h.worker.id })
    if (first.state !== 'queued') throw new Error('wake was not queued')
    const wakeTask = await h.tasks.get(first.taskId)
    expect(wakeTask).toMatchObject({ agentId: h.worker.id, idempotencyKey: 'team-message-wake:message-1' })
    expect(await h.requests.get(first.taskId)).toContain('[SHE Team mailbox wake]')
    expect(await h.requests.get(first.taskId)).toContain('Please inspect the API.')

    await expect(h.coordination.wakeForMessage({
      teamId: 'team-1', topicId: 'topic-1', messageId: 'message-1',
      senderAgentId: h.lead.id, recipientAgentId: h.worker.id, text: 'Please inspect the API.',
    })).resolves.toMatchObject({ state: 'already_queued', taskId: first.taskId })

    await expect(h.coordination.wakeForMessage({
      teamId: 'team-1', topicId: 'topic-1', messageId: 'message-2',
      senderAgentId: h.lead.id, recipientAgentId: h.worker.id, text: 'Second message.',
    })).resolves.toMatchObject({ state: 'already_queued', taskId: first.taskId })
    expect((await h.tasks.listByTopic('topic-1')).filter(task =>
      task.idempotencyKey?.startsWith('team-message-wake:') === true,
    )).toHaveLength(1)

    await h.commands.transitionTask(first.taskId, 'dispatching')
    await h.commands.transitionTask(first.taskId, 'submitted')
    const nextTurn = await h.coordination.wakeForMessage({
      teamId: 'team-1', topicId: 'topic-1', messageId: 'message-3',
      senderAgentId: h.lead.id, recipientAgentId: h.worker.id, text: 'New message during a running wake turn.',
    })
    expect(nextTurn).toMatchObject({ state: 'queued', agentId: h.worker.id })
    expect(nextTurn.state === 'queued' ? nextTurn.taskId : undefined).not.toBe(first.taskId)
  })

  it('queues a mailbox wake even when the recipient has another active task', async () => {
    const h = await harness()
    await h.taskSubmission.submit({
      topicId: 'topic-1', agentId: h.worker.id, request: 'already busy', sessionMode: 'new',
    })
    const outcome = await h.coordination.wakeForMessage({
      teamId: 'team-1', topicId: 'topic-1', messageId: 'message-busy',
      senderAgentId: h.lead.id, recipientAgentId: h.worker.id, text: 'Read after this task.',
    })
    expect(outcome).toMatchObject({ state: 'queued', agentId: h.worker.id })
    if (outcome.state !== 'queued') throw new Error('mailbox wake was not queued')
    expect((await h.tasks.get(outcome.taskId))?.agentId).toBe(h.worker.id)
  })

  it('queues a lead wake task when a delegated child task reaches a terminal state', async () => {
    const h = await harness()
    const parent = await h.taskSubmission.submit({
      topicId: 'topic-1', agentId: h.lead.id, request: 'lead parent', sessionMode: 'new',
    })
    const child = await h.taskSubmission.submit({
      topicId: 'topic-1', agentId: h.worker.id, request: 'child work', sessionMode: 'new',
    }, { parentTaskId: parent.task.taskId })
    const rawChild = (await h.tasks.get(child.task.taskId))!
    await h.tasks.save({ ...rawChild, status: 'succeeded', updatedAt: 2, finishedAt: 2 })

    const outcome = await h.coordination.injectChildResult({ ...rawChild, status: 'succeeded', updatedAt: 2, finishedAt: 2 })
    expect(outcome).toMatchObject({ state: 'queued', agentId: h.lead.id })
    if (outcome.state !== 'queued') throw new Error('child wake was not queued')
    const wakeTask = await h.tasks.get(outcome.taskId)
    expect(wakeTask).toMatchObject({ agentId: h.lead.id, idempotencyKey: `team-child-result:${rawChild.id}` })
    const request = await h.requests.get(outcome.taskId)
    expect(request).toContain('[SHE Team child task result]')
    expect(request).toContain(`childTaskId: ${rawChild.id}`)
    expect(request).toContain('team_read_result')
    await expect(h.coordination.injectChildResult({ ...rawChild, status: 'succeeded', updatedAt: 2, finishedAt: 2 }))
      .resolves.toMatchObject({ state: 'already_queued', taskId: outcome.taskId })
    await expect(h.coordination.reconcileChildResults()).resolves.toEqual({ scanned: 1, queued: 0, skipped: 1 })
  })

  it('recovers missing child-result wakes during reconciliation', async () => {
    const h = await harness()
    const parent = await h.taskSubmission.submit({
      topicId: 'topic-1', agentId: h.lead.id, request: 'parent', sessionMode: 'new',
    })
    const child = await h.taskSubmission.submit({
      topicId: 'topic-1', agentId: h.worker.id, request: 'child', sessionMode: 'new',
    }, { parentTaskId: parent.task.taskId })
    const rawChild = (await h.tasks.get(child.task.taskId))!
    await h.tasks.save({ ...rawChild, status: 'succeeded', updatedAt: 2, finishedAt: 2 })
    await expect(h.coordination.reconcileChildResults()).resolves.toEqual({ scanned: 1, queued: 1, skipped: 0 })
    await expect(h.coordination.reconcileChildResults()).resolves.toEqual({ scanned: 1, queued: 0, skipped: 1 })
    expect((await h.tasks.listByTopic('topic-1')).filter(task =>
      task.idempotencyKey === `team-child-result:${rawChild.id}`,
    )).toHaveLength(1)
  })
  it('does not coalesce independent child result wakes', async () => {
    const h = await harness()
    const parent = await h.taskSubmission.submit({
      topicId: 'topic-1', agentId: h.lead.id, request: 'lead parent', sessionMode: 'new',
    })
    const first = await h.taskSubmission.submit({
      topicId: 'topic-1', agentId: h.worker.id, request: 'child one', sessionMode: 'new',
    }, { parentTaskId: parent.task.taskId })
    const second = await h.taskSubmission.submit({
      topicId: 'topic-1', agentId: h.worker.id, request: 'child two', sessionMode: 'new',
    }, { parentTaskId: parent.task.taskId })
    const firstRaw = (await h.tasks.get(first.task.taskId))!
    const secondRaw = (await h.tasks.get(second.task.taskId))!
    await h.tasks.save({ ...firstRaw, status: 'succeeded', updatedAt: 2, finishedAt: 2 })
    await h.tasks.save({ ...secondRaw, status: 'succeeded', updatedAt: 3, finishedAt: 3 })
    const firstWake = await h.coordination.injectChildResult({ ...firstRaw, status: 'succeeded', updatedAt: 2, finishedAt: 2 })
    const secondWake = await h.coordination.injectChildResult({ ...secondRaw, status: 'succeeded', updatedAt: 3, finishedAt: 3 })
    expect(firstWake.state).toBe('queued')
    expect(secondWake.state).toBe('queued')
    expect((await h.tasks.listByTopic('topic-1')).filter(task =>
      task.idempotencyKey?.startsWith('team-child-result:') === true,
    )).toHaveLength(2)
  })

})
