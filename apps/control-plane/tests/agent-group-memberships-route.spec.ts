import { request as httpRequest, type IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryEventStore } from '@she/control'
import type { AgentGroupWithMembersView } from '@she/protocol'
import { ControlPlaneServer } from '../src/server.js'
import type { AgentGroupRouteHandlers } from '../src/routes/agent-groups.js'

const cleanup: (() => Promise<void>)[] = []

async function jsonRequest(
  socketPath: string,
  method: 'GET' | 'POST',
  path: string,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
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

describe('agent group aggregate membership route', () => {
  it('serves memberships in one GET and rejects non-GET methods', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-agent-group-memberships-'))
    const socketPath = join(dir, 'control.sock')
    const memberships: readonly AgentGroupWithMembersView[] = [{
      group: {
        id: 'team-a',
        schema: 1,
        name: 'Team A',
        kind: 'team',
        scope: { kind: 'owner' },
        visibility: 'private',
        capabilities: ['coordination.notice'],
        enabled: true,
        coordinatorAgentId: 'agent-a',
        coordinatorEpoch: 1,
        createdBy: 'owner',
        createdAt: 1,
        updatedAt: 1,
      },
      members: [{
        groupId: 'team-a',
        agentId: 'agent-a',
        enabled: true,
        addedBy: 'owner',
        addedAt: 1,
      }],
    }]
    let calls = 0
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
      agentGroups: {
        async listGroupMemberships() {
          calls += 1
          return memberships
        },
      } as unknown as AgentGroupRouteHandlers,
    })
    await server.start()
    cleanup.push(async () => {
      await server.close()
      await rm(dir, { recursive: true, force: true })
    })

    const response = await jsonRequest(socketPath, 'GET', '/v1/agent-groups/memberships')
    expect(response.status).toBe(200)
    expect(response.json).toEqual({ ok: true, value: memberships })
    expect(calls).toBe(1)

    const wrongMethod = await jsonRequest(socketPath, 'POST', '/v1/agent-groups/memberships')
    expect(wrongMethod.status).toBe(405)
    expect(calls).toBe(1)
  })
})
