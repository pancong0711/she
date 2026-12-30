import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ControlPlaneModelProxyProvisioner } from '@she/broker'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function controlServer(): Promise<{
  socketPath: string
  requests: Array<{ method: string; path: string; authorization: string; body: unknown }>
}> {
  const root = await mkdtemp(join(tmpdir(), 'she-provisioner-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const socketPath = join(root, 'control.sock')
  const requests: Array<{ method: string; path: string; authorization: string; body: unknown }> = []
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    requests.push({
      method: request.method ?? '',
      path: request.url ?? '',
      authorization: String(request.headers.authorization ?? ''),
      body: await readJson(request),
    })
    response.setHeader('content-type', 'application/json')
    if (request.method === 'GET' && request.url === '/v1/admin/model-proxy/capabilities') {
      response.end(JSON.stringify({
        ok: true,
        value: [
          { id: 'cap-1', sandboxName: 'sbx-main', expiresAt: 1_700_003_600_000 },
          { id: 'cap-other', sandboxName: 'sbx-other', expiresAt: 1_700_004_600_000 },
        ],
      }))
      return
    }
    if (request.method === 'POST' && request.url === '/v1/admin/model-proxy/capabilities') {
      response.end(JSON.stringify({
        ok: true,
        value: { capability: { id: 'cap-1', expiresAt: 1_700_003_600_000 }, token: 'she-cap-once' },
      }))
      return
    }
    if (request.method === 'POST' && request.url === '/v1/admin/model-proxy/capabilities/cap-1/rotate') {
      response.end(JSON.stringify({
        ok: true,
        value: { capability: { id: 'cap-1', expiresAt: 1_700_003_600_000 }, token: 'she-cap-rotated' },
      }))
      return
    }
    if (request.method === 'PATCH' && request.url === '/v1/admin/model-proxy/capabilities/cap-1') {
      response.end(JSON.stringify({ ok: true, value: { id: 'cap-1', credentialId: 'openrouter-team' } }))
      return
    }
    if (request.method === 'DELETE' && request.url === '/v1/admin/model-proxy/capabilities/cap-1') {
      response.end(JSON.stringify({ ok: true, value: { revoked: true } }))
      return
    }
    response.statusCode = 404
    response.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'not found', retryable: false } }))
  })
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise)
    server.listen(socketPath, () => resolvePromise())
  })
  cleanup.push(async () => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
  return { socketPath, requests }
}

describe('ControlPlaneModelProxyProvisioner', () => {
  it('issues and revokes capabilities over the private control socket without leaking tokens in URLs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-provisioner-token-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const tokenFile = join(root, 'token')
    await writeFile(tokenFile, 'control-token\n', { mode: 0o600 })
    const control = await controlServer()
    const provisioner = new ControlPlaneModelProxyProvisioner({ socketPath: control.socketPath, tokenFile })

    await expect(provisioner.inspect('cap-1')).resolves.toEqual({
      capabilityId: 'cap-1', expiresAt: 1_700_003_600_000,
    })
    await expect(provisioner.inspect('missing')).resolves.toBeUndefined()
    await expect(provisioner.issue({
      sandboxName: 'sbx-main',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com',
      allowedPathPrefixes: ['/v1/'],
      allowedModels: ['gpt-test'],
      apiProtocols: ['openai-chat', 'openai-responses'],
      authMode: 'bearer',
      maxRequests: 10,
      maxTotalTokens: 1_000,
      maxEstimatedCostUsd: 0.25,
    })).resolves.toEqual({ capabilityId: 'cap-1', token: 'she-cap-once', expiresAt: 1_700_003_600_000 })
    await expect(provisioner.rotate('cap-1')).resolves.toEqual({
      capabilityId: 'cap-1', token: 'she-cap-rotated', expiresAt: 1_700_003_600_000,
    })
    await provisioner.rebind('cap-1', {
      provider: 'openrouter',
      credentialId: 'openrouter-team',
      upstreamBaseUrl: 'https://openrouter.ai/api',
      allowedPathPrefixes: ['/api/'],
      allowedModels: ['openrouter/test-model'],
      apiProtocols: ['openai-chat'],
      authMode: 'x-api-key',
      maxRequests: 20,
      maxTotalTokens: 2_000,
      maxEstimatedCostUsd: 0.5,
    })
    await provisioner.revoke('cap-1')

    expect(control.requests).toHaveLength(6)
    expect(control.requests[0]).toMatchObject({
      method: 'GET', path: '/v1/admin/model-proxy/capabilities', authorization: 'Bearer control-token',
    })
    expect(control.requests[1]).toMatchObject({
      method: 'GET', path: '/v1/admin/model-proxy/capabilities', authorization: 'Bearer control-token',
    })
    expect(control.requests[2]).toMatchObject({
      method: 'POST',
      path: '/v1/admin/model-proxy/capabilities',
      authorization: 'Bearer control-token',
      body: {
        sandboxName: 'sbx-main', provider: 'openai', credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com', allowedPathPrefixes: ['/v1/'], allowedModels: ['gpt-test'],
        apiProtocols: ['openai-chat', 'openai-responses'], authMode: 'bearer',
        maxRequests: 10, maxTotalTokens: 1_000, maxEstimatedCostUsd: 0.25,
      },
    })
    expect(control.requests[3]).toMatchObject({
      method: 'POST', path: '/v1/admin/model-proxy/capabilities/cap-1/rotate', authorization: 'Bearer control-token',
    })
    expect(control.requests[4]).toMatchObject({
      method: 'PATCH',
      path: '/v1/admin/model-proxy/capabilities/cap-1',
      authorization: 'Bearer control-token',
      body: {
        provider: 'openrouter', credentialId: 'openrouter-team',
        upstreamBaseUrl: 'https://openrouter.ai/api', allowedPathPrefixes: ['/api/'], allowedModels: ['openrouter/test-model'],
        apiProtocols: ['openai-chat'], authMode: 'x-api-key',
        maxRequests: 20, maxTotalTokens: 2_000, maxEstimatedCostUsd: 0.5,
      },
    })
    expect(control.requests[5]).toMatchObject({
      method: 'DELETE', path: '/v1/admin/model-proxy/capabilities/cap-1', authorization: 'Bearer control-token',
    })
  })
})
