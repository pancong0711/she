import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { FileCredentialStore } from '@she/credential-store'
import { DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS, HostModelProxy, JsonlModelProxyAuditLog, ModelProxyCapabilityManager, ModelProxyPriceTable, assertModelProxyUpstreamResolvable, normalizeOpenAiChatRequestBody } from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function upstreamServer(options: {
  readonly usage?: { readonly prompt_tokens: number; readonly completion_tokens: number; readonly total_tokens: number }
  readonly sse?: boolean
  readonly status?: number
} = {}): Promise<{ url: string; seenAuth: string[]; seenPaths: string[]; seenHeaders: Array<Record<string, string | string[] | undefined>>; seenBodies: Array<Record<string, unknown>>; close: () => Promise<void> }> {
  const seenAuth: string[] = []
  const seenPaths: string[] = []
  const seenHeaders: Array<Record<string, string | string[] | undefined>> = []
  const seenBodies: Array<Record<string, unknown>> = []
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    seenAuth.push(String(request.headers.authorization ?? ''))
    seenPaths.push(new URL(request.url ?? '/', 'http://upstream.invalid').pathname)
    seenHeaders.push({ ...request.headers })
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    const raw = Buffer.concat(chunks).toString('utf8')
    let body: { model?: string; messages?: unknown[] } = {}
    if (raw !== '') {
      try { body = JSON.parse(raw) as typeof body } catch { /* discovery and streaming requests may be empty */ }
    }
    seenBodies.push(body as Record<string, unknown>)
    if (options.status !== undefined) {
      response.writeHead(options.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'rate_limit_error', message: 'upstream provider rate limited' } }))
      return
    }
    if (options.sse === true) {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'set-cookie': 'should-not-forward' })
      response.write('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n')
      response.write(`data: ${JSON.stringify({ usage: options.usage ?? { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })}\n\n`)
      response.end('data: [DONE]\n\n')
      return
    }
    response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'should-not-forward' })
    response.end(JSON.stringify({
      ok: true,
      authSeen: request.headers.authorization,
      model: body.model,
      count: body.messages?.length ?? 0,
      ...(options.usage === undefined ? {} : { usage: options.usage }),
    }))
  })
  await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('upstream did not bind')
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    seenAuth,
    seenPaths,
    seenHeaders,
    seenBodies,
    close: () => new Promise<void>((resolvePromise, rejectPromise) => server.close(error => error === undefined ? resolvePromise() : rejectPromise(error))),
  }
}

async function rawUpstreamServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  const server = createServer(handler)
  await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('upstream did not bind')
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    close: () => new Promise<void>((resolvePromise, rejectPromise) => {
      server.close(error => error === undefined ? resolvePromise() : rejectPromise(error))
      server.closeAllConnections?.()
    }),
  }
}

