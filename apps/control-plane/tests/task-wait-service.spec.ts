import { describe, expect, it } from 'vitest'
import { ApprovalKernel, ApprovalService, InMemoryApprovalStore } from '@she/approval'
import { APPROVAL_WIRE_FIXTURES } from '@she/protocol'
import {
  InMemoryArtifactRepository,
  InMemoryEventStore,
  InMemoryTaskRequestStore,
  InMemoryTaskWaitRepository,
  InMemoryTaskRepository,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  TaskService,
} from '@she/control'
import { TaskWaitService } from '../src/task-wait-service.js'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
  advance(ms: number): void { this.value += ms }
}

async function setup(options: { readonly maxWaitingPerAgent?: number } = {}) {
  const clock = new FixedClock(1_000)
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const events = new InMemoryEventStore()
  const waits = new InMemoryTaskWaitRepository()
  const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
  const submitted = await commands.submit({
    workspaceId: 'workspace-1',
    request: 'Do work and wait',
    agentId: 'worker-1',
  })
  await commands.transitionTask(submitted.task, 'dispatching', 'claimed')
  const running = (await commands.transitionTask(submitted.task.id, 'submitted', 'session'))
  await commands.transitionTask(running.task.id, 'running', 'prompt')
  const entered: string[] = []
  const left: string[] = []
  const expiredWaitIds: string[] = []
  const service = new TaskWaitService({
    waits,
    tasks,
    commands,
    events,
    ids,
    clock,
    ...(options.maxWaitingPerAgent === undefined ? {} : { maxWaitingPerAgent: options.maxWaitingPerAgent }),
    onWaitExpired: wait => { expiredWaitIds.push(wait.id) },
    onEnterWaiting: task => { entered.push(task.id) },
    onLeaveWaiting: task => { left.push(task.id) },
  })
  return { clock, ids, tasks, events, waits, commands, service, taskId: submitted.task.id, entered, left, expiredWaitIds }
}

