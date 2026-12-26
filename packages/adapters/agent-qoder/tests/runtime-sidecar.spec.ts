import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeHttpAdapter, RuntimeHttpClient, runRuntimeConformance } from '@she/agent-runtime'
import type { AgentEvent } from '@she/protocol'
import { QoderRuntimeSidecar, QoderSdkBackend } from '../src/index.js'
import type { QoderSdkQueryFn } from '../src/sdk.js'

const sidecars: QoderRuntimeSidecar[] = []

afterEach(async () => {
  while (sidecars.length > 0) await sidecars.pop()?.close()
})

function textQuery(text = 'hello from qoder'): QoderSdkQueryFn {
  return (): ReturnType<QoderSdkQueryFn> => {
    const iterator = (async function* (): AsyncGenerator<unknown> {
      yield { type: 'system', subtype: 'init', session_id: 'qoder-session-1' }
      yield {
        type: 'assistant',
        session_id: 'qoder-session-1',
        message: { id: 'msg-1', content: [{ type: 'text', text }] },
      }
      yield { type: 'result', subtype: 'success', session_id: 'qoder-session-1' }
    })()
    return Object.assign(iterator, { interrupt: async () => undefined })
  }
}

async function start(queryFn: QoderSdkQueryFn, options: { readonly interactive?: boolean; readonly createTeamToolServer?: ConstructorParameters<typeof QoderRuntimeSidecar>[0] extends infer O ? O extends { createTeamToolServer?: infer F } ? F : never : never } = {}): Promise<{ sidecar: QoderRuntimeSidecar; client: RuntimeHttpClient; endpoint: string }> {
  const sidecar = new QoderRuntimeSidecar({
    queryFn,
    adapterVersion: '0.2.0-test',
    enableInteractivePermissions: options.interactive === true,
    enableTeamTools: true,
    ...(options.createTeamToolServer === undefined ? {} : { createTeamToolServer: options.createTeamToolServer }),
  })
  sidecars.push(sidecar)
  const started = await sidecar.start('127.0.0.1', 0)
  return {
    sidecar,
    endpoint: started.endpoint,
    client: new RuntimeHttpClient({ baseUrl: started.endpoint }),
  }
}

