import { describe, expect, it } from 'vitest'
import { ApprovalError } from '../src/errors.js'
import { ApprovalKernel, InMemoryApprovalStore } from '../src/kernel.js'
import type { ApprovalEvent, ApprovalRequest } from '../src/types.js'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
  advance(ms: number): void { this.value += ms }
}

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    approvalId: 'approval-1',
    kind: 'permission',
    subject: { kind: 'permission', id: 'perm-1', version: 'hash-1' },
    summary: 'Run a tool',
    risk: 'medium',
    requestedBy: { kind: 'system', id: 'test' },
    requestedAt: 1_000,
    options: [
      { optionId: 'allow-once', effect: 'approve', scope: 'once', label: 'Allow once' },
      { optionId: 'reject-once', effect: 'reject', scope: 'once', label: 'Reject' },
    ],
    payload: { action: 'test' },
    ...overrides,
  }
}

function setup() {
  const clock = new FixedClock(1_000)
  const events: ApprovalEvent[] = []
  const kernel = new ApprovalKernel({
    clock: () => clock.now(),
    store: new InMemoryApprovalStore(),
    onEvent: event => { events.push(event) },
  })
  return { kernel, clock, events }
}

describe('ApprovalKernel', () => {
  it('creates and resolves an approval idempotently', async () => {
    const { kernel, events } = setup()
    await kernel.create(request())
    const resolved = await kernel.resolve('approval-1', {
      decision: 'approve',
      optionId: 'allow-once',
      resolvedBy: { kind: 'user', id: 'owner' },
      reason: 'reviewed',
    })
    expect(resolved.status).toBe('approved')
    expect(resolved.resolution).toMatchObject({
      decision: 'approve',
      optionId: 'allow-once',
      resolvedBy: { kind: 'user', id: 'owner' },
      reason: 'reviewed',
    })
    const duplicate = await kernel.resolve('approval-1', {
      decision: 'approve',
      optionId: 'allow-once',
      resolvedBy: { kind: 'user', id: 'owner' },
    })
    expect(duplicate.status).toBe('approved')
    expect(events.map(event => event.type)).toEqual(['approval.requested', 'approval.resolved'])
  })

  it('rejects a conflicting second decision', async () => {
    const { kernel } = setup()
    await kernel.create(request())
    await kernel.resolve('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner' },
    })
    await expect(kernel.resolve('approval-1', {
      decision: 'reject',
      resolvedBy: { kind: 'user', id: 'owner' },
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('maps reject decisions to a cancel option when no reject option exists', async () => {
    const { kernel } = setup()
    await kernel.create(request({
      options: [
        { optionId: 'allow-once', effect: 'approve', scope: 'once', label: 'Allow' },
        { optionId: 'cancel', effect: 'cancel', scope: 'once', label: 'Cancel' },
      ],
    }))
    const resolved = await kernel.resolve('approval-1', {
      decision: 'reject',
      resolvedBy: { kind: 'policy', id: 'policy', ruleId: 'test' },
    })
    expect(resolved.status).toBe('denied')
    expect(resolved.resolution?.optionId).toBe('cancel')
  })

  it('expires pending approvals', async () => {
    const { kernel, clock, events } = setup()
    await kernel.create(request({ expiresAt: 1_010 }))
    clock.advance(10)
    const expired = await kernel.expireDue()
    expect(expired).toHaveLength(1)
    expect(expired[0]?.status).toBe('expired')
    expect(events.map(event => event.type)).toEqual(['approval.requested', 'approval.expired'])
    await expect(kernel.resolve('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner' },
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('cancels pending approvals and marks reply failures', async () => {
    const { kernel } = setup()
    await kernel.create(request())
    const cancelled = await kernel.cancel('approval-1', {
      by: { kind: 'system', id: 'task-runner' },
      reason: 'task cancelled',
    })
    expect(cancelled.status).toBe('cancelled')

    await kernel.create(request({ approvalId: 'approval-2', subject: { kind: 'permission', id: 'perm-2', version: 'hash-2' } }))
    await kernel.resolve('approval-2', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner' },
    })
    const failed = await kernel.markReplyFailed('approval-2', { detail: 'runtime unavailable' })
    expect(failed.status).toBe('reply_failed')
    expect(failed.resolution?.decision).toBe('approve')
  })

  it('lists approvals by kind and pending status', async () => {
    const { kernel } = setup()
    await kernel.create(request())
    await kernel.create(request({
      approvalId: 'approval-2',
      kind: 'task_execution',
      subject: { kind: 'task_proposal', id: 'proposal-1', version: 'plan-v1', digest: 'sha256:p1' },
      context: { topicId: 'topic-1', teamGroupId: 'team-1' },
    }))
    await kernel.resolve('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner' },
    })
    expect(await kernel.listPending()).toHaveLength(1)
    expect(await kernel.listPending('permission')).toEqual([])
    expect((await kernel.listPending('task_execution')).map(record => record.request.approvalId)).toEqual(['approval-2'])
    expect(await kernel.list({ kind: 'permission', status: 'approved' })).toHaveLength(1)
    expect(await kernel.list({ topicId: 'topic-1', teamGroupId: 'team-1' })).toHaveLength(1)
  })

  it('checks expected subject version even for idempotent repeats', async () => {
    const { kernel } = setup()
    await kernel.create(request())
    await kernel.resolve('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner' },
      expectedSubjectVersion: 'hash-1',
    })
    await expect(kernel.resolve('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner' },
      expectedSubjectVersion: 'hash-2',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('rejects unknown options and invalid decisions', async () => {
    const { kernel } = setup()
    await kernel.create(request())
    await expect(kernel.resolve('approval-1', {
      decision: 'approve',
      optionId: 'missing',
      resolvedBy: { kind: 'user', id: 'owner' },
    })).rejects.toBeInstanceOf(ApprovalError)
    await expect(kernel.resolve('approval-1', {
      decision: 'approve',
      optionId: 'reject-once',
      resolvedBy: { kind: 'user', id: 'owner' },
    })).rejects.toMatchObject({ code: 'invalid_decision' })
  })

  it('serializes concurrent approve/reject decisions for the same approval', async () => {
    const { kernel, events } = setup()
    await kernel.create(request())
    const outcomes = await Promise.allSettled([
      kernel.resolve('approval-1', {
        decision: 'approve',
        optionId: 'allow-once',
        resolvedBy: { kind: 'user', id: 'owner-a' },
      }),
      kernel.resolve('approval-1', {
        decision: 'reject',
        optionId: 'reject-once',
        resolvedBy: { kind: 'user', id: 'owner-b' },
      }),
    ])
    expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    const rejected = outcomes.find(item => item.status === 'rejected')
    expect(rejected?.status).toBe('rejected')
    if (rejected?.status === 'rejected') expect(rejected.reason).toMatchObject({ code: 'conflict' })
    expect((await kernel.get('approval-1'))?.status).toMatch(/^(approved|denied)$/)
    expect(events.filter(event => event.type === 'approval.resolved')).toHaveLength(1)
  })


  it('uses atomic createIfAbsent across independent kernel instances', async () => {
    const store = new InMemoryApprovalStore()
    const first = new ApprovalKernel({ clock: () => 1_000, store })
    const second = new ApprovalKernel({ clock: () => 1_000, store })
    const outcomes = await Promise.allSettled([
      first.create(request()),
      second.create(request()),
    ])
    expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter(item => item.status === 'rejected')).toHaveLength(1)
    expect(await store.list()).toHaveLength(1)
  })

})
