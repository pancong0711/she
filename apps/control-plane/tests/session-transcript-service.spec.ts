import { describe, expect, it } from 'vitest'
import type { ApprovalRecord } from '@she/approval'
import type { AgentSession, Task } from '@she/core'
import { APPROVAL_WIRE_FIXTURES } from '@she/protocol'
import {
  InMemoryAgentSessionRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
} from '@she/control'
import { SessionTranscriptService } from '../src/session-transcript-service.js'

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    topicId: 'topic-1',
    seq: 1,
    status: 'succeeded',
    priority: 'normal',
    risk: 'workspace-write',
    requestHash: 'hash',
    requestExcerpt: 'legacy excerpt',
    idempotencyKey: null,
    attachments: [],
    agentSessionId: 'session-1',
    sandboxName: 'sbx-test',
    agentId: 'sandbox:sbx-test:opencode',
    reportArtifactId: null,
    error: null,
    createdAt: 1_000,
    updatedAt: 5_000,
    startedAt: 2_000,
    finishedAt: 5_000,
    ...overrides,
  }
}

describe('SessionTranscriptService', () => {
  it('reconstructs user, assistant, tool and interaction history without mixing sessions', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const tasks = new InMemoryTaskRepository()
    const events = new InMemoryEventStore()
    const session: AgentSession = {
      id: 'session-1', topicId: 'topic-1', agentId: 'sandbox:sbx-test:opencode', adapterId: 'opencode',
      sandboxName: 'sbx-test', workspaceKey: 'workspace', externalSessionId: 'ses-oc-1',
      state: 'idle', createdAt: 1_000, updatedAt: 5_000,
    }
    await sessions.save(session)
    await sessions.save({ ...session, id: 'session-2', agentId: 'host:opencode-default', createdAt: 6_000, updatedAt: 6_000 })
    await tasks.save(task())
    await tasks.save(task({ id: 'task-other', seq: 2, agentSessionId: 'session-2', requestExcerpt: 'other session' }))
    const occurredAt = 3_000
    await events.append([
      {
        eventId: 'evt-user', aggregateType: 'task', aggregateId: 'task-1', type: 'task.user_message', occurredAt,
        payload: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1', text: 'Please implement it' },
      },
      {
        eventId: 'evt-text', aggregateType: 'task', aggregateId: 'task-1', type: 'task.agent_event', occurredAt: occurredAt + 1,
        payload: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1', event: { kind: 'text-delta', text: 'I need confirmation.' } },
      },
      {
        eventId: 'evt-tool', aggregateType: 'task', aggregateId: 'task-1', type: 'task.agent_event', occurredAt: occurredAt + 2,
        payload: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1', event: { kind: 'tool-call', toolName: 'question', status: 'started' } },
      },
      {
        eventId: 'evt-form', aggregateType: 'task', aggregateId: 'task-1', type: 'task.agent_event', occurredAt: occurredAt + 3,
        payload: {
          taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1',
          event: {
            kind: 'interaction-request', interactionId: 'frm-1', title: 'Confirm',
            fields: [{ key: 'q0', title: 'Continue?', type: 'select', required: true, options: [{ value: 'Yes', label: 'Yes' }] }],
          },
        },
      },
      {
        eventId: 'evt-other', aggregateType: 'task', aggregateId: 'task-other', type: 'task.user_message', occurredAt: occurredAt + 4,
        payload: { taskId: 'task-other', topicId: 'topic-1', agentSessionId: 'session-2', text: 'other session' },
      },
    ])
    const service = new SessionTranscriptService({ sessions, tasks, events })
    const transcript = await service.get('session-1')
    expect(transcript).toMatchObject({
      session: { id: 'session-1', agentId: 'sandbox:sbx-test:opencode' },
      tasks: [{ taskId: 'task-1' }],
    })
    expect(transcript?.messages.map(message => [message.role, message.text])).toEqual([
      ['user', 'Please implement it'],
      ['assistant', 'I need confirmation.'],
      ['tool', 'question: started'],
      ['interaction', 'Confirm'],
      ['system', '任务已完成 · 任务编号 #1 · task task-1 · 未命名任务'],
    ])
    expect(JSON.stringify(transcript)).not.toContain('other session')
    expect(transcript?.messages.find(message => message.role === 'interaction')?.interaction).toMatchObject({
      interactionId: 'frm-1',
      resolved: true,
      fields: [{ key: 'q0', type: 'select' }],
    })
  })

  it('hides messages at or before the session history clear boundary while preserving task history', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const tasks = new InMemoryTaskRepository()
    const events = new InMemoryEventStore()
    await sessions.save({
      id: 'session-1', topicId: 'topic-1', agentId: 'sandbox:sbx-test:opencode', adapterId: 'opencode',
      sandboxName: 'sbx-test', workspaceKey: 'workspace', externalSessionId: 'ses-oc-1',
      state: 'idle', createdAt: 1_000, updatedAt: 5_000,
      metadata: { historyClearedAt: '3000' },
    })
    await tasks.save(task())
    await events.append([
      {
        eventId: 'evt-old-user', aggregateType: 'task', aggregateId: 'task-1', type: 'task.user_message', occurredAt: 2_000,
        payload: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1', text: 'old message' },
      },
      {
        eventId: 'evt-old-text', aggregateType: 'task', aggregateId: 'task-1', type: 'task.agent_event', occurredAt: 2_100,
        payload: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1', event: { kind: 'text-delta', text: 'old answer' } },
      },
      {
        eventId: 'evt-new-user', aggregateType: 'task', aggregateId: 'task-1', type: 'task.user_message', occurredAt: 3_100,
        payload: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1', text: 'new message' },
      },
      {
        eventId: 'evt-new-text', aggregateType: 'task', aggregateId: 'task-1', type: 'task.agent_event', occurredAt: 3_200,
        payload: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1', event: { kind: 'text-delta', text: 'new answer' } },
      },
    ])
    const transcript = await new SessionTranscriptService({ sessions, tasks, events }).get('session-1')
    expect(transcript?.messages.map(message => message.text)).toEqual(['new message', 'new answer', '任务已完成 · 任务编号 #1 · task task-1 · 未命名任务'])
    expect(JSON.stringify(transcript)).not.toContain('old message')
    expect(transcript?.tasks).toHaveLength(1)
  })

  it('folds repeated tool-call updates with the same toolCallId into one transcript row', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const tasks = new InMemoryTaskRepository()
    const events = new InMemoryEventStore()
    await sessions.save({
      id: 'session-1', topicId: 'topic-1', agentId: 'sandbox:sbx-test:opencode', adapterId: 'opencode',
      sandboxName: 'sbx-test', workspaceKey: 'workspace', externalSessionId: 'ses-oc-1',
      state: 'idle', createdAt: 1_000, updatedAt: 2_000,
    })
    await tasks.save(task({ id: 'task-tool', agentSessionId: 'session-1', status: 'running', updatedAt: 2_000 }))
    await events.append([
      {
        eventId: 'evt-tool-start', aggregateType: 'task', aggregateId: 'task-tool', type: 'task.agent_event', occurredAt: 1_100,
        payload: {
          taskId: 'task-tool', topicId: 'topic-1', agentSessionId: 'session-1',
          event: { kind: 'tool-call', toolCallId: 'call-1', toolName: 'Read', status: 'started', startedAt: 1_100 },
        },
      },
      {
        eventId: 'evt-tool-update', aggregateType: 'task', aggregateId: 'task-tool', type: 'task.agent_event', occurredAt: 1_150,
        payload: {
          taskId: 'task-tool', topicId: 'topic-1', agentSessionId: 'session-1',
          event: { kind: 'tool-call', toolCallId: 'call-1', toolName: 'Read', status: 'started' },
        },
      },
      {
        eventId: 'evt-tool-done', aggregateType: 'task', aggregateId: 'task-tool', type: 'task.agent_event', occurredAt: 1_300,
        payload: {
          taskId: 'task-tool', topicId: 'topic-1', agentSessionId: 'session-1',
          event: {
            kind: 'tool-call', toolCallId: 'call-1', toolName: 'Read', status: 'completed',
            startedAt: 1_100, endedAt: 1_300, durationMs: 200,
          },
        },
      },
    ])
    const transcript = await new SessionTranscriptService({ sessions, tasks, events }).get('session-1')
    const toolMessages = transcript?.messages.filter(message => message.role === 'tool') ?? []
    expect(toolMessages).toHaveLength(1)
    expect(toolMessages[0]).toMatchObject({
      id: 'tool:call-1',
      role: 'tool',
      text: 'Read: completed',
      status: 'completed',
    })
  })

  it('marks a replied interaction as resolved while the task is still running', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const tasks = new InMemoryTaskRepository()
    const events = new InMemoryEventStore()
    await sessions.save({
      id: 'session-1', topicId: 'topic-1', agentId: 'sandbox:sbx-test:opencode', adapterId: 'opencode',
      sandboxName: 'sbx-test', workspaceKey: 'workspace', externalSessionId: 'ses-oc-1',
      state: 'busy', lastTaskId: 'task-1', createdAt: 1_000, updatedAt: 2_000,
    })
    await tasks.save(task({ status: 'running', finishedAt: null }))
    await events.append([
      {
        eventId: 'evt-form', aggregateType: 'task', aggregateId: 'task-1', type: 'task.agent_event', occurredAt: 1_100,
        payload: {
          taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1',
          event: {
            kind: 'interaction-request', interactionId: 'frm-1', title: 'Confirm',
            fields: [{ key: 'q0', title: 'Continue?', type: 'text', required: true }],
          },
        },
      },
      {
        eventId: 'evt-reply', aggregateType: 'task', aggregateId: 'task-1', type: 'task.interaction_replied', occurredAt: 1_200,
        payload: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1', interactionId: 'frm-1' },
      },
    ])
    const transcript = await new SessionTranscriptService({ sessions, tasks, events }).get('session-1')
    expect(transcript?.messages.find(message => message.role === 'interaction')).toMatchObject({
      status: 'completed',
      interaction: { interactionId: 'frm-1', resolved: true },
    })
  })
})


