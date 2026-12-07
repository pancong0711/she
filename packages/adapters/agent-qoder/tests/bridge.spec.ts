import { afterEach, describe, expect, it } from 'vitest'
import { QoderAgentAdapter, QoderBridgeClient, QoderBridgeServer } from '../src/index.js'
import type { QoderSdkQuery, QoderSdkQueryFn } from '../src/sdk.js'

const servers: QoderBridgeServer[] = []

function fakeQuery(): QoderSdkQueryFn {
  return (): QoderSdkQuery => {
    const iterator = (async function* (): AsyncGenerator<unknown> {
      yield { type: 'system', subtype: 'init', session_id: 'qoder-session-1' }
      yield {
        type: 'assistant',
        session_id: 'qoder-session-1',
        message: {
          id: 'msg-1',
          content: [
            { type: 'thinking', thinking: 'checking' },
            { type: 'text', text: 'hello from qoder' },
            { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
          ],
        },
      }
      yield {
        type: 'user',
        session_id: 'qoder-session-1',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }],
        },
      }
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'qoder-session-1',
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      }
    })()
    return Object.assign(iterator, { interrupt: async () => undefined })
  }
}

async function startBridge(queryFn: QoderSdkQueryFn = fakeQuery(), enableInteractivePermissions = false): Promise<{ server: QoderBridgeServer; baseUrl: string }> {
  const server = new QoderBridgeServer({ queryFn, now: () => 123, enableInteractivePermissions })
  servers.push(server)
  const started = await server.start('127.0.0.1', 0)
  return { server, baseUrl: started.endpoint }
}

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close()
})

