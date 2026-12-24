import { describe, expect, it } from 'vitest'
import type { AgentEvent, AgentInteractionAnswer, AgentModelOptionView } from '@she/protocol'
import {
  RuntimeHttpAdapter,
  RuntimeHttpClient,
  RuntimeSidecarServer,
  runRuntimeConformance,
  type RuntimeBackend,
  type RuntimeBackendPromptContext,
  type RuntimePromptRequest,
  type RuntimeSessionCreateRequest,
  type RuntimeSessionResumeRequest,
  type RuntimeSessionView,
} from '../src/index.js'

class FakeBackend implements RuntimeBackend {
  readonly sessions = new Map<string, RuntimeSessionView>()
  lastInteraction: { readonly sessionId: string; readonly interactionId: string; readonly answer: AgentInteractionAnswer } | undefined
  cancelReason: string | undefined
  lastPromptInput: RuntimePromptRequest | undefined
  lastCreateInput: RuntimeSessionCreateRequest | undefined
  lastResumeInput: RuntimeSessionResumeRequest | undefined
  private sequence = 0

  capabilities() {
    return {
      protocolVersion: 'she-agent-runtime.v1' as const,
      adapterId: 'fake',
      displayName: 'Fake Runtime',
      runtimeVersion: '1.0.0',
      capabilities: [
        'session.create', 'session.resume', 'session.dispose', 'prompt.stream', 'prompt.cancel',
        'events.live', 'interaction.permission', 'tools.host-mediated', 'models.list',
      ] as const,
    }
  }

  health() {
    return { ok: true, adapterId: 'fake', protocolVersion: 'she-agent-runtime.v1' as const, version: '1.0.0', checkedAt: 1 }
  }

  async listModels(): Promise<readonly AgentModelOptionView[]> {
    return [{ providerId: 'fake', modelId: 'fake-model', variants: [] }]
  }