describe('SessionTranscriptService approval projection', () => {
  it('projects pending and resolved approvals as role=approval messages', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const tasks = new InMemoryTaskRepository()
    const events = new InMemoryEventStore()
    await sessions.save({
      id: 'session-1', topicId: 'topic-1', agentId: 'sandbox:sbx-test:opencode', adapterId: 'opencode',
      sandboxName: 'sbx-test', workspaceKey: 'workspace', externalSessionId: 'ses-oc-1',
      state: 'busy', lastTaskId: 'task-1', createdAt: 1_000, updatedAt: 2_000,
    })
    await tasks.save(task({ status: 'running', finishedAt: null }))
    await events.append([{
      eventId: 'evt-user', aggregateType: 'task', aggregateId: 'task-1', type: 'task.user_message', occurredAt: 1_100,
      payload: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-1', text: 'Please run the tool' },
    }])
    const approval = APPROVAL_WIRE_FIXTURES.permissionHighRisk as ApprovalRecord
    const service = new SessionTranscriptService({
      sessions,
      tasks,
      events,
      approvals: { listByTask: async () => [approval] },
    })
    const transcript = await service.get('session-1')
    const approvalMessage = transcript?.messages.find(message => message.role === 'approval')
    expect(approvalMessage).toMatchObject({
      role: 'approval',
      text: approval.request.summary,
      status: 'running',
      approval: {
        status: 'pending',
        request: { kind: 'permission', approvalId: approval.request.approvalId },
      },
    })
  })
})


