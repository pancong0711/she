import { spawn, type ChildProcess } from 'node:child_process'
import { createServer as createHttpServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function freePort(): Promise<number> {
  const server = createNetServer()
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise)
    server.listen(0, '127.0.0.1', () => resolvePromise())
  })
  const address = server.address()
  await new Promise<void>(resolvePromise => server.close(() => resolvePromise()))
  if (address === null || typeof address === 'string') throw new Error('free port probe failed')
  return address.port
}

async function waitForLine(child: ChildProcess, predicate: (line: string) => boolean): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    let buffer = ''
    const timer = setTimeout(() => rejectPromise(new Error('sidecar bridge did not start in time')), 5_000)
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      if (!lines.some(predicate)) return
      clearTimeout(timer)
      child.stdout?.off('data', onData)
      resolvePromise()
    }
    child.stdout?.on('data', onData)
    child.once('exit', code => {
      clearTimeout(timer)
      rejectPromise(new Error(`sidecar bridge exited early with ${String(code)}`))
    })
  })
}

describe('model proxy sidecar bridge', () => {
  it('injects the sidecar-only capability and does not expose it to the sandbox', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-bridge-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'model-proxy.sock')
    const capabilityFile = join(root, 'capability')
    await writeFile(capabilityFile, 'she-cap-sidecar\n', { mode: 0o600 })
    const seenAuth: string[] = []
    const upstream = createHttpServer(async (request: IncomingMessage, response: ServerResponse) => {
      seenAuth.push(String(request.headers.authorization ?? ''))
      for await (const _chunk of request) { /* drain */ }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((resolvePromise, rejectPromise) => {
      upstream.once('error', rejectPromise)
      upstream.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => upstream.close(() => resolvePromise())))
    const port = await freePort()
    const child = spawn(process.execPath, [join(process.cwd(), 'apps/broker/sidecar/model-proxy-bridge.mjs')], {
      env: {
        ...process.env,
        SHE_MODEL_PROXY_SOCKET: socketPath,
        SHE_MODEL_PROXY_CAPABILITY_FILE: capabilityFile,
        SHE_MODEL_PROXY_LISTEN_PORT: String(port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    cleanup.push(async () => {
      if (child.exitCode === null) child.kill('SIGTERM')
      await new Promise<void>(resolvePromise => child.once('exit', () => resolvePromise()))
    })
    await waitForLine(child, line => line.includes('listening on'))
    const response = await fetch(`http://127.0.0.1:${String(port)}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer sandbox-placeholder', 'content-type': 'application/json' },
      body: '{}',
    })
    expect(response.status).toBe(200)
    expect(await response.text()).not.toContain('she-cap-sidecar')

    await writeFile(capabilityFile, 'she-cap-rotated\n', { mode: 0o600 })
    const rotatedResponse = await fetch(`http://127.0.0.1:${String(port)}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer sandbox-placeholder', 'content-type': 'application/json' },
      body: '{}',
    })
    expect(rotatedResponse.status).toBe(200)
    expect(await rotatedResponse.text()).not.toContain('she-cap-rotated')
    expect(seenAuth).toEqual(['Bearer she-cap-sidecar', 'Bearer she-cap-rotated'])

    const health = await fetch(`http://127.0.0.1:${String(port)}/__she/health`)
    expect(health.status).toBe(200)
    await expect(health.json()).resolves.toEqual({ ok: true, capability: true, hostProxy: true })
  })

  it('forwards the sandbox Agent HTTP API over a host Unix socket', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-agent-tunnel-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const modelSocketPath = join(root, 'missing-model-proxy.sock')
    const agentSocketPath = join(root, 'agent.sock')
    const seen: { readonly url?: string; readonly authorization?: string }[] = []
    const upstream = createHttpServer((request: IncomingMessage, response: ServerResponse) => {
      seen.push({ url: request.url, authorization: String(request.headers.authorization ?? '') })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, version: 'e2e' }))
    })
    await new Promise<void>((resolvePromise, rejectPromise) => {
      upstream.once('error', rejectPromise)
      upstream.listen(0, '127.0.0.1', () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => upstream.close(() => resolvePromise())))
    const address = upstream.address()
    if (address === null || typeof address === 'string') throw new Error('agent upstream did not bind')
    const port = await freePort()
    const child = spawn(process.execPath, [join(process.cwd(), 'apps/broker/sidecar/model-proxy-bridge.mjs')], {
      env: {
        ...process.env,
        SHE_MODEL_PROXY_SOCKET: modelSocketPath,
        SHE_MODEL_PROXY_LISTEN_PORT: String(port),
        SHE_AGENT_UPSTREAM: `127.0.0.1:${String(address.port)}`,
        SHE_AGENT_SOCKET: agentSocketPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    cleanup.push(async () => {
      if (child.exitCode === null) child.kill('SIGTERM')
      await new Promise<void>(resolvePromise => child.once('exit', () => resolvePromise()))
    })
    await waitForLine(child, line => line.includes('agent tunnel listening'))

    const payload = await new Promise<{ status: number; body: string }>((resolvePromise, rejectPromise) => {
      const request = httpRequest({
        socketPath: agentSocketPath,
        path: '/api/info',
        method: 'GET',
        headers: { authorization: 'Basic dGVzdDpzZWNyZXQ=', accept: 'application/json' },
      }, response => {
        const chunks: Buffer[] = []
        response.on('data', chunk => chunks.push(Buffer.from(chunk)))
        response.on('end', () => resolvePromise({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
      })
      request.on('error', rejectPromise)
      request.end()
    })
    expect(payload.status).toBe(200)
    expect(JSON.parse(payload.body)).toEqual({ ok: true, version: 'e2e' })
    expect(seen).toEqual([{ url: '/api/info', authorization: 'Basic dGVzdDpzZWNyZXQ=' }])
  })

  it('routes multiple capability tokens by path prefix and strips the route prefix upstream', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-bridge-routes-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'model-proxy.sock')
    const routesFile = join(root, 'routes.json')
    await writeFile(routesFile, JSON.stringify({ schema: 1, routes: { 'openai-main': 'cap-openai', 'deepseek-main': 'cap-deepseek' } }), { mode: 0o600 })
    const seen: { readonly url?: string; readonly authorization?: string }[] = []
    const upstream = createHttpServer(async (request: IncomingMessage, response: ServerResponse) => {
      seen.push({ url: request.url, authorization: String(request.headers.authorization ?? '') })
      for await (const _chunk of request) { /* drain */ }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((resolvePromise, rejectPromise) => {
      upstream.once('error', rejectPromise)
      upstream.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => upstream.close(() => resolvePromise())))
    const port = await freePort()
    const child = spawn(process.execPath, [join(process.cwd(), 'apps/broker/sidecar/model-proxy-bridge.mjs')], {
      env: {
        ...process.env,
        SHE_MODEL_PROXY_SOCKET: socketPath,
        SHE_MODEL_PROXY_ROUTES_FILE: routesFile,
        SHE_MODEL_PROXY_LISTEN_PORT: String(port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    cleanup.push(async () => {
      if (child.exitCode === null) child.kill('SIGTERM')
      await new Promise<void>(resolvePromise => child.once('exit', () => resolvePromise()))
    })
    await waitForLine(child, line => line.includes('listening on'))
    for (const route of ['openai-main', 'deepseek-main']) {
      const response = await fetch(`http://127.0.0.1:${String(port)}/__she/routes/${route}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer sandbox-placeholder', 'content-type': 'application/json' },
        body: '{}',
      })
      expect(response.status).toBe(200)
    }
    expect(seen).toEqual([
      { url: '/v1/chat/completions', authorization: 'Bearer cap-openai' },
      { url: '/v1/chat/completions', authorization: 'Bearer cap-deepseek' },
    ])
    const health = await fetch(`http://127.0.0.1:${String(port)}/__she/health`)
    await expect(health.json()).resolves.toEqual({ ok: true, capability: true, hostProxy: true, routeCount: 2 })
  })

})
