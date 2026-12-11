import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FileApprovalStore } from '../src/file-store.js'
import { ApprovalKernel } from '../src/kernel.js'
import { ApprovalService } from '../src/service.js'
import type { ApprovalRequest } from '../src/types.js'

const dirs: string[] = []

async function tempFile(name = 'approvals.json'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'she-approval-store-'))
  dirs.push(dir)
  return join(dir, name)
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    approvalId: 'approval-1',
    kind: 'permission',
    subject: { kind: 'permission', id: 'perm-1', version: 'hash-1' },
    context: { taskId: 'task-1', topicId: 'topic-1' },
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

describe('FileApprovalStore', () => {
  it('persists approval records atomically with owner-only permissions', async () => {
    const path = await tempFile()
    const store = new FileApprovalStore(path, { now: () => 2_000 })
    const kernel = new ApprovalKernel({ clock: () => 1_000, store })
    await kernel.create(request())

    const mode = (await stat(path)).mode & 0o777
    expect(mode).toBe(0o600)
    const snapshot = JSON.parse(await readFile(path, 'utf8')) as { schema: number; records: unknown[] }
    expect(snapshot.schema).toBe(1)
    expect(snapshot.records).toHaveLength(1)

    const reloaded = new FileApprovalStore(path)
    const reloadedKernel = new ApprovalKernel({ clock: () => 1_000, store: reloaded })
    expect(await reloadedKernel.get('approval-1')).toMatchObject({
      status: 'pending',
      request: { context: { taskId: 'task-1' } },
    })
  })
})

describe('ApprovalService', () => {
  it('cancels pending approvals for one task and leaves other tasks untouched', async () => {
    const store = new FileApprovalStore(await tempFile())
    const kernel = new ApprovalKernel({ clock: () => 2_000, store })
    const service = new ApprovalService({ kernel })
    await service.create(request())
    await service.create(request({
      approvalId: 'approval-2',
      subject: { kind: 'permission', id: 'perm-2', version: 'hash-2' },
      context: { taskId: 'task-1', topicId: 'topic-1' },
    }))
    await service.create(request({
      approvalId: 'approval-3',
      subject: { kind: 'permission', id: 'perm-3', version: 'hash-3' },
      context: { taskId: 'task-2', topicId: 'topic-1' },
    }))

    const cancelled = await service.cancelForTask('task-1', { kind: 'system', id: 'task-runner' }, 'task cancelled')
    expect(cancelled.map(record => record.request.approvalId)).toEqual(['approval-1', 'approval-2'])
    expect((await service.listPending()).map(record => record.request.approvalId)).toEqual(['approval-3'])
  })
})
