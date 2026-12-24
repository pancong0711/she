import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '@she/protocol'
import { DshAcpBackend, type DshAcpSpawn } from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

class FakeAcpProcess extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly received: Record<string, unknown>[] = []
  killed = false
  private promptResponded = false

  constructor(private readonly options: { readonly withPermission?: boolean; readonly holdPrompt?: boolean } = {}) {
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
          agentInfo: { name: 'dsh-test', version: '0.0.1' },
          agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {}, resume: {} } },
        },
      })
      return
    }
    if (method === 'session/new') {
      this.send({
        jsonrpc: '2.0', id: message.id,
        result: {
          sessionId: 'dsh-session-1',
          configOptions: [{
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: '["provider-a","model-a"]',
            options: [{ group: 'provider-a', name: 'Provider A', options: [{ value: '["provider-a","model-a"]', name: 'model-a' }] }],
          }],
        },
      })
      return
    }
    if (method === 'session/resume') {
      this.send({
        jsonrpc: '2.0', id: message.id,
        result: {
          sessionId: (message.params as Record<string, unknown>).sessionId,
          configOptions: [{
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: '["provider-a","model-a"]',
            options: [{ group: 'provider-a', name: 'Provider A', options: [{ value: '["provider-a","model-a"]', name: 'model-a' }] }],
          }],
        },
      })
      return
    }
    if (method === 'session/set_config_option') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { configOptions: [] } })
      return
    }
    if (method === 'session/prompt') {
      const params = message.params as Record<string, unknown>
      const sessionId = String(params.sessionId)
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } } } })
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } } })
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Read', status: 'in_progress' } } })
      if (this.options.withPermission === true) {
        this.send({
          jsonrpc: '2.0', id: 77, method: 'session/request_permission',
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
      if (this.options.holdPrompt !== true) this.finishPrompt(message.id, sessionId)
      return
    }
    if (method === 'session/cancel') {
      const prompt = this.received.find(item => item.method === 'session/prompt')
      if (prompt !== undefined && !this.promptResponded) {
        this.promptResponded = true
        this.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'cancelled' } })
      }
      return
    }
    if (method === 'session/close') {
      this.send({ jsonrpc: '2.0', id: message.id, result: {} })
      return
    }
    if (message.id !== undefined && message.result !== undefined) {
      // Client response to session/request_permission.
      const prompt = this.received.find(item => item.method === 'session/prompt')
      if (prompt !== undefined) this.finishPrompt(prompt.id, 'dsh-session-1')
    }
  }

  private finishPrompt(id: unknown, sessionId: string): void {
    if (this.promptResponded) return
    this.promptResponded = true
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed' } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 42, size: 100 } } })
    this.send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
  }
}

function spawnFake(process: FakeAcpProcess): DshAcpSpawn {
  return () => process as unknown as ReturnType<DshAcpSpawn>
}

class ConcurrentAcpProcess extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly received: Record<string, unknown>[] = []
  readonly activePrompts = new Map<string, { readonly id: unknown; readonly sessionId: string }>()
  maxConcurrentPrompts = 0
  private sessionSequence = 0

  constructor() {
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
      this.send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentInfo: { name: 'dsh-test', version: '0.0.1' } } })
      return
    }
    if (message.method === 'session/new') {
      this.sessionSequence += 1
      this.send({ jsonrpc: '2.0', id: message.id, result: { sessionId: `dsh-concurrent-${String(this.sessionSequence)}`, configOptions: [] } })
      return
    }
    if (message.method === 'session/prompt') {
      const params = message.params as Record<string, unknown>
      const sessionId = String(params.sessionId)
      this.activePrompts.set(sessionId, { id: message.id, sessionId })
      this.maxConcurrentPrompts = Math.max(this.maxConcurrentPrompts, this.activePrompts.size)
      return
    }
    if (message.method === 'session/close') {
      this.send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
}

