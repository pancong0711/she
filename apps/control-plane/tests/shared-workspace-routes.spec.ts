import { request as httpRequest, type IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SheClientError } from '@she/client'
import { InMemoryEventStore, TopicManagementError } from '@she/control'
import type {
  CreateSharedWorkspaceRequest,
  SharedWorkspaceDeletionView,
  SharedWorkspaceView,
  UpdateSharedWorkspaceBindingRequest,
} from '@she/protocol'
import { ControlPlaneServer, type SharedWorkspaceRouteHandlers } from '@she/control-plane'

const cleanup: (() => Promise<void>)[] = []

async function setup(handlers: SharedWorkspaceRouteHandlers) {
  const dir = await mkdtemp(join(tmpdir(), 'she-shared-workspace-routes-'))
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
    sharedWorkspaces: handlers,
  })
  await server.start()
  cleanup.push(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })
  return socketPath
}

async function jsonRequest(
  socketPath: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
  const response = await new Promise<IncomingMessage>((resolvePromise, rejectPromise) => {
    const req = httpRequest({
      socketPath,
      path,
      method,
      headers: {
        accept: 'application/json',
        ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(payload.byteLength) }),
      },
    }, resolvePromise)
    req.on('error', rejectPromise)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
  const chunks: Buffer[] = []
  for await (const chunk of response) chunks.push(Buffer.from(chunk))
  return {
    status: response.statusCode ?? 0,
    json: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
  }
}

async function rawRequest(
  socketPath: string,
  method: 'POST',
  path: string,
  body: Buffer,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const response = await new Promise<IncomingMessage>((resolvePromise, rejectPromise) => {
    const req = httpRequest({
      socketPath,
      path,
      method,
      headers: { accept: 'application/json', 'content-length': String(body.byteLength) },
    }, resolvePromise)
    req.on('error', rejectPromise)
    req.write(body)
    req.end()
  })
  const chunks: Buffer[] = []
  for await (const chunk of response) chunks.push(Buffer.from(chunk))
  return {
    status: response.statusCode ?? 0,
    json: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
  }
}

