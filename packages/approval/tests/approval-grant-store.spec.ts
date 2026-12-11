import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FileApprovalGrantStore } from '../src/index.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

describe('FileApprovalGrantStore', () => {
  it('persists grants across instances', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-approval-grants-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'grants.json')
    const first = new FileApprovalGrantStore(path)
    await first.save({
      grantId: 'grant-1',
      teamGroupId: 'team-1',
      granteeAgentId: 'leader-1',
      scope: { toolKinds: ['shell'], maxRisk: 'medium' },
      maxUses: 2,
      expiresAt: 10_000,
      createdBy: 'user-1',
    })
    const reopened = new FileApprovalGrantStore(path)
    await expect(reopened.get('grant-1')).resolves.toMatchObject({ grantId: 'grant-1', maxUses: 2 })
    await expect(reopened.listAll()).resolves.toHaveLength(1)
  })
})
