import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeHttpAdapter, RuntimeHttpClient, runRuntimeConformance } from '@she/agent-runtime'
import type { AgentEvent } from '@she/protocol'
import {
  OpenCodeAgentAdapter,
  OpenCodeHttpBackend,
  OpenCodeRuntimeSidecar,
  type OpenCodeClientMcpConnection,
  type OpenCodeClientMcpTool,
} from '../src/index.js'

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

async function startOpenCode(handler: (request: IncomingMessage, response: ServerResponse, body: string) => void | Promise<void>): Promise<string> {
  const server = createServer((request, response) => {
    void readBody(request).then(body => handler(request, response, body)).catch(error => json(response, { error: String(error) }, 500))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  cleanup.push(async () => {
    server.close()
    await once(server, 'close').catch(() => undefined)
  })
  return `http://127.0.0.1:${address.port}`
}

async function startSidecar(baseUrl: string, createClientMcp: (options: Parameters<NonNullable<ConstructorParameters<typeof OpenCodeHttpBackend>[0]['createClientMcp']>>[0]) => Promise<OpenCodeClientMcpConnection>): Promise<{ sidecar: OpenCodeRuntimeSidecar; client: RuntimeHttpClient; endpoint: string }> {
  const sidecar = new OpenCodeRuntimeSidecar({
    baseUrl,
    username: 'opencode',
    credential: 'pw',
    pollIntervalMs: 1,
    promptTimeoutMs: 2_000,
    teamMcpMode: 'client',
    createClientMcp,
  })
  cleanup.push(async () => sidecar.close())
  const started = await sidecar.start('127.0.0.1', 0)
  return { sidecar, endpoint: started.endpoint, client: new RuntimeHttpClient({ baseUrl: started.endpoint }) }
}

function fakeClientMcp(captured: { tools?: readonly OpenCodeClientMcpTool[] }): (options: { tools: readonly OpenCodeClientMcpTool[] }) => Promise<OpenCodeClientMcpConnection> {
  return async options => {
    captured.tools = options.tools
    return { close: async () => undefined }
  }
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('OpenCode runtime sidecar on SHE Agent Runtime Protocol v1', () => {
  it('maps OpenCode async prompt polling and forms through the shared sidecar', async () => {
    let prompted = false
    let formReplies = 0
    const dir = await mkdtemp(join(tmpdir(), 'she-opencode-sidecar-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const baseUrl = await startOpenCode((request, response, body) => {
      if (request.url === '/api/info') return json(response, { version: '2.4.2' })
      if (request.url === '/api/session' && request.method === 'POST') return json(response, { data: { id: 'ses-1' } })
      if (request.url === '/api/session/ses-1/prompt') {
        prompted = true
        return json(response, { data: { id: 'msg-user' } })
      }
      if (request.url === '/api/session/active') return json(response, { data: {} })
      if (request.url?.startsWith('/api/session/ses-1/form/')) {
        formReplies += 1
        return json(response, { ok: true })
      }
      if (request.url === '/api/session/ses-1/form') {
        return json(response, { data: [{ id: 'form-1', title: 'Continue?', fields: [{ key: 'ok', title: 'OK', type: 'text' }] }] })
      }
      if (request.url?.startsWith('/api/session/ses-1/message')) {
        return json(response, { data: [{ id: 'msg-assistant', type: 'assistant', content: [{ type: 'text', text: 'opencode done' }] }, { id: 'msg-user', type: 'user', text: 'go' }] })
      }
      if (request.url === '/api/session/ses-1') return json(response, { data: { id: 'ses-1', ...(prompted ? { outcome: 'succeeded' } : {}) } })
      if (request.url === '/api/model') return json(response, { data: [{ providerID: 'qwen', modelID: 'qwen3-coder' }] })
      return json(response, { message: 'not found' }, 404)
    })
    const captured: { tools?: readonly OpenCodeClientMcpTool[] } = {}
    const { client } = await startSidecar(baseUrl, fakeClientMcp(captured))
    await expect(client.health()).resolves.toMatchObject({ ok: true, adapterId: 'opencode', version: '2.4.2' })
    await expect(client.capabilities()).resolves.toMatchObject({ capabilities: expect.arrayContaining(['tools.host-mediated', 'interaction.question']) })
    const session = await client.createSession({ sessionKey: 'topic-1', workspace: { key: 'workspace', path: dir } })
    const events: AgentEvent[] = []
    for await (const line of client.prompt(session.sessionId, { promptId: 'prompt-1', text: 'go' })) {
      if (line.type !== 'event') continue
      events.push(line.event)
      if (line.event.kind === 'interaction-request') {
        await client.replyInteraction(session.sessionId, line.event.interactionId, { answer: { ok: 'yes' } })
      }
    }
    expect(captured.tools?.map(tool => tool.name)).toContain('team_context')
    expect(formReplies).toBe(1)
    expect(events).toContainEqual(expect.objectContaining({ kind: 'text-delta', text: 'opencode done' }))
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
  })

  it('routes OpenCode client-MCP tool calls to the SHE host through RuntimeHttpAdapter', async () => {
    let toolText = ''
    let prompted = false
    const dir = await mkdtemp(join(tmpdir(), 'she-opencode-mcp-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const baseUrl = await startOpenCode(async (request, response) => {
      if (request.url === '/api/info') return json(response, { version: '2.4.2' })
      if (request.url === '/api/session' && request.method === 'POST') return json(response, { data: { id: 'ses-tools' } })
      if (request.url === '/api/session/ses-tools/prompt') {
        prompted = true
        const tool = captured.tools?.find(item => item.name === 'team_context')
        const result = await tool!.handler({}, { sessionID: 'ses-tools' })
        toolText = result.content[0]?.type === 'text' ? result.content[0].text : ''
        return json(response, { data: { id: 'msg-user' } })
      }
      if (request.url === '/api/session/active') return json(response, { data: {} })
      if (request.url?.startsWith('/api/session/ses-tools/form')) return json(response, { data: [] })
      if (request.url?.startsWith('/api/session/ses-tools/message')) return json(response, { data: [{ id: 'msg-assistant', type: 'assistant', content: [{ type: 'text', text: toolText }] }, { id: 'msg-user', type: 'user', text: 'go' }] })
      if (request.url === '/api/session/ses-tools') return json(response, { data: { id: 'ses-tools', ...(prompted ? { outcome: 'succeeded' } : {}) } })
      return json(response, { message: 'not found' }, 404)
    })
    const captured: { tools?: readonly OpenCodeClientMcpTool[] } = {}
    const { endpoint } = await startSidecar(baseUrl, fakeClientMcp(captured))
    let handlerCalled = false
    const adapter = new RuntimeHttpAdapter({
      baseUrl: endpoint,
      agentId: 'sandbox:a:opencode',
      hostTools: {
        enabled: true,
        handleToolRequest: async (request, context) => {
          handlerCalled = true
          expect(request.toolName).toBe('team_context')
          expect(context.sessionId).toBe('ses-tools')
          return { teamId: 'team-opencode' }
        },
      },
    })
    const session = await adapter.createSession({ adapterId: 'opencode', sessionKey: 'topic-tools', workspace: { key: 'workspace', path: dir } })
    const events: AgentEvent[] = []
    for await (const envelope of adapter.prompt({ promptId: 'prompt-tools', sessionId: session.sessionId, text: 'use team tool' })) events.push(envelope.event)
    expect(handlerCalled).toBe(true)
    expect(toolText).toContain('team-opencode')
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
  })

  it('also exposes host-mediated team MCP tools through the direct OpenCode AgentAdapter', async () => {
    let toolText = ''
    let prompted = false
    const dir = await mkdtemp(join(tmpdir(), 'she-opencode-direct-mcp-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const baseUrl = await startOpenCode(async (request, response) => {
      if (request.url === '/api/session' && request.method === 'POST') return json(response, { data: { id: 'ses-direct' } })
      if (request.url === '/api/session/ses-direct/prompt') {
        prompted = true
        const tool = captured.tools?.find(item => item.name === 'team_context')
        const result = await tool!.handler({}, { sessionID: 'ses-direct' })
        toolText = result.content[0]?.type === 'text' ? result.content[0].text : ''
        return json(response, { data: { id: 'msg-user' } })
      }
      if (request.url === '/api/session/active') return json(response, { data: {} })
      if (request.url?.startsWith('/api/session/ses-direct/form')) return json(response, { data: [] })
      if (request.url?.startsWith('/api/session/ses-direct/message')) return json(response, { data: [{ id: 'msg-assistant', type: 'assistant', content: [{ type: 'text', text: toolText }] }, { id: 'msg-user', type: 'user', text: 'go' }] })
      if (request.url === '/api/session/ses-direct') return json(response, { data: { id: 'ses-direct', ...(prompted ? { outcome: 'succeeded' } : {}) } })
      return json(response, { message: 'not found' }, 404)
    })
    const captured: { tools?: readonly OpenCodeClientMcpTool[] } = {}
    let handlerCalled = false
    const adapter = new OpenCodeAgentAdapter({
      baseUrl,
      username: 'opencode',
      credential: 'pw',
      pollIntervalMs: 1,
      agentId: 'sandbox:a:opencode',
      hostTools: {
        enabled: true,
        handleToolRequest: async (request, context) => {
          handlerCalled = true
          expect(request.toolName).toBe('team_context')
          expect(context.taskId).toBe('task-direct')
          return { teamId: 'direct-team' }
        },
      },
      createClientMcp: fakeClientMcp(captured),
    })
    const session = await adapter.createSession({ adapterId: 'opencode', sessionKey: 'topic-direct', workspace: { key: 'workspace', path: dir } })
    const events: AgentEvent[] = []
    for await (const envelope of adapter.prompt({
      promptId: 'prompt-direct', sessionId: session.sessionId, text: 'use tool', metadata: { taskId: 'task-direct', topicId: 'topic-direct' },
    })) events.push(envelope.event)
    expect(handlerCalled).toBe(true)
    expect(toolText).toContain('direct-team')
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
  })

  it('registers the local Team MCP server as an OpenCode remote MCP before session creation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-opencode-remote-mcp-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    let registration: Record<string, unknown> | undefined
    const baseUrl = await startOpenCode((request, response, body) => {
      if (request.url?.startsWith('/api/experimental/mcp/she_team') === true && request.method === 'PUT') {
        registration = JSON.parse(body)
        response.writeHead(204)
        response.end()
        return
      }
      if (request.url === '/api/session' && request.method === 'POST') return json(response, { data: { id: 'ses-remote-mcp' } })
      return json(response, { message: 'not found' }, 404)
    })
    const sidecar = new OpenCodeRuntimeSidecar({
      baseUrl,
      username: 'opencode',
      credential: 'pw',
      pollIntervalMs: 1,
      promptTimeoutMs: 2_000,
    })
    cleanup.push(async () => sidecar.close())
    const started = await sidecar.start('127.0.0.1', 0)
    const client = new RuntimeHttpClient({ baseUrl: started.endpoint })
    await client.createSession({ sessionKey: 'topic-remote-mcp', workspace: { key: 'workspace', path: dir } })
    expect(registration).toMatchObject({
      config: {
        type: 'remote',
        url: expect.stringContaining('/mcp'),
        codemode: false,
        headers: { authorization: expect.stringMatching(/^Bearer /) },
      },
    })
  })

  it('passes the shared conformance runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-opencode-conformance-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const baseUrl = await startOpenCode((request, response) => {
      if (request.url === '/api/info') return json(response, { version: '2.4.2' })
      if (request.url === '/api/session' && request.method === 'POST') return json(response, { data: { id: 'ses-conformance' } })
      if (request.url === '/api/session/active') return json(response, { data: {} })
      if (request.url?.startsWith('/api/session/ses-conformance/form')) return json(response, { data: [] })
      if (request.url?.startsWith('/api/session/ses-conformance/message')) return json(response, { data: [{ id: 'msg-assistant', type: 'assistant', content: [{ type: 'text', text: 'ok' }] }, { id: 'msg-user', type: 'user', text: 'probe' }] })
      if (request.url === '/api/session/ses-conformance/prompt') return json(response, { data: { id: 'msg-user' } })
      if (request.url === '/api/session/ses-conformance/interrupt') return json(response, { interrupted: true })
      if (request.url === '/api/session/ses-conformance') return json(response, { data: { id: 'ses-conformance', outcome: 'succeeded' } })
      return json(response, { message: 'not found' }, 404)
    })
    const backend = new OpenCodeHttpBackend({
      baseUrl,
      username: 'opencode',
      credential: 'pw',
      pollIntervalMs: 1,
      createClientMcp: async () => ({ close: async () => undefined }),
    })
    const report = await runRuntimeConformance(backend, { promptProbe: true })
    expect(report.ok).toBe(true)
    void dir
  })
  it('switches model through the OpenCode session model endpoint before prompting', async () => {
    let modelBody: unknown
    let prompted = false
    const dir = await mkdtemp(join(tmpdir(), 'she-opencode-model-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const baseUrl = await startOpenCode((request, response, body) => {
      if (request.url === '/api/session' && request.method === 'POST') return json(response, { data: { id: 'ses-model' } })
      if (request.url === '/api/session/ses-model/model' && request.method === 'POST') {
        modelBody = JSON.parse(body)
        response.writeHead(204)
        response.end()
        return
      }
      if (request.url === '/api/session/ses-model/prompt') {
        prompted = true
        return json(response, { data: { id: 'msg-user' } })
      }
      if (request.url === '/api/session/active') return json(response, { data: {} })
      if (request.url?.startsWith('/api/session/ses-model/form')) return json(response, { data: [] })
      if (request.url?.startsWith('/api/session/ses-model/message')) return json(response, { data: [{ id: 'msg-assistant', type: 'assistant', content: [{ type: 'text', text: 'model switched' }] }, { id: 'msg-user', type: 'user', text: 'go' }] })
      if (request.url === '/api/session/ses-model') return json(response, { data: { id: 'ses-model', ...(prompted ? { outcome: 'succeeded' } : {}) } })
      return json(response, { message: 'not found' }, 404)
    })
    const captured: { tools?: readonly OpenCodeClientMcpTool[] } = {}
    const { client } = await startSidecar(baseUrl, fakeClientMcp(captured))
    const session = await client.createSession({ sessionKey: 'topic-model', workspace: { key: 'workspace', path: dir } })
    for await (const _line of client.prompt(session.sessionId, {
      promptId: 'model-switch',
      text: 'switch',
      model: { providerId: 'qwen', modelId: 'qwen3-coder' },
    })) { /* consume */ }
    expect(modelBody).toEqual({ model: { providerID: 'qwen', id: 'qwen3-coder' } })
  })

  it('restores sidecar session metadata after a process restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-opencode-resume-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const baseUrl = await startOpenCode((request, response) => {
      if (request.url === '/api/session' && request.method === 'POST') return json(response, { data: { id: 'ses-resume' } })
      if (request.url === '/api/session/ses-resume' && request.method === 'GET') return json(response, { data: { id: 'ses-resume' } })
      return json(response, { message: 'not found' }, 404)
    })
    const sessionStatePath = join(dir, 'sidecar-sessions.json')
    const first = new OpenCodeHttpBackend({ baseUrl, username: 'opencode', credential: 'pw', sessionStatePath, enableTeamTools: false })
    const created = await first.createSession({ sessionKey: 'topic-resume', workspace: { key: 'workspace', path: dir } })
    await first.close()

    const restarted = new OpenCodeHttpBackend({ baseUrl, username: 'opencode', credential: 'pw', sessionStatePath, enableTeamTools: false })
    try {
      await expect(restarted.resumeSession(created.sessionId)).resolves.toMatchObject({
        sessionId: created.sessionId,
        sessionKey: 'topic-resume',
        workspace: { key: 'workspace', path: dir },
      })
    } finally {
      await restarted.close()
    }
  })

})