const view: SharedWorkspaceView = {
  id: 'team-shared',
  name: 'Team Shared',
  ownerAgentId: 'agent-a',
  mountPath: '/shared/team-shared',
  createdAt: 1,
  updatedAt: 2,
  bindings: [{ agentId: 'agent-b', sandboxName: 'sbx-b', mode: 'ro', sandboxStatus: 'running' }],
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('shared workspace control-plane routes', () => {
  it('creates, binds and unbinds shared workspaces over HTTP', async () => {
    const calls: string[] = []
    const socketPath = await setup({
      list: async () => [view],
      get: async id => id === view.id ? view : undefined,
      create: async (input: CreateSharedWorkspaceRequest) => {
        calls.push(`create:${input.id}:${input.ownerAgentId}`)
        return view
      },
      delete: async (id, options) => { calls.push(`delete:${id}:${String(options.purge === true)}`) },
      deletionPlan: async (id): Promise<SharedWorkspaceDeletionView> => {
        calls.push(`deletion-plan:${id}`)
        return {
          resourceId: id,
          deletable: false,
          blockers: [{
            agentId: 'agent-b',
            sandboxName: 'sbx-b',
            mode: 'ro',
            sandboxStatus: 'stopped',
            pendingRecreate: false,
            canPolicyDetach: true,
            requiresStop: false,
            activeWork: false,
          }],
        }
      },
      detachPolicy: async (id, input) => {
        calls.push(`detach-policy:${id}:${input.agentId}:${String(input.stopIfRunning === true)}:${String(input.force === true)}`)
        return { ...view, bindings: [] }
      },
      uploadFile: async (id, input) => {
        calls.push(`upload:${id}:${input.relativePath}:${String(input.bytes.byteLength)}`)
        return { resourceId: id, relativePath: input.relativePath, bytes: input.bytes.byteLength, sha256: '0'.repeat(64) }
      },
      bind: async (id, agentId, input: UpdateSharedWorkspaceBindingRequest) => {
        calls.push(`bind:${id}:${agentId}:${input.mode}:${String(input.rebind === true)}`)
        return view
      },
      unbind: async (id, agentId, options) => {
        calls.push(`unbind:${id}:${agentId}:${String(options.rebind === true)}`)
        return view
      },
      syncTeam: async input => {
        calls.push(`sync-team:${input.teamGroupId}:${String(input.rebind === true)}`)
        return { teamGroupId: input.teamGroupId, memberCount: 2, results: [] }
      },
      sharePersonal: async (id, input) => {
        calls.push(`share:${id}:${input.targetAgentId}:${String(input.rebind === true)}`)
        return view
      },
    })

    const created = await jsonRequest(socketPath, 'POST', '/v1/shared-workspaces', {
      id: 'team-shared',
      name: 'Team Shared',
      ownerAgentId: 'agent-a',
    })
    expect(created.status).toBe(201)
    expect(created.json).toMatchObject({ ok: true, value: view })

    const bound = await jsonRequest(socketPath, 'PUT', '/v1/shared-workspaces/team-shared/bindings/agent-b', {
      mode: 'ro',
      rebind: true,
    })
    expect(bound.status).toBe(200)
    expect(bound.json).toMatchObject({ ok: true, value: view })

    const unbound = await jsonRequest(socketPath, 'DELETE', '/v1/shared-workspaces/team-shared/bindings/agent-b?rebind=true')
    expect(unbound.status).toBe(200)

    const deletionPlan = await jsonRequest(socketPath, 'GET', '/v1/shared-workspaces/team-shared/deletion-plan')
    expect(deletionPlan.status).toBe(200)
    expect(deletionPlan.json).toMatchObject({
      ok: true,
      value: {
        resourceId: 'team-shared',
        deletable: false,
        blockers: [{ agentId: 'agent-b', sandboxName: 'sbx-b', canPolicyDetach: true }],
      },
    })

    const detached = await jsonRequest(socketPath, 'POST', '/v1/shared-workspaces/team-shared/detach-policy', {
      agentId: 'agent-b',
      stopIfRunning: true,
    })
    expect(detached.status).toBe(200)
    expect(detached.json).toMatchObject({ ok: true, value: { bindings: [] } })

    const uploaded = await rawRequest(
      socketPath,
      'POST',
      '/v1/shared-workspaces/team-shared/files?relativePath=uploads/notes.txt',
      Buffer.from('hello', 'utf8'),
    )
    expect(uploaded.status).toBe(200)
    expect(uploaded.json).toMatchObject({
      ok: true,
      value: { resourceId: 'team-shared', relativePath: 'uploads/notes.txt', bytes: 5 },
    })

    const listed = await jsonRequest(socketPath, 'GET', '/v1/shared-workspaces')
    expect(listed.status).toBe(200)
    expect((listed.json.value as SharedWorkspaceView[])[0]?.id).toBe('team-shared')

    const shared = await jsonRequest(socketPath, 'POST', '/v1/shared-workspaces/team-shared/share', {
      targetAgentId: 'agent-c',
      rebind: true,
    })
    expect(shared.status).toBe(200)
    expect(shared.json).toMatchObject({ ok: true, value: view })

    const synced = await jsonRequest(socketPath, 'POST', '/v1/shared-workspaces/team-sync', {
      teamGroupId: 'team-alpha',
      rebind: true,
    })
    expect(synced.status).toBe(200)
    expect(synced.json).toMatchObject({
      ok: true,
      value: { teamGroupId: 'team-alpha', memberCount: 2, results: [] },
    })
    const createdSpace = await jsonRequest(socketPath, 'POST', '/v1/shared-workspaces/team-shared-space', {
      teamGroupId: 'team-alpha',
      rebind: false,
    })
    expect(createdSpace.status).toBe(200)
    expect(createdSpace.json).toMatchObject({
      ok: true,
      value: { teamGroupId: 'team-alpha', memberCount: 2, results: [] },
    })

    expect(calls).toEqual([
      'create:team-shared:agent-a',
      'bind:team-shared:agent-b:ro:true',
      'unbind:team-shared:agent-b:true',
      'deletion-plan:team-shared',
      'detach-policy:team-shared:agent-b:true:false',
      'upload:team-shared:uploads/notes.txt:5',
      'share:team-shared:agent-c:true',
      'sync-team:team-alpha:true',
      'sync-team:team-alpha:false',
    ])
  })

  it('preserves structured shared-resource deletion blockers in HTTP conflict responses', async () => {
    const socketPath = await setup({
      list: async () => [],
      get: async () => undefined,
      create: async () => view,
      delete: async () => {
        throw new SheClientError('conflict', 'shared resource team-shared is still mounted by sbx-b', {
          details: {
            resourceId: 'team-shared',
            blockers: [{
              sandboxName: 'sbx-b',
              agentId: 'agent-b',
              sandboxStatus: 'stopped',
              canPolicyDetach: true,
              requiresStop: false,
            }],
          },
        })
      },
      uploadFile: async () => { throw new TopicManagementError('not_found', 'not used') },
      bind: async () => view,
      unbind: async () => view,
      sharePersonal: async () => view,
    })

    const conflict = await jsonRequest(socketPath, 'DELETE', '/v1/shared-workspaces/team-shared')
    expect(conflict.status).toBe(409)
    expect(conflict.json).toMatchObject({
      ok: false,
      error: {
        code: 'conflict',
        details: {
          resourceId: 'team-shared',
          blockers: [{ sandboxName: 'sbx-b', canPolicyDetach: true }],
        },
      },
    })
  })

  it('maps domain conflicts to HTTP 409 and validates binding payloads', async () => {
    const socketPath = await setup({
      list: async () => [],
      get: async () => undefined,
      create: async () => view,
      delete: async () => undefined,
      uploadFile: async () => { throw new TopicManagementError('not_found', 'not used') },
      bind: async () => { throw new TopicManagementError('conflict', 'sandbox is running') },
      unbind: async () => view,
      sharePersonal: async () => view,
    })

    const conflict = await jsonRequest(socketPath, 'PUT', '/v1/shared-workspaces/team-shared/bindings/agent-b', {
      mode: 'ro',
    })
    expect(conflict.status).toBe(409)
    expect(conflict.json).toMatchObject({ ok: false, error: { code: 'conflict' } })

    const invalid = await jsonRequest(socketPath, 'PUT', '/v1/shared-workspaces/team-shared/bindings/agent-b', {
      mode: 'write',
    })
    expect(invalid.status).toBe(400)
    expect(invalid.json).toMatchObject({ ok: false, error: { code: 'invalid_request' } })

    const invalidShare = await jsonRequest(socketPath, 'POST', '/v1/shared-workspaces/team-shared/share', {
      targetAgentId: '',
    })
    expect(invalidShare.status).toBe(400)
    expect(invalidShare.json).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  })
})
