import { createHmac } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ApprovalKernel,
  ApprovalService,
  InMemoryApprovalStore,
} from '@she/approval'
import { InMemoryEventStore, SequentialIdGenerator, SystemClock, approvalRecordToView } from '@she/control'
import { PERMISSION_APPROVAL_FIXTURE } from '@she/protocol'
import type { GatewayMessageEvent } from '@she/protocol'
import { ControlPlaneServer } from '@she/control-plane'
import { resolveRequestApprovalPrincipal } from '../src/approval-principal.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

interface RawResponse {
  readonly status: number
  readonly json: unknown
}

function rawRequest(socketPath: string, path: string, headers: Record<string, string>, body: unknown): Promise<RawResponse> {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  return new Promise((resolvePromise, reject) => {
    const request = httpRequest({
      socketPath,
      path,
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'content-length': String(payload.byteLength),
        ...headers,
      },
    }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(Buffer.from(chunk)))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolvePromise({ status: response.statusCode ?? 0, json: text === '' ? undefined : JSON.parse(text) })
      })
    })
    request.on('error', reject)
    request.write(payload)
    request.end()
  })
}

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), 'she-feishu4dsh-approval-'))
  const socketPath = join(dir, 'control.sock')
  const clock = new SystemClock()
  const approvals = new ApprovalService({
    kernel: new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() }),
  })
  const approvalId = 'approval-feishu4dsh-compat-1'
  const request = {
    ...PERMISSION_APPROVAL_FIXTURE.request,
    approvalId,
    requestedAt: clock.now(),
    expiresAt: clock.now() + 60_000,
    context: {
      taskId: 'task-fixture-1',
      topicId: 'topic-fixture-1',
      teamGroupId: 'team-fixture-1',
      delegatedByAgentId: 'leader-fixture-1',
    },
  }
  await approvals.create(request)
  let replied = 0
  const secret = 'actor-secret'
  const resolvePrincipal = (incoming: import('node:http').IncomingMessage) => resolveRequestApprovalPrincipal({
    headers: incoming.headers,
    method: incoming.method ?? 'GET',
    pathname: new URL(incoming.url ?? '/', 'http://localhost').pathname,
  }, { actorSecret: secret, actorMaxSkewMs: 300_000, now: Date.now() })
  const server = new ControlPlaneServer({
    socketPath,
    serverVersion: 'test',
    eventStore: new InMemoryEventStore(),
    handlers: {
      async command() { throw new Error('not used') },
      async message(input: GatewayMessageEvent) { return { accepted: true, requestId: input.requestId } },
      async interaction(input) { return { accepted: true, interactionId: input.interactionId } },
      async snapshot() { return { protocolVersion: 'gateway.v1', generatedAt: 1, cursor: null, tasks: [] } },
    },
    approvals: {
      resolvePrincipal,
      listApprovals: async query => (await approvals.list(query)).map(approvalRecordToView),
      getApproval: async id => {
        const record = await approvals.get(id)
        return record === undefined ? undefined : approvalRecordToView(record)
      },
      resolveApproval: async (id, input, principal) => {
        const record = await approvals.get(id)
        if (record === undefined) throw Object.assign(new Error('not found'), { code: 'not_found' })
        const result = await approvals.resolveWithReply(id, {
          decision: input.decision,
          resolvedBy: principal,
          ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
          expectedSubjectVersion: record.request.subject.version,
          ...(record.request.subject.digest === undefined ? {} : { expectedSubjectDigest: record.request.subject.digest }),
        }, async () => { replied += 1 })
        return approvalRecordToView(result.record)
      },
      cancelApproval: async (id, input, principal) => {
        const record = await approvals.get(id)
        if (record === undefined) throw Object.assign(new Error('not found'), { code: 'not_found' })
        const result = await approvals.rejectWithReply(id, {
          by: principal,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        }, async () => { replied += 1 })
        return approvalRecordToView(result.record)
      },
    },
  })
  await server.start()
  cleanup.push(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { socketPath, approvals, approvalId, replied: () => replied, secret }
}

function actorHeaders(input: {
  readonly secret: string
  readonly path: string
  readonly timestamp: number
  readonly signature?: string
}): Record<string, string> {
  const canonical = [
    String(input.timestamp),
    'POST',
    input.path,
    'user',
    'feishu:ou_admin',
    '',
  ].join('\n')
  return {
    'x-she-approval-actor-kind': 'user',
    'x-she-approval-actor-id': 'feishu:ou_admin',
    'x-she-approval-actor-grant-id': '',
    'x-she-approval-actor-timestamp': String(input.timestamp),
    'x-she-approval-actor-signature': input.signature
      ?? createHmac('sha256', input.secret).update(canonical).digest('base64url'),
  }
}

describe('feishu4dsh approval client compatibility', () => {
  it('accepts the exact empty-grant-id HMAC header shape and rejects a bad signature', async () => {
    const { socketPath, approvals, approvalId, replied, secret } = await harness()
    const path = `/v1/approvals/${approvalId}/resolve`
    const timestamp = Date.now()

    const denied = await rawRequest(socketPath, path, actorHeaders({
      secret,
      path,
      timestamp,
      signature: 'invalid-signature',
    }), { decision: 'approve', optionId: 'allow' })
    expect(denied.status).toBe(403)
    expect((await approvals.get(approvalId))?.status).toBe('pending')
    expect(replied()).toBe(0)

    const accepted = await rawRequest(socketPath, path, actorHeaders({ secret, path, timestamp }), {
      decision: 'approve',
      optionId: 'allow',
    })
    expect(accepted.status).toBe(200)
    const response = accepted.json as { ok: boolean; value: { status: string; resolution: { resolvedBy: unknown } } }
    expect(response.ok).toBe(true)
    expect(response.value.status).toBe('approved')
    expect(response.value.resolution.resolvedBy).toEqual({ kind: 'user', id: 'feishu:ou_admin' })
    expect(replied()).toBe(1)
  })
})