describe('TaskWaitService', () => {
  it('persists approval waits before releasing the Agent slot and resumes the prompt on resolution', async () => {
    const ctx = await setup()
    const wait = await ctx.service.beginApproval({
      taskId: ctx.taskId,
      approvalId: 'approval-1',
      deadlineAt: 2_000,
      reason: 'permission.ask',
    })
    expect(wait).toMatchObject({
      taskId: ctx.taskId,
      kind: 'approval',
      refId: 'approval-1',
      status: 'active',
      sessionOccupied: true,
    })
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'waiting_approval' })
    expect(ctx.entered).toEqual([ctx.taskId])

    ctx.clock.advance(250)
    const resolved = await ctx.service.resolveApproval('approval-1', 'resolved')
    expect(resolved).toMatchObject({ status: 'resolved', resolvedAt: 1_250 })
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'running' })
    expect(ctx.left).toEqual([ctx.taskId])
    const waitEvents = (await ctx.events.readAfter(null)).events
      .filter(item => item.event.type === 'task.waiting' || item.event.type === 'task.wait_resolved')
      .map(item => item.event.type)
    expect(waitEvents).toEqual(['task.waiting', 'task.wait_resolved'])
    const resolvedEvent = (await ctx.events.readAfter(null)).events
      .find(item => item.event.type === 'task.wait_resolved')
    expect(resolvedEvent?.event.payload).toMatchObject({ durationMs: 250, status: 'resolved' })
    // Idempotent second resolution is a no-op.
    expect(await ctx.service.resolveApproval('approval-1', 'resolved')).toBeUndefined()
  })

  it('resumes a waiting task through ApprovalService control-path settlement before runtime reply', async () => {
    const ctx = await setup()
    const order: string[] = []
    const kernel = new ApprovalKernel({ clock: () => ctx.clock.now(), store: new InMemoryApprovalStore() })
    const approvals = new ApprovalService({
      kernel,
      onSettled: async (record, outcome) => {
        if (record.request.kind !== 'permission') return
        order.push(`settled:${outcome}`)
        await ctx.service.resolveApproval(record.request.approvalId, outcome)
      },
    })
    const created = await approvals.create(
      APPROVAL_WIRE_FIXTURES.permissionHighRisk.request as unknown as Parameters<ApprovalService['create']>[0],
    )
    await ctx.service.beginApproval({ taskId: ctx.taskId, approvalId: created.request.approvalId })
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'waiting_approval' })

    await approvals.resolveWithReply(created.request.approvalId, {
      decision: 'approve',
      optionId: 'allow',
      resolvedBy: { kind: 'user', id: 'owner-1' },
      expectedSubjectVersion: created.request.subject.version,
      ...(created.request.subject.digest === undefined ? {} : { expectedSubjectDigest: created.request.subject.digest }),
    }, async () => { order.push('runtime-reply') })

    expect(order).toEqual(['settled:resolved', 'runtime-reply'])
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'running' })
    expect((await ctx.waits.findActiveByRef('approval', created.request.approvalId))).toBeUndefined()
  })

  it('registers a reply wait without changing the active prompt, then promotes the task to ready on reply', async () => {
    const ctx = await setup()
    const wait = await ctx.service.beginReply({ taskId: ctx.taskId, messageId: 'comm-request', threadId: 'thread-1' })
    expect(wait).toMatchObject({ kind: 'reply', refId: 'comm-request', status: 'active' })
    // The agent prompt is still active; status stays running until turn end.
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'running' })
    expect(ctx.entered).toEqual([])
    expect(await ctx.service.hasActiveReplyWait({ parentMessageId: 'comm-request', threadId: 'thread-1' })).toBe(false)

    await ctx.commands.transitionTask(ctx.taskId, 'waiting_reply', 'awaiting_reply')
    expect(await ctx.service.hasActiveReplyWait({ parentMessageId: 'comm-request', threadId: 'thread-1' })).toBe(true)
    const resolved = await ctx.service.resolveReply({
      parentMessageId: 'comm-request',
      threadId: 'thread-1',
      responseText: 'Here is the reply',
      senderAgentId: 'coordinator-1',
    })
    expect(resolved).toMatchObject({ status: 'resolved' })
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'ready' })
    // Ready tasks are scheduled by TaskQueue; the resumed slot is acquired at claim time.
    expect(ctx.left).toEqual([])
    const resumed = await ctx.service.resumePromptForTask(ctx.taskId)
    expect(resumed).toContain('[SHE wait resolved]')
    expect(resumed).toContain('replyFrom: coordinator-1')
    expect(resumed).toContain('Here is the reply')
    expect(resumed!.length).toBeLessThanOrEqual(320)
  })

  it('reports its AgentSession as occupied while a wait is active and releases it on resolution', async () => {
    const ctx = await setup()
    const task = await ctx.tasks.get(ctx.taskId)
    await ctx.tasks.save({ ...task!, agentSessionId: 'session-occupied' })
    await ctx.service.beginReply({ taskId: ctx.taskId, messageId: 'comm-occupied' })
    expect(await ctx.service.isSessionOccupied('session-occupied')).toBe(true)
    await ctx.commands.transitionTask(ctx.taskId, 'waiting_reply', 'awaiting_reply')
    await ctx.service.resolveReply({
      parentMessageId: 'comm-occupied', responseText: 'done', senderAgentId: 'coordinator-1',
    })
    expect(await ctx.service.isSessionOccupied('session-occupied')).toBe(false)
  })

  it('resolves a waiting_reply parent when a child task.report arrives', async () => {
    const ctx = await setup()
    const child = await ctx.commands.submit({
      workspaceId: 'workspace-1',
      request: 'child writes report',
      agentId: 'worker-1',
      parentTaskId: ctx.taskId,
    })
    await ctx.service.beginReply({ taskId: ctx.taskId, messageId: 'comm-parent-request', threadId: 'thread-parent' })
    await ctx.commands.transitionTask(ctx.taskId, 'waiting_reply', 'awaiting_reply')

    const resolved = await ctx.service.resolveReplyForTaskReport({
      childTaskId: child.task.id,
      summary: '[task child-1 · child writes report]\nstatus: completed',
      senderAgentId: 'worker-1',
      messageId: 'comm-report-1',
    })
    expect(resolved).toMatchObject({ status: 'resolved', reason: 'task_report_received' })
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'ready' })
    const resume = await ctx.service.resumePromptForTask(ctx.taskId)
    expect(resume).toContain(child.task.id)
    expect(resume).toContain('status: completed')
    expect(await ctx.service.isSessionOccupied('session-occupied')).toBe(false)
  })

  it('registers a delegated-children wait and resumes the parent from a child task report', async () => {
    const ctx = await setup()
    const task = await ctx.tasks.get(ctx.taskId)
    await ctx.tasks.save({ ...task!, agentSessionId: 'session-occupied' })
    const child = await ctx.commands.submit({
      workspaceId: 'workspace-1',
      request: 'delegated child work',
      agentId: 'worker-2',
      parentTaskId: ctx.taskId,
    })
    const wait = await ctx.service.beginDelegatedChildrenWait({
      taskId: ctx.taskId,
      childTaskIds: [child.task.id],
      deadlineAt: 60_000,
    })
    expect(wait).toMatchObject({
      taskId: ctx.taskId,
      kind: 'reply',
      refId: `delegated-children:${ctx.taskId}`,
      reason: 'delegated_children_active:1',
      status: 'active',
      sessionOccupied: true,
    })
    // Registration must not move the task before the turn actually ends.
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'running' })
    await ctx.commands.transitionTask(ctx.taskId, 'waiting_reply', 'awaiting_delegated_children')
    expect(await ctx.service.isSessionOccupied('session-occupied')).toBe(true)

    const resolved = await ctx.service.resolveReplyForTaskReport({
      childTaskId: child.task.id,
      summary: '[task child finished]\nstatus: completed',
      senderAgentId: 'worker-2',
      messageId: 'comm-child-report',
    })
    expect(resolved).toMatchObject({ status: 'resolved', reason: 'task_report_received' })
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'ready' })
    expect(await ctx.service.isSessionOccupied('session-occupied')).toBe(false)
    expect(await ctx.service.resumePromptForTask(ctx.taskId)).toContain(child.task.id)
  })

  it('does not settle a pending reply wait while the parent turn is still running', async () => {
    const ctx = await setup()
    const child = await ctx.commands.submit({
      workspaceId: 'workspace-1',
      request: 'child work',
      agentId: 'worker-1',
      parentTaskId: ctx.taskId,
    })
    const wait = await ctx.service.beginReply({ taskId: ctx.taskId, messageId: 'comm-still-running' })
    expect(wait?.status).toBe('active')
    const resolved = await ctx.service.resolveReplyForTaskReport({
      childTaskId: child.task.id,
      summary: 'child finished',
      senderAgentId: 'worker-1',
    })
    expect(resolved).toBeUndefined()
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'running' })
    expect(await ctx.waits.findActiveByRef('reply', 'comm-still-running')).toBeDefined()
  })

  it('waits durably for a delegated child task and resolves by child terminal state', async () => {
    const ctx = await setup()
    const child = await ctx.commands.submit({
      workspaceId: 'workspace-1',
      request: 'delegated child work',
      agentId: 'worker-1',
      parentTaskId: ctx.taskId,
    })
    const pending = ctx.service.waitForChildTask({
      childTaskId: child.task.id,
      parentTaskId: ctx.taskId,
      timeoutMs: 5_000,
    })
    await new Promise(resolvePromise => setTimeout(resolvePromise, 10))
    const active = await ctx.waits.findActiveByRef('job', `team-wait:${child.task.id}`)
    expect(active).toMatchObject({
      taskId: ctx.taskId,
      kind: 'job',
      refId: `team-wait:${child.task.id}`,
      sessionOccupied: false,
    })
    // Blocking tool waits must not transition the active parent prompt.
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({ status: 'running' })
    await ctx.tasks.save({ ...child.task, status: 'succeeded', resultPath: '/shared/worker/tasks/child/result.md' })
    await ctx.service.resolveChildWait(child.task.id, 'succeeded')
    const outcome = await pending
    expect(outcome.timedOut).toBe(false)
    expect(outcome.task).toMatchObject({
      id: child.task.id,
      status: 'succeeded',
      resultPath: '/shared/worker/tasks/child/result.md',
    })
    expect(outcome.wait).toMatchObject({ status: 'resolved', reason: 'child_task_succeeded' })

    // Already-terminal child returns immediately without creating a wait.
    const immediate = await ctx.service.waitForChildTask({
      childTaskId: child.task.id,
      parentTaskId: ctx.taskId,
      timeoutMs: 5_000,
    })
    expect(immediate).toMatchObject({ timedOut: false, task: { status: 'succeeded' } })
    expect(immediate.wait).toBeUndefined()
  })

  it('cancels a blocking child wait when the parent task wait is cancelled', async () => {
    const ctx = await setup()
    const child = await ctx.commands.submit({
      workspaceId: 'workspace-1',
      request: 'delegated child work',
      agentId: 'worker-1',
      parentTaskId: ctx.taskId,
    })
    const pending = ctx.service.waitForChildTask({
      childTaskId: child.task.id,
      parentTaskId: ctx.taskId,
      timeoutMs: 5_000,
    })
    await new Promise(resolvePromise => setTimeout(resolvePromise, 10))
    await ctx.service.cancelForTask(ctx.taskId, 'parent cancelled')
    const outcome = await pending
    expect(outcome.timedOut).toBe(false)
    expect(outcome.wait).toMatchObject({ status: 'cancelled' })
  })

  it('expires overdue reply waits into needs_attention and records the timeout', async () => {
    const ctx = await setup()
    await ctx.service.beginReply({ taskId: ctx.taskId, messageId: 'comm-expire', deadlineAt: 1_100 })
    await ctx.commands.transitionTask(ctx.taskId, 'waiting_reply', 'awaiting_reply')
    ctx.clock.advance(200)
    const expired = await ctx.service.expireDue()
    expect(expired).toHaveLength(1)
    expect(expired[0]).toMatchObject({ status: 'expired', reason: 'wait_timeout' })
    expect(ctx.expiredWaitIds).toEqual([expired[0]!.id])
    expect(await ctx.tasks.get(ctx.taskId)).toMatchObject({
      status: 'needs_attention',
      error: { code: 'wait_timeout' },
    })
  })

  it('cancels active waits and enforces the per-Agent waiting cap', async () => {
    const ctx = await setup({ maxWaitingPerAgent: 1 })
    await ctx.service.beginReply({ taskId: ctx.taskId, messageId: 'comm-one' })
    await expect(ctx.service.beginApproval({ taskId: ctx.taskId, approvalId: 'approval-over-cap' }))
      .rejects.toThrow('agent_waiting_limit_exceeded')
    const cancelled = await ctx.service.cancelForTask(ctx.taskId, 'user cancelled')
    expect(cancelled).toHaveLength(1)
    expect(cancelled[0]?.status).toBe('cancelled')
    expect(await ctx.waits.countActive('worker-1')).toBe(0)
  })
})
