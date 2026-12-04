import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import { DshWebAgentAdapter, DshWebClient } from '@she/agent-dsh'
import type { AgentEventEnvelope } from '@she/protocol'

type Handler = (request: IncomingMessage, response: ServerResponse, body: string) => void
const cleanup: (() => Promise<void>)[] = []

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(Buffer.from(chunk)))
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

async function startServer(handler: Handler): Promise<string> {
  const server = createServer((request, response) => {
    void readBody(request).then(body => handler(request, response, body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no test address')
  cleanup.push(async () => {
    server.close()
    await once(server, 'close').catch(() => undefined)
  })
  return `http://127.0.0.1:${address.port}`
}

function json(response: ServerResponse, payload: unknown, status = 200): void {
  const text = JSON.stringify(payload)
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  response.end(text)
}

function sse(response: ServerResponse, frames: readonly { event: string; data: unknown }[]): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const frame of frames) {
    response.write(`event: ${frame.event}\ndata: ${typeof frame.data === 'string' ? frame.data : JSON.stringify(frame.data)}\n\n`)
  }
  response.end()
}

async function collect(iterable: AsyncIterable<AgentEventEnvelope>): Promise<AgentEventEnvelope[]> {
  const events: AgentEventEnvelope[] = []
  for await (const event of iterable) events.push(event)
  return events
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('DshWebAgentAdapter', () => {
  it('creates a dsh-web-service session and maps prompt SSE into SHE events', async () => {
    let createBody: Record<string, unknown> | undefined
    let promptBody: Record<string, unknown> | undefined
    let cancelCalled = false
    let updateBody: Record<string, unknown> | undefined
    const baseUrl = await startServer((request, response, body) => {
      if (request.url === '/api/v1/system/status') {
        json(response, { ok: true, data: { name: 'dsh-web-service', version: '0.8.1', status: 'running' } })
        return
      }
      if (request.url === '/api/v1/sessions' && request.method === 'POST') {
        createBody = JSON.parse(body) as Record<string, unknown>
        json(response, { ok: true, data: { sessionId: 'session-1', title: 'SHE topic-1' } }, 201)
        return
      }
      if (request.url === '/api/v1/sessions/session-1/prompt-stream' && request.method === 'POST') {
        promptBody = JSON.parse(body) as Record<string, unknown>
        sse(response, [
          { event: 'connected', data: { sessionId: 'session-1' } },
          { event: 'reasoning', data: { delta: 'thinking' } },
          { event: 'delta', data: { delta: 'Hello' } },
          { event: 'tool_call', data: { id: 'call-1', name: 'bash', arguments: { command: 'pwd' } } },
          { event: 'tool_result', data: { id: 'call-1', result: '/workspace', isError: false } },
          { event: 'delta', data: { delta: ' world' } },
          { event: 'usage', data: { usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } } },
          { event: 'turn_end', data: { reason: 'completed' } },
          { event: 'done', data: '[DONE]' },
        ])
        return
      }
      if (request.url === '/api/v1/sessions/session-1' && request.method === 'PUT') {
        updateBody = JSON.parse(body) as Record<string, unknown>
        json(response, { ok: true, data: { id: 'session-1', model: { provider: 'she-proxy-openai-main', model: 'gpt-5.1' } } })
        return
      }
      if (request.url === '/api/v1/sessions/session-1/cancel' && request.method === 'POST') {
        cancelCalled = true
        json(response, { ok: true, data: { cancelled: true } })
        return
      }
      if (request.url === '/api/v1/sessions/session-1' && request.method === 'GET') {
        json(response, { ok: true, data: { id: 'session-1', status: 'idle', cwd: '/workspace' } })
        return
      }
      json(response, { ok: false, error: { message: `unexpected ${request.method ?? ''} ${request.url ?? ''}` } }, 404)
    })
    const client = new DshWebClient({ baseUrl })
    const adapter = new DshWebAgentAdapter({ client })

    const session = await adapter.createSession({
      adapterId: 'dsh',
      sessionKey: 'topic-1',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'she-proxy', modelId: 'deepseek-test', effort: 'high' },
    })
    expect(session).toMatchObject({ sessionId: 'session-1', sessionKey: 'topic-1' })
    expect(createBody).toMatchObject({
      cwd: '/workspace', title: 'SHE topic-1', provider: 'she-proxy', model: 'deepseek-test', reasoningEffort: 'high',
    })

    const events = await collect(adapter.prompt({ promptId: 'p1', sessionId: 'session-1', text: 'run' }))
    expect(promptBody).toMatchObject({ prompt: 'run' })
    expect(events.map(event => event.event)).toEqual([
      { kind: 'reasoning-delta', text: 'thinking' },
      { kind: 'text-delta', text: 'Hello' },
      { kind: 'tool-call', toolName: 'bash', status: 'started', detail: '{"command":"pwd"}' },
      { kind: 'tool-call', toolName: 'bash', status: 'completed', detail: '/workspace' },
      { kind: 'text-delta', text: ' world' },
      { kind: 'usage', inputTokens: 3, outputTokens: 2, totalTokens: 5 },
      { kind: 'turn-end', reason: 'completed' },
    ])

    await adapter.selectModel?.('session-1', { routeId: 'openai-main', providerId: 'she-proxy-openai-main', modelId: 'gpt-5.1', effort: 'high' })
    expect(updateBody).toEqual({ provider: 'she-proxy-openai-main', model: 'gpt-5.1', reasoningEffort: 'high' })
    await adapter.cancel('session-1')
    expect(cancelCalled).toBe(true)
    await expect(adapter.status('session-1')).resolves.toMatchObject({ sessionId: 'session-1', state: 'idle' })
  })

  it('surfaces a failed turn and supports model discovery', async () => {
    const baseUrl = await startServer((request, response) => {
      if (request.url === '/api/v1/models') {
        json(response, { ok: true, data: { models: [{ id: 'deepseek-test', provider: 'she-proxy', name: 'DeepSeek Test' }] } })
        return
      }
      if (request.url === '/api/v1/sessions/session-err/prompt-stream') {
        sse(response, [
          { event: 'turn_end', data: { reason: { kind: 'error', error: { code: 'MISSING_CREDENTIAL', message: 'no API key' } } } },
          { event: 'done', data: '[DONE]' },
        ])
        return
      }
      json(response, { ok: false, error: { message: 'unexpected' } }, 404)
    })
    const client = new DshWebClient({ baseUrl })
    const adapter = new DshWebAgentAdapter({ client })
    await expect(client.listModels()).resolves.toEqual([
      { providerId: 'she-proxy', modelId: 'deepseek-test', name: 'DeepSeek Test', variants: [] },
    ])
    const events = await collect(adapter.prompt({ promptId: 'p2', sessionId: 'session-err', text: 'run' }))
    expect(events[0]?.event).toMatchObject({ kind: 'error', error: { message: 'no API key' } })
    expect(events[1]?.event).toMatchObject({ kind: 'turn-end', reason: 'error', detail: 'no API key' })
  })
})