describe('dsh ACP runtime backend', () => {
  it('maps sessions, config options, prompt updates and permission replies', async () => {
    const child = new FakeAcpProcess({ withPermission: true })
    const backend = new DshAcpBackend({
      spawnImpl: spawnFake(child),
      defaultWorkspacePath: '/workspace',
      runtimeVersion: '0.3.0-rc.2',
    })
    await expect(backend.health()).resolves.toMatchObject({ ok: true, version: '0.3.0-rc.2' })
    backend.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    await expect(backend.listModels()).resolves.toEqual([{ providerId: 'provider-a', modelId: 'model-a', name: 'model-a', variants: [] }])
    const session = await backend.createSession({
      sessionKey: 'topic-1',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'provider-a', modelId: 'model-a' },
    })
    expect(session.sessionId).toBe('dsh-session-1')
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
    for await (const event of backend.prompt('dsh-session-1', { promptId: 'p1', text: 'inspect' }, {
      signal: new AbortController().signal,
      requestTool: async () => ({ ok: true }),
    })) {
      events.push(event)
      if (event.kind === 'permission-request') {
        await backend.replyInteraction('dsh-session-1', event.requestId, { optionId: 'allow-once' })
      }
    }
    expect(events).toEqual([
      { kind: 'text-delta', text: 'hello ' },
      { kind: 'reasoning-delta', text: 'thinking' },
      expect.objectContaining({ kind: 'tool-call', toolName: 'Read', status: 'started' }),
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
      expect.objectContaining({ kind: 'tool-call', toolName: 'Read', status: 'completed' }),
      { kind: 'text-delta', text: 'world' },
      { kind: 'usage', totalTokens: 42 },
      { kind: 'turn-end', reason: 'completed' },
    ])
    expect(child.received.find(item => item.id === 77 && item.result !== undefined)).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow-once' } },
    })
    await backend.disposeSession('dsh-session-1')
    await backend.close()
  })

  it('applies a per-prompt model override through ACP config options', async () => {
    const child = new FakeAcpProcess({ holdPrompt: true })
    const backend = new DshAcpBackend({ spawnImpl: spawnFake(child) })
    await backend.health()
    const session = await backend.createSession({ sessionKey: 'topic-model', workspace: { key: 'workspace', path: '/workspace' } })
    const consume = (async () => {
      for await (const _event of backend.prompt(session.sessionId, {
        promptId: 'model-override',
        text: 'use another model',
        model: { providerId: 'provider-a', modelId: 'model-a' },
      }, {
        signal: new AbortController().signal,
        requestTool: async () => undefined,
      })) { /* consume */ }
    })()
    await new Promise(resolve => setTimeout(resolve, 0))
    await backend.cancel(session.sessionId, 'test complete')
    await consume
    expect(child.received.some(item => item.method === 'session/set_config_option')).toBe(true)
    await backend.close()
  })

  it('restores persisted session metadata and resumes after a sidecar restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dsh-session-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const sessionStatePath = join(dir, 'dsh-sessions.json')
    const firstChild = new FakeAcpProcess()
    const first = new DshAcpBackend({ spawnImpl: spawnFake(firstChild), sessionStatePath })
    first.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    const created = await first.createSession({
      sessionKey: 'topic-restart',
      workspace: { key: 'workspace', path: '/workspace/custom' },
    })
    const firstNew = firstChild.received.find(item => item.method === 'session/new')
    const firstToken = ((firstNew?.params as { mcpServers?: readonly { headers?: readonly { name?: string; value?: string }[] }[] })?.mcpServers?.[0]?.headers?.find(header => header.name === 'Authorization')?.value)
    expect(firstToken).toMatch(/^Bearer /)
    await first.close()

    const secondChild = new FakeAcpProcess()
    const second = new DshAcpBackend({ spawnImpl: spawnFake(secondChild), sessionStatePath })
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
      const resumedToken = (resumeRequest?.params as { mcpServers?: readonly { headers?: readonly { name?: string; value?: string }[] }[] })?.mcpServers?.[0]?.headers?.find(header => header.name === 'Authorization')?.value
      expect(resumedToken).toMatch(/^Bearer /)
      expect(resumedToken).not.toBe(firstToken)
    } finally {
      await second.close()
    }
  })

  it('cancels an active ACP prompt and reports a cancelled terminal event', async () => {
    const child = new FakeAcpProcess({ holdPrompt: true })
    const backend = new DshAcpBackend({ spawnImpl: spawnFake(child) })
    await backend.health()
    await backend.createSession({ sessionKey: 'topic-2', workspace: { key: 'workspace', path: '/workspace' } })
    const events: AgentEvent[] = []
    const iterator = backend.prompt('dsh-session-1', { promptId: 'p2', text: 'long task' }, {
      signal: new AbortController().signal,
      requestTool: async () => undefined,
    })
    const consume = (async () => {
      for await (const event of iterator) events.push(event)
    })()
    await new Promise(resolve => setTimeout(resolve, 0))
    await backend.cancel('dsh-session-1', 'user cancelled')
    await consume
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
    expect(child.received.some(item => item.method === 'session/cancel')).toBe(true)
    await backend.close()
  })
  it('runs different sessions concurrently and attributes Team tool calls by session token', async () => {
    const child = new ConcurrentAcpProcess()
    const backend = new DshAcpBackend({ spawnImpl: spawnFake(child), maxConcurrentPrompts: 2 })
    backend.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    try {
      await backend.health()
      expect(backend.capabilities().capabilities).toContain('prompt.concurrent')
      const first = await backend.createSession({ sessionKey: 'topic-a', workspace: { key: 'workspace', path: '/workspace' } })
      const second = await backend.createSession({ sessionKey: 'topic-b', workspace: { key: 'workspace', path: '/workspace' } })
      const newSessions = child.received.filter(item => item.method === 'session/new')
      const tokenOf = (index: number): string => {
        const params = newSessions[index]?.params as { mcpServers?: readonly { headers?: readonly { name?: string; value?: string }[] }[] } | undefined
        const authorization = params?.mcpServers?.[0]?.headers?.find(header => header.name === 'Authorization')?.value
        if (authorization === undefined) throw new Error('session MCP token expected')
        return authorization.slice('Bearer '.length)
      }
      const firstToken = tokenOf(0)
      const secondToken = tokenOf(1)
      expect(firstToken).not.toBe(secondToken)

      const consume = (sessionId: string, label: string): Promise<void> => (async () => {
        for await (const _event of backend.prompt(sessionId, { promptId: `prompt-${label}`, text: 'coordinate' }, {
          signal: new AbortController().signal,
          requestTool: async () => `tool:${label}`,
        })) { /* consume */ }
      })()
      const firstRun = consume(first.sessionId, 'a')
      const secondRun = consume(second.sessionId, 'b')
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

})

describe('dsh ACP launcher argv (profile + overlay patches)', () => {
  it('defaults to the acp profile with no patch overlays', async () => {
    const child = new FakeAcpProcess()
    const spawned: { command?: string; args?: readonly string[] } = {}
    const backend = new DshAcpBackend({
      spawnImpl: ((command, args) => {
        spawned.command = command
        spawned.args = args
        return child as unknown as ReturnType<DshAcpSpawn>
      }) as DshAcpSpawn,
    })
    await backend.health()
    expect(spawned.command).toBe('dsh')
    expect(spawned.args).toEqual(['--profile', 'acp'])
    await backend.close()
  })

  it('selects a custom profile and appends repeatable --patch overlays', async () => {
    const child = new FakeAcpProcess()
    let spawnedArgs: readonly string[] = []
    const backend = new DshAcpBackend({
      profile: 'acp-minimal',
      patchPaths: ['/opt/she/dsh-acp/acp-minimal.cordis.patch.yml', ' ', '/extra/other.yml'],
      spawnImpl: ((_command, args) => {
        spawnedArgs = args
        return child as unknown as ReturnType<DshAcpSpawn>
      }) as DshAcpSpawn,
    })
    await backend.health()
    expect(spawnedArgs).toEqual([
      '--profile', 'acp-minimal',
      '--patch', '/opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
      '--patch', '/extra/other.yml',
    ])
    await backend.close()
  })

  it('keeps an explicit args override authoritative', async () => {
    const child = new FakeAcpProcess()
    let spawnedArgs: readonly string[] = []
    const backend = new DshAcpBackend({
      args: ['--profile', 'acp', '--patch', '/manual.yml'],
      profile: 'acp-minimal',
      patchPaths: ['/ignored.yml'],
      spawnImpl: ((_command, args) => {
        spawnedArgs = args
        return child as unknown as ReturnType<DshAcpSpawn>
      }) as DshAcpSpawn,
    })
    await backend.health()
    expect(spawnedArgs).toEqual(['--profile', 'acp', '--patch', '/manual.yml'])
    await backend.close()
  })
})
