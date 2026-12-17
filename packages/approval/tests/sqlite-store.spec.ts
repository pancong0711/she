import { mkdtemp, rm, stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ApprovalKernel } from '../src/kernel.js'
import { SqliteApprovalStore } from '../src/sqlite-store.js'
import type { ApprovalRequest } from '../src/types.js'

const dirs: string[] = []

async function tempDb(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'she-approval-sqlite-'))
  dirs.push(dir)
  return join(dir, 'approvals.sqlite')
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    approvalId: 'approval-1',
    kind: 'permission',
    subject: { kind: 'permission', id: 'perm-1', version: 'hash-1' },
    context: { taskId: 'task-1' },
    summary: 'Run a tool',
    risk: 'medium',
    requestedBy: { kind: 'system', id: 'test' },
    requestedAt: 1_000,
    options: [
      { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
      { optionId: 'deny', effect: 'reject', scope: 'once', label: 'Deny' },
    ],
    payload: { action: 'test' },
    ...overrides,
  }
}

describe('SqliteApprovalStore', () => {
  it('persists and reloads approvals across store instances', async () => {
    const path = await tempDb()
    const store = SqliteApprovalStore.open(path)
    const kernel = new ApprovalKernel({ clock: () => 2_000, store })
    await kernel.create(request())
    await kernel.resolve('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })
    store.close()

    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const reloaded = SqliteApprovalStore.open(path)
    const reloadedKernel = new ApprovalKernel({ clock: () => 2_000, store: reloaded })
    expect(await reloadedKernel.get('approval-1')).toMatchObject({
      status: 'approved',
      resolution: { decision: 'approve', optionId: 'allow' },
    })
    reloaded.close()
  })

  it('filters via kernel listing after reload', async () => {
    const path = await tempDb()
    const store = SqliteApprovalStore.open(path)
    const kernel = new ApprovalKernel({ clock: () => 2_000, store })
    await kernel.create(request())
    await kernel.create(request({
      approvalId: 'approval-2',
      kind: 'task_execution',
      subject: { kind: 'task_proposal', id: 'proposal-1', version: 'plan-v1', digest: 'sha256:p1' },
      payload: { proposalId: 'proposal-1' },
      context: { topicId: 'topic-1' },
    }))
    expect(await kernel.listPending('permission')).toHaveLength(1)
    expect(await kernel.list({ topicId: 'topic-1' })).toHaveLength(1)
    store.close()
  })
})


describe('SqliteApprovalStore approval grants', () => {
  it('persists ApprovalGrants and exposes a repository adapter', async () => {
    const path = await tempDb()
    const first = SqliteApprovalStore.open(path)
    const repository = first.grantRepository()
    await repository.save({
      grantId: 'grant-sqlite-1',
      teamGroupId: 'team-1',
      granteeAgentId: 'leader-1',
      scope: { toolKinds: ['shell'], maxRisk: 'medium' },
      expiresAt: 10_000,
      createdBy: 'user-1',
      createdAt: 1_000,
    })
    await expect(repository.get('grant-sqlite-1')).resolves.toMatchObject({ granteeAgentId: 'leader-1' })
    first.close()

    const second = SqliteApprovalStore.open(path)
    await expect(second.listGrants()).resolves.toMatchObject([{ grantId: 'grant-sqlite-1' }])
    second.close()
  })

  it('encrypts approval payloads at rest when an encryption key is configured', async () => {
    const path = await tempDb()
    const store = SqliteApprovalStore.open(path, { encryptionKey: 'approval-test-key' })
    const kernel = new ApprovalKernel({ clock: () => 2_000, store })
    await kernel.create(request({ payload: { action: 'sensitive-action', token: 'secret-token-value' } }))
    store.close()
    const raw = new DatabaseSync(path)
    const row = raw.prepare('SELECT record_json FROM approvals WHERE approval_id = ?').get('approval-1') as { record_json: string }
    raw.close()
    expect(row.record_json.startsWith('enc:v1:')).toBe(true)
    expect(row.record_json).not.toContain('secret-token-value')
    const reopened = SqliteApprovalStore.open(path, { encryptionKey: 'approval-test-key' })
    expect(await reopened.get('approval-1')).toMatchObject({
      request: { payload: { action: 'sensitive-action', token: 'secret-token-value' } },
    })
    reopened.close()
    const wrongKey = SqliteApprovalStore.open(path, { encryptionKey: 'wrong-key' })
    await expect(wrongKey.get('approval-1')).rejects.toThrow(/decryption failed/)
    wrongKey.close()
  })

})
