import { request as httpRequest, type IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryEventStore } from '@she/control'
import type { AgentGroupAuditPageView, CommunicationMessageView, CommunicationPageView } from '@she/protocol'
import { ControlPlaneServer } from '../src/server.js'
import type { AgentGroupRouteHandlers } from '../src/routes/agent-groups.js'
import type { CommunicationRouteHandlers, CommunicationListQueryView } from '../src/routes/communications.js'

const cleanup: (() => Promise<void>)[] = []

async function jsonRequest(
  socketPath: string,
  method: string,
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

function message(index: number): CommunicationMessageView {
  return {
    id: `comm-${String(index)}`,
    kind: 'coordination.notice',
    deliveryClass: 'inbox',
    state: 'queued',
    priority: 'normal',
    createdAt: 1_000 - index,
    recipientGroupId: 'team-a',
    attempt: 0,
  }
}

describe('pagination routes', () => {
  it('serves offset Communication pages with hasMore/nextOffset and validates input', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-pagination-routes-'))
    const socketPath = join(dir, 'control.sock')
    const rows = Array.from({ length: 5 }, (_, index) => message(index))
    const listCalls: CommunicationListQueryView[] = []
    const communications = {
      async list(query: CommunicationListQueryView) {
        listCalls.push(query)
        return rows.slice(query.offset ?? 0, (query.offset ?? 0) + query.limit)
      },
      async get() { return undefined },
      async claim() { return [] },
      async deliver() { throw new Error('not used') },
      async ack() { throw new Error('not used') },
      async fail() { throw new Error('not used') },
      async retry() { throw new Error('not used') },
    } as unknown as CommunicationRouteHandlers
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
      communications,
    })
    await server.start()
    cleanup.push(async () => {
      await server.close()
      await rm(dir, { recursive: true, force: true })
    })

    const first = await jsonRequest(socketPath, 'GET', '/v1/communications/page?recipientGroupId=team-a&limit=2&offset=0')
    expect(first.status).toBe(200)
    expect(first.json).toEqual({
      ok: true,
      value: {
        messages: [message(0), message(1)],
        hasMore: true,
        nextOffset: 2,
      } satisfies CommunicationPageView,
    })
    expect(listCalls.at(-1)).toMatchObject({ recipientGroupId: 'team-a', limit: 3, offset: 0 })

    const tail = await jsonRequest(socketPath, 'GET', '/v1/communications/page?limit=2&offset=4')
    expect(tail.json).toEqual({
      ok: true,
      value: { messages: [message(4)], hasMore: false, nextOffset: null } satisfies CommunicationPageView,
    })
    expect((await jsonRequest(socketPath, 'POST', '/v1/communications/page')).status).toBe(405)
    expect((await jsonRequest(socketPath, 'GET', '/v1/communications/comm-1?offset=-1')).status).toBe(404)
    expect((await jsonRequest(socketPath, 'GET', '/v1/communications/claim')).status).toBe(405)
    expect((await jsonRequest(socketPath, 'GET', '/v1/communications/page?offset=-1')).status).toBe(400)
    expect((await jsonRequest(socketPath, 'GET', '/v1/communications/page?offset=')).status).toBe(400)
    expect((await jsonRequest(socketPath, 'GET', '/v1/communications/page?limit=501')).status).toBe(400)
  })

  it('serves keyset AgentGroup audit pages and rejects invalid cursors/methods', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-audit-pagination-routes-'))
    const socketPath = join(dir, 'control.sock')
    const calls: Array<{ readonly groupId: string; readonly cursor: string | null; readonly limit: number }> = []
    const page: AgentGroupAuditPageView = {
      events: [{
        eventId: 'event-2',
        type: 'agent_group.member_added',
        occurredAt: 2_000,
        agentId: 'worker-a',
      }],
      nextCursor: 'evt:2',
      hasMore: true,
    }
    const agentGroups = {
      async listAuditPage(groupId: string, cursor: string | null, limit: number) {
        calls.push({ groupId, cursor, limit })
        if (cursor === 'bad') throw Object.assign(new Error('bad cursor'), { code: 'invalid_request' })
        return page
      },
    } as unknown as AgentGroupRouteHandlers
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
      agentGroups,
    })
    await server.start()
    cleanup.push(async () => {
      await server.close()
      await rm(dir, { recursive: true, force: true })
    })

    const response = await jsonRequest(socketPath, 'GET', '/v1/agent-groups/team-a/audit/page?limit=25&cursor=evt%3A9')
    expect(response.status).toBe(200)
    expect(response.json).toEqual({ ok: true, value: page })
    expect(calls.at(-1)).toEqual({ groupId: 'team-a', cursor: 'evt:9', limit: 25 })
    expect((await jsonRequest(socketPath, 'POST', '/v1/agent-groups/team-a/audit/page')).status).toBe(405)
    expect((await jsonRequest(socketPath, 'GET', '/v1/agent-groups/team-a/audit/page?limit=0')).status).toBe(400)
  })
})