  async createSession(input: RuntimeSessionCreateRequest): Promise<RuntimeSessionView> {
    this.lastCreateInput = input
    this.sequence += 1
    const session: RuntimeSessionView = {
      sessionId: `session-${String(this.sequence)}`,
      sessionKey: input.sessionKey,
      workspace: input.workspace,
      state: 'idle',
      createdAt: 1,
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.agentPreset === undefined ? {} : { agentPreset: input.agentPreset }),
    }
    this.sessions.set(session.sessionId, session)
    return session
  }

  async getSession(sessionId: string): Promise<RuntimeSessionView | undefined> {
    return this.sessions.get(sessionId)
  }

  async resumeSession(sessionId: string, input?: RuntimeSessionResumeRequest): Promise<RuntimeSessionView> {
    this.lastResumeInput = input
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    return session
  }

  async disposeSession(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId)
  }

  async *prompt(sessionId: string, input: RuntimePromptRequest, context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent> {
    this.lastPromptInput = input
    yield { kind: 'text-delta', text: 'hello ' }
    if (input.metadata?.tool === 'team_context') {
      try {
        const result = await context.requestTool('team_context', {})
        yield { kind: 'text-delta', text: JSON.stringify(result) }
      } catch (error) {
        yield { kind: 'text-delta', text: error instanceof Error ? error.message : String(error) }
      }
    }
    yield { kind: 'interaction-request', interactionId: 'interaction-1', title: 'Continue?', fields: [] }
    yield { kind: 'turn-end', reason: 'completed' }
    void sessionId
  }

  async cancel(_sessionId: string, reason?: string): Promise<void> {
    this.cancelReason = reason
  }

  async replyInteraction(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void> {
    this.lastInteraction = { sessionId, interactionId, answer }
  }

  async *subscribeEvents(sessionId: string, after?: string): AsyncIterable<{ readonly type: 'event'; readonly cursor?: string; readonly event: AgentEvent }> {
    void sessionId
    if (after !== undefined) return
    yield { type: 'event', cursor: 'evt:1', event: { kind: 'text-delta', text: 'background' } }
    yield { type: 'event', cursor: 'evt:2', event: { kind: 'turn-end', reason: 'completed' } }
  }
}

function deferred<T = void>(): { readonly promise: Promise<T>; readonly resolve: (value: T | PromiseLike<T>) => void } {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>(resolvePromise => { resolve = resolvePromise })
  return { promise, resolve }
}

class ConcurrentToolBackend extends FakeBackend {
  readonly firstStarted = deferred()
  readonly releaseFirst = deferred()

  override async *prompt(sessionId: string, input: RuntimePromptRequest, context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent> {
    if (input.promptId === 'prompt-a') {
      this.firstStarted.resolve()
      await this.releaseFirst.promise
      yield { kind: 'turn-end', reason: 'completed' }
      return
    }
    if (input.promptId === 'prompt-b') {
      try {
        const value = await context.requestTool('team_context', {})
        yield { kind: 'text-delta', text: `tool-ok:${JSON.stringify(value)}` }
      } catch (error) {
        yield { kind: 'text-delta', text: `tool-error:${error instanceof Error ? error.message : String(error)}` }
      }
      yield { kind: 'turn-end', reason: 'completed' }
      return
    }
    yield { kind: 'turn-end', reason: 'completed' }
    void sessionId
  }
}

class SlowStreamingBackend extends FakeBackend {
  override async *prompt(_sessionId: string, _input: RuntimePromptRequest, _context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent> {
    yield { kind: 'text-delta', text: 'first' }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 80))
    yield { kind: 'turn-end', reason: 'completed' }
  }
}

async function harness(): Promise<{ backend: FakeBackend; server: RuntimeSidecarServer; client: RuntimeHttpClient; endpoint: string }> {
  const backend = new FakeBackend()
  const server = new RuntimeSidecarServer({ backend, bearerToken: 'secret', toolRequestTimeoutMs: 5_000 })
  const started = await server.start('127.0.0.1', 0)
  const client = new RuntimeHttpClient({ baseUrl: started.endpoint, bearerToken: 'secret' })
  return { backend, server, client, endpoint: started.endpoint }
}

describe('SHE Agent Runtime protocol v1', () => {
  it('serves health, capabilities, models and session lifecycle', async () => {
    const { client, server } = await harness()
    try {
      await expect(client.health()).resolves.toMatchObject({
        ok: true,
        adapterId: 'fake',
        protocolVersion: 'she-agent-runtime.v1',
        pid: process.pid,
        instanceId: expect.any(String),
        startedAt: expect.any(Number),
      })
      await expect(client.capabilities()).resolves.toMatchObject({ adapterId: 'fake', capabilities: expect.arrayContaining(['prompt.stream']) })
      await expect(client.listModels()).resolves.toEqual([{ providerId: 'fake', modelId: 'fake-model', variants: [] }])
      const session = await client.createSession({ sessionKey: 'topic-1', workspace: { key: 'workspace', path: '/workspace' } })
      await expect(client.getSession(session.sessionId)).resolves.toMatchObject({ sessionId: session.sessionId, sessionKey: 'topic-1' })
      await expect(client.resumeSession(session.sessionId)).resolves.toMatchObject({ sessionId: session.sessionId })
      await client.disposeSession(session.sessionId)
      const subscription = []
      for await (const line of client.subscribeEvents(session.sessionId)) subscription.push(line)
      expect(subscription.map(item => item.cursor)).toEqual(['evt:1', 'evt:2'])
      await expect(client.getSession(session.sessionId)).rejects.toMatchObject({ code: 'not_found' })
    } finally {
      await server.close()
    }
  })

  it('forwards per-session Team MCP tool allowlists on create and resume', async () => {
    const { client, server, backend } = await harness()
    try {
      const session = await client.createSession({
        sessionKey: 'surface-1',
        workspace: { key: 'workspace', path: '/workspace' },
        allowedTeamTools: ['task_publish_artifact'],
      })
      expect(backend.lastCreateInput?.allowedTeamTools).toEqual(['task_publish_artifact'])
      await client.resumeSession(session.sessionId, { allowedTeamTools: ['team_context'] })
      expect(backend.lastResumeInput).toEqual({ allowedTeamTools: ['team_context'] })
      await client.resumeSession(session.sessionId)
      expect(backend.lastResumeInput).toEqual({})
      await expect(client.resumeSession(session.sessionId, { allowedTeamTools: [''] }))
        .rejects.toMatchObject({ code: 'invalid_request' })
    } finally {
      await server.close()
    }
  })

  it('streams prompt events and round-trips host-mediated tool requests', async () => {
    const { client, server } = await harness()
    try {
      const session = await client.createSession({ sessionKey: 'topic-tool', workspace: { key: 'workspace', path: '/workspace' } })
      const events: AgentEvent[] = []
      for await (const line of client.prompt(session.sessionId, {
        promptId: 'prompt-1', text: 'use tool', metadata: { tool: 'team_context' },
      })) {
        if (line.type === 'event') events.push(line.event)
        if (line.type === 'tool-request') {
          expect(line.request.toolName).toBe('team_context')
          await client.replyToolRequest(session.sessionId, line.request.requestId, { ok: true, result: { teamId: 'team-1' } })
        }
      }
      expect(events).toContainEqual({ kind: 'text-delta', text: 'hello ' })
      expect(events).toContainEqual({ kind: 'text-delta', text: JSON.stringify({ teamId: 'team-1' }) })
      expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
    } finally {
      await server.close()
    }
  })

  it('works through RuntimeHttpAdapter with host tools and interaction replies', async () => {
    const { backend, server, endpoint } = await harness()
    try {
      let toolResult: unknown
      const adapter = new RuntimeHttpAdapter({
        baseUrl: endpoint,
        bearerToken: 'secret',
        agentId: 'sandbox:fake:agent',
        hostTools: {
          enabled: true,
          handleToolRequest: async request => {
            toolResult = request.input
            return { ok: true }
          },
        },
      })
      const session = await adapter.createSession({
        adapterId: 'fake',
        sessionKey: 'topic-adapter',
        workspace: { key: 'workspace', path: '/workspace' },
        agentPreset: 'minimal',
      })
      const events: AgentEvent[] = []
      for await (const envelope of adapter.prompt({
        promptId: 'task-1',
        sessionId: session.sessionId,
        text: 'do work',
        model: { providerId: 'fake', modelId: 'fake-model' },
        metadata: { taskId: 'task-1', topicId: 'topic-1', agentSessionId: 'she-session-1', tool: 'team_context' },
      })) events.push(envelope.event)
      expect(toolResult).toEqual({})
      expect(backend.lastCreateInput?.agentPreset).toBe('minimal')
      expect(backend.lastPromptInput?.model).toEqual({ providerId: 'fake', modelId: 'fake-model' })
      expect(events.some(event => event.kind === 'text-delta' && event.text.includes('ok'))).toBe(true)
      await adapter.replyInteraction(session.sessionId, 'interaction-1', { decision: 'allow' })
      expect(backend.lastInteraction).toMatchObject({ sessionId: session.sessionId, interactionId: 'interaction-1' })
      await adapter.cancel(session.sessionId, 'test cancel')
      expect(backend.cancelReason).toBe('test cancel')
    } finally {
      await server.close()
    }
  })

  it('enforces bearer auth and reports protocol conformance', async () => {
    const { client, server, endpoint } = await harness()
    try {
      const unauthorized = new RuntimeHttpClient({ baseUrl: endpoint })
      await expect(unauthorized.health()).rejects.toMatchObject({ status: 401, code: 'unauthorized' })
    } finally {
      await server.close()
    }
    const backend = new FakeBackend()
    const report = await runRuntimeConformance(backend, { promptProbe: true })
    expect(report.ok).toBe(true)
    expect(report.checks.map(item => item.id)).toContain('prompt.stream')
  })
  it('fences an in-flight prompt with runtime_restarted when the backend transport generation changes', async () => {
    class GenerationBackend extends FakeBackend {
      generation = 1

      override health() {
        return { ...super.health(), transportGeneration: this.generation }
      }

      override async *prompt(
        _sessionId: string,
        _input: RuntimePromptRequest,
        context: RuntimeBackendPromptContext,
      ): AsyncIterable<AgentEvent> {
        yield { kind: 'text-delta', text: 'before-restart' }
        await new Promise<void>(resolvePromise => {
          if (context.signal.aborted) {
            resolvePromise()
            return
          }
          context.signal.addEventListener('abort', () => resolvePromise(), { once: true })
        })
      }
    }

    const backend = new GenerationBackend()
    const server = new RuntimeSidecarServer({ backend })
    const started = await server.start('127.0.0.1', 0)
    const adapter = new RuntimeHttpAdapter({
      baseUrl: started.endpoint,
      identityProbeIntervalMs: 15,
      identityProbeTimeoutMs: 500,
    })
    try {
      const health = await adapter.health()
      expect(health).toMatchObject({ ok: true, pid: process.pid, transportGeneration: 1 })
      const session = await adapter.createSession({
        adapterId: 'fake',
        sessionKey: 'generation-test',
        workspace: { key: 'workspace', path: '/workspace' },
      })
      const events: AgentEvent[] = []
      for await (const envelope of adapter.prompt({
        promptId: 'prompt-generation',
        sessionId: session.sessionId,
        text: 'work',
      })) {
        events.push(envelope.event)
        if (envelope.event.kind === 'text-delta' && envelope.event.text === 'before-restart') {
          backend.generation = 2
        }
      }
      expect(events).toContainEqual({
        kind: 'error',
        error: expect.objectContaining({ code: 'runtime_restarted', retryable: true }),
      })
      expect(events.at(-1)).toMatchObject({ kind: 'turn-end', reason: 'error' })
      expect(adapter.runtimeIdentity()).toMatchObject({ transportGeneration: 2 })
    } finally {
      await server.close()
    }
  })

  it('does not apply the control-request timeout to a long streaming prompt', async () => {
    const backend = new SlowStreamingBackend()
    const server = new RuntimeSidecarServer({ backend })
    const started = await server.start('127.0.0.1', 0)
    const client = new RuntimeHttpClient({ baseUrl: started.endpoint, timeoutMs: 20 })
    try {
      const session = await client.createSession({ sessionKey: 'slow', workspace: { key: 'workspace', path: '/workspace' } })
      const events: AgentEvent[] = []
      for await (const line of client.prompt(session.sessionId, { promptId: 'slow-prompt', text: 'wait' })) {
        if (line.type === 'event') events.push(line.event)
      }
      expect(events).toEqual([
        { kind: 'text-delta', text: 'first' },
        { kind: 'turn-end', reason: 'completed' },
      ])
    } finally {
      await server.close()
    }
  })

  it('keeps pending tool requests isolated when another session prompt ends', async () => {
    const backend = new ConcurrentToolBackend()
    const server = new RuntimeSidecarServer({ backend, toolRequestTimeoutMs: 5_000 })
    const started = await server.start('127.0.0.1', 0)
    const client = new RuntimeHttpClient({ baseUrl: started.endpoint })
    try {
      const first = await client.createSession({ sessionKey: 'first', workspace: { key: 'workspace', path: '/workspace' } })
      const second = await client.createSession({ sessionKey: 'second', workspace: { key: 'workspace', path: '/workspace' } })
      const firstRead = (async () => {
        for await (const line of client.prompt(first.sessionId, { promptId: 'prompt-a', text: 'a' })) void line
      })()
      await backend.firstStarted.promise
      const secondEvents: AgentEvent[] = []
      for await (const line of client.prompt(second.sessionId, { promptId: 'prompt-b', text: 'b' })) {
        if (line.type === 'tool-request') {
          backend.releaseFirst.resolve()
          await client.replyToolRequest(second.sessionId, line.request.requestId, { ok: true, result: {} })
        }
        if (line.type === 'event') secondEvents.push(line.event)
      }
      await firstRead
      expect(secondEvents).toContainEqual({ kind: 'text-delta', text: 'tool-ok:{}' })
    } finally {
      await server.close()
    }
  })

  it('rejects a malformed tool reply without losing the pending request', async () => {
    const backend = new ConcurrentToolBackend()
    const server = new RuntimeSidecarServer({ backend, toolRequestTimeoutMs: 5_000 })
    const started = await server.start('127.0.0.1', 0)
    const client = new RuntimeHttpClient({ baseUrl: started.endpoint })
    try {
      const session = await client.createSession({ sessionKey: 'malformed', workspace: { key: 'workspace', path: '/workspace' } })
      const events: AgentEvent[] = []
      for await (const line of client.prompt(session.sessionId, { promptId: 'prompt-b', text: 'b' })) {
        if (line.type === 'tool-request') {
          const malformed = await fetch(`${started.endpoint}/v1/sessions/${encodeURIComponent(session.sessionId)}/tool-requests/${encodeURIComponent(line.request.requestId)}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ok: false }),
          })
          expect(malformed.status).toBe(400)
          await client.replyToolRequest(session.sessionId, line.request.requestId, { ok: true, result: { recovered: true } })
        }
        if (line.type === 'event') events.push(line.event)
      }
      expect(events).toContainEqual({ kind: 'text-delta', text: 'tool-ok:{"recovered":true}' })
    } finally {
      await server.close()
    }
  })

})