describe('Qoder runtime sidecar on SHE Agent Runtime Protocol v1', () => {
  it('serves health, capabilities, session lifecycle and prompt stream through the shared protocol', async () => {
    const { client } = await start(textQuery())
    await expect(client.health()).resolves.toMatchObject({
      ok: true,
      adapterId: 'qoder',
      protocolVersion: 'she-agent-runtime.v1',
      version: '0.2.0-test',
    })
    await expect(client.capabilities()).resolves.toMatchObject({
      adapterId: 'qoder',
      capabilities: expect.arrayContaining(['session.create', 'prompt.stream', 'tools.host-mediated']),
    })
    const session = await client.createSession({ sessionKey: 'topic-1', workspace: { key: 'workspace', path: '/workspace' } })
    const events: AgentEvent[] = []
    for await (const line of client.prompt(session.sessionId, { promptId: 'prompt-1', text: 'inspect' })) {
      if (line.type === 'event') events.push(line.event)
    }
    expect(events).toEqual([
      { kind: 'text-delta', text: 'hello from qoder' },
      { kind: 'turn-end', reason: 'completed' },
    ])
  })

  it('does not resume a nonexistent Qoder transcript after an idle session resume', async () => {
    const optionsSeen: Array<Readonly<Record<string, unknown>>> = []
    const queryFn: QoderSdkQueryFn = ({ options }) => {
      optionsSeen.push(options)
      const iterator = (async function* (): AsyncGenerator<unknown> {
        yield { type: 'system', subtype: 'init', session_id: 'qoder-real-session' }
        yield {
          type: 'assistant',
          session_id: 'qoder-real-session',
          message: { id: 'msg-resume', content: [{ type: 'text', text: 'ok' }] },
        }
        yield { type: 'result', subtype: 'success', session_id: 'qoder-real-session' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined })
    }
    const backend = new QoderSdkBackend({ queryFn })
    const session = await backend.createSession({
      sessionKey: 'topic-resume',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    await backend.resumeSession(session.sessionId)
    const context = { requestTool: async () => ({}), signal: new AbortController().signal }
    for await (const _event of backend.prompt(session.sessionId, { promptId: 'p1', text: 'first' }, context)) {
      // consume the stream
    }
    expect(optionsSeen).toHaveLength(1)
    expect(optionsSeen[0]).toMatchObject({ sessionId: session.sessionId })
    expect(optionsSeen[0]).not.toHaveProperty('resume')
  })

  it('round-trips host-mediated team MCP tools through RuntimeHttpAdapter', async () => {
    let requestTool: (() => Promise<unknown>) | undefined
    const toolQuery: QoderSdkQueryFn = () => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        const result = await requestTool!()
        yield {
          type: 'assistant', session_id: 'qoder-tools',
          message: { id: 'msg-tools', content: [{ type: 'text', text: JSON.stringify(result) }] },
        }
        yield { type: 'result', subtype: 'success', session_id: 'qoder-tools' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined })
    }
    const { endpoint } = await start(toolQuery, {
      createTeamToolServer: async context => {
        requestTool = async () => await context.requestTool('team_context', {})
        return { server: { fake: true }, toolNames: ['mcp__she_team__team_context'] }
      },
    })
    let capturedTaskId: string | undefined
    const adapter = new RuntimeHttpAdapter({
      baseUrl: endpoint,
      agentId: 'sandbox:a:qoder',
      hostTools: {
        enabled: true,
        handleToolRequest: async (request, context) => {
          expect(request.toolName).toBe('team_context')
          capturedTaskId = context.taskId
          return { self: { agentId: context.agentId }, teamId: 'team-1' }
        },
      },
    })
    const session = await adapter.createSession({ adapterId: 'qoder', sessionKey: 'topic-1', workspace: { key: 'workspace', path: '/workspace' } })
    const events: AgentEvent[] = []
    for await (const envelope of adapter.prompt({
      promptId: 'task-1', sessionId: session.sessionId, text: 'use team tool',
      metadata: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'she-session-1' },
    })) events.push(envelope.event)
    expect(capturedTaskId).toBe('task-1')
    expect(events.some(event => event.kind === 'text-delta' && event.text.includes('team-1'))).toBe(true)
  })

  it('bridges Qoder permission interactions through the shared interaction route', async () => {
    const permissionQuery: QoderSdkQueryFn = ({ options }) => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        const canUseTool = options.canUseTool as (
          toolName: string,
          input: Record<string, unknown>,
          options: Record<string, unknown>,
        ) => Promise<{ behavior: string }>
        const permission = await canUseTool('Bash', { command: 'ls' }, { toolUseID: 'tool-1' })
        yield {
          type: 'assistant', session_id: 'qoder-permission',
          message: { id: 'msg-permission', content: [{ type: 'text', text: permission.behavior }] },
        }
        yield { type: 'result', subtype: 'success', session_id: 'qoder-permission' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined })
    }
    const { client } = await start(permissionQuery, { interactive: true })
    const session = await client.createSession({ sessionKey: 'topic-permission', workspace: { key: 'workspace', path: '/workspace' } })
    const interactions: string[] = []
    const text: string[] = []
    for await (const line of client.prompt(session.sessionId, { promptId: 'prompt-permission', text: 'run ls' })) {
      if (line.type !== 'event') continue
      if (line.event.kind === 'interaction-request') {
        interactions.push(line.event.interactionId)
        await client.replyInteraction(session.sessionId, line.event.interactionId, { answer: { decision: 'allow' } })
      }
      if (line.event.kind === 'text-delta') text.push(line.event.text)
    }
    expect(interactions).toHaveLength(1)
    expect(text.join('')).toContain('allow')
  })

  it('cancels an active prompt through the shared cancel route', async () => {
    let interrupted = false
    const slowQuery: QoderSdkQueryFn = () => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        yield { type: 'system', subtype: 'init', session_id: 'qoder-cancel' }
        await new Promise(resolve => setTimeout(resolve, 30))
        yield { type: 'result', subtype: 'success', session_id: 'qoder-cancel' }
      })()
      return Object.assign(iterator, { interrupt: async () => { interrupted = true } })
    }
    const { client } = await start(slowQuery)
    const session = await client.createSession({ sessionKey: 'topic-cancel', workspace: { key: 'workspace', path: '/workspace' } })
    const events: AgentEvent[] = []
    const consuming = (async () => {
      for await (const line of client.prompt(session.sessionId, { promptId: 'prompt-cancel', text: 'slow work' })) {
        if (line.type === 'event') events.push(line.event)
      }
    })()
    await new Promise(resolve => setTimeout(resolve, 5))
    await client.cancel(session.sessionId, { reason: 'user cancelled' })
    await consuming
    expect(interrupted).toBe(true)
    expect(events).toContainEqual({ kind: 'turn-end', reason: 'cancelled' })
  })

  it('passes the shared conformance runner with a fake Qoder SDK query', async () => {
    const backend = new QoderSdkBackend({ queryFn: textQuery('conformance') })
    const report = await runRuntimeConformance(backend, { promptProbe: true })
    expect(report.ok).toBe(true)
    expect(report.checks.find(item => item.id === 'prompt.stream')).toMatchObject({ ok: true })
  })
})
