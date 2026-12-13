import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConversationEntryRoute } from '@she/core'
import { SqliteStore } from '@she/store-sqlite'

const cleanup: (() => Promise<void>)[] = []
async function databasePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'she-conversation-route-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  return join(dir, 'she.db')
}
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

describe('SqliteConversationEntryRouteRepository', () => {
  it('persists SHE-owned conversation entry routes across reopen', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    const route: ConversationEntryRoute = {
      id: 'route-1',
      schema: 1,
      connectorId: 'feishu-owner',
      platformUserId: 'user-a',
      conversationId: 'conversation-a',
      entryAgentId: 'sandbox:sbx:dsh',
      mode: 'team-coordinator',
      topicId: 'topic-1',
      createdAt: 1,
      updatedAt: 2,
    }
    await first.conversationEntryRoutes.save(route)
    first.close()

    const second = SqliteStore.open(path)
    await expect(second.conversationEntryRoutes.find('feishu-owner', 'user-a', 'conversation-a')).resolves.toMatchObject(route)
    await expect(second.conversationEntryRoutes.listByConnector('feishu-owner')).resolves.toHaveLength(1)
    await expect(second.conversationEntryRoutes.delete('route-1')).resolves.toBe(true)
    await expect(second.conversationEntryRoutes.get('route-1')).resolves.toBeUndefined()
    second.close()
  })
})
