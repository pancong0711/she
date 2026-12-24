import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '@she/protocol'
import { McodeAcpBackend, type McodeAcpSpawn } from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

const MODEL_CONFIG_OPTIONS = [
  {
    type: 'select',
    id: 'permissionMode',
    name: 'Permission mode',
    category: '_permission',
    currentValue: 'default',
    options: [{ value: 'default', name: 'Ask' }, { value: 'auto', name: 'Auto' }],
  },
  {
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: 'custom_provider:she-proxy/mock-model',
    options: [
      { value: 'custom_provider:she-proxy/mock-model', name: 'mock-model' },
      { value: 'minimax/MiniMax-M3#none-thinking', name: 'MiniMax-M3' },
      { value: 'minimax/MiniMax-M3#thinking', name: 'MiniMax-M3 · thinking' },
      { value: 'm:custom_provider%3Ashe-model-proxy:mock-model:v:thinking', name: 'legacy mock' },
    ],
  },
]

const MODEL_CATALOG = {
  currentModelId: 'custom_provider:she-proxy/mock-model',
  availableModels: [
    { modelId: 'custom_provider:she-proxy/mock-model', name: 'mock-model' },
    { modelId: 'minimax/MiniMax-M3#none-thinking', name: 'MiniMax-M3' },
    { modelId: 'minimax/MiniMax-M3#thinking', name: 'MiniMax-M3 · thinking' },
  ],
}

