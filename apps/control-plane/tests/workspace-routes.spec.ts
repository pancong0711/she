import { request as httpRequest, type IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryEventStore } from '@she/control'
import type { CreateWorkspaceRequest, UpdateWorkspaceRequest, WorkspaceView } from '@she/protocol'
import { ControlPlaneServer } from '@she/control-plane'
import type { WorkspaceRouteHandlers } from '../src/routes/workspaces.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run().catch(() => undefined)))
})

async function setup(handlers: WorkspaceRouteHandlers): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'she-workspace-routes-'))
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
    workspaces: handlers,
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
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: unknown,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = httpRequest({
      socketPath,
      path,
      method,
      headers: {
        accept: 'application/json',
        ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(payload.byteLength) }),
      },
    }, resolve)
    req.on('error', reject)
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

const workspace: WorkspaceView = {
  id: 'workspace-1',
  name: 'Project One',
  ownerPrincipalId: 'local-owner',
  root: { kind: 'shared-folder', resourceId: 'shared-1' },
  defaultAgentId: 'agent-1',
  status: 'active',
  createdAt: 1,
  updatedAt: 2,
}

describe('workspace control-plane routes', () => {
  it('lists, creates, reads, updates and reports migration shadow over HTTP', async () => {
    const calls: string[] = []
    const socketPath = await setup({
      list: async () => [workspace],
      get: async id => id === workspace.id ? workspace : undefined,
      create: async (input: CreateWorkspaceRequest) => {
        calls.push(`create:${input.name}:${input.root?.kind ?? 'virtual'}`)
        return workspace
      },
      update: async (id: string, input: UpdateWorkspaceRequest) => {
        calls.push(`update:${id}:${input.status ?? ''}`)
        return { ...workspace, ...(input.name === undefined ? {} : { name: input.name }), ...(input.status === undefined ? {} : { status: input.status }) }
      },
      migrationShadow: async () => ({
        schema: 1,
        generatedAt: 10,
        summary: {
          topics: 1, workspaces: 1, missingDerivedWorkspaces: 0, checkedRecords: 1,
          missingWorkspaceIds: 0, mismatchedWorkspaceIds: 0, unexplainedDiffs: 0,
        },
        diffs: [],
      }),
    })

    const listed = await jsonRequest(socketPath, 'GET', '/v1/workspaces')
    expect(listed.status).toBe(200)
    expect(listed.json).toMatchObject({ ok: true, value: [workspace] })

    const created = await jsonRequest(socketPath, 'POST', '/v1/workspaces', {
      name: 'Project One',
      root: { kind: 'shared-folder', resourceId: 'shared-1' },
    })
    expect(created.status).toBe(201)
    expect(calls).toContain('create:Project One:shared-folder')

    const got = await jsonRequest(socketPath, 'GET', '/v1/workspaces/workspace-1')
    expect(got.status).toBe(200)
    expect(got.json).toMatchObject({ ok: true, value: { id: 'workspace-1' } })

    const missing = await jsonRequest(socketPath, 'GET', '/v1/workspaces/missing')
    expect(missing.status).toBe(404)

    const updated = await jsonRequest(socketPath, 'PATCH', '/v1/workspaces/workspace-1', {
      name: 'Project One Updated',
      status: 'archived',
    })
    expect(updated.status).toBe(200)
    expect(updated.json).toMatchObject({ ok: true, value: { name: 'Project One Updated', status: 'archived' } })
    expect(calls).toContain('update:workspace-1:archived')

    const shadow = await jsonRequest(socketPath, 'GET', '/v1/workspaces/migration-shadow')
    expect(shadow.status).toBe(200)
    expect(shadow.json).toMatchObject({ ok: true, value: { summary: { unexplainedDiffs: 0 } } })

    const invalid = await jsonRequest(socketPath, 'POST', '/v1/workspaces', { name: 42 })
    expect(invalid.status).toBe(400)
  })
})
