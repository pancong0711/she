import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeHttpAdapter, RuntimeHttpClient, runRuntimeConformance } from '@she/agent-runtime'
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
    permissionCalls?: number
    cancelCalls: number
    promptBody?: unknown
    mcpConfig?: unknown
    mcpServerUrl?: string
    mcpAuthHeader?: string
    toolResult?: string
    modelBody?: unknown
    disposeFailures?: number
    disposeCalls?: number
  }
}

async function startQwenDaemon(permissionMode = false, mcpMode = false, mcpRegisterFails = false, nestedUpdates = true): Promise<QwenDaemonHarness> {
  const dir = await mkdtemp(join(tmpdir(), 'she-qwen0-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  const state = { cancelCalls: 0 } as QwenDaemonHarness['state']
  let writeAfterPermission: (() => void) | undefined
  const server = createServer((request, response) => {
    void readBody(request).then(async body => {
      const sessionUpdate = (id: number, update: Record<string, unknown>): void => sse(response, {
        id,
        v: 1,
        type: 'session_update',
        data: nestedUpdates ? { sessionId: 'qwen-session-1', update } : update,
      })
      const url = request.url ?? '/'
      if (request.method === 'GET' && url === '/health') return json(response, { status: 'ok' })
      if (request.method === 'GET' && url === '/workspace/providers') {
        return json(response, { providers: [{ authType: 'qwen', models: [{ modelId: 'qwen3-coder', name: 'Qwen3 Coder' }] }] })
      }
      if (request.method === 'POST' && url === '/session') {
        return json(response, { sessionId: 'qwen-session-1', workspaceCwd: dir, attached: false, clientId: 'qwen-client-1' })
      }
      if (request.method === 'POST' && url === '/session/qwen-session-1/model') {
        state.modelBody = JSON.parse(body)
        return json(response, { modelId: 'qwen3-coder' })
      }
      if (request.method === 'POST' && url === '/workspace/mcp/servers') {
        if (mcpRegisterFails) return json(response, { error: 'mcp mutation is not supported' }, 500)
        const parsed = JSON.parse(body) as { config?: { httpUrl?: unknown; url?: unknown } }
        state.mcpConfig = parsed
        state.mcpServerUrl = typeof parsed.config?.httpUrl === 'string'
          ? parsed.config.httpUrl
          : (typeof parsed.config?.url === 'string' ? parsed.config.url : undefined)
        const parsedUrl = state.mcpServerUrl === undefined ? undefined : new URL(state.mcpServerUrl)
        state.mcpAuthHeader = parsedUrl?.searchParams.get('token') === null || parsedUrl?.searchParams.get('token') === undefined
          ? undefined
          : `Bearer ${parsedUrl.searchParams.get('token')!}`
        return json(response, { name: 'she_team', transport: 'http', replaced: false, shadowedSettings: false, toolCount: 9 })
      }
      if (request.method === 'GET' && url === '/session/qwen-session-1/status') {
        return json(response, { sessionId: 'qwen-session-1', hasActivePrompt: false })
      }
      if (request.method === 'POST' && url === '/session/qwen-session-1/prompt') {
        state.promptBody = JSON.parse(body)
        if (mcpMode && state.mcpServerUrl !== undefined) {
          const unauthenticatedUrl = new URL(state.mcpServerUrl)
          unauthenticatedUrl.searchParams.delete('token')
          const unauthenticated = await fetch(unauthenticatedUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list' }),
          })
          if (unauthenticated.status !== 401) throw new Error(`unauthenticated MCP request returned ${String(unauthenticated.status)}`)
          const mcp = await fetch(state.mcpServerUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json',
              ...(state.mcpAuthHeader === undefined ? {} : { authorization: state.mcpAuthHeader }),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'team_context', arguments: {} } }),
          })
          const result = await mcp.json() as { result?: { content?: readonly { text?: string }[] } }
          state.toolResult = result.result?.content?.[0]?.text
        }
        return json(response, { promptId: 'prompt-1', lastEventId: 0 }, 202)
      }
      if (request.method === 'GET' && url.startsWith('/session/qwen-session-1/events')) {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
        sessionUpdate(1, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'qwen0 says hi' } })
        if (!permissionMode) {
          sessionUpdate(2, { sessionUpdate: 'tool_call', title: 'Read', status: 'started' })
          if (state.toolResult !== undefined) {
            sessionUpdate(2.5, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: state.toolResult } })
          }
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
        state.permissionCalls = (state.permissionCalls ?? 0) + 1
        writeAfterPermission?.()
        return json(response, {})
      }
      if (request.method === 'POST' && url === '/session/qwen-session-1/cancel') {
        state.cancelCalls += 1
        return json(response, {}, 204)
      }
      if (request.method === 'POST' && url === '/session/qwen-session-1/load') return json(response, {})
      if (request.method === 'DELETE' && url === '/session/qwen-session-1') {
        state.disposeCalls = (state.disposeCalls ?? 0) + 1
        if ((state.disposeFailures ?? 0) > 0) {
          state.disposeFailures = (state.disposeFailures ?? 0) - 1
          return json(response, { error: 'Session "qwen-session-1" is being archived or unarchived; retry later.' }, 500)
        }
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

async function startSidecar(daemon: QwenDaemonHarness): Promise<{ sidecar: QwenCode0RuntimeSidecar; client: RuntimeHttpClient; endpoint: string }> {
  const sidecar = new QwenCode0RuntimeSidecar({ baseUrl: daemon.baseUrl, adapterVersion: '0.0.0-test' })
  cleanup.push(async () => sidecar.close())
  const started = await sidecar.start('127.0.0.1', 0)
  return { sidecar, endpoint: started.endpoint, client: new RuntimeHttpClient({ baseUrl: started.endpoint }) }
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

  it('also accepts legacy direct session_update payloads', async () => {
    const daemon = await startQwenDaemon(false, false, false, false)
    const { client } = await startSidecar(daemon)
    const session = await client.createSession({ sessionKey: 'topic-qwen-legacy', workspace: { key: 'workspace', path: daemon.dir } })
    const events: AgentEvent[] = []
    for await (const line of client.prompt(session.sessionId, { promptId: 'she-prompt-legacy', text: 'inspect' })) {
      if (line.type === 'event') events.push(line.event)
    }
    expect(events).toContainEqual({ kind: 'text-delta', text: 'qwen0 says hi' })
  })

  it('maps permission_request to a structured permission event and sends the selected option', async () => {
    const daemon = await startQwenDaemon(true)
    const { client } = await startSidecar(daemon)
    const session = await client.createSession({ sessionKey: 'topic-permission', workspace: { key: 'workspace', path: daemon.dir } })
    const events: AgentEvent[] = []
    for await (const line of client.prompt(session.sessionId, { promptId: 'she-prompt-permission', text: 'run' })) {
      if (line.type !== 'event') continue
      events.push(line.event)
      if (line.event.kind === 'permission-request') {
        await client.replyInteraction(session.sessionId, line.event.requestId, { answer: { optionId: 'allow-once' } })
        await client.replyInteraction(session.sessionId, line.event.requestId, { answer: { optionId: 'allow-once' } })
        await expect(client.replyInteraction(session.sessionId, line.event.requestId, {
          answer: { optionId: 'reject-once' },
        })).rejects.toThrow()
      }
    }
    const permission = events.find(event => event.kind === 'permission-request')
    expect(permission).toMatchObject({
      kind: 'permission-request',
      requestId: 'permission-1',
      toolName: 'Bash',
      toolKind: 'execute',
      runtimeId: 'qwen-code-0',
      action: { kind: 'shell', toolName: 'Bash' },
      options: [
        { optionId: 'allow-once', effect: 'approve', scope: 'once', label: 'Allow once' },
        { optionId: 'reject-once', effect: 'reject', scope: 'once', label: 'Reject' },
      ],
    })
    expect(events.some(event => event.kind === 'interaction-request')).toBe(false)
    expect(daemon.state.permissionBody).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
    expect(daemon.state.permissionCalls).toBe(1)
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
  })

  it('registers a local MCP server and routes team tool calls to the SHE host', async () => {
    const daemon = await startQwenDaemon(false, true)
    const { endpoint } = await startSidecar(daemon)
    let handlerCalled = false
    const adapter = new RuntimeHttpAdapter({
      baseUrl: endpoint,
      agentId: 'sandbox:a:qwen-code-0',
      hostTools: {
        enabled: true,
        handleToolRequest: async request => {
          handlerCalled = true
          expect(request.toolName).toBe('team_context')
          return { teamId: 'team-qwen0' }
        },
      },
    })
    const session = await adapter.createSession({ adapterId: 'qwen-code-0', sessionKey: 'topic-mcp', workspace: { key: 'workspace', path: daemon.dir } })
    const events: AgentEvent[] = []
    for await (const envelope of adapter.prompt({ promptId: 'prompt-mcp', sessionId: session.sessionId, text: 'use team tool', metadata: { taskId: 'task-qwen' } })) {
      events.push(envelope.event)
    }
    expect(daemon.state.mcpConfig).toMatchObject({
      name: 'she_team',
      config: {
        httpUrl: expect.stringMatching(/\/mcp\?token=/),
      },
    })
    expect(handlerCalled).toBe(true)
    expect(daemon.state.toolResult).toContain('team-qwen0')
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
  })

  it('does not advertise Team tools when Qwen MCP registration fails', async () => {
    const daemon = await startQwenDaemon(false, false, true)
    const { client } = await startSidecar(daemon)
    const capabilities = await client.capabilities()
    expect(capabilities.capabilities).not.toContain('tools.host-mediated')
    const health = await client.health()
    expect(health.ok).toBe(true)
    expect(health.detail).toContain('Team MCP registration failed')
  })

  it('passes the shared conformance runner', async () => {
    const daemon = await startQwenDaemon()
    const backend = new QwenCode0DaemonBackend({ baseUrl: daemon.baseUrl })
    const report = await runRuntimeConformance(backend, { promptProbe: true })
    expect(report.ok).toBe(true)
  })
  it('applies the requested model through the Qwen session model endpoint', async () => {
    const daemon = await startQwenDaemon()
    const { client } = await startSidecar(daemon)
    await client.createSession({
      sessionKey: 'topic-model',
      workspace: { key: 'workspace', path: daemon.dir },
      model: { providerId: 'qwen', modelId: 'qwen3-coder' },
    })
    expect(daemon.state.modelBody).toEqual({ modelId: 'qwen3-coder', providerId: 'qwen' })
  })

  it('applies a model override immediately before a prompt turn', async () => {
    const daemon = await startQwenDaemon()
    const { client } = await startSidecar(daemon)
    const session = await client.createSession({ sessionKey: 'topic-model-turn', workspace: { key: 'workspace', path: daemon.dir } })
    daemon.state.modelBody = undefined
    for await (const _line of client.prompt(session.sessionId, {
      promptId: 'model-turn',
      text: 'switch model',
      model: { providerId: 'qwen', modelId: 'qwen3-coder' },
    })) { /* consume */ }
    expect(daemon.state.modelBody).toEqual({ modelId: 'qwen3-coder', providerId: 'qwen' })
  })

  it('retries dispose while the Qwen daemon is archiving a session', async () => {
    const daemon = await startQwenDaemon()
    daemon.state.disposeFailures = 2
    const backend = new QwenCode0DaemonBackend({ baseUrl: daemon.baseUrl })
    const session = await backend.createSession({ sessionKey: 'topic-dispose', workspace: { key: 'workspace', path: daemon.dir } })
    await backend.disposeSession(session.sessionId)
    expect(daemon.state.disposeCalls).toBe(3)
  })

  it('restores sidecar session metadata after a process restart', async () => {
    const daemon = await startQwenDaemon()
    const sessionStatePath = join(daemon.dir, 'qwen-sidecar-sessions.json')
    const first = new QwenCode0DaemonBackend({ baseUrl: daemon.baseUrl, sessionStatePath })
    const created = await first.createSession({ sessionKey: 'topic-resume', workspace: { key: 'workspace', path: daemon.dir } })
    await first.close()

    const restarted = new QwenCode0DaemonBackend({ baseUrl: daemon.baseUrl, sessionStatePath })
    try {
      await expect(restarted.resumeSession(created.sessionId)).resolves.toMatchObject({
        sessionId: created.sessionId,
        sessionKey: 'topic-resume',
        workspace: { key: 'workspace', path: daemon.dir },
      })
    } finally {
      await restarted.close()
    }
  })

})