describe('Qoder bridge', () => {
  it('serves health and streams raw SDK messages as NDJSON', async () => {
    const { baseUrl } = await startBridge()
    const client = new QoderBridgeClient({ baseUrl })
    const health = await client.health()
    expect(health).toMatchObject({ ok: true, bridgeVersion: '0.1.0' })
    const session = await client.createSession({ sessionId: 'sess-1', sessionKey: 'topic-1', workspacePath: '/workspace' })
    expect(session).toMatchObject({ sessionId: 'sess-1', status: 'ready' })
    const events = []
    for await (const event of client.prompt('sess-1', { promptId: 'p1', text: 'inspect' })) events.push(event)
    expect(events[0]).toMatchObject({ type: 'sdk' })
    expect(events.at(-1)).toEqual({ type: 'bridge-end' })
    expect(events.some(event => event.type === 'sdk' && (event.message as { type?: unknown }).type === 'result')).toBe(true)
    expect(await client.listSessions()).toHaveLength(1)
    const messages = await client.getMessages('sess-1')
    expect(messages.messages.length).toBeGreaterThan(0)
    expect(messages.lastSequence).toBe(messages.messages.at(-1)?.sequence)
    expect(await client.listModels()).toEqual({ models: [], source: 'unsupported' })
  })

  it('maps SDK messages into SHE events through the adapter', async () => {
    const { baseUrl } = await startBridge()
    const adapter = new QoderAgentAdapter({ baseUrl })
    const session = await adapter.createSession({
      adapterId: 'qoder',
      sessionKey: 'topic-1',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    const events = []
    for await (const envelope of adapter.prompt({ promptId: 'p1', sessionId: session.sessionId, text: 'inspect' })) {
      events.push(envelope.event)
    }
    expect(events).toEqual([
      { kind: 'reasoning-delta', text: 'checking' },
      { kind: 'text-delta', text: 'hello from qoder' },
      { kind: 'tool-call', toolName: 'Read', status: 'started' },
      { kind: 'tool-call', toolName: 'Read', status: 'completed' },
      { kind: 'usage', inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      { kind: 'turn-end', reason: 'completed' },
    ])
    expect(await adapter.health()).toMatchObject({ ok: true, version: '0.1.0' })
  })

  it('bridges SDK permission callbacks through interaction requests and replies', async () => {
    const interactiveQuery: QoderSdkQueryFn = ({ options }) => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        const canUseTool = options.canUseTool as (
          toolName: string,
          input: Record<string, unknown>,
          options: Record<string, unknown>,
        ) => Promise<{ behavior: string }>
        const permission = await canUseTool('Bash', { command: 'ls' }, {
          toolUseID: 'tool-1',
          signal: new AbortController().signal,
          title: 'Run a command',
        })
        yield {
          type: 'assistant',
          session_id: 'qoder-permission',
          message: { id: 'msg-permission', content: [{ type: 'text', text: permission.behavior }] },
        }
        yield { type: 'result', subtype: 'success', session_id: 'qoder-permission' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined })
    }
    const { baseUrl } = await startBridge(interactiveQuery, true)
    const client = new QoderBridgeClient({ baseUrl })
    await client.createSession({ sessionId: 'sess-permission', workspacePath: '/workspace' })
    const seen: string[] = []
    for await (const event of client.prompt('sess-permission', { promptId: 'p1', text: 'run ls' })) {
      seen.push(event.type)
      if (event.type === 'permission-request') {
        expect(event.toolName).toBe('Bash')
        await client.replyInteraction('sess-permission', event.interactionId, { decision: 'allow' })
      }
    }
    expect(seen).toContain('permission-request')
    const messages = await client.getMessages('sess-permission')
    const assistant = messages.messages.find(item => (item.message as { type?: unknown }).type === 'assistant')
    expect(JSON.stringify(assistant?.message)).toContain('allow')
  })

  it('round-trips host-mediated Team MCP tool requests over the prompt stream', async () => {
    let requestTool: (() => Promise<unknown>) | undefined
    const toolQuery: QoderSdkQueryFn = () => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        const result = await requestTool!()
        yield {
          type: 'assistant',
          session_id: 'qoder-tools',
          message: { id: 'msg-tools', content: [{ type: 'text', text: JSON.stringify(result) }] },
        }
        yield { type: 'result', subtype: 'success', session_id: 'qoder-tools' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined })
    }
    const server = new QoderBridgeServer({
      queryFn: toolQuery,
      now: () => 123,
      createTeamToolServer: async context => {
        requestTool = async () => await context.requestTool('team_context', {})
        return { server: { fake: true }, toolNames: ['mcp__she_team__team_context'] }
      },
    })
    servers.push(server)
    const started = await server.start('127.0.0.1', 0)
    const client = new QoderBridgeClient({ baseUrl: started.endpoint })
    await client.createSession({ sessionId: 'sess-tools', workspacePath: '/workspace', teamTools: true })
    const seen: string[] = []
    for await (const event of client.prompt('sess-tools', { promptId: 'p1', text: 'use team tool' })) {
      seen.push(event.type)
      if (event.type === 'tool-request') {
        expect(event.toolName).toBe('team_context')
        await client.replyToolRequest('sess-tools', event.requestId, {
          ok: true,
          result: { self: { agentId: 'sandbox:a:qoder' } },
        })
      }
    }
    expect(seen).toContain('tool-request')
    const messages = await client.getMessages('sess-tools')
    expect(JSON.stringify(messages.messages)).toContain('sandbox:a:qoder')
  })

  it('invokes the host tool handler from the adapter with task and topic context', async () => {
    let requestTool: (() => Promise<unknown>) | undefined
    const toolQuery: QoderSdkQueryFn = () => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        const result = await requestTool!()
        yield {
          type: 'assistant',
          session_id: 'qoder-adapter-tools',
          message: { id: 'msg-adapter-tools', content: [{ type: 'text', text: JSON.stringify(result) }] },
        }
        yield { type: 'result', subtype: 'success', session_id: 'qoder-adapter-tools' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined })
    }
    const server = new QoderBridgeServer({
      queryFn: toolQuery,
      now: () => 123,
      createTeamToolServer: async context => {
        requestTool = async () => await context.requestTool('team_list_members', {})
        return { server: { fake: true }, toolNames: ['mcp__she_team__team_list_members'] }
      },
    })
    servers.push(server)
    const started = await server.start('127.0.0.1', 0)
    let captured: Record<string, unknown> | undefined
    const adapter = new QoderAgentAdapter({
      baseUrl: started.endpoint,
      agentId: 'sandbox:a:qoder',
      hostTools: {
        enabled: true,
        handleToolRequest: async (request, context) => {
          captured = { request, context }
          return { teamId: 'team-1', members: [] }
        },
      },
    })
    const session = await adapter.createSession({
      adapterId: 'qoder', sessionKey: 'topic-1', workspace: { key: 'workspace', path: '/workspace' },
    })
    const events = []
    for await (const envelope of adapter.prompt({
      promptId: 'task-1', sessionId: session.sessionId, text: 'list team',
      metadata: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'session-she-1' },
    })) events.push(envelope.event)
    expect(captured).toMatchObject({
      request: { toolName: 'team_list_members' },
      context: { agentId: 'sandbox:a:qoder', taskId: 'task-1', topicId: 'topic-1', sessionId: 'session-she-1' },
    })
    expect(events).toContainEqual(expect.objectContaining({ kind: 'text-delta', text: expect.stringContaining('team-1') }))
  })

  it('rejects concurrent prompts on the same session', async () => {
    const slowQuery: QoderSdkQueryFn = () => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        yield { type: 'system', subtype: 'init', session_id: 'slow-session' }
        await new Promise(resolve => setTimeout(resolve, 200))
        yield { type: 'result', subtype: 'success', session_id: 'slow-session' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined })
    }
    const { baseUrl } = await startBridge(slowQuery)
    const client = new QoderBridgeClient({ baseUrl })
    await client.createSession({ sessionId: 'sess-2', workspacePath: '/workspace' })
    const first = client.prompt('sess-2', { promptId: 'p1', text: 'one' })
    await first.next()
    const iterator = client.prompt('sess-2', { promptId: 'p2', text: 'two' })
    await expect(iterator.next()).rejects.toThrow(/active prompt/)
  })
})