describe('SessionTranscriptService approval terminal statuses', () => {
  it('maps approved, denied, cancelled, expired and reply_failed to distinct chat statuses', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const tasks = new InMemoryTaskRepository()
    const events = new InMemoryEventStore()
    await sessions.save({
      id: 'session-1', topicId: 'topic-1', agentId: 'sandbox:sbx-test:opencode', adapterId: 'opencode',
      sandboxName: 'sbx-test', workspaceKey: 'workspace', state: 'idle', createdAt: 1_000, updatedAt: 2_000,
    })
    await tasks.save(task({ status: 'running', finishedAt: null }))
    const base = APPROVAL_WIRE_FIXTURES.permissionHighRisk as ApprovalRecord
    const resolution = (approvalId: string, decision: 'approve' | 'reject') => ({
      approvalId,
      decision,
      optionId: decision === 'approve' ? 'allow' : 'deny',
      resolvedBy: { kind: 'user' as const, id: 'user-1' },
      resolvedAt: 1_100,
    })
    const withId = (approvalId: string): ApprovalRecord => ({
      ...base,
      request: { ...base.request, approvalId },
    })
    const records: ApprovalRecord[] = [
      { ...base, status: 'approved', updatedAt: 1_100, resolution: resolution(base.request.approvalId, 'approve') },
      { ...withId('approval-denied'), status: 'denied', updatedAt: 1_200, resolution: resolution('approval-denied', 'reject') },
      { ...withId('approval-cancelled'), status: 'cancelled', updatedAt: 1_300 },
      { ...withId('approval-expired'), status: 'expired', updatedAt: 1_400 },
      { ...withId('approval-reply-failed'), status: 'reply_failed', updatedAt: 1_500, resolution: resolution('approval-reply-failed', 'approve') },
    ]
    const transcript = await new SessionTranscriptService({
      sessions,
      tasks,
      events,
      approvals: { listByTask: async () => records },
    }).get('session-1')
    expect(transcript?.messages.filter(message => message.role === 'approval').map(message => [message.approval?.status, message.status])).toEqual([
      ['approved', 'completed'],
      ['denied', 'failed'],
      ['cancelled', 'interrupted'],
      ['expired', 'failed'],
      ['reply_failed', 'failed'],
    ])
  })
})

