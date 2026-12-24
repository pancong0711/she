import { request as httpRequest, type IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryEventStore, TopicManagementError } from '@she/control'
import type { SandboxApplySettingsRequest, SandboxApplySettingsResult, SandboxBatchLifecycleRequest, SandboxBatchLifecycleResult, SandboxNetworkMigrationRequest, SandboxNetworkMigrationResult } from '@she/protocol'
import { ControlPlaneServer, type SandboxRouteHandlers } from '@she/control-plane'

const cleanup: (() => Promise<void>)[] = []

async function setup(handlers?: SandboxRouteHandlers) {
  const dir = await mkdtemp(join(tmpdir(), 'she-sandbox-routes-'))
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
    ...(handlers === undefined ? {} : { sandboxes: handlers }),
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

const applyResult: SandboxApplySettingsResult = {
  status: 'applied',
  sandbox: {
    name: 'sbx-a', role: 'worker', agentId: 'agent-a', status: 'running', networkMode: 'egress',
  },
  appliedChanges: ['resources'],
  preservedData: ['/home/agent'],
  recreated: ['main-container'],
  sharedMounts: { before: [], after: [], refreshed: false },
  sessionsInvalidated: false,
  warnings: [],
  rollbackPerformed: false,
}

const result: SandboxBatchLifecycleResult = {
  batchId: 'sandbox-batch-1',
  mode: 'recreate',
  busyPolicy: 'skip',
  scope: { kind: 'all' },
  refreshSharedMounts: true,
  startAfterRecreate: true,
  startedAt: 1,
  finishedAt: 2,
  results: [{ sandboxName: 'sbx-a', agentId: 'sandbox:sbx-a:dsh', status: 'ok', action: 'recreate' }],
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('sandbox batch lifecycle control-plane routes', () => {
  it('forwards POST /v1/sandboxes/batch-lifecycle to the batch service', async () => {
    const calls: SandboxBatchLifecycleRequest[] = []
    const socketPath = await setup({
      batchLifecycle: async input => {
        calls.push(input)
        return result
      },
    })

    const response = await jsonRequest(socketPath, 'POST', '/v1/sandboxes/batch-lifecycle', {
      mode: 'recreate',
      scope: { kind: 'all' },
      busyPolicy: 'skip',
      refreshSharedMounts: true,
    })

    expect(response.status).toBe(200)
    expect(response.json).toMatchObject({ ok: true, value: result })
    expect(calls).toEqual([{
      mode: 'recreate',
      scope: { kind: 'all' },
      busyPolicy: 'skip',
      refreshSharedMounts: true,
    }])
  })

  it('maps domain conflicts and rejects malformed bodies and wrong methods', async () => {
    const socketPath = await setup({
      batchLifecycle: async () => { throw new TopicManagementError('conflict', 'batch already running') },
    })

    const conflict = await jsonRequest(socketPath, 'POST', '/v1/sandboxes/batch-lifecycle', {
      mode: 'restart',
      scope: { kind: 'all' },
    })
    expect(conflict.status).toBe(409)
    expect(conflict.json).toMatchObject({ ok: false, error: { code: 'conflict' } })

    const invalid = await jsonRequest(socketPath, 'POST', '/v1/sandboxes/batch-lifecycle', [])
    expect(invalid.status).toBe(400)

    const wrongMethod = await jsonRequest(socketPath, 'GET', '/v1/sandboxes/batch-lifecycle')
    expect(wrongMethod.status).toBe(405)
  })

  it('forwards POST /v1/sandboxes/:name/apply-settings and maps validation errors', async () => {
    const calls: Array<{ readonly name: string; readonly input: SandboxApplySettingsRequest }> = []
    const socketPath = await setup({
      batchLifecycle: async () => result,
      applySettings: async (name, input) => {
        calls.push({ name, input })
        return applyResult
      },
    })

    const response = await jsonRequest(socketPath, 'POST', '/v1/sandboxes/sbx-a/apply-settings', {
      settings: { resources: { cpus: 2 } },
      busyPolicy: 'wait',
    })
    expect(response.status).toBe(200)
    expect(response.json).toMatchObject({ ok: true, value: applyResult })
    expect(calls).toEqual([{
      name: 'sbx-a',
      input: { settings: { resources: { cpus: 2 } }, busyPolicy: 'wait' },
    }])

    const malformed = await jsonRequest(socketPath, 'POST', '/v1/sandboxes/sbx-a/apply-settings', [])
    expect(malformed.status).toBe(400)
    const wrongMethod = await jsonRequest(socketPath, 'GET', '/v1/sandboxes/sbx-a/apply-settings')
    expect(wrongMethod.status).toBe(405)
  })

  it('forwards POST /v1/sandboxes/:name/network-migrate and rejects wrong methods', async () => {
    const calls: Array<{ readonly name: string; readonly input: SandboxNetworkMigrationRequest }> = []
    const migrationResult: SandboxNetworkMigrationResult = {
      status: 'migrated',
      sandbox: {
        name: 'sbx-a', role: 'worker', agentId: 'agent-a', status: 'running', networkMode: 'model-proxy',
      },
      modeBefore: 'egress',
      modeAfter: 'model-proxy',
      appliedChanges: ['networkMode', 'modelProxy'],
      preservedData: ['/home/agent'],
      recreated: ['main-container', 'model-proxy-sidecar'],
      sharedMounts: { before: [], after: [], refreshed: false },
      sessionsInvalidated: true,
      warnings: [],
      rollbackPerformed: false,
    }
    const socketPath = await setup({
      batchLifecycle: async () => result,
      migrateNetwork: async (name, input) => {
        calls.push({ name, input })
        return migrationResult
      },
    })
    const response = await jsonRequest(socketPath, 'POST', '/v1/sandboxes/sbx-a/network-migrate', {
      networkMode: 'model-proxy',
      busyPolicy: 'wait',
    })
    expect(response.status).toBe(200)
    expect(response.json).toMatchObject({ ok: true, value: migrationResult })
    expect(calls).toEqual([{
      name: 'sbx-a',
      input: { networkMode: 'model-proxy', busyPolicy: 'wait' },
    }])
    const malformed = await jsonRequest(socketPath, 'POST', '/v1/sandboxes/sbx-a/network-migrate', [])
    expect(malformed.status).toBe(400)
    const wrongMethod = await jsonRequest(socketPath, 'GET', '/v1/sandboxes/sbx-a/network-migrate')
    expect(wrongMethod.status).toBe(405)
  })

  it('returns 404 when batch lifecycle is not configured', async () => {
    const socketPath = await setup()
    const response = await jsonRequest(socketPath, 'POST', '/v1/sandboxes/batch-lifecycle', {
      mode: 'restart',
      scope: { kind: 'all' },
    })
    expect(response.status).toBe(404)
  })
})
