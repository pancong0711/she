import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { normalizeQwenPermissionRequest } from '../src/qwen.js'
import type { ApprovalRequest } from '../src/types.js'
import { ApprovalKernel, InMemoryApprovalStore } from '../src/kernel.js'
import {
  assertApprovalRecordWireCompatible,
  assertApprovalRequestWireCompatible,
  validateApprovalRecordForWire,
  validateApprovalRequest,
} from '../src/wire.js'

function fixture(name: string): ApprovalRequest {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as ApprovalRequest
}

describe('approval wire validation', () => {
  it('accepts canonical permission, task execution, and Qwen-normalized requests', () => {
    const task = fixture('approval-task-execution.json')
    const permission = fixture('approval-permission-high-user.json')
    const qwen = normalizeQwenPermissionRequest({
      requestId: 'perm-wire-1',
      toolCall: { title: 'Bash', kind: 'execute', rawInput: { command: 'ls -la' } },
      options: [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    }, {
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      workspaceRoots: ['/workspace'],
      now: 1_000,
    }).request

    expect(validateApprovalRequest(task)).toEqual([])
    expect(validateApprovalRequest(permission)).toEqual([])
    expect(validateApprovalRequest(qwen)).toEqual([])
  })

  it('accepts task execution approvals with canonical subject-only plan metadata', () => {
    const request = fixture('approval-task-execution.json')
    const payload = request.payload as Record<string, unknown>
    const canonical: ApprovalRequest = {
      ...request,
      payload: { proposalId: payload.proposalId, workTaskIds: payload.workTaskIds },
    }
    expect(validateApprovalRequest(canonical)).toEqual([])
  })

  it('rejects task execution approvals whose subject no longer matches the plan payload', () => {
    const request = fixture('approval-task-execution.json')
    const broken: ApprovalRequest = {
      ...request,
      subject: { ...request.subject, version: 'plan-v2' },
    }
    expect(validateApprovalRequest(broken)).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'subject_mismatch' }),
    ]))
    expect(() => assertApprovalRequestWireCompatible(broken)).toThrow()
  })

  it('rejects permission approvals whose subject does not match permissionId/requestHash', () => {
    const request = fixture('approval-permission-high-user.json')
    const broken: ApprovalRequest = {
      ...request,
      subject: { ...request.subject, id: 'other-permission', version: 'other-hash' },
    }
    const issues = validateApprovalRequest(broken)
    expect(issues.filter(issue => issue.code === 'subject_mismatch')).toHaveLength(2)
  })

  it('requires approve and reject/cancel options and unique option ids', () => {
    const request = fixture('approval-permission-high-user.json')
    const broken: ApprovalRequest = {
      ...request,
      options: [request.options[0]!, request.options[0]!],
    }
    expect(validateApprovalRequest(broken)).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'duplicate_option' }),
      expect.objectContaining({ code: 'missing_option' }),
    ]))
  })
})

describe('approval record wire validation', () => {
  it('accepts pending and resolved records from the kernel', async () => {
    const kernel = new ApprovalKernel({ clock: () => 2_000, store: new InMemoryApprovalStore() })
    await kernel.create(fixture('approval-permission-high-user.json'))
    const pending = await kernel.get('approval-permission-high-1')
    expect(pending).toBeDefined()
    expect(validateApprovalRecordForWire(pending!)).toEqual([])

    await kernel.resolve('approval-permission-high-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })
    const resolved = await kernel.get('approval-permission-high-1')
    expect(resolved).toBeDefined()
    expect(validateApprovalRecordForWire(resolved!)).toEqual([])
    expect(() => assertApprovalRecordWireCompatible(resolved!)).not.toThrow()
  })

  it('rejects a resolution whose option effect contradicts its decision', async () => {
    const request = fixture('approval-permission-high-user.json')
    const invalid = {
      request,
      status: 'approved' as const,
      updatedAt: 2_000,
      resolution: {
        approvalId: request.approvalId,
        decision: 'approve' as const,
        optionId: 'reject-once',
        resolvedBy: { kind: 'user' as const, id: 'owner-1' },
        resolvedAt: 2_000,
      },
    }
    expect(validateApprovalRecordForWire(invalid)).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'resolution_mismatch' }),
    ]))
  })
})