describe('SessionTranscriptService hard-session query', () => {
  it('loads tasks by agentSessionId across Topic labels and excludes other sessions in the same Topic', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const tasks = new InMemoryTaskRepository()
    const events = new InMemoryEventStore()
    await sessions.save({
      id: 'session-1', topicId: 'topic-1', workspaceId: 'ws-1',
      agentId: 'sandbox:sbx-test:opencode', adapterId: 'opencode', sandboxName: 'sbx-test',
      workspaceKey: 'workspace', state: 'idle', createdAt: 1_000, updatedAt: 3_000,
    })
    await sessions.save({
      id: 'session-2', topicId: 'topic-1', workspaceId: 'ws-1',
      agentId: 'sandbox:sbx-test:opencode', adapterId: 'opencode', sandboxName: 'sbx-test',
      workspaceKey: 'workspace', state: 'idle', createdAt: 2_000, updatedAt: 3_000,
    })
    await tasks.save(task({ id: 'task-a', topicId: 'topic-1', agentSessionId: 'session-1', createdAt: 1_100, updatedAt: 1_200 }))
    await tasks.save(task({ id: 'task-b', topicId: 'topic-other', seq: 2, agentSessionId: 'session-1', createdAt: 2_100, updatedAt: 2_200 }))
    await tasks.save(task({ id: 'task-c', topicId: 'topic-1', seq: 3, agentSessionId: 'session-2', createdAt: 3_100, updatedAt: 3_200 }))
    await events.append([
      {
        eventId: 'evt-a', aggregateType: 'task', aggregateId: 'task-a', type: 'task.user_message', occurredAt: 1_150,
        payload: { taskId: 'task-a', topicId: 'topic-1', agentSessionId: 'session-1', text: 'session one label one' },
      },
      {
        eventId: 'evt-b', aggregateType: 'task', aggregateId: 'task-b', type: 'task.user_message', occurredAt: 2_150,
        payload: { taskId: 'task-b', topicId: 'topic-other', agentSessionId: 'session-1', text: 'session one label two' },
      },
      {
        eventId: 'evt-c', aggregateType: 'task', aggregateId: 'task-c', type: 'task.user_message', occurredAt: 3_150,
        payload: { taskId: 'task-c', topicId: 'topic-1', agentSessionId: 'session-2', text: 'session two must not leak' },
      },
    ])
    const transcript = await new SessionTranscriptService({ sessions, tasks, events }).get('session-1')
    expect(transcript?.tasks.map(item => item.taskId)).toEqual(['task-a', 'task-b'])
    expect(transcript?.messages.map(message => message.text)).toEqual([
      'session one label one',
      'session one label two',
      '任务已完成 · 任务编号 #1 · task task-a · 未命名任务',
      '任务已完成 · 任务编号 #2 · task task-b · 未命名任务',
    ])
    expect(JSON.stringify(transcript)).not.toContain('session two must not leak')
  })
})
