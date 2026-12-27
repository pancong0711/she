import { afterEach, describe, expect, it } from 'vitest'
import { QoderAgentAdapter, QoderBridgeClient, QoderBridgeServer, createQoderTeamToolServer } from '../src/index.js'
import type { QoderBridgeTeamToolFactory } from '../src/server.js'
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

async function startBridge(
  queryFn: QoderSdkQueryFn = fakeQuery(),
  enableInteractivePermissions = false,
  createTeamToolServer?: QoderBridgeTeamToolFactory,
): Promise<{ server: QoderBridgeServer; baseUrl: string }> {
  const server = new QoderBridgeServer({
    queryFn,
    now: () => 123,
    enableInteractivePermissions,
    ...(createTeamToolServer === undefined ? {} : { createTeamToolServer }),
  })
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
      expect.objectContaining({ kind: 'tool-call', toolName: 'Read', status: 'started' }),
      expect.objectContaining({ kind: 'tool-call', toolName: 'Read', status: 'completed' }),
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
  it('bridges host-mediated Team MCP tool requests and replies', async () => {
    let invokeTool: ((name: string, input: Record<string, unknown>) => Promise<unknown>) | undefined
    const createTeamToolServer: QoderBridgeTeamToolFactory = async context => {
      invokeTool = async (name, input) => await context.requestTool(name as never, input)
      return { server: { name: 'fake-team-server' }, toolNames: ['mcp__she_team__team_context'] }
    }
    const queryFn: QoderSdkQueryFn = ({ options }) => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        expect(options.mcpServers).toMatchObject({ she_team: { name: 'fake-team-server' } })
        expect(options.allowedTools).toContain('mcp__she_team__team_context')
        const result = await invokeTool!('team_context', {})
        yield {
          type: 'assistant',
          session_id: 'qoder-team',
          message: { id: 'msg-team', content: [{ type: 'text', text: JSON.stringify(result) }] },
        }
        yield { type: 'result', subtype: 'success', session_id: 'qoder-team' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined })
    }
    const { baseUrl } = await startBridge(queryFn, false, createTeamToolServer)
    const client = new QoderBridgeClient({ baseUrl })
    await client.createSession({ sessionId: 'sess-team', workspacePath: '/workspace', teamTools: true })
    const events = []
    for await (const event of client.prompt('sess-team', { promptId: 'p-team', text: 'use team tools' })) {
      events.push(event)
      if (event.type === 'tool-request') {
        expect(event).toMatchObject({ toolName: 'team_context', input: {} })
        await client.replyToolRequest('sess-team', event.requestId, {
          ok: true,
          result: { self: { agentId: 'worker-a', role: 'worker' }, teams: [] },
        })
      }
    }
    expect(events.some(event => event.type === 'tool-request')).toBe(true)
    const assistant = events.find(event => event.type === 'sdk' && (event.message as { type?: unknown }).type === 'assistant')
    expect(JSON.stringify(assistant)).toContain('worker-a')
  })

  it('lets the Qoder adapter execute Team tools through a host callback', async () => {
    let invokeTool: ((name: string, input: Record<string, unknown>) => Promise<unknown>) | undefined
    const createTeamToolServer: QoderBridgeTeamToolFactory = async context => {
      invokeTool = async (name, input) => await context.requestTool(name as never, input)
      return { server: { name: 'fake-team-server' }, toolNames: ['mcp__she_team__team_send_message'] }
    }
    const queryFn: QoderSdkQueryFn = () => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        const result = await invokeTool!('team_send_message', { text: 'hello' })
        yield {
          type: 'assistant',
          session_id: 'qoder-adapter-team',
          message: { id: 'msg-adapter-team', content: [{ type: 'text', text: JSON.stringify(result) }] },
        }
        yield { type: 'result', subtype: 'success', session_id: 'qoder-adapter-team' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined })
    }
    const { baseUrl } = await startBridge(queryFn, false, createTeamToolServer)
    const calls: unknown[] = []
    const adapter = new QoderAgentAdapter({
      baseUrl,
      agentId: 'worker-a',
      hostTools: {
        enabled: true,
        handleToolRequest: async (request, context) => {
          calls.push({ request, context })
          return { messages: [{ id: 'comm-tool-1' }], skipped: [] }
        },
      },
    })
    const session = await adapter.createSession({
      adapterId: 'qoder',
      sessionKey: 'topic-team',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    const events = []
    for await (const envelope of adapter.prompt({
      promptId: 'p-team-adapter',
      sessionId: session.sessionId,
      text: 'send',
      metadata: { agentSessionId: 'she-session-1', taskId: 'task-1', topicId: 'topic-team' },
    })) {
      events.push(envelope.event)
    }
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      request: { toolName: 'team_send_message' },
      context: {
        agentId: 'worker-a',
        sessionId: 'she-session-1',
        promptId: 'p-team-adapter',
        taskId: 'task-1',
        topicId: 'topic-team',
      },
    })
    expect(events.some(event => event.kind === 'text-delta' && event.text.includes('comm-tool-1'))).toBe(true)
  })

  it('defines the SHE Team MCP tools with host-mediated execution', async () => {
    const definitions: Array<{ name: string; handler: (input: Record<string, unknown>) => Promise<unknown> }> = []
    const descriptions = new Map<string, string>()
    const schemas = new Map<string, Record<string, unknown>>()
    const sdk = {
      query: () => { throw new Error('not used') },
      tool: (name: string, description: string, schema: Record<string, unknown>, handler: (input: Record<string, unknown>) => Promise<unknown>) => {
        descriptions.set(name, description)
        schemas.set(name, schema)
        const definition = { name, handler }
        definitions.push(definition)
        return definition
      },
      createSdkMcpServer: (options: Record<string, unknown>) => options,
    }
    const requests: Array<{ toolName: string; input: Record<string, unknown> }> = []
    const handle = await createQoderTeamToolServer(sdk as never, {
      requestTool: async (toolName, input) => {
        requests.push({ toolName, input })
        return { messageId: 'comm-1', skipped: [] }
      },
    })
    expect(handle.toolNames).toHaveLength(18)
    expect(definitions.map(item => item.name)).toEqual([
      'team_context',
      'team_list_members',
      'team_send_message',
      'team_shared_workspace',
      'task_publish_artifact',
      'team_list_messages',
      'team_delegate_task',
      'team_escalate_to_coordinator',
      'team_read_result',
      'team_wait_for_task',
      'team_cancel_child_task',
      'team_backup_preview',
      'team_backup_run',
      'team_backup_status',
      'team_restore_request',
      'team_send_federated_message',
      'team_list_pending_approvals',
      'team_decide_permission',
    ])
    expect(schemas.get('team_read_result')).toMatchObject({
      includeActivity: expect.anything(),
      activityLimit: expect.anything(),
    })
    expect(descriptions.get('team_delegate_task')).toContain('only when the user explicitly asks')
    expect(descriptions.get('team_delegate_task')).toContain('never fan out to every Worker')
    expect(descriptions.get('team_delegate_task')).not.toContain('standard first-activation path')
    expect(descriptions.get('team_send_message')).toContain('only for genuinely delegated new work')
    expect(descriptions.get('team_send_message')).not.toContain('To activate a Worker for new work')
    expect(descriptions.get('team_context')).toContain('team_list_members')
    const send = definitions.find(item => item.name === 'team_send_message')
    expect(send).toBeDefined()
    const result = await send!.handler({
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: 'worker-a' },
      kind: 'coordination.notice',
      text: 'hello',
    }) as { content: Array<{ text: string }> }
    const delegate = definitions.find(item => item.name === 'team_delegate_task')
    expect(delegate).toBeDefined()
    await delegate!.handler({
      teamId: 'team-alpha',
      workerAgentId: 'worker-a',
      request: 'implement the change',
    })
    expect(requests).toEqual([
      {
        toolName: 'team_send_message',
        input: {
          teamId: 'team-alpha',
          recipient: { kind: 'agent', agentId: 'worker-a' },
          kind: 'coordination.notice',
          text: 'hello',
        },
      },
      {
        toolName: 'team_delegate_task',
        input: {
          teamId: 'team-alpha',
          workerAgentId: 'worker-a',
          request: 'implement the change',
        },
      },
    ])
    expect(JSON.parse(result.content[0]!.text)).toEqual({ messageId: 'comm-1', skipped: [] })
  })

})
