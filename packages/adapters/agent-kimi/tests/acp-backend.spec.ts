import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '@she/protocol'
import { KimiAcpBackend, type KimiAcpSpawn } from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

const MODEL_CONFIG_OPTIONS = [
  {
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: 'she-proxy/mock-model',
    options: [
      { value: 'she-proxy/mock-model', name: 'mock-model' },
      { value: 'she-proxy/mock-model-2', name: 'mock-model-2' },
    ],
  },
  {
    type: 'select',
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }],
  },
]

class FakeKimiAcpProcess extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly received: Record<string, unknown>[] = []
  killed = false
  private activePrompt: { readonly id: unknown; readonly sessionId: string; finished: boolean } | undefined

  constructor(private readonly options: {
    readonly withPermission?: boolean
    readonly holdPrompt?: boolean
    readonly permissionToolCall?: Readonly<Record<string, unknown>>
    readonly toolCallUpdate?: Readonly<Record<string, unknown>>
  } = {}) {
    super()
    let buffer = ''
    this.stdin.on('data', chunk => {
      buffer += String(chunk)
      while (true) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line === '') continue
        const message = JSON.parse(line) as Record<string, unknown>
        this.received.push(message)
        this.handle(message)
      }
    })
  }

  kill(): boolean {
    this.killed = true
    queueMicrotask(() => this.emit('exit', 0, null))
    return true
  }

  private send(message: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(message)}\n`)
  }

  private handle(message: Record<string, unknown>): void {
    const method = message.method
    if (method === 'initialize') {
      this.send({
        jsonrpc: '2.0', id: message.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Kimi Code CLI', version: '2.10.1' },
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { http: true, sse: true },
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            sessionCapabilities: { close: {}, resume: {} },
          },
        },
      })
      return
    }
    if (method === 'session/new') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'kimi-session-1', configOptions: MODEL_CONFIG_OPTIONS } })
      return
    }
    if (method === 'session/resume') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { configOptions: MODEL_CONFIG_OPTIONS } })
      return
    }
    if (method === 'session/set_config_option') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { configOptions: MODEL_CONFIG_OPTIONS } })
      return
    }
    if (method === 'session/close') {
      this.send({ jsonrpc: '2.0', id: message.id, result: {} })
      return
    }
    if (method === 'session/prompt') {
      const params = message.params as Record<string, unknown>
      const sessionId = String(params.sessionId)
      this.activePrompt = { id: message.id, sessionId, finished: false }
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } } } })
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } } })
      this.send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            ...(this.options.toolCallUpdate ?? { toolCallId: 'tool-1', title: 'Bash', status: 'in_progress' }),
          },
        },
      })
      if (this.options.withPermission === true) {
        this.send({
          jsonrpc: '2.0',
          id: 77,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: this.options.permissionToolCall ?? { toolCallId: 'tool-1', title: 'Bash', kind: 'execute' },
            options: [
              { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
            ],
          },
        })
        return
      }
      if (this.options.holdPrompt !== true) this.finishPrompt()
      return
    }
    if (method === 'session/cancel') {
      if (this.activePrompt !== undefined && !this.activePrompt.finished) {
        this.activePrompt.finished = true
        this.send({ jsonrpc: '2.0', id: this.activePrompt.id, result: { stopReason: 'cancelled' } })
      }
      return
    }
    if (message.id === 77 && message.result !== undefined) {
      this.finishPrompt()
    }
  }

  private finishPrompt(): void {
    const active = this.activePrompt
    if (active === undefined || active.finished) return
    active.finished = true
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: active.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed' } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: active.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: active.sessionId, update: { sessionUpdate: 'usage_update', used: 42, size: 100 } } })
    this.send({ jsonrpc: '2.0', id: active.id, result: { stopReason: 'end_turn' } })
  }
}

function spawnFake(process: FakeKimiAcpProcess): KimiAcpSpawn {
  return () => process as unknown as ReturnType<KimiAcpSpawn>
}

describe('Kimi Code ACP runtime backend', () => {
  it('maps sessions, model discovery, MCP injection, prompt updates and permission replies', async () => {
    const child = new FakeKimiAcpProcess({ withPermission: true })
    const backend = new KimiAcpBackend({
      spawnImpl: spawnFake(child),
      defaultWorkspacePath: '/workspace',
      runtimeVersion: '2.10.1',
    })
    await expect(backend.health()).resolves.toMatchObject({ ok: true, version: '2.10.1' })
    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'she-proxy', modelId: 'mock-model', name: 'mock-model', variants: [] },
      { providerId: 'she-proxy', modelId: 'mock-model-2', name: 'mock-model-2', variants: [] },
    ])

    backend.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    const session = await backend.createSession({
      sessionKey: 'topic-1',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'she-proxy', modelId: 'mock-model' },
    })
    expect(session).toMatchObject({
      sessionId: 'kimi-session-1',
      sessionKey: 'topic-1',
      model: { providerId: 'she-proxy', modelId: 'mock-model' },
    })
    const newSession = child.received.filter(item => item.method === 'session/new').at(-1)
    expect(newSession?.params).toMatchObject({
      cwd: '/workspace',
      mcpServers: [{
        name: 'she_team',
        type: 'http',
        url: 'http://127.0.0.1:1234/mcp',
        headers: [{ name: 'Authorization', value: expect.stringMatching(/^Bearer /) }],
      }],
    })
    expect(child.received.some(item => item.method === 'session/set_config_option')).toBe(true)

    const events: AgentEvent[] = []
    for await (const event of backend.prompt('kimi-session-1', { promptId: 'p1', text: 'inspect' }, {
      signal: new AbortController().signal,
      requestTool: async () => ({ ok: true }),
    })) {
      events.push(event)
      if (event.kind === 'permission-request') {
        await backend.replyInteraction('kimi-session-1', event.requestId, { optionId: 'allow-once' })
      }
    }
    expect(events).toEqual([
      { kind: 'text-delta', text: 'hello ' },
      { kind: 'reasoning-delta', text: 'thinking' },
      expect.objectContaining({ kind: 'tool-call', toolName: 'Bash', status: 'started' }),
      expect.objectContaining({
        kind: 'permission-request',
        requestId: '77',
        toolName: 'Bash',
        action: { kind: 'shell', toolName: 'Bash' },
        options: [
          { optionId: 'allow-once', effect: 'approve', scope: 'once', label: 'Allow once' },
          { optionId: 'reject-once', effect: 'reject', scope: 'once', label: 'Reject' },
        ],
      }),
      expect.objectContaining({ kind: 'tool-call', toolName: 'Bash', status: 'completed' }),
      { kind: 'text-delta', text: 'world' },
      { kind: 'usage', totalTokens: 42 },
      { kind: 'turn-end', reason: 'completed' },
    ])
    expect(child.received.find(item => item.id === 77 && item.result !== undefined)).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow-once' } },
    })

    const newParams = newSession?.params as { mcpServers?: readonly { headers?: readonly { value?: string }[] }[] }
    const token = newParams.mcpServers?.[0]?.headers?.[0]?.value?.replace(/^Bearer /, '')
    expect(token).toBeTruthy()
    await expect(backend.callTeamTool(token!, 'team_context', {})).rejects.toMatchObject({ code: 'conflict' })
    await expect(backend.callTeamTool('unknown-token', 'team_context', {})).rejects.toMatchObject({ code: 'forbidden' })
    await backend.disposeSession('kimi-session-1')
    await backend.close()
  })

  it('routes Team MCP tool calls to the active prompt by session token', async () => {
    const child = new FakeKimiAcpProcess({ holdPrompt: true })
    const backend = new KimiAcpBackend({ spawnImpl: spawnFake(child) })
    backend.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    await backend.health()
    await backend.createSession({ sessionKey: 'topic-tool', workspace: { key: 'workspace', path: '/workspace' } })
    const newRequest = child.received.find(item => item.method === 'session/new')
    const params = newRequest?.params as { mcpServers?: readonly { headers?: readonly { value?: string }[] }[] }
    const token = params.mcpServers?.[0]?.headers?.[0]?.value?.replace(/^Bearer /, '') ?? ''
    const toolCalls: unknown[] = []
    const consume = (async () => {
      for await (const event of backend.prompt('kimi-session-1', { promptId: 'p-tool', text: 'work' }, {
        signal: new AbortController().signal,
        requestTool: async (toolName, input) => {
          toolCalls.push({ toolName, input })
          return { ok: true }
        },
      })) {
        if (event.kind === 'text-delta') {
          await backend.callTeamTool(token, 'team_context', { verbose: true })
          await backend.cancel('kimi-session-1', 'done')
        }
      }
    })()
    await consume
    expect(toolCalls).toEqual([{ toolName: 'team_context', input: { verbose: true } }])
    await backend.close()
  })

  it('restores persisted session metadata and resumes after a sidecar restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-kimi-session-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const sessionStatePath = join(dir, 'kimi-sessions.json')
    const firstChild = new FakeKimiAcpProcess()
    const first = new KimiAcpBackend({ spawnImpl: spawnFake(firstChild), sessionStatePath })
    first.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    const created = await first.createSession({
      sessionKey: 'topic-restart',
      workspace: { key: 'workspace', path: '/workspace/custom' },
    })
    const firstToken = ((firstChild.received.find(item => item.method === 'session/new')?.params as {
      mcpServers?: readonly { headers?: readonly { value?: string }[] }[]
    })?.mcpServers?.[0]?.headers?.[0]?.value)
    expect(firstToken).toMatch(/^Bearer /)
    await first.close()

    const secondChild = new FakeKimiAcpProcess()
    const second = new KimiAcpBackend({ spawnImpl: spawnFake(secondChild), sessionStatePath })
    second.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    try {
      const resumed = await second.resumeSession(created.sessionId)
      expect(resumed).toMatchObject({
        sessionId: created.sessionId,
        sessionKey: 'topic-restart',
        workspace: { key: 'workspace', path: '/workspace/custom' },
      })
      const resumeRequest = secondChild.received.find(item => item.method === 'session/resume')
      expect(resumeRequest?.params).toMatchObject({ sessionId: created.sessionId, cwd: '/workspace/custom' })
      const resumedToken = (resumeRequest?.params as { mcpServers?: readonly { headers?: readonly { value?: string }[] }[] })
        ?.mcpServers?.[0]?.headers?.[0]?.value
      expect(resumedToken).toMatch(/^Bearer /)
      expect(resumedToken).not.toBe(firstToken)
    } finally {
      await second.close()
    }
  })

  it('normalizes a Kimi Bash approval from its display content without rawInput', async () => {
    const child = new FakeKimiAcpProcess({
      withPermission: true,
      toolCallUpdate: { toolCallId: 'tool-1', title: 'Bash', kind: 'execute', status: 'in_progress' },
      permissionToolCall: {
        toolCallId: 'tool-1',
        title: 'Bash',
        content: [
          { type: 'content', content: { type: 'text', text: 'some-custom-command --flag' } },
          { type: 'content', content: { type: 'text', text: 'Working directory\n/workspace' } },
          { type: 'content', content: { type: 'text', text: 'Requesting approval to Run Bash' } },
        ],
      },
    })
    const backend = new KimiAcpBackend({ spawnImpl: spawnFake(child) })
    await backend.health()
    await backend.createSession({ sessionKey: 'topic-kimi-bash', workspace: { key: 'workspace', path: '/workspace' } })
    let permission: AgentEvent | undefined
    for await (const event of backend.prompt('kimi-session-1', { promptId: 'p-kimi-bash', text: 'run' }, {
      signal: new AbortController().signal,
      requestTool: async () => undefined,
    })) {
      if (event.kind !== 'permission-request') continue
      permission = event
      await backend.replyInteraction('kimi-session-1', event.requestId, { optionId: 'allow-once' })
    }
    expect(permission).toMatchObject({
      kind: 'permission-request',
      requestId: '77',
      toolName: 'Bash',
      action: { kind: 'shell', toolName: 'Bash', command: 'some-custom-command --flag' },
    })
    await backend.close()
  })

  it('cancels an active ACP prompt and reports a cancelled terminal event', async () => {
    const child = new FakeKimiAcpProcess({ holdPrompt: true })
    const backend = new KimiAcpBackend({ spawnImpl: spawnFake(child) })
    await backend.health()
    await backend.createSession({ sessionKey: 'topic-2', workspace: { key: 'workspace', path: '/workspace' } })
    const events: AgentEvent[] = []
    const consume = (async () => {
      for await (const event of backend.prompt('kimi-session-1', { promptId: 'p2', text: 'long task' }, {
        signal: new AbortController().signal,
        requestTool: async () => undefined,
      })) {
        events.push(event)
      }
    })()
    await new Promise(resolve => setTimeout(resolve, 0))
    await backend.cancel('kimi-session-1', 'user cancelled')
    await consume
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
    expect(child.received.some(item => item.method === 'session/cancel')).toBe(true)
    await backend.close()
  })

  it('rejects unsupported agentPreset without creating or storing a fake value', async () => {
    const child = new FakeKimiAcpProcess()
    const backend = new KimiAcpBackend({ spawnImpl: spawnFake(child) })
    await expect(backend.createSession({
      sessionKey: 'topic-preset',
      workspace: { key: 'workspace', path: '/workspace' },
      agentPreset: 'minimal',
    })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(child.received.some(item => item.method === 'session/new')).toBe(false)
    await backend.close()
  })
})
