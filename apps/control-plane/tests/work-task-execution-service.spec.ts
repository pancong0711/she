import { describe, expect, it } from 'vitest'
import {
  InMemoryProposalTaskLinkRepository,
  InMemoryTaskRepository,
  InMemoryWorkTaskRepository,
  WorkTaskService,
} from '@she/control'
import type { SubmitTaskRequest, SubmitTaskResponse } from '@she/protocol'
import type { Task, WorkTask } from '@she/core'
import { WorkTaskExecutionService, workTaskExecutionIdempotencyKey } from '../src/work-task-execution-service.js'

class FixedClock {
  constructor(public value = 1_000) {}
  now(): number { return this.value }
}

const WORK_TASK: WorkTask = {
  taskId: 'work-task-1',
  topicId: 'topic-1',
  title: 'Implement feature',
  status: 'approved',
  createdFromTurnIds: [],
  approvedPlanVersion: 1,
  createdAt: 1_000,
  updatedAt: 1_000,
}

const AGENT_TASK: Task = {
  id: 'agent-task-1',
  topicId: 'topic-1',
  seq: 1,
  status: 'queued',
  priority: 'interactive',
  risk: 'workspace-write',
  requestHash: 'hash',
  requestExcerpt: 'Execute approved WorkTask',
  idempotencyKey: workTaskExecutionIdempotencyKey(WORK_TASK),
  attachments: [],
  originMessageId: null,
  lastReportMessageId: null,
  agentSessionId: null,
  sandboxName: null,
  workTaskId: 'work-task-1',
  createdAt: 1_000,
  updatedAt: 1_000,
}

function responseFor(key: string): SubmitTaskResponse {
  return {
    task: {
      taskId: 'agent-task-1',
      topicId: 'topic-1',
      seq: 1,
      status: 'queued',
      priority: 'interactive',
      risk: 'workspace-write',
      excerpt: 'Execute approved WorkTask',
      workTaskId: 'work-task-1',
      createdAt: 1_000,
      updatedAt: 1_000,
    },
    topicId: 'topic-1',
    sessionMode: 'new',
    deduplicated: key.endsWith(':active'),
  }
}

async function setup(workTask: WorkTask = WORK_TASK) {
  const workTasks = new InMemoryWorkTaskRepository()
  const tasks = new InMemoryTaskRepository()
  const links = new InMemoryProposalTaskLinkRepository()
  const clock = new FixedClock()
  const workTaskService = new WorkTaskService({ workTasks, links, clock, ids: { next: prefix => `${prefix}-1` } })
  await workTasks.save(workTask)
  const keys: string[] = []
  const requests: SubmitTaskRequest[] = []
  const internals: Array<{ readonly teamGroupId?: string; readonly rootTaskId?: string } | undefined> = []
  const byKey = new Map<string, SubmitTaskResponse>()
  let releaseSubmit: (() => void) | undefined
  const gate = new Promise<void>(resolve => { releaseSubmit = resolve })
  const submission = {
    async submit(input: SubmitTaskRequest, internal?: { readonly teamGroupId?: string; readonly rootTaskId?: string }): Promise<SubmitTaskResponse> {
      const key = input.idempotencyKey ?? ''
      keys.push(key)
      requests.push(input)
      internals.push(internal)
      await gate
      const existing = byKey.get(key)
      if (existing !== undefined) return { ...existing, deduplicated: true }
      const response = responseFor(key)
      byKey.set(key, response)
      return response
    },
  }
  const service = new WorkTaskExecutionService({
    workTasks,
    tasks,
    proposalTaskLinks: links,
    workTaskService,
    getSubmission: () => submission,
  })
  return { service, tasks, keys, requests, internals, byKey, releaseSubmit: () => releaseSubmit?.(), workTasks }
}

describe('WorkTaskExecutionService', () => {
  it('uses one default idempotency key for concurrent first executions', async () => {
    const { service, keys, byKey, releaseSubmit } = await setup()
    const first = service.execute('work-task-1', {})
    const second = service.execute('work-task-1', {})
    releaseSubmit()
    const [a, b] = await Promise.all([first, second])
    expect(a.execution.task.taskId).toBe('agent-task-1')
    expect(b.execution.task.taskId).toBe('agent-task-1')
    expect(keys).toHaveLength(2)
    expect(new Set(keys)).toEqual(new Set([workTaskExecutionIdempotencyKey(WORK_TASK)]))
    expect(byKey.size).toBe(1)
  })

  it('uses the previous execution id for a needs_attention retry', async () => {
    const retryWorkTask: WorkTask = { ...WORK_TASK, status: 'needs_attention', executionTaskId: 'agent-task-old' }
    const { service, keys, releaseSubmit } = await setup(retryWorkTask)
    const result = service.execute('work-task-1', {})
    releaseSubmit()
    await result
    expect(keys).toEqual([workTaskExecutionIdempotencyKey(retryWorkTask)])
    expect(keys[0]).toContain('agent-task-old')
  })

  it('passes WorkTask Workspace/Team scope into the execution Task submission', async () => {
    const scoped: WorkTask = {
      ...WORK_TASK,
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      rootTaskId: 'root-task-1',
    }
    const { service, requests, internals, releaseSubmit } = await setup(scoped)
    const pending = service.execute('work-task-1', {})
    releaseSubmit()
    const result = await pending
    expect(result.task).toMatchObject({ taskId: 'work-task-1', workspaceId: 'workspace-1' })
    expect(requests[0]).toMatchObject({
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
      workTaskId: 'work-task-1',
    })
    expect(internals[0]).toEqual({ teamGroupId: 'team-1', rootTaskId: 'root-task-1' })
  })

  it('rejects execution when the linked Agent Task is still active', async () => {
    const { service, tasks, keys } = await setup()
    await tasks.save({ ...AGENT_TASK, status: 'running' })
    const activeWorkTask: WorkTask = { ...WORK_TASK, status: 'queued', executionTaskId: AGENT_TASK.id }
    const activeService = new WorkTaskExecutionService({
      workTasks: { get: async () => activeWorkTask, listByTopic: async () => [activeWorkTask], listAll: async () => [activeWorkTask], save: async () => undefined },
      tasks,
      proposalTaskLinks: new InMemoryProposalTaskLinkRepository(),
      workTaskService: new WorkTaskService({
        workTasks: { get: async () => activeWorkTask, listByTopic: async () => [activeWorkTask], listAll: async () => [activeWorkTask], save: async () => undefined },
        links: new InMemoryProposalTaskLinkRepository(),
        clock: new FixedClock(),
        ids: { next: prefix => `${prefix}-1` },
      }),
      getSubmission: () => ({ submit: async () => responseFor('active') }),
    })
    await expect(activeService.execute('work-task-1', {})).rejects.toMatchObject({ code: 'conflict' })
    expect(keys).toEqual([])
  })
})
