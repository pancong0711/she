import { request as httpRequest, type IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryEventStore } from '@she/control'
import type { SharedTopologyView } from '@she/protocol'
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

async function jsonRequest(socketPath: string, method: 'GET' | 'POST', path: string): Promise<{
  readonly status: number
  readonly json: Record<string, unknown>
}> {
  const response = await new Promise<IncomingMessage>((resolvePromise, rejectPromise) => {
    const req = httpRequest({ socketPath, path, method, headers: { accept: 'application/json' } }, resolvePromise)
    req.on('error', rejectPromise)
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

  it('rejects non-GET requests and returns 404 when unconfigured', async () => {
    const configured = await setup({ get: async () => topology })
    expect((await jsonRequest(configured, 'POST', '/v1/shared-topology')).status).toBe(405)
    const unconfigured = await setup()
    expect((await jsonRequest(unconfigured, 'GET', '/v1/shared-topology')).status).toBe(404)
  })
})
