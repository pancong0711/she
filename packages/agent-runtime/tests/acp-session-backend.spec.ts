import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@she/protocol'
import {
  AcpSessionBackend,
  type AcpHarnessProfile,
  type AcpSessionBackendConfig,
} from '../src/acp-session-backend.js'
import { FakeAcpProcess, fakeAcpSpawn } from '../src/testing/fake-acp-process.js'
import { SessionTeamMcpHost } from '../src/session-team-mcp-host.js'

const TEST_PROFILE: AcpHarnessProfile = {
  adapterId: 'fake-acp',
  displayName: 'Fake ACP',
  defaultBinary: 'fake-acp',
  defaultArgs: ['acp'],
  stopReasonLabel: 'Fake',
  defaults: { maxConcurrentPrompts: 2, controlTimeoutMs: 1_000, closeTimeoutMs: 20 },
  session: {
    resumeMethod: 'session/resume',
    closeOnDispose: true,
    closeCatalogSession: true,
  },
  sensitiveEnvKeys: ['TEST_SECRET'],
}

function createBackend(child: FakeAcpProcess, options: AcpSessionBackendConfig['options'] = {}): AcpSessionBackend {
  return new AcpSessionBackend({
    profile: TEST_PROFILE,
    options: {
      spawnImpl: fakeAcpSpawn(child),
      ...options,
    },
  })
}

