import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '@she/protocol'
import { QwenCode0AcpBackend, QwenTeamMcpServer, type QwenCode0AcpSpawn } from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

const MODEL_CONFIG_OPTIONS = [{
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: 'qwen3-coder(openai)',
  options: [
    { value: 'qwen3-coder(openai)', name: 'Qwen3 Coder' },
    { value: 'qwen3-max(openai)', name: 'Qwen3 Max' },
  ],
}]

class FakeAcpProcess extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly received: Record<string, unknown>[] = []
  readonly activePrompts = new Map<string, { readonly id: unknown; readonly sessionId: string }>()
  maxConcurrentPrompts = 0
  killed = false
  private sessionSequence = 0
  private readonly holdPrompts: boolean
  private readonly withPermission: boolean

  constructor(options: { readonly holdPrompts?: boolean; readonly withPermission?: boolean } = {}) {
    super()
    this.holdPrompts = options.holdPrompts === true
    this.withPermission = options.withPermission === true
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

  finishAll(): void {
    for (const [sessionId, prompt] of this.activePrompts) {
      this.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } })
      this.activePrompts.delete(sessionId)
    }
  }

  private send(message: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(message)}\n`)
  }

  private handle(message: Record<string, unknown>): void {
    if (message.method === 'initialize') {
      this.send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'qwen-code', version: '0.29.5' },
          agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} }, mcpCapabilities: { http: true } },
        },
      })
      return
    }
    if (message.method === 'session/new') {
      this.sessionSequence += 1
      this.send({
        jsonrpc: '2.0',
        id: message.id,
        result: { sessionId: `qwen-session-${String(this.sessionSequence)}`, configOptions: MODEL_CONFIG_OPTIONS },
      })
      return
    }
    if (message.method === 'session/load') {
      const params = message.params as Record<string, unknown>
      this.send({
        jsonrpc: '2.0',
        id: message.id,
        result: { sessionId: String(params.sessionId), configOptions: MODEL_CONFIG_OPTIONS },
      })
      return
    }
    if (message.method === 'session/set_config_option') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { configOptions: MODEL_CONFIG_OPTIONS } })
      return
    }
    if (message.method === 'session/prompt') {
      const params = message.params as Record<string, unknown>
      const sessionId = String(params.sessionId)
      this.activePrompts.set(sessionId, { id: message.id, sessionId })
      this.maxConcurrentPrompts = Math.max(this.maxConcurrentPrompts, this.activePrompts.size)
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } } } })
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } } })
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Read', status: 'in_progress' } } })
      if (this.withPermission) {
        this.send({
          jsonrpc: '2.0',
          id: 77,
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
      if (!this.holdPrompts) this.finishPrompt(sessionId)
      return
    }
    if (message.method === 'session/cancel') {
      const params = message.params as Record<string, unknown>
      const sessionId = String(params.sessionId)
      const prompt = this.activePrompts.get(sessionId)
      if (prompt !== undefined) {
        this.activePrompts.delete(sessionId)
        this.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'cancelled' } })
      }
      return
    }
    if (message.id !== undefined && message.result !== undefined) {
      const pending = [...this.activePrompts.values()][0]
      if (pending !== undefined) this.finishPrompt(pending.sessionId)
    }
  }

  private finishPrompt(sessionId: string): void {
    const prompt = this.activePrompts.get(sessionId)
    if (prompt === undefined) return
    this.activePrompts.delete(sessionId)
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed' } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 42 } } })
    this.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } })
  }
}

function spawnFake(process: FakeAcpProcess): QwenCode0AcpSpawn {
  return () => process as unknown as ReturnType<QwenCode0AcpSpawn>
}

function sessionToken(child: FakeAcpProcess, index: number): string {
  const request = child.received.filter(item => item.method === 'session/new')[index]
  const params = request?.params as { mcpServers?: readonly { headers?: readonly { name?: string; value?: string }[] }[] } | undefined
  const authorization = params?.mcpServers?.[0]?.headers?.find(header => header.name === 'Authorization')?.value
  if (authorization === undefined) throw new Error('session MCP token expected')
  return authorization.slice('Bearer '.length)
}

describe('Qwen Code 0 ACP runtime backend', () => {
  it('maps sessions, models, permission replies and prompt updates', async () => {
    const child = new FakeAcpProcess({ withPermission: true })
    const backend = new QwenCode0AcpBackend({
      spawnImpl: spawnFake(child),
      defaultWorkspacePath: '/workspace',
      runtimeVersion: '0.29.5',
    })
    await expect(backend.health()).resolves.toMatchObject({ ok: true, adapterId: 'qwen-code-0', version: '0.29.5' })
    backend.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'openai', modelId: 'qwen3-coder', name: 'Qwen3 Coder', variants: [] },
      { providerId: 'openai', modelId: 'qwen3-max', name: 'Qwen3 Max', variants: [] },
    ])
    const session = await backend.createSession({
      sessionKey: 'topic-1',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'openai', modelId: 'qwen3-max' },
    })
    expect(session).toMatchObject({ sessionKey: 'topic-1', model: { providerId: 'openai', modelId: 'qwen3-max' } })
    expect(child.received.some(item => item.method === 'session/set_config_option')).toBe(true)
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

    const events: AgentEvent[] = []
    for await (const event of backend.prompt(session.sessionId, { promptId: 'p1', text: 'inspect' }, {
      signal: new AbortController().signal,
      requestTool: async () => ({ ok: true }),
    })) {
      events.push(event)
      if (event.kind === 'permission-request') {
        await backend.replyInteraction(session.sessionId, event.requestId, { optionId: 'allow-once' })
      }
    }
    expect(events).toEqual([
      { kind: 'text-delta', text: 'hello ' },
      { kind: 'reasoning-delta', text: 'thinking' },
      expect.objectContaining({ kind: 'tool-call', toolName: 'Read', status: 'started' }),
      expect.objectContaining({ kind: 'permission-request', requestId: '77', toolName: 'Bash' }),
      expect.objectContaining({ kind: 'tool-call', toolName: 'Read', status: 'completed' }),
      { kind: 'text-delta', text: 'world' },
      { kind: 'usage', totalTokens: 42 },
      { kind: 'turn-end', reason: 'completed' },
    ])
    expect(child.received.find(item => item.id === 77 && item.result !== undefined)).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow-once' } },
    })
    await backend.close()
  })

  it('restores persisted metadata and rotates the session MCP token on resume', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-qwen-acp-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const sessionStatePath = join(dir, 'qwen-sessions.json')
    const firstChild = new FakeAcpProcess()
    const first = new QwenCode0AcpBackend({ spawnImpl: spawnFake(firstChild), sessionStatePath })
    first.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    const created = await first.createSession({ sessionKey: 'topic-restart', workspace: { key: 'workspace', path: '/workspace/custom' } })
    const firstToken = sessionToken(firstChild, 0)
    await first.close()

    const secondChild = new FakeAcpProcess()
    const second = new QwenCode0AcpBackend({ spawnImpl: spawnFake(secondChild), sessionStatePath })
    second.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    try {
      await expect(second.resumeSession(created.sessionId)).resolves.toMatchObject({
        sessionId: created.sessionId,
        sessionKey: 'topic-restart',
        workspace: { key: 'workspace', path: '/workspace/custom' },
      })
      const load = secondChild.received.find(item => item.method === 'session/load')
      expect(load?.params).toMatchObject({ sessionId: created.sessionId, cwd: '/workspace/custom' })
      const resumedToken = ((load?.params as { mcpServers?: readonly { headers?: readonly { name?: string; value?: string }[] }[] })?.mcpServers?.[0]?.headers?.find(header => header.name === 'Authorization')?.value)
      expect(resumedToken).toMatch(/^Bearer /)
      expect(resumedToken).not.toBe(`Bearer ${firstToken}`)
    } finally {
      await second.close()
    }
  })

  it('cancels one active prompt without affecting another session', async () => {
    const child = new FakeAcpProcess({ holdPrompts: true })
    const backend = new QwenCode0AcpBackend({ spawnImpl: spawnFake(child), maxConcurrentPrompts: 2 })
    const first = await backend.createSession({ sessionKey: 'topic-a', workspace: { key: 'workspace', path: '/workspace' } })
    const second = await backend.createSession({ sessionKey: 'topic-b', workspace: { key: 'workspace', path: '/workspace' } })
    const firstEvents: AgentEvent[] = []
    const secondEvents: AgentEvent[] = []
    const firstRun = (async () => {
      for await (const event of backend.prompt(first.sessionId, { promptId: 'p1', text: 'first' }, {
        signal: new AbortController().signal,
        requestTool: async () => undefined,
      })) firstEvents.push(event)
    })()
    const secondRun = (async () => {
      for await (const event of backend.prompt(second.sessionId, { promptId: 'p2', text: 'second' }, {
        signal: new AbortController().signal,
        requestTool: async () => undefined,
      })) secondEvents.push(event)
    })()
    while (child.activePrompts.size < 2) await new Promise(resolve => setTimeout(resolve, 0))
    await backend.cancel(first.sessionId, 'user cancelled')
    await firstRun
    expect(firstEvents.at(-1)).toEqual({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
    expect(child.activePrompts.has(second.sessionId)).toBe(true)
    expect(secondEvents.some(event => event.kind === 'turn-end')).toBe(false)
    child.finishAll()
    await secondRun
    expect(secondEvents.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
    await backend.close()
  })

  it('runs different sessions concurrently and routes Team tool calls by session token', async () => {
    const child = new FakeAcpProcess({ holdPrompts: true })
    const backend = new QwenCode0AcpBackend({ spawnImpl: spawnFake(child), maxConcurrentPrompts: 2 })
    backend.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    try {
      expect(backend.capabilities().capabilities).toContain('prompt.concurrent')
      const first = await backend.createSession({ sessionKey: 'topic-a', workspace: { key: 'workspace', path: '/workspace' } })
      const second = await backend.createSession({ sessionKey: 'topic-b', workspace: { key: 'workspace', path: '/workspace' } })
      const firstToken = sessionToken(child, 0)
      const secondToken = sessionToken(child, 1)
      expect(firstToken).not.toBe(secondToken)
      const firstRun = (async () => {
        for await (const _event of backend.prompt(first.sessionId, { promptId: 'p1', text: 'coordinate' }, {
          signal: new AbortController().signal,
          requestTool: async () => 'tool:a',
        })) { /* consume */ }
      })()
      const secondRun = (async () => {
        for await (const _event of backend.prompt(second.sessionId, { promptId: 'p2', text: 'coordinate' }, {
          signal: new AbortController().signal,
          requestTool: async () => 'tool:b',
        })) { /* consume */ }
      })()
      while (child.activePrompts.size < 2) await new Promise(resolve => setTimeout(resolve, 0))
      expect(child.maxConcurrentPrompts).toBe(2)
      const duplicate = backend.prompt(first.sessionId, { promptId: 'duplicate', text: 'duplicate' }, {
        signal: new AbortController().signal,
        requestTool: async () => undefined,
      })
      await expect(duplicate.next()).rejects.toMatchObject({ code: 'conflict' })
      await expect(backend.callTeamTool(firstToken, 'team_context', {})).resolves.toBe('tool:a')
      await expect(backend.callTeamTool(secondToken, 'team_context', {})).resolves.toBe('tool:b')
      await expect(backend.callTeamTool('invalid-token', 'team_context', {})).rejects.toMatchObject({ code: 'forbidden' })
      child.finishAll()
      await Promise.all([firstRun, secondRun])
      await expect(backend.callTeamTool(firstToken, 'team_context', {})).rejects.toMatchObject({ code: 'conflict' })
    } finally {
      await backend.close()
    }
  })

  it('supports serial fallback when max concurrency is one', async () => {
    const child = new FakeAcpProcess({ holdPrompts: true })
    const backend = new QwenCode0AcpBackend({ spawnImpl: spawnFake(child), maxConcurrentPrompts: 1 })
    try {
      expect(backend.capabilities().capabilities).not.toContain('prompt.concurrent')
      const first = await backend.createSession({ sessionKey: 'topic-a', workspace: { key: 'workspace', path: '/workspace' } })
      const second = await backend.createSession({ sessionKey: 'topic-b', workspace: { key: 'workspace', path: '/workspace' } })
      const firstRun = (async () => {
        for await (const _event of backend.prompt(first.sessionId, { promptId: 'p1', text: 'first' }, {
          signal: new AbortController().signal,
          requestTool: async () => undefined,
        })) { /* consume */ }
      })()
      while (child.activePrompts.size < 1) await new Promise(resolve => setTimeout(resolve, 0))
      const secondRun = (async () => {
        for await (const _event of backend.prompt(second.sessionId, { promptId: 'p2', text: 'second' }, {
          signal: new AbortController().signal,
          requestTool: async () => undefined,
        })) { /* consume */ }
      })()
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(child.maxConcurrentPrompts).toBe(1)
      child.finishAll()
      while (child.activePrompts.size < 1) await new Promise(resolve => setTimeout(resolve, 0))
      child.finishAll()
      await Promise.all([firstRun, secondRun])
      expect(child.maxConcurrentPrompts).toBe(1)
    } finally {
      await backend.close()
    }
  })

  it('rejects unauthenticated and invalid session tokens at the Team MCP server', async () => {
    const seenTokens: string[] = []
    const server = new QwenTeamMcpServer({
      authenticate: token => token === 'valid-token',
      callTool: async (_toolName, _input, token) => {
        seenTokens.push(token ?? '')
        return { ok: true }
      },
    })
    const { endpoint } = await server.start('127.0.0.1', 0)
    cleanup.push(() => server.close())
    const unauthenticated = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(unauthenticated.status).toBe(401)
    const invalid = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer invalid-token' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(invalid.status).toBe(401)
    const valid = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer valid-token' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'team_context', arguments: {} } }),
    })
    expect(valid.status).toBe(200)
    expect(seenTokens).toEqual(['valid-token'])
  })
  it('keeps session/close disabled because qwen --acp 0.29.5 stdio ACP does not implement it', async () => {
    const child = new FakeAcpProcess()
    const backend = new QwenCode0AcpBackend({ spawnImpl: spawnFake(child) })
    try {
      const session = await backend.createSession({ sessionKey: 'topic-no-close', workspace: { key: 'workspace', path: '/workspace' } })
      await backend.disposeSession(session.sessionId)
      expect(child.received.some(item => item.method === 'session/close')).toBe(false)
    } finally {
      await backend.close()
    }
  })

  it('deduplicates concurrent model catalog discovery', async () => {
    const child = new FakeAcpProcess()
    const backend = new QwenCode0AcpBackend({ spawnImpl: () => child as unknown as ReturnType<QwenCode0AcpSpawn> })
    try {
      const [first, second] = await Promise.all([backend.listModels(), backend.listModels()])
      expect(first).toEqual([
        { providerId: 'openai', modelId: 'qwen3-coder', name: 'Qwen3 Coder', variants: [] },
        { providerId: 'openai', modelId: 'qwen3-max', name: 'Qwen3 Max', variants: [] },
      ])
      expect(second).toEqual(first)
      expect(child.received.filter(item => item.method === 'session/new')).toHaveLength(1)
    } finally {
      await backend.close()
    }
  })
})
