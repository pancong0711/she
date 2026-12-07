import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeHttpClient, runRuntimeConformance } from '@she/agent-runtime'
import type { AgentEvent } from '@she/protocol'
import { QwenCode0DaemonBackend, QwenCode0RuntimeSidecar } from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(Buffer.from(chunk)))
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function json(response: ServerResponse, payload: unknown, status = 200): void {
  const text = JSON.stringify(payload)
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  response.end(text)
}

function sse(response: ServerResponse, event: unknown): void {
  response.write(`data: ${JSON.stringify(event)}\n\n`)
}

interface QwenDaemonHarness {
  readonly baseUrl: string
  readonly dir: string
  readonly state: {
    permissionBody?: unknown
    cancelCalls: number
    promptBody?: unknown
  }
}

async function startQwenDaemon(permissionMode = false): Promise<QwenDaemonHarness> {
  const dir = await mkdtemp(join(tmpdir(), 'she-qwen0-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  const state = { cancelCalls: 0 } as QwenDaemonHarness['state']
  let writeAfterPermission: (() => void) | undefined
  const server = createServer((request, response) => {
    void readBody(request).then(body => {
      const url = request.url ?? '/'
      if (request.method === 'GET' && url === '/health') return json(response, { status: 'ok' })
      if (request.method === 'GET' && url === '/workspace/providers') {
        return json(response, { providers: [{ authType: 'qwen', models: [{ modelId: 'qwen3-coder', name: 'Qwen3 Coder' }] }] })
      }
      if (request.method === 'POST' && url === '/session') {
        return json(response, { sessionId: 'qwen-session-1', workspaceCwd: dir, attached: false })
      }
      if (request.method === 'GET' && url === '/session/qwen-session-1/status') {
        return json(response, { sessionId: 'qwen-session-1', hasActivePrompt: false })
      }
      if (request.method === 'POST' && url === '/session/qwen-session-1/prompt') {
        state.promptBody = JSON.parse(body)
        return json(response, { promptId: 'prompt-1', lastEventId: 0 }, 202)
      }
      if (request.method === 'GET' && url.startsWith('/session/qwen-session-1/events')) {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
        sse(response, { id: 1, v: 1, type: 'session_update', data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'qwen0 says hi' } } })
        if (!permissionMode) {
          sse(response, { id: 2, v: 1, type: 'session_update', data: { sessionUpdate: 'tool_call', title: 'Read', status: 'started' } })
          sse(response, { id: 3, v: 1, type: 'turn_complete', data: { sessionId: 'qwen-session-1', promptId: 'prompt-1', stopReason: 'end_turn' } })
          response.end()
          return
        }
        sse(response, {
          id: 2, v: 1, type: 'permission_request',
          data: {
            requestId: 'permission-1', sessionId: 'qwen-session-1',
            toolCall: { title: 'Bash', kind: 'execute' },
            options: [
              { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
            ],
          },
        })
        writeAfterPermission = () => {
          sse(response, { id: 3, v: 1, type: 'turn_complete', data: { sessionId: 'qwen-session-1', promptId: 'prompt-1', stopReason: 'end_turn' } })
          response.end()
        }
        return
      }
      if (request.method === 'POST' && url === '/session/qwen-session-1/permission/permission-1') {
        state.permissionBody = JSON.parse(body)
        writeAfterPermission?.()
        return json(response, {})
      }
      if (request.method === 'POST' && url === '/session/qwen-session-1/cancel') {
        state.cancelCalls += 1
        return json(response, {}, 204)
      }
      if (request.method === 'POST' && url === '/session/qwen-session-1/load') return json(response, {})
      if (request.method === 'DELETE' && url === '/session/qwen-session-1') {
        response.writeHead(204)
        response.end()
        return
      }
      return json(response, { error: 'not found' }, 404)
    }).catch(error => json(response, { error: String(error) }, 500))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup.push(async () => {
    server.closeAllConnections()
    server.close()
    await once(server, 'close').catch(() => undefined)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  return { baseUrl: `http://127.0.0.1:${address.port}`, dir, state }
}

async function startSidecar(daemon: QwenDaemonHarness): Promise<{ sidecar: QwenCode0RuntimeSidecar; client: RuntimeHttpClient }> {
  const sidecar = new QwenCode0RuntimeSidecar({ baseUrl: daemon.baseUrl, adapterVersion: '0.0.0-test' })
  cleanup.push(async () => sidecar.close())
  const started = await sidecar.start('127.0.0.1', 0)
  return { sidecar, client: new RuntimeHttpClient({ baseUrl: started.endpoint }) }
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('Qwen Code 0 runtime sidecar', () => {
  it('maps qwen serve HTTP+SSE sessions and prompt events through she-agent-runtime.v1', async () => {
    const daemon = await startQwenDaemon()
    const { client } = await startSidecar(daemon)
    await expect(client.health()).resolves.toMatchObject({ ok: true, adapterId: 'qwen-code-0' })
    await expect(client.capabilities()).resolves.toMatchObject({
      adapterId: 'qwen-code-0',
      capabilities: expect.arrayContaining(['session.create', 'prompt.stream', 'prompt.cancel', 'events.replay']),
    })
    await expect(client.listModels()).resolves.toEqual([{ providerId: 'qwen', modelId: 'qwen3-coder', name: 'Qwen3 Coder', variants: [] }])
    const session = await client.createSession({ sessionKey: 'topic-qwen', workspace: { key: 'workspace', path: daemon.dir } })
    const events: AgentEvent[] = []
    for await (const line of client.prompt(session.sessionId, { promptId: 'she-prompt-1', text: 'inspect' })) {
      if (line.type === 'event') events.push(line.event)
    }
    expect(daemon.state.promptBody).toMatchObject({ prompt: [{ type: 'text', text: 'inspect' }] })
    expect(events).toContainEqual({ kind: 'text-delta', text: 'qwen0 says hi' })
    expect(events).toContainEqual({ kind: 'tool-call', toolName: 'Read', status: 'started' })
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
    await client.cancel(session.sessionId)
    expect(daemon.state.cancelCalls).toBe(1)
  })

  it('maps permission_request to interaction and sends the selected option', async () => {
    const daemon = await startQwenDaemon(true)
    const { client } = await startSidecar(daemon)
    const session = await client.createSession({ sessionKey: 'topic-permission', workspace: { key: 'workspace', path: daemon.dir } })
    const events: AgentEvent[] = []
    for await (const line of client.prompt(session.sessionId, { promptId: 'she-prompt-permission', text: 'run' })) {
      if (line.type !== 'event') continue
      events.push(line.event)
      if (line.event.kind === 'interaction-request') {
        await client.replyInteraction(session.sessionId, line.event.interactionId, { answer: { optionId: 'allow-once' } })
      }
    }
    expect(events.some(event => event.kind === 'interaction-request')).toBe(true)
    expect(daemon.state.permissionBody).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
  })

  it('passes the shared conformance runner', async () => {
    const daemon = await startQwenDaemon()
    const backend = new QwenCode0DaemonBackend({ baseUrl: daemon.baseUrl })
    const report = await runRuntimeConformance(backend, { promptProbe: true })
    expect(report.ok).toBe(true)
  })
})