describe('HostModelProxy', () => {
  it('replaces an opaque sandbox token with the host provider key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const audit: string[] = []
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials, host: '127.0.0.1', onAudit: event => audit.push(`${event.sandboxName}:${event.status}:${event.upstreamHost}`) })
    await proxy.start()
    cleanup.push(() => proxy.close())
    expect((await fetch(`${proxy.url}/health`)).status).toBe(200)
    const capability = manager.issue({
      sandboxName: 'sbx-main',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: upstream.url,
      allowedModels: ['gpt-test'],
    })

    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-test', messages: [{ role: 'user', content: 'hello' }] }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    const payload = await response.json() as { authSeen: string; model: string }
    expect(payload).toMatchObject({ authSeen: 'Bearer sk-real-provider-secret', model: 'gpt-test' })
    expect(JSON.stringify(payload)).not.toContain(capability.token)
    expect(upstream.seenAuth).toEqual(['Bearer sk-real-provider-secret'])
    expect(audit).toEqual([`sbx-main:200:${new URL(upstream.url).host}`])
  })

  it('applies a separate first-byte timeout for upstream response headers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-first-byte-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await rawUpstreamServer((_request, response) => {
      const timer = setTimeout(() => {
        if (!response.destroyed) {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end('{"late":true}')
        }
      }, 5_000)
      timer.unref()
      response.once('close', () => clearTimeout(timer))
    })
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const audit: number[] = []
    const proxy = new HostModelProxy({
      manager,
      credentials,
      host: '127.0.0.1',
      upstreamFirstByteTimeoutMs: 40,
      upstreamStreamIdleTimeoutMs: 1_000,
      onAudit: event => { audit.push(event.status) },
    })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-first-byte-timeout',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: upstream.url,
      allowedModels: ['gpt-test'],
    })

    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-test', messages: [{ role: 'user', content: 'think' }] }),
    })
    expect(response.status).toBe(502)
    expect(JSON.stringify(await response.json())).toContain('upstream model provider is unavailable')
    expect(audit).toEqual([502])
  })

  it('resets the stream idle timeout for each upstream chunk and allows streams longer than it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-stream-reset-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await rawUpstreamServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      let index = 0
      const timer = setInterval(() => {
        response.write(`data: chunk-${String(index)}\n\n`)
        index += 1
        if (index === 5) {
          clearInterval(timer)
          response.end('data: [DONE]\n\n')
        }
      }, 25)
      response.once('close', () => clearInterval(timer))
    })
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({
      manager,
      credentials,
      host: '127.0.0.1',
      upstreamFirstByteTimeoutMs: 1_000,
      upstreamStreamIdleTimeoutMs: 80,
    })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-stream-reset',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: upstream.url,
      allowedModels: ['gpt-test'],
    })

    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-test', messages: [{ role: 'user', content: 'stream' }] }),
    })
    expect(response.status).toBe(200)
    const body = await response.text()
    for (let index = 0; index < 5; index += 1) expect(body).toContain(`chunk-${String(index)}`)
    expect(body).toContain('[DONE]')
  })

  it('cuts off an idle upstream stream after the stream idle timeout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-stream-idle-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await rawUpstreamServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: first\n\n')
      const timer = setTimeout(() => {
        if (!response.destroyed) response.end('data: late\n\n')
      }, 5_000)
      timer.unref()
      response.once('close', () => clearTimeout(timer))
    })
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({
      manager,
      credentials,
      host: '127.0.0.1',
      upstreamFirstByteTimeoutMs: 1_000,
      upstreamStreamIdleTimeoutMs: 50,
    })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-stream-idle',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: upstream.url,
      allowedModels: ['gpt-test'],
    })

    const result = await new Promise<{ readonly status: number; readonly body: string; readonly ended: boolean }>((resolvePromise, rejectPromise) => {
      const request = httpRequest(`${proxy.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      }, response => {
        let body = ''
        let settled = false
        const finish = (ended: boolean): void => {
          if (settled) return
          settled = true
          resolvePromise({ status: response.statusCode ?? 0, body, ended })
        }
        response.on('data', chunk => { body += String(chunk) })
        response.on('aborted', () => finish(false))
        response.on('error', () => finish(false))
        response.on('end', () => finish(true))
      })
      request.on('error', rejectPromise)
      request.end(JSON.stringify({ model: 'gpt-test', messages: [{ role: 'user', content: 'stall' }] }))
    })
    expect(result.status).toBe(200)
    expect(result.body).toContain('data: first')
    expect(result.ended).toBe(false)
  })

  it('forwards Codex Responses requests to an OpenCode Zen BYOK route without changing provider', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-zen-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'zen-carbon', provider: 'gemini', secret: 'oc_sk_zen_byok_secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials, host: '127.0.0.1' })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-codex-zen',
      provider: 'gemini',
      credentialId: 'zen-carbon',
      upstreamBaseUrl: `${upstream.url}/zen/v1`,
      allowedModels: ['gemini-4-carbon'],
      apiProtocols: ['openai-responses'],
    })

    const response = await fetch(`${proxy.url}/zen/v1/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${capability.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'gemini-4-carbon', input: 'hello' }),
    })
    expect(response.status).toBe(200)
    expect(upstream.seenPaths).toEqual(['/zen/v1/responses'])
    expect(upstream.seenAuth).toEqual(['Bearer oc_sk_zen_byok_secret'])
    expect(upstream.seenBodies[0]).toMatchObject({ model: 'gemini-4-carbon', input: 'hello' })
  })

  it('uses x-api-key auth mode and strips client placeholder headers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-x-api-key-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'anthropic-main', provider: 'anthropic', secret: 'sk-ant-real-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials, host: '127.0.0.1' })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-anthropic',
      provider: 'anthropic',
      credentialId: 'anthropic-main',
      upstreamBaseUrl: upstream.url,
      allowedModels: ['claude-sonnet'],
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
    })
    expect(capability.capability).toMatchObject({
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
    })
    const response = await fetch(`${proxy.url}/v1/messages`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${capability.token}`,
        'x-api-key': 'client-placeholder-must-not-leak',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'claude-sonnet', messages: [] }),
    })
    expect(response.status).toBe(200)
    expect(upstream.seenHeaders[0]?.['x-api-key']).toBe('sk-ant-real-secret')
    expect(upstream.seenHeaders[0]?.authorization).toBeUndefined()
    expect(upstream.seenHeaders[0]?.['anthropic-version']).toBe('2023-06-01')
    expect(JSON.stringify(await response.json())).not.toContain(capability.token)
  })

  it('validates and persists capability protocol/auth metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-protocol-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const stateFile = join(root, 'capabilities.json')
    const manager = new ModelProxyCapabilityManager({ filePath: stateFile })
    const issued = manager.issue({
      sandboxName: 'sbx-codex',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com/v1',
      apiProtocols: ['openai-chat', 'openai-responses'],
      authMode: 'bearer',
    })
    const reopened = new ModelProxyCapabilityManager({ filePath: stateFile })
    expect(reopened.resolve(issued.token)).toMatchObject({
      apiProtocols: ['openai-chat', 'openai-responses'],
      authMode: 'bearer',
    })
    expect(() => manager.issue({
      sandboxName: 'sbx-bad',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com/v1',
      apiProtocols: ['openai-chat', 'openai-chat'],
    })).toThrow(/duplicate protocol/)
    expect(() => manager.issue({
      sandboxName: 'sbx-bad-2',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com/v1',
      authMode: 'basic' as never,
    })).toThrow(/authMode must be one of/)
  })

  it('keeps provider base paths in agent endpoints and forwards the matching request path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'aliyun-main', provider: 'aliyun', secret: 'sk-aliyun-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-aliyun', provider: 'aliyun', credentialId: 'aliyun-main',
      upstreamBaseUrl: `${upstream.url}/compatible-mode/v1`,
      allowedModels: ['qwen-test'],
    })
    expect(capability.capability.allowedPathPrefixes).toEqual(['/compatible-mode/v1/'])
    const response = await fetch(`${proxy.url}/compatible-mode/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen-test' }),
    })
    expect(response.status).toBe(200)
    expect(upstream.seenPaths).toEqual(['/compatible-mode/v1/chat/completions'])
    expect(upstream.seenAuth).toEqual(['Bearer sk-aliyun-secret'])
  })

  it('normalizes text-only OpenAI chat content blocks and Aliyun-incompatible fields before forwarding', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-openai-compat-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'aliyun-main', provider: 'aliyun', secret: 'sk-aliyun-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-aliyun-compat',
      provider: 'aliyun',
      credentialId: 'aliyun-main',
      upstreamBaseUrl: `${upstream.url}/compatible-mode/v1`,
      allowedModels: ['MiniMax/MiniMax-M4'],
    })
    const response = await fetch(`${proxy.url}/compatible-mode/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'MiniMax/MiniMax-M4',
        stream: true,
        store: false,
        max_completion_tokens: 16384,
        messages: [
          { role: 'developer', content: 'system prompt' },
          { role: 'user', content: [{ type: 'text', text: 'hello' }] },
          { role: 'assistant', content: null, reasoning_content: 'thinking', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'run_code', arguments: '{}' } }] },
          { role: 'tool', content: 'ok', tool_call_id: 'call_1' },
        ],
        tools: [{ type: 'function', function: { name: 'run_code', description: 'run', parameters: { type: 'object' }, strict: false } }],
      }),
    })
    expect(response.status).toBe(200)
    expect(upstream.seenBodies[0]).toMatchObject({
      model: 'MiniMax/MiniMax-M4',
      max_tokens: 16384,
      stream: true,
      messages: [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: '', reasoning_content: 'thinking' },
        { role: 'tool', content: 'ok' },
      ],
      tools: [{ type: 'function', function: { name: 'run_code', description: 'run', parameters: { type: 'object' } } }],
    })
    expect(upstream.seenBodies[0]).not.toHaveProperty('store')
    expect(upstream.seenBodies[0]).not.toHaveProperty('max_completion_tokens')
    expect((upstream.seenBodies[0]?.tools as Array<{ function: Record<string, unknown> }>)[0]?.function).not.toHaveProperty('strict')
  })

  it('normalizes Aliyun-compatible gateway requests even when the capability provider is not an Aliyun alias', () => {
    const body = Buffer.from(JSON.stringify({
      model: 'MiniMax/MiniMax-M4',
      store: false,
      max_completion_tokens: 4096,
      messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
      tools: [{ type: 'function', function: { name: 'f', strict: false, parameters: {} } }],
    }), 'utf8')
    const normalized = JSON.parse(normalizeOpenAiChatRequestBody(body, {
      upstreamBaseUrl: 'https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1',
      requestPath: '/compatible-mode/v1/chat/completions',
      provider: 'custom-gateway',
    }).toString('utf8')) as Record<string, any>
    expect(normalized).toMatchObject({
      model: 'MiniMax/MiniMax-M4',
      max_tokens: 4096,
      messages: [{ role: 'user', content: '你好' }],
    })
    expect(normalized).not.toHaveProperty('store')
    expect(normalized).not.toHaveProperty('max_completion_tokens')
    expect(normalized.tools[0].function).not.toHaveProperty('strict')
  })

  it('injects configured non-secret upstream headers and prevents unsafe header overrides', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'opencode-go-main', provider: 'opencode-go', secret: 'sk-opencode-go' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-opencode-go', provider: 'opencode-go', credentialId: 'opencode-go-main',
      upstreamBaseUrl: `${upstream.url}/inference/go`,
      allowedModels: ['deepseek-v4.1-flash'],
      upstreamHeaders: { 'x-opencode-session': 'session-stable-123' },
    })
    const response = await fetch(`${proxy.url}/inference/go/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${capability.token}`,
        'content-type': 'application/json',
        'x-opencode-session': 'sandbox-cannot-override',
      },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    })
    expect(response.status).toBe(200)
    expect(upstream.seenHeaders[0]?.['x-opencode-session']).toBe('session-stable-123')
    expect(upstream.seenAuth).toEqual(['Bearer sk-opencode-go'])

    // Capabilities issued before the route-level session repair must still be
    // forwarded with a stable OpenCode Go session header.
    const legacy = manager.issue({
      sandboxName: 'sbx-opencode-go', provider: 'opencode-go', credentialId: 'opencode-go-main',
      upstreamBaseUrl: `${upstream.url}/inference/go`,
      allowedModels: ['deepseek-v4.1-flash'],
      upstreamHeaders: { 'x-opencode-session': 'x-opencode-session' },
    })
    const legacyResponse = await fetch(`${proxy.url}/inference/go/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${legacy.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    })
    expect(legacyResponse.status).toBe(200)
    expect(upstream.seenHeaders[1]?.['x-opencode-session']).toMatch(/^[0-9a-f-]{36}$/)
    expect(upstream.seenHeaders[1]?.['x-opencode-session']).not.toBe('x-opencode-session')
    expect(() => manager.issue({
      sandboxName: 'sbx-bad-header', provider: 'opencode-go', credentialId: 'opencode-go-main',
      upstreamBaseUrl: upstream.url,
      upstreamHeaders: { authorization: 'Bearer bypass' },
    })).toThrowError(/not allowed/)
  })

  it('persists only token hashes and restores capabilities after restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const stateFile = join(root, 'capabilities.json')
    const first = new ModelProxyCapabilityManager({ filePath: stateFile })
    const issued = first.issue({
      sandboxName: 'sbx-persisted',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com',
      allowedModels: ['gpt-test'],
      maxRequests: 2,
    })
    expect(issued.capability.requestCount).toBe(0)
    expect(first.list()).toMatchObject([{ id: issued.capability.id, requestCount: 0, maxRequests: 2 }])
    const persisted = await readFile(stateFile, 'utf8')
    expect(persisted).not.toContain(issued.token)
    expect(persisted).toContain('"tokenHash"')

    const reopened = new ModelProxyCapabilityManager({ filePath: stateFile })
    expect(reopened.resolve(issued.token)).toMatchObject({ id: issued.capability.id })
    expect(reopened.reserve(issued.capability.id)).toMatchObject({ requestCount: 1 })
    expect(reopened.recordUsage(issued.capability.id, { promptTokens: 2, completionTokens: 3, totalTokens: 5 })).toMatchObject({
      requestCount: 1, promptTokens: 2, completionTokens: 3, totalTokens: 5,
    })
    const reopenedAgain = new ModelProxyCapabilityManager({ filePath: stateFile })
    expect(reopenedAgain.list()).toMatchObject([{ requestCount: 1, promptTokens: 2, completionTokens: 3, totalTokens: 5 }])
  })

  it('records provider usage and enforces a soft total-token budget', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await upstreamServer({ usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 } })
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-token-budget', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: upstream.url, maxTotalTokens: 10,
    })
    const headers = { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' }
    expect((await fetch(`${proxy.url}/v1/chat/completions`, { method: 'POST', headers, body: '{}' })).status).toBe(200)
    await new Promise(resolvePromise => setTimeout(resolvePromise, 5))
    expect(manager.list()).toMatchObject([{
      id: capability.capability.id, promptTokens: 4, completionTokens: 6, totalTokens: 10, lastUsageAt: expect.any(Number),
    }])
    expect((await fetch(`${proxy.url}/v1/chat/completions`, { method: 'POST', headers, body: '{}' })).status).toBe(429)
  })

  it('estimates model cost from a price table and enforces a soft cost budget', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const stateFile = join(root, 'capabilities.json')
    const priceTable = ModelProxyPriceTable.fromJson({
      schema: 1,
      prices: [
        { provider: 'openai', model: 'gpt-test', inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2 },
        { provider: '*', model: '*', inputUsdPerMillionTokens: 0.5, outputUsdPerMillionTokens: 1 },
      ],
    })
    const manager = new ModelProxyCapabilityManager({ filePath: stateFile, priceTable })
    const issued = manager.issue({
      sandboxName: 'sbx-cost', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com', maxEstimatedCostUsd: 0.002,
    })
    expect(manager.reserve(issued.capability.id)).toMatchObject({ estimatedCostUsd: 0 })
    expect(manager.recordUsage(issued.capability.id, {
      promptTokens: 1_000, completionTokens: 1_000, totalTokens: 2_000,
    }, 'gpt-test')).toMatchObject({
      promptTokens: 1_000, completionTokens: 1_000, totalTokens: 2_000,
      lastCostUsd: 0.003, estimatedCostUsd: 0.003,
    })
    expect(() => manager.reserve(issued.capability.id)).toThrowError(/estimated-cost budget/)
    const reopened = new ModelProxyCapabilityManager({ filePath: stateFile, priceTable })
    expect(reopened.list()).toMatchObject([{ estimatedCostUsd: 0.003, lastCostUsd: 0.003 }])
  })

  it('leaves estimated cost unchanged when the model has no price match', async () => {
    const manager = new ModelProxyCapabilityManager({
      priceTable: ModelProxyPriceTable.fromJson({ schema: 1, prices: [] }),
    })
    const issued = manager.issue({
      sandboxName: 'sbx-unpriced', provider: 'custom', credentialId: 'custom-main',
      upstreamBaseUrl: 'https://example.invalid', maxEstimatedCostUsd: 1,
    })
    expect(manager.recordUsage(issued.capability.id, {
      promptTokens: 10, completionTokens: 5, totalTokens: 15,
    }, 'unknown-model')).toMatchObject({ estimatedCostUsd: 0 })
  })

  it('extracts usage from SSE responses without buffering the stream', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await upstreamServer({ sse: true, usage: { prompt_tokens: 7, completion_tokens: 5, total_tokens: 12 } })
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-sse-usage', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: upstream.url, maxTotalTokens: 100,
    })
    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('data: [DONE]')
    await new Promise(resolvePromise => setTimeout(resolvePromise, 5))
    expect(manager.list()).toMatchObject([{ totalTokens: 12, promptTokens: 7, completionTokens: 5 }])
  })

  it('rotates only the opaque token while preserving capability id and persisted usage', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const stateFile = join(root, 'capabilities.json')
    const manager = new ModelProxyCapabilityManager({ filePath: stateFile })
    const issued = manager.issue({
      sandboxName: 'sbx-rotate', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com', maxRequests: 10,
    })
    expect(manager.reserve(issued.capability.id)).toMatchObject({ requestCount: 1 })
    const rotated = manager.rotate(issued.capability.id)
    expect(rotated.capability.id).toBe(issued.capability.id)
    expect(rotated.capability.requestCount).toBe(1)
    expect(rotated.token).not.toBe(issued.token)
    expect(manager.resolve(issued.token)).toBeUndefined()
    expect(manager.resolve(rotated.token)).toMatchObject({ id: issued.capability.id })

    const reopened = new ModelProxyCapabilityManager({ filePath: stateFile })
    expect(reopened.resolve(issued.token)).toBeUndefined()
    expect(reopened.resolve(rotated.token)).toMatchObject({ id: issued.capability.id })
    expect(reopened.list()).toMatchObject([{ id: issued.capability.id, requestCount: 1 }])
  })

  it('uses a long default capability lifetime and renews it on rotation', () => {
    let now = 1_000_000
    const manager = new ModelProxyCapabilityManager({ now: () => now })
    const issued = manager.issue({
      sandboxName: 'sbx-long-lived', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com',
    })
    expect(issued.capability.expiresAt - issued.capability.createdAt).toBe(DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS)
    const originalExpiry = issued.capability.expiresAt
    now += 30 * 60_000
    const rotated = manager.rotate(issued.capability.id)
    expect(rotated.capability.expiresAt).toBeGreaterThan(originalExpiry)
    expect(rotated.capability.createdAt).toBe(now)
    expect(rotated.capability.expiresAt - rotated.capability.createdAt).toBe(DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS)
    expect(manager.resolve(rotated.token)).toBeDefined()
  })

  it('rebinds a capability to another host credential while preserving token, id and usage', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const stateFile = join(root, 'capabilities.json')
    const manager = new ModelProxyCapabilityManager({ filePath: stateFile })
    const issued = manager.issue({
      sandboxName: 'sbx-rebind', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com', allowedModels: ['gpt-test'],
      maxRequests: 10, maxTotalTokens: 1_000,
    })
    expect(manager.reserve(issued.capability.id)).toMatchObject({ requestCount: 1 })
    const rebound = manager.rebind(issued.capability.id, {
      provider: 'openrouter',
      credentialId: 'openrouter-team',
      upstreamBaseUrl: 'https://openrouter.ai/api',
      allowedModels: ['openrouter/test-model'],
      maxRequests: 20,
      maxTotalTokens: 2_000,
    })
    expect(rebound).toMatchObject({
      id: issued.capability.id,
      sandboxName: 'sbx-rebind',
      provider: 'openrouter',
      credentialId: 'openrouter-team',
      upstreamBaseUrl: 'https://openrouter.ai/api',
      allowedModels: ['openrouter/test-model'],
      requestCount: 1,
      maxRequests: 20,
      maxTotalTokens: 2_000,
    })
    expect(manager.resolve(issued.token)).toMatchObject({
      id: issued.capability.id,
      provider: 'openrouter',
      credentialId: 'openrouter-team',
    })
    const reopened = new ModelProxyCapabilityManager({ filePath: stateFile })
    expect(reopened.resolve(issued.token)).toMatchObject({ id: issued.capability.id, credentialId: 'openrouter-team' })
    expect(reopened.list()).toMatchObject([{ requestCount: 1, credentialId: 'openrouter-team' }])
  })

  it('derives or preserves allowedPathPrefixes when rebinding an upstream Base URL', () => {
    const manager = new ModelProxyCapabilityManager()
    const issued = manager.issue({
      sandboxName: 'sbx-prefix-rebind', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com/v1',
    })
    expect(issued.capability.allowedPathPrefixes).toEqual(['/v1/'])

    // Same upstream path: keep the existing allowlist even when the credential changes.
    const samePath = manager.rebind(issued.capability.id, {
      provider: 'openrouter', credentialId: 'openrouter-team', upstreamBaseUrl: 'https://api.openai.com/v1',
    })
    expect(samePath.allowedPathPrefixes).toEqual(['/v1/'])

    // New Base URL path: re-derive the default allowlist instead of keeping /v1/.
    const changedPath = manager.rebind(issued.capability.id, {
      provider: 'aliyun', credentialId: 'aliyun-main',
      upstreamBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    })
    expect(changedPath.allowedPathPrefixes).toEqual(['/compatible-mode/v1/'])

    // An explicit allowlist wins, including when the upstream path is unchanged.
    const explicit = manager.rebind(issued.capability.id, {
      provider: 'aliyun', credentialId: 'aliyun-main',
      upstreamBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      allowedPathPrefixes: ['/compatible-mode/v1/', '/compatible-mode/v1/models'],
    })
    expect(explicit.allowedPathPrefixes).toEqual(['/compatible-mode/v1/', '/compatible-mode/v1/models'])
  })

  it('enforces per-capability request and body quotas and emits metadata-only audit events', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const auditPath = join(root, 'audit.jsonl')
    const auditLog = new JsonlModelProxyAuditLog(auditPath)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials, onAudit: event => auditLog.append(event) })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const quota = manager.issue({
      sandboxName: 'sbx-quota', provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: upstream.url, maxRequests: 1,
    })
    const headers = { authorization: `Bearer ${quota.token}`, 'content-type': 'application/json' }
    expect((await fetch(`${proxy.url}/v1/chat/completions`, { method: 'POST', headers, body: '{}' })).status).toBe(200)
    const localQuota = await fetch(`${proxy.url}/v1/chat/completions`, { method: 'POST', headers, body: '{}' })
    expect(localQuota.status).toBe(429)
    expect(localQuota.headers.get('x-she-error-code')).toBe('model_proxy_quota_exceeded')
    expect(await localQuota.json()).toMatchObject({
      error: {
        type: 'she_model_proxy_quota_exceeded',
        code: 'model_proxy_quota_exceeded',
        repair: 'set_capability_unlimited',
      },
    })

    // Clearing quota fields to 0/null means unlimited and immediately restores
    // an already-exhausted capability without changing its id/token.
    const unlimited = manager.rebind(quota.capability.id, {
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: upstream.url,
      maxRequests: 0,
      maxTotalTokens: null as unknown as number,
      maxEstimatedCostUsd: 0,
    })
    expect(unlimited.maxRequests).toBeUndefined()
    expect(unlimited.maxTotalTokens).toBeUndefined()
    expect(unlimited.maxEstimatedCostUsd).toBeUndefined()
    expect((await fetch(`${proxy.url}/v1/chat/completions`, { method: 'POST', headers, body: '{}' })).status).toBe(200)

    const upstreamLimited = await upstreamServer({ status: 429 })
    cleanup.push(upstreamLimited.close)
    const upstreamCapability = manager.issue({
      sandboxName: 'sbx-upstream-429', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: upstreamLimited.url,
    })
    const upstream429 = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${upstreamCapability.token}`, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(upstream429.status).toBe(429)
    expect(upstream429.headers.get('x-she-error-code')).toBeNull()
    expect(await upstream429.json()).toMatchObject({
      error: { type: 'rate_limit_error', message: 'upstream provider rate limited' },
    })

    const small = manager.issue({
      sandboxName: 'sbx-small', provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: upstream.url, maxRequestBytes: 1_024,
    })
    const tooLarge = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${small.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-test', messages: [{ role: 'user', content: 'x'.repeat(2_000) }] }),
    })
    expect(tooLarge.status).toBe(413)

    const audit = await readFile(auditPath, 'utf8')
    expect(audit).toContain('"status":429')
    expect(audit).toContain('"status":413')
    expect(audit).not.toContain('sk-real-provider-secret')
    expect(audit).not.toContain(quota.token)
    expect(manager.list().find(item => item.id === quota.capability.id)).toMatchObject({ requestCount: 2, lastUsedAt: expect.any(Number) })
  })

  it('supports a private Unix socket transport for a Docker sidecar bridge', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const socketPath = join(root, 'run', 'model-proxy.sock')
    const proxy = new HostModelProxy({ manager, credentials, socketPath })
    const started = await proxy.start()
    cleanup.push(() => proxy.close())
    expect(started.endpoint).toBe(`unix://${socketPath}`)
    const capability = manager.issue({ sandboxName: 'sbx-uds', provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: upstream.url })
    const accepts = await new Promise<number>((resolvePromise, rejectPromise) => {
      const request = httpRequest({
        socketPath,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      }, response => {
        response.resume()
        resolvePromise(response.statusCode ?? 0)
      })
      request.on('error', rejectPromise)
      request.end('{}')
    })
    expect(accepts).toBe(200)
  })

  it('rejects unsafe capability metadata before issuing a token', () => {
    const manager = new ModelProxyCapabilityManager()
    expect(() => manager.issue({
      sandboxName: 'sbx-invalid', provider: 'openai/evil', credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com',
    })).toThrow('provider')
    expect(() => manager.issue({
      sandboxName: 'sbx-invalid', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com?redirect=1',
    })).toThrow('query')
    expect(() => manager.issue({
      sandboxName: 'sbx-invalid', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com', allowedPathPrefixes: ['/v1/../admin'],
    })).toThrow('allowedPathPrefixes')
    expect(manager.list()).toEqual([])
  })

  it('fails closed when the host credential backend throws', async () => {
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({
      manager,
      credentials: { get: async () => { throw new Error('credential backend unavailable') } },
    })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-credential-failure', provider: 'openai', credentialId: 'missing',
      upstreamBaseUrl: 'https://api.openai.com',
    })
    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-test' }),
    })
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('credential backend unavailable')
  })

  it('rejects path traversal, encoded path escapes and model-allowlist bypasses', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-safe-path', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: upstream.url, allowedModels: ['allowed-model'],
    })
    const headers = { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' }
    expect((await fetch(`${proxy.url}/v1/../admin`, { method: 'POST', headers, body: '{}' })).status).toBe(403)
    expect((await fetch(`${proxy.url}/v1/%2e%2e/admin`, { method: 'POST', headers, body: '{}' })).status).toBe(403)
    expect((await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST', headers, body: JSON.stringify({ messages: [] }),
    })).status).toBe(403)
    expect((await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST', headers, body: 'not-json',
    })).status).toBe(403)
    expect((await fetch(`${proxy.url}/v1/models`, { headers })).status).toBe(200)
    const narrow = manager.issue({
      sandboxName: 'sbx-narrow-prefix', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: upstream.url, allowedPathPrefixes: ['/v1'],
    })
    const narrowHeaders = { authorization: `Bearer ${narrow.token}`, 'content-type': 'application/json' }
    expect((await fetch(`${proxy.url}/v1evil`, { method: 'POST', headers: narrowHeaders, body: '{}' })).status).toBe(403)
    expect((await fetch(`${proxy.url}/v1/chat/completions`, { method: 'POST', headers: narrowHeaders, body: '{}' })).status).toBe(200)
    expect(upstream.seenAuth).toEqual([
      'Bearer sk-real-provider-secret',
      'Bearer sk-real-provider-secret',
    ])
  })

  it('rejects invalid, expired, disallowed-model and revoked capabilities without leaking secrets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    let now = 1_000
    const manager = new ModelProxyCapabilityManager({ now: () => now })
    const proxy = new HostModelProxy({ manager, credentials })
    await proxy.start()
    cleanup.push(() => proxy.close())

    expect((await fetch(`${proxy.url}/v1/chat/completions`, { method: 'POST', body: '{}' })).status).toBe(401)
    const expired = manager.issue({ sandboxName: 'sbx-expired', provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: upstream.url, ttlMs: 1_000 })
    now += 1_001
    expect((await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${expired.token}`, 'content-type': 'application/json' }, body: '{}',
    })).status).toBe(401)

    const scoped = manager.issue({
      sandboxName: 'sbx-scoped', provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: upstream.url, allowedModels: ['allowed-model'],
    })
    const denied = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${scoped.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'other-model' }),
    })
    expect(denied.status).toBe(403)
    expect(await denied.text()).not.toContain('sk-real-provider-secret')
    expect(manager.revoke(scoped.token)).toBe(true)
    expect((await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${scoped.token}`, 'content-type': 'application/json' }, body: '{}',
    })).status).toBe(401)
  })

  it('blocks metadata/private upstream hosts, including DNS-resolved loopback and IPv4-mapped IPv6', async () => {
    await expect(assertModelProxyUpstreamResolvable('http://169.254.169.254/latest', { allowPrivateHosts: true }))
      .rejects.toThrow(/blocked/)
    await expect(assertModelProxyUpstreamResolvable('http://localhost:8080/v1', { allowPrivateHosts: false }))
      .rejects.toThrow(/private or loopback/)
    await expect(assertModelProxyUpstreamResolvable('http://[::ffff:127.0.0.1]:8080/v1', { allowPrivateHosts: false }))
      .rejects.toThrow(/private or loopback/)
    await expect(assertModelProxyUpstreamResolvable('http://[::ffff:169.254.169.254]/latest', { allowPrivateHosts: true }))
      .rejects.toThrow(/blocked/)
    await expect(assertModelProxyUpstreamResolvable('http://[::ffff:10.0.0.1]/v1', { allowPrivateHosts: false }))
      .rejects.toThrow(/private or loopback/)
    await expect(assertModelProxyUpstreamResolvable('http://[fc00::1]/v1', { allowPrivateHosts: false }))
      .rejects.toThrow(/private or loopback/)
    await expect(assertModelProxyUpstreamResolvable('https://1.1.1.1/v1', { allowPrivateHosts: false }))
      .resolves.toBeUndefined()
    await expect(assertModelProxyUpstreamResolvable('https://[2606:4700:4700::1111]/v1', { allowPrivateHosts: false }))
      .resolves.toBeUndefined()
  })

  it('re-validates resolved upstream addresses at connection time, closing DNS-rebinding TOCTOU', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-dns-policy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({
      manager,
      credentials,
      host: '127.0.0.1',
      upstreamPolicy: { allowPrivateHosts: false },
      resolveHost: async hostname => hostname === 'rebind.test'
        ? [{ address: '127.0.0.1', family: 4 }]
        : [],
    })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const upstreamUrl = new URL(upstream.url)
    const capability = manager.issue({
      sandboxName: 'sbx-dns-rebind',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: `http://rebind.test:${upstreamUrl.port}`,
    })
    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [] }),
    })
    expect(response.status).toBe(502)
    expect(upstream.seenAuth).toEqual([])
  })

  it('connects to the validated resolved IP while preserving the upstream Host header', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-dns-pin-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-real-provider-secret' })
    const upstream = await upstreamServer()
    cleanup.push(upstream.close)
    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({
      manager,
      credentials,
      host: '127.0.0.1',
      upstreamPolicy: { allowPrivateHosts: true },
      resolveHost: async hostname => hostname === 'upstream.test'
        ? [{ address: '127.0.0.1', family: 4 }]
        : [],
    })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const upstreamUrl = new URL(upstream.url)
    const capability = manager.issue({
      sandboxName: 'sbx-dns-pin',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: `http://upstream.test:${upstreamUrl.port}`,
    })
    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-test', messages: [{ role: 'user', content: 'hi' }] }),
    })
    expect(response.status).toBe(200)
    expect(upstream.seenHeaders[0]?.host).toBe(`upstream.test:${upstreamUrl.port}`)
  })

})
