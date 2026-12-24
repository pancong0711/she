import { request as httpRequest, type IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryEventStore } from '@she/control'
import type { CrossTeamCoordinatorShareRequest, CrossTeamCoordinatorShareView, SharedTopologyApplyRequest, SharedTopologyView } from '@she/protocol'
import { ControlPlaneServer, type SharedTopologyRouteHandlers } from '@she/control-plane'

const cleanup: (() => Promise<void>)[] = []

async function setup(sharedTopology?: SharedTopologyRouteHandlers): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'she-topology-routes-'))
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
    ...(sharedTopology === undefined ? {} : { sharedTopology }),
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
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{
  readonly status: number
  readonly json: Record<string, unknown>
}> {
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

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('shared topology route', () => {
  const topology: SharedTopologyView = {
    schema: 1,
    generatedAt: 1_000,
    teams: [],
    agents: [],
    workspaces: [],
    edges: [],
    warnings: [],
  }

  it('serves the read-only topology projection', async () => {
    const socketPath = await setup({ get: async () => topology })
    const response = await jsonRequest(socketPath, 'GET', '/v1/shared-topology')
    expect(response.status).toBe(200)
    expect(response.json).toEqual({ ok: true, value: topology })
  })

  it('forwards cross-Team Coordinator share and revoke requests', async () => {
    const calls: Array<{ readonly action: string; readonly input: CrossTeamCoordinatorShareRequest }> = []
    const shareView: CrossTeamCoordinatorShareView = {
      action: 'shared',
      sourceAgentId: 'coord-a',
      targetAgentId: 'coord-b',
      sourceTeamId: 'team-a',
      targetTeamId: 'team-b',
      resourceId: 'agent-shared-a',
      mountPath: '/shared/agent-shared-a',
      mode: 'ro',
      binding: { agentId: 'coord-b', sandboxName: 'sbx-b', mode: 'ro', sandboxStatus: 'running' },
    }
    const socketPath = await setup({
      get: async () => topology,
      crossTeamShare: async input => {
        calls.push({ action: 'share', input })
        return shareView
      },
      crossTeamRevoke: async input => {
        calls.push({ action: 'revoke', input })
        return { ...shareView, action: 'revoked', binding: undefined }
      },
    })
    const shared = await jsonRequest(socketPath, 'POST', '/v1/shared-topology/cross-team-share', {
      sourceAgentId: 'coord-a',
      targetAgentId: 'coord-b',
    })
    expect(shared.status).toBe(200)
    expect(shared.json).toMatchObject({ ok: true, value: { action: 'shared', mode: 'ro' } })
    const revoked = await jsonRequest(socketPath, 'POST', '/v1/shared-topology/cross-team-revoke', {
      sourceAgentId: 'coord-a',
      targetAgentId: 'coord-b',
    })
    expect(revoked.status).toBe(200)
    expect(revoked.json).toMatchObject({ ok: true, value: { action: 'revoked' } })
    expect(calls.map(item => item.action)).toEqual(['share', 'revoke'])
    expect((await jsonRequest(socketPath, 'POST', '/v1/shared-topology/cross-team-share', [])).status).toBe(400)
  })

  it('forwards POST /v1/shared-topology/apply draft operations', async () => {
    const calls: SharedTopologyApplyRequest[] = []
    const socketPath = await setup({
      get: async () => topology,
      apply: async input => {
        calls.push(input)
        return {
          applied: 1,
          failed: 0,
          results: [{ index: 0, kind: 'workspace-bind', status: 'applied' }],
        }
      },
    })
    const response = await jsonRequest(socketPath, 'POST', '/v1/shared-topology/apply', {
      operations: [{ kind: 'workspace-bind', resourceId: 'shr-docs', agentId: 'coord', mode: 'ro' }],
    })
    expect(response.status).toBe(200)
    expect(response.json).toMatchObject({ ok: true, value: { applied: 1, failed: 0 } })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.operations[0]).toMatchObject({ kind: 'workspace-bind', mode: 'ro' })
    expect((await jsonRequest(socketPath, 'POST', '/v1/shared-topology/apply', [])).status).toBe(400)
  })

  it('rejects non-GET requests and returns 404 when unconfigured', async () => {
    const configured = await setup({ get: async () => topology })
    expect((await jsonRequest(configured, 'POST', '/v1/shared-topology')).status).toBe(405)
    const unconfigured = await setup()
    expect((await jsonRequest(unconfigured, 'GET', '/v1/shared-topology')).status).toBe(404)
    expect((await jsonRequest(unconfigured, 'POST', '/v1/shared-topology/cross-team-share', {
      sourceAgentId: 'coord-a',
      targetAgentId: 'coord-b',
    })).status).toBe(404)
  })
})