class FakeMcodeAcpProcess extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly received: Record<string, unknown>[] = []
  killed = false
  private activePrompt: { readonly id: unknown; readonly sessionId: string; finished: boolean } | undefined

  constructor(private readonly options: { readonly withPermission?: boolean; readonly holdPrompt?: boolean; readonly modelsOnly?: boolean } = {}) {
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

  private sessionPayload(): Record<string, unknown> {
    return {
      sessionId: 'mcode-session-1',
      modes: {
        currentModeId: 'default',
        availableModes: [
          { id: 'default', name: 'Default' },
          { id: 'plan', name: 'Plan' },
        ],
      },
      models: MODEL_CATALOG,
      configOptions: this.options.modelsOnly === true
        ? MODEL_CONFIG_OPTIONS.filter(option => option.id !== 'model')
        : MODEL_CONFIG_OPTIONS,
    }
  }

  private handle(message: Record<string, unknown>): void {
    const method = message.method
    if (method === 'initialize') {
      this.send({
        jsonrpc: '2.0', id: message.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'minimax-code', title: 'MiniMax Code', version: '0.8.8' },
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { http: true, sse: true },
            promptCapabilities: { image: true, audio: false, embeddedContext: false },
            sessionCapabilities: { list: {}, fork: {}, resume: {}, close: {} },
          },
        },
      })
      return
    }
    if (method === 'session/new' || method === 'session/resume') {
      this.send({ jsonrpc: '2.0', id: message.id, result: this.sessionPayload() })
      return
    }
    if (method === 'session/set_config_option') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { models: MODEL_CATALOG, configOptions: MODEL_CONFIG_OPTIONS } })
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
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'mcode hello ' } } } })
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'mcode thinking' } } } })
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Bash', status: 'in_progress' } } })
      if (this.options.withPermission === true) {
        this.send({
          jsonrpc: '2.0',
          id: 88,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: { toolCallId: 'tool-1', title: 'Bash', kind: 'execute' },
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
    if (message.id === 88 && message.result !== undefined) this.finishPrompt()
  }

  private finishPrompt(): void {
    const active = this.activePrompt
    if (active === undefined || active.finished) return
    active.finished = true
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: active.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed' } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: active.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'mcode world' } } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: active.sessionId, update: { sessionUpdate: 'usage_update', inputTokens: 3, outputTokens: 4 } } })
    this.send({ jsonrpc: '2.0', id: active.id, result: { stopReason: 'end_turn' } })
  }
}

function spawnFake(process: FakeMcodeAcpProcess): McodeAcpSpawn {
  return () => process as unknown as ReturnType<McodeAcpSpawn>
}

describe('MiniMax Code ACP runtime backend', () => {
  it('maps sessions, model catalog, MCP injection, prompt updates and permission replies', async () => {
    const child = new FakeMcodeAcpProcess({ withPermission: true })
    const backend = new McodeAcpBackend({
      spawnImpl: spawnFake(child),
      defaultWorkspacePath: '/workspace',
      runtimeVersion: '0.8.8',
    })
    await expect(backend.health()).resolves.toMatchObject({ ok: true, version: '0.8.8' })
    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'custom_provider:she-proxy', modelId: 'mock-model', name: 'mock-model', variants: [] },
      { providerId: 'minimax', modelId: 'MiniMax-M3', name: 'MiniMax-M3', variants: ['none-thinking', 'thinking'] },
      { providerId: 'custom_provider:she-model-proxy', modelId: 'mock-model', name: 'legacy mock', variants: ['thinking'] },
    ])

    backend.setTeamMcpServerUrl('http://127.0.0.1:2345/mcp')
    const session = await backend.createSession({
      sessionKey: 'topic-mcode',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'minimax', modelId: 'MiniMax-M3', variant: 'thinking' },
    })
    expect(session).toMatchObject({
      sessionId: 'mcode-session-1',
      sessionKey: 'topic-mcode',
      model: { providerId: 'minimax', modelId: 'MiniMax-M3', variant: 'thinking' },
    })
    const newSession = child.received.filter(item => item.method === 'session/new').at(-1)
    expect(newSession?.params).toMatchObject({
      cwd: '/workspace',
      mcpServers: [{
        name: 'she_team',
        type: 'http',
        url: 'http://127.0.0.1:2345/mcp',
        headers: [{ name: 'Authorization', value: expect.stringMatching(/^Bearer /) }],
      }],
    })
    expect(child.received.find(item => item.method === 'session/set_config_option')?.params).toMatchObject({
      configId: 'model',
      value: 'minimax/MiniMax-M3#thinking',
    })

    const events: AgentEvent[] = []
    for await (const event of backend.prompt('mcode-session-1', { promptId: 'p1', text: 'inspect' }, {
      signal: new AbortController().signal,
      requestTool: async () => ({ ok: true }),
    })) {
      events.push(event)
      if (event.kind === 'permission-request') {
        await backend.replyInteraction('mcode-session-1', event.requestId, { optionId: 'allow-once' })
      }
    }
    expect(events).toEqual([
      { kind: 'text-delta', text: 'mcode hello ' },
      { kind: 'reasoning-delta', text: 'mcode thinking' },
      expect.objectContaining({ kind: 'tool-call', toolName: 'Bash', status: 'started' }),
      expect.objectContaining({
        kind: 'permission-request',
        requestId: '88',
        toolName: 'Bash',
        action: { kind: 'shell', toolName: 'Bash' },
        options: [
          { optionId: 'allow-once', effect: 'approve', scope: 'once', label: 'Allow once' },
          { optionId: 'reject-once', effect: 'reject', scope: 'once', label: 'Reject' },
        ],
      }),
      expect.objectContaining({ kind: 'tool-call', toolName: 'Bash', status: 'completed' }),
      { kind: 'text-delta', text: 'mcode world' },
      { kind: 'usage', inputTokens: 3, outputTokens: 4 },
      { kind: 'turn-end', reason: 'completed' },
    ])
    expect(child.received.find(item => item.id === 88 && item.result !== undefined)).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow-once' } },
    })
    await backend.disposeSession('mcode-session-1')
    await backend.close()
  })

  it('falls back to models.availableModels when configOptions omit the model select', async () => {
    const child = new FakeMcodeAcpProcess({ modelsOnly: true })
    const backend = new McodeAcpBackend({ spawnImpl: spawnFake(child) })
    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'custom_provider:she-proxy', modelId: 'mock-model', name: 'mock-model', variants: [] },
      { providerId: 'minimax', modelId: 'MiniMax-M3', name: 'MiniMax-M3', variants: ['none-thinking', 'thinking'] },
    ])
    await backend.close()
  })

  it('restores persisted session metadata and resumes after a sidecar restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-mcode-session-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const sessionStatePath = join(dir, 'mcode-sessions.json')
    const firstChild = new FakeMcodeAcpProcess()
    const first = new McodeAcpBackend({ spawnImpl: spawnFake(firstChild), sessionStatePath })
    first.setTeamMcpServerUrl('http://127.0.0.1:2345/mcp')
    const created = await first.createSession({
      sessionKey: 'topic-restart',
      workspace: { key: 'workspace', path: '/workspace/custom' },
    })
    const firstToken = ((firstChild.received.find(item => item.method === 'session/new')?.params as {
      mcpServers?: readonly { headers?: readonly { value?: string }[] }[]
    })?.mcpServers?.[0]?.headers?.[0]?.value)
    expect(firstToken).toMatch(/^Bearer /)
    await first.close()

    const secondChild = new FakeMcodeAcpProcess()
    const second = new McodeAcpBackend({ spawnImpl: spawnFake(secondChild), sessionStatePath })
    second.setTeamMcpServerUrl('http://127.0.0.1:2345/mcp')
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

  it('cancels an active ACP prompt and reports a cancelled terminal event', async () => {
    const child = new FakeMcodeAcpProcess({ holdPrompt: true })
    const backend = new McodeAcpBackend({ spawnImpl: spawnFake(child) })
    await backend.health()
    await backend.createSession({ sessionKey: 'topic-cancel', workspace: { key: 'workspace', path: '/workspace' } })
    const events: AgentEvent[] = []
    const consume = (async () => {
      for await (const event of backend.prompt('mcode-session-1', { promptId: 'p2', text: 'long task' }, {
        signal: new AbortController().signal,
        requestTool: async () => undefined,
      })) {
        events.push(event)
      }
    })()
    await new Promise(resolve => setTimeout(resolve, 0))
    await backend.cancel('mcode-session-1', 'user cancelled')
    await consume
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
    expect(child.received.some(item => item.method === 'session/cancel')).toBe(true)
    await backend.close()
  })

  it('rejects unsupported agentPreset without creating or storing a fake value', async () => {
    const child = new FakeMcodeAcpProcess()
    const backend = new McodeAcpBackend({ spawnImpl: spawnFake(child) })
    await expect(backend.createSession({
      sessionKey: 'topic-preset',
      workspace: { key: 'workspace', path: '/workspace' },
      agentPreset: 'minimal',
    })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(child.received.some(item => item.method === 'session/new')).toBe(false)
    await backend.close()
  })
})
