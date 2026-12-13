import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { UserAgentGrant } from '@she/core'
import { SqliteStore } from '@she/store-sqlite'

const cleanup: (() => Promise<void>)[] = []
async function databasePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'she-user-agent-grant-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  return join(dir, 'she.db')
}
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

describe('SqliteUserAgentGrantRepository', () => {
  it('persists user access grants across reopen', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    const grant: UserAgentGrant = {
      id: 'grant-1',
      schema: 1,
      principalId: 'user-a',
      agentId: 'agent-a',
      connectorId: 'feishu-owner',
      allowedModes: ['direct'],
      maxConcurrentTasks: 2,
      expiresAt: 10_000,
      enabled: true,
      createdBy: 'owner',
      createdAt: 1,
      updatedAt: 2,
    }
    await first.userAgentGrants.save(grant)
    first.close()
    const second = SqliteStore.open(path)
    await expect(second.userAgentGrants.listByPrincipal('user-a')).resolves.toMatchObject([grant])
    await expect(second.userAgentGrants.listByAgent('agent-a')).resolves.toHaveLength(1)
    second.close()
  })
})
