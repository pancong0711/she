import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SheClient } from '@she/client'
import { InMemoryEventStore } from '@she/control'
import { verifyApprovalActorAssertion } from '@she/approval'
import { ControlPlaneServer } from '@she/control-plane'
import type { GroupBackupRouteHandlers } from '../src/routes/group-backups.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

function stubHandlers(overrides: Partial<GroupBackupRouteHandlers> = {}): GroupBackupRouteHandlers {
  return {
    getConnection: () => undefined,
    listConnections: () => [],
    startAuthorization: async () => ({ authorizationUrl: 'https://example.invalid', state: 'state' }),
    completeAuthorization: async () => ({ id: 'connection', schema: 1, groupId: 'group-1', provider: 'baidu', status: 'connected', createdAt: 1, updatedAt: 1 }),
    updateConnection: () => ({ id: 'connection', schema: 1, groupId: 'group-1', provider: 'baidu', status: 'connected', createdAt: 1, updatedAt: 1 }),
    disconnect: async () => true,
    preview: async () => ({ schema: 1, groupId: 'group-1', sourceCount: 0, sources: [], generatedAt: 1 }),
    startBackup: async () => { throw new Error('not used') },
    listJobs: () => [],
    getJob: () => undefined,
    requestRestore: async () => { throw new Error('not used') },
    approveRestore: async () => { throw new Error('not used') },
    rejectRestore: async () => { throw new Error('not used') },
    listRestores: () => [],
    getRestore: () => undefined,
    ...overrides,
  }
}

async function setup(handlers: GroupBackupRouteHandlers) {
  const dir = await mkdtemp(join(tmpdir(), 'she-group-backup-auth-'))
  const socketPath = join(dir, 'control.sock')
  const server = new ControlPlaneServer({
    socketPath,
    serverVersion: 'test',
    eventStore: new InMemoryEventStore(),
    handlers: {
      async command() { throw new Error('not used') },
      async message() { throw new Error('not used') },
      async interaction() { throw new Error('not used') },
      async snapshot() { return { protocolVersion: 'gateway.v1', generatedAt: 1, cursor: null, tasks: [] } },
    },
    groupBackups: handlers,
  })
  await server.start()
  cleanup.push(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })
  return new SheClient({ socketPath })
}

describe('group restore approval identity', () => {
  it('fails closed when no restore actor resolver is configured', async () => {
    const client = await setup(stubHandlers())
    await expect(client.approveGroupRestore('group-1', 'restore-1')).rejects.toThrow(/identity is not configured/)
  })

  it('rejects non-user restore actors', async () => {
    const client = await setup(stubHandlers({
      resolveRestoreActor: () => ({ kind: 'agent', id: 'agent-1', channel: 'agent' }),
    }))
    await expect(client.approveGroupRestore('group-1', 'restore-1')).rejects.toThrow(/authenticated user/)
  })

  it('passes an authenticated user to approve and reject handlers', async () => {
    const calls: string[] = []
    const restore = { id: 'restore-1', schema: 1 as const, groupId: 'group-1', snapshotId: 'snapshot-1', requestedBy: { kind: 'user' as const, id: 'user-1', channel: 'pwa' as const }, mode: 'restore-to-new-path' as const, state: 'approved' as const, createdAt: 1, updatedAt: 1 }
    const client = await setup(stubHandlers({
      resolveRestoreActor: () => ({ kind: 'user', id: 'user-1', channel: 'api' }),
      approveRestore: async (_groupId, restoreId, approvedBy) => {
        calls.push(`approve:${restoreId}:${approvedBy}`)
        return restore
      },
      rejectRestore: async (_groupId, restoreId, rejectedBy) => {
        calls.push(`reject:${restoreId}:${rejectedBy}`)
        return { ...restore, state: 'rejected' }
      },
    }))
    await expect(client.approveGroupRestore('group-1', 'restore-1')).resolves.toMatchObject({ id: 'restore-1' })
    await expect(client.rejectGroupRestore('group-1', 'restore-1')).resolves.toMatchObject({ id: 'restore-1', state: 'rejected' })
    expect(calls).toEqual(['approve:restore-1:user-1', 'reject:restore-1:user-1'])
  })

  it('signs restore approval requests when actorAuth is provided', async () => {
    const secret = 'restore-secret'
    const client = await setup(stubHandlers({
      resolveRestoreActor: request => {
        const principal = verifyApprovalActorAssertion({
          secret,
          headers: request.headers,
          method: request.method ?? 'POST',
          pathname: new URL(request.url ?? '/', 'http://localhost').pathname,
        })
        if (principal?.kind !== 'user') throw new Error('missing signed user actor')
        return { kind: 'user', id: principal.id, channel: 'api' }
      },
      approveRestore: async () => ({ id: 'restore-signed', schema: 1, groupId: 'group-1', snapshotId: 'snapshot-1', requestedBy: { kind: 'user', id: 'user-1', channel: 'pwa' }, mode: 'restore-to-new-path', state: 'approved', createdAt: 1, updatedAt: 1 }),
    }))
    await expect(client.approveGroupRestore('group-1', 'restore-1', {
      secret,
      actor: { kind: 'user', id: 'user-1' },
    })).resolves.toMatchObject({ id: 'restore-signed' })
  })

  it('rejects when actor resolution fails', async () => {
    const client = await setup(stubHandlers({
      resolveRestoreActor: () => { throw new Error('invalid actor assertion') },
    }))
    await expect(client.rejectGroupRestore('group-1', 'restore-1')).rejects.toThrow(/invalid actor assertion/)
  })
})
