import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ApprovalKernel, InMemoryApprovalStore } from '../src/kernel.js'
import type { ApprovalEvent, ApprovalRequest } from '../src/types.js'

function fixture(name: string): ApprovalRequest {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as ApprovalRequest
}

function setup() {
  const events: ApprovalEvent[] = []
  const kernel = new ApprovalKernel({
    clock: () => 2_000,
    store: new InMemoryApprovalStore(),
    onEvent: event => { events.push(event) },
  })
  return { kernel, events }
}

describe('Approval Kernel shared fixtures', () => {
  it('supports task_execution and permission approvals through one kernel', async () => {
    const { kernel, events } = setup()
    await kernel.create(fixture('approval-task-execution.json'))
    await kernel.create(fixture('approval-permission-high-user.json'))

    const taskApproval = await kernel.resolve('approval-task-execution-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })
    const permissionApproval = await kernel.resolve('approval-permission-high-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })

    expect(taskApproval.status).toBe('approved')
    expect(permissionApproval.status).toBe('approved')
    expect(taskApproval.request.subject.digest).toBeDefined()
    expect(events.map(event => event.type)).toEqual([
      'approval.requested',
      'approval.requested',
      'approval.resolved',
      'approval.resolved',
    ])
  })

  it('does not assume a one-to-one Proposal/WorkTask relationship', async () => {
    const { kernel } = setup()
    const first = fixture('approval-task-execution.json')
    const second: ApprovalRequest = {
      ...first,
      approvalId: 'approval-task-execution-2',
      summary: 'Approve same proposal for another WorkTask',
      payload: { proposalId: 'proposal-1', workTaskIds: ['worktask-3'] },
    }
    await kernel.create(first)
    await kernel.create(second)
    const records = await Promise.all([
      kernel.resolve('approval-task-execution-1', {
        decision: 'approve',
        resolvedBy: { kind: 'user', id: 'owner-1' },
      }),
      kernel.resolve('approval-task-execution-2', {
        decision: 'approve',
        resolvedBy: { kind: 'user', id: 'owner-1' },
      }),
    ])
    expect(records.map(record => record.request.subject.id)).toEqual(['proposal-1', 'proposal-1'])
    expect(records.map(record => record.status)).toEqual(['approved', 'approved'])
  })
})