describe('AcpSessionBackend shared contract', () => {
  it('maps lifecycle, model catalog, Team MCP token, prompt events and permission replies', async () => {
    const child = new FakeAcpProcess({ withPermission: true })
    const backend = createBackend(child, { runtimeVersion: '1.0.0' })
    await expect(backend.health()).resolves.toMatchObject({ ok: true, adapterId: 'fake-acp', version: '1.0.0' })
    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'provider-a', modelId: 'model-a', name: 'model-a', variants: [] },
      { providerId: 'provider-b', modelId: 'model-b', name: 'model-b', variants: [] },
    ])
    backend.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    const session = await backend.createSession({
      sessionKey: 'topic-1',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'provider-b', modelId: 'model-b' },
    })
    expect(session).toMatchObject({
      sessionKey: 'topic-1',
      model: { providerId: 'provider-b', modelId: 'model-b' },
    })
    const newSessionRequest = child.received.filter(item => item.method === 'session/new').at(-1)
    expect(newSessionRequest?.params).toMatchObject({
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
      expect.objectContaining({
        kind: 'permission-request',
        requestId: '77',
        toolName: 'Bash',
        toolKind: 'execute',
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
    await backend.close()
  })

  it('forwards opt-in workspace additionalDirectories to session/new and resume', async () => {
    const profile: AcpHarnessProfile = {
      ...TEST_PROFILE,
      session: {
        ...TEST_PROFILE.session,
        workspaceAdditionalDirectories: true,
      },
    }
    const child = new FakeAcpProcess()
    const backend = new AcpSessionBackend({
      profile,
      options: {
        spawnImpl: fakeAcpSpawn(child),
        additionalDirectories: ['/shared', '/outbox', '/inbox'],
      },
    })
    await backend.createSession({
      sessionKey: 'topic-shared',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    const created = child.received.filter(item => item.method === 'session/new').at(-1)
    expect(created?.params).toMatchObject({
      additionalDirectories: ['/shared', '/outbox', '/inbox'],
    })
    await backend.close()
  })

  it('completes a Kimi partial permission update from display content', async () => {
    const child = new FakeAcpProcess({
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
    const backend = createBackend(child)
    const session = await backend.createSession({ sessionKey: 'topic-kimi', workspace: { key: 'workspace', path: '/workspace' } })
    let permission: AgentEvent | undefined
    for await (const event of backend.prompt(session.sessionId, { promptId: 'p-kimi', text: 'work' }, {
      signal: new AbortController().signal,
      requestTool: async () => undefined,
    })) {
      if (event.kind !== 'permission-request') continue
      permission = event
      await backend.replyInteraction(session.sessionId, event.requestId, { optionId: 'allow-once' })
    }
    expect(permission).toMatchObject({
      kind: 'permission-request',
      toolName: 'Bash',
      action: { kind: 'shell', toolName: 'Bash', command: 'some-custom-command --flag' },
    })
    await backend.close()
  })

  it('merges an ACP ToolCallUpdate permission request with its prior tool call state', async () => {
    const child = new FakeAcpProcess({
      withPermission: true,
      toolCallUpdate: {
        toolCallId: 'tool-1',
        title: 'Bash',
        kind: 'other',
        status: 'in_progress',
        rawInput: { command: 'some-custom-command --flag' },
      },
      permissionToolCall: { toolCallId: 'tool-1' },
    })
    const backend = createBackend(child)
    const session = await backend.createSession({ sessionKey: 'topic-partial', workspace: { key: 'workspace', path: '/workspace' } })
    let permission: AgentEvent | undefined
    for await (const event of backend.prompt(session.sessionId, { promptId: 'p-partial', text: 'work' }, {
      signal: new AbortController().signal,
      requestTool: async () => undefined,
    })) {
      if (event.kind !== 'permission-request') continue
      permission = event
      await backend.replyInteraction(session.sessionId, event.requestId, { optionId: 'allow-once' })
    }
    expect(permission).toMatchObject({
      kind: 'permission-request',
      action: { kind: 'shell', toolName: 'Bash', command: 'some-custom-command --flag' },
    })
    await backend.close()
  })

  it('combines prior Codex MCP tool call state with request-level approval metadata', async () => {
    const child = new FakeAcpProcess({
      withPermission: true,
      toolCallUpdate: {
        toolCallId: 'tool-1',
        title: 'she_team: team_context',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { server: 'she_team', tool: 'team_context', arguments: {} },
        _meta: { is_mcp_tool_call: true },
      },
      permissionToolCall: { toolCallId: 'tool-1', kind: 'execute', status: 'pending' },
      permissionRequestMeta: { is_mcp_tool_approval: true },
    })
    const backend = createBackend(child)
    const session = await backend.createSession({ sessionKey: 'topic-codex-mcp', workspace: { key: 'workspace', path: '/workspace' } })
    let permission: AgentEvent | undefined
    for await (const event of backend.prompt(session.sessionId, { promptId: 'p-codex-mcp', text: 'work' }, {
      signal: new AbortController().signal,
      requestTool: async () => undefined,
    })) {
      if (event.kind !== 'permission-request') continue
      permission = event
      await backend.replyInteraction(session.sessionId, event.requestId, { optionId: 'allow-once' })
    }
    expect(permission).toMatchObject({
      kind: 'permission-request',
      action: {
        kind: 'mcp-tool',
        toolName: 'she_team: team_context',
        mcpServer: 'she_team',
        mcpTool: 'team_context',
      },
    })
    await backend.close()
  })

  it('rejects unsupported agentPreset instead of storing a fake effective value', async () => {
    const child = new FakeAcpProcess()
    const backend = createBackend(child)
    await expect(backend.createSession({
      sessionKey: 'topic-preset',
      workspace: { key: 'workspace', path: '/workspace' },
      agentPreset: 'minimal',
    })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(child.received.some(item => item.method === 'session/new')).toBe(false)
    await backend.close()
  })

  it('cleans pending interactions safely when the child exits during a prompt', async () => {
    const child = new FakeAcpProcess({ withPermission: true, holdPrompt: true })
    const backend = createBackend(child)
    const session = await backend.createSession({ sessionKey: 'topic-exit', workspace: { key: 'workspace', path: '/workspace' } })
    const firstGeneration = (await backend.health()).transportGeneration
    const promptEvents: AgentEvent[] = []
    const promptRun = (async () => {
      for await (const event of backend.prompt(session.sessionId, { promptId: 'p-exit-2', text: 'work' }, {
        signal: new AbortController().signal,
        requestTool: async () => undefined,
      })) promptEvents.push(event)
    })()
    while (!promptEvents.some(event => event.kind === 'permission-request')) {
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    child.activePrompts.clear()
    child.emit('exit', 1, null)
    await promptRun
    expect(promptEvents).toContainEqual({
      kind: 'error',
      error: expect.objectContaining({ code: 'runtime_restarted', retryable: true }),
    })
    expect(promptEvents.at(-1)).toMatchObject({ kind: 'turn-end', reason: 'error' })

    // The dead child is replaced on the next request; the generation moves on
    // and the stale activePrompt slot no longer causes a conflict.
    const restartedHealth = await backend.health()
    expect(restartedHealth.transportGeneration).toBeGreaterThan(firstGeneration ?? 0)
    const secondEvents: AgentEvent[] = []
    const secondRun = (async () => {
      for await (const event of backend.prompt(session.sessionId, { promptId: 'p-exit-3', text: 'again' }, {
        signal: new AbortController().signal,
        requestTool: async () => undefined,
      })) secondEvents.push(event)
    })()
    while (!secondEvents.some(event => event.kind === 'tool-call')) {
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    child.finishAll()
    await secondRun
    expect(secondEvents.at(-1)).toMatchObject({ kind: 'turn-end', reason: 'completed' })
    await backend.close()
  })

  it('maps a normalized she-proxy model back to the unique raw ACP choice', async () => {
    const child = new FakeAcpProcess()
    const backend = createBackend(child)
    const session = await backend.createSession({
      sessionKey: 'topic-proxy-provider',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'she-proxy-route-a', modelId: 'model-b' },
    })
    expect(session.model).toEqual({ providerId: 'she-proxy-route-a', modelId: 'model-b' })
    expect(child.received.find(item => item.method === 'session/set_config_option')?.params).toMatchObject({
      sessionId: session.sessionId,
      configId: 'model',
      value: 'provider-b/model-b',
    })
    await backend.close()
  })

  it('redacts configured sensitive env values from child-exit diagnostics', async () => {
    const secret = 'super-secret-value-123'
    const child = new FakeAcpProcess({ holdPrompt: true })
    const backend = createBackend(child, {
      env: { ...process.env, TEST_SECRET: secret },
    })
    const session = await backend.createSession({ sessionKey: 'topic-redact', workspace: { key: 'workspace', path: '/workspace' } })
    const events: AgentEvent[] = []
    const run = (async () => {
      for await (const event of backend.prompt(session.sessionId, { promptId: 'p-redact', text: 'work' }, {
        signal: new AbortController().signal,
        requestTool: async () => undefined,
      })) events.push(event)
    })()
    await new Promise(resolve => setTimeout(resolve, 0))
    child.stderr.write(`token ${secret} leaked`)
    child.activePrompts.clear()
    child.emit('exit', 2, null)
    await run
    expect(JSON.stringify(events)).not.toContain(secret)
    expect(JSON.stringify(events)).toContain('[REDACTED]')
    await backend.close()
  })
})

function lastTeamMcpToken(child: FakeAcpProcess, method: 'session/new' | 'session/resume'): string {
  const request = child.received.filter(item => item.method === method).at(-1)
  const params = request?.params as { readonly mcpServers?: readonly { readonly headers?: readonly { readonly value?: unknown }[] }[] } | undefined
  const value = params?.mcpServers?.[0]?.headers?.[0]?.value
  if (typeof value !== 'string' || !value.startsWith('Bearer ')) throw new Error('missing Team MCP bearer token')
  return value.slice('Bearer '.length)
}

describe('ACP Team MCP per-session tool surface', () => {
  it('binds the host-computed allowlist to the pending token and normalizes unknown names', async () => {
    const child = new FakeAcpProcess()
    const backend = createBackend(child)
    backend.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    const session = await backend.createSession({
      sessionKey: 'topic-surface',
      workspace: { key: 'workspace', path: '/workspace' },
      allowedTeamTools: ['team_context', 'task_publish_artifact', 'unknown-tool', 'team_context'],
    })
    const token = lastTeamMcpToken(child, 'session/new')
    expect(backend.teamToolsForToken(token)).toEqual(['team_context', 'task_publish_artifact'])
    expect(session.sessionId).toBeTruthy()
    await backend.close()
  })

  it('refreshes the active token surface on resume and preserves legacy full surface when omitted', async () => {
    const child = new FakeAcpProcess()
    const backend = createBackend(child)
    backend.setTeamMcpServerUrl('http://127.0.0.1:1234/mcp')
    const session = await backend.createSession({
      sessionKey: 'topic-surface-resume',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    const token = lastTeamMcpToken(child, 'session/new')
    expect(backend.teamToolsForToken(token)).toBeUndefined()

    await backend.resumeSession(session.sessionId, {
      allowedTeamTools: ['team_context', 'task_publish_artifact'],
    })
    expect(backend.teamToolsForToken(token)).toEqual(['team_context', 'task_publish_artifact'])

    await backend.resumeSession(session.sessionId, { allowedTeamTools: [] })
    expect(backend.teamToolsForToken(token)).toEqual([])
    await backend.close()
  })
})


describe('SessionTeamMcpHost tool surface integration', () => {
  it('filters tools/list from the token-bound ACP session surface', async () => {
    const child = new FakeAcpProcess()
    const backend = createBackend(child)
    const host = new SessionTeamMcpHost({ backend })
    const { endpoint } = await host.start()
    try {
      await backend.createSession({
        sessionKey: 'topic-host-surface',
        workspace: { key: 'workspace', path: '/workspace' },
        allowedTeamTools: ['task_publish_artifact'],
      })
      const token = lastTeamMcpToken(child, 'session/new')
      const request = (body: unknown) => fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      })
      const listed = await request({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      const payload = await listed.json() as { readonly result: { readonly tools: readonly { readonly name: string }[] } }
      expect(payload.result.tools.map(tool => tool.name)).toEqual(['task_publish_artifact'])

      const rejected = await request({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'team_context', arguments: {} },
      })
      expect(await rejected.json()).toMatchObject({
        result: {
          isError: true,
          content: [{ type: 'text', text: expect.stringContaining('not available for this session') }],
        },
      })
    } finally {
      await host.close()
      await backend.close()
    }
  })
})
