import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@she/protocol'
import type { AcpProcess } from '@she/agent-runtime'
import { FakeAcpProcess, fakeAcpSpawn } from '@she/agent-runtime/testing'
import { CODEX_ACP_PROFILE, CodexAcpBackend } from '../src/index.js'

const CODEX_CONFIG_OPTIONS = [
  {
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: 'mock-model',
    options: [
      { value: 'mock-model', name: 'mock-model', description: null },
      { value: 'gpt-6.3-astra', name: '6.3 Astra', description: 'Flagship model' },
    ],
  },
  {
    type: 'select',
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    currentValue: 'agent',
    options: [
      { value: 'read-only', name: 'Read-only' },
      { value: 'workspace-write', name: 'Workspace access' },
      { value: 'agent', name: 'Auto review' },
      { value: 'agent-full-access', name: 'Full access' },
    ],
  },
  {
    type: 'select',
    id: 'collaboration_mode',
    name: 'Collaboration mode',
    category: 'collaboration_mode',
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }],
  },
]

describe('OpenAI Codex ACP bare model ids', () => {
  it('keeps slash-containing model ids intact and selects them by raw value', async () => {
    const configOptions = [{
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: 'MiniMax/minimax-m4',
      options: [
        { value: 'qwen4-max', name: 'Qwen4 Max', description: null },
        { value: 'MiniMax/minimax-m4', name: 'MiniMax M4', description: null },
        { value: 'vendor/model#tag', name: 'Tagged', description: null },
      ],
    }]
    const child = new FakeAcpProcess({ sessionIdPrefix: 'codex-slash', configOptions })
    const backend = new CodexAcpBackend({
      spawnImpl: fakeAcpSpawn(child),
      defaultWorkspacePath: '/workspace',
    })

    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'acp', modelId: 'qwen4-max', name: 'Qwen4 Max', variants: [] },
      { providerId: 'acp', modelId: 'MiniMax/minimax-m4', name: 'MiniMax M4', variants: [] },
      { providerId: 'acp', modelId: 'vendor/model#tag', name: 'Tagged', variants: [] },
    ])
    const session = await backend.createSession({
      sessionKey: 'topic-slash',
      workspace: { key: 'workspace', path: '/workspace' },
      // Control-plane reconciliation normalizes a single managed route to
      // she-proxy while preserving the full upstream model id.
      model: { providerId: 'she-proxy', modelId: 'MiniMax/minimax-m4' },
    })
    expect(child.received.find(item => item.method === 'session/set_config_option')?.params).toMatchObject({
      sessionId: session.sessionId,
      configId: 'model',
      value: 'MiniMax/minimax-m4',
    })
    await backend.close()
  })
})

describe('OpenAI Codex ACP runtime backend', () => {
  it('uses the pinned Codex ACP contract: configOptions models, resume/close and Team MCP injection', async () => {
    const child = new FakeAcpProcess({ sessionIdPrefix: 'codex-session', configOptions: CODEX_CONFIG_OPTIONS })
    const backend = new CodexAcpBackend({
      spawnImpl: fakeAcpSpawn(child),
      defaultWorkspacePath: '/workspace',
      runtimeVersion: '2.16.1',
    })

    expect(CODEX_ACP_PROFILE).toMatchObject({
      adapterId: 'codex',
      defaultBinary: 'codex-acp',
      session: { resumeMethod: 'session/resume', closeOnDispose: true, closeCatalogSession: true },
    })
    await expect(backend.health()).resolves.toMatchObject({ ok: true, adapterId: 'codex', version: '2.16.1' })
    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'acp', modelId: 'mock-model', name: 'mock-model', variants: [] },
      { providerId: 'acp', modelId: 'gpt-6.3-astra', name: '6.3 Astra', variants: [] },
    ])
    expect(child.received.some(item => item.method === 'session/close')).toBe(true)

    backend.setTeamMcpServerUrl('http://127.0.0.1:8765/mcp')
    const session = await backend.createSession({
      sessionKey: 'topic-codex',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'acp', modelId: 'gpt-6.3-astra' },
    })
    expect(session).toMatchObject({
      sessionId: 'codex-session-2',
      sessionKey: 'topic-codex',
      model: { providerId: 'acp', modelId: 'gpt-6.3-astra' },
    })
    const newRequest = child.received.filter(item => item.method === 'session/new').at(-1)
    expect(newRequest?.params).toMatchObject({
      cwd: '/workspace',
      mcpServers: [{
        name: 'she_team',
        type: 'http',
        url: 'http://127.0.0.1:8765/mcp',
        headers: [{ name: 'Authorization', value: expect.stringMatching(/^Bearer /) }],
      }],
    })
    expect(child.received.find(item => item.method === 'session/set_config_option')?.params).toMatchObject({
      sessionId: 'codex-session-2',
      configId: 'model',
      value: 'gpt-6.3-astra',
    })

    await backend.disposeSession('codex-session-2')
    expect(child.received.filter(item => item.method === 'session/close').at(-1)?.params).toMatchObject({ sessionId: 'codex-session-2' })
    await backend.close()
  })

  it('resumes over session/resume with a fresh Team MCP token', async () => {
    const child = new FakeAcpProcess({ sessionIdPrefix: 'codex-session', configOptions: CODEX_CONFIG_OPTIONS })
    const backend = new CodexAcpBackend({ spawnImpl: fakeAcpSpawn(child) })
    backend.setTeamMcpServerUrl('http://127.0.0.1:8765/mcp')
    const resumed = await backend.resumeSession('codex-session-stored')
    expect(resumed.sessionId).toBe('codex-session-stored')
    expect(child.received.find(item => item.method === 'session/resume')?.params).toMatchObject({
      sessionId: 'codex-session-stored',
      cwd: '/workspace',
      mcpServers: [{ name: 'she_team', type: 'http', url: 'http://127.0.0.1:8765/mcp' }],
    })
    await backend.close()
  })

  it('switches a configured provider model through SHE prompt override', async () => {
    const child = new FakeAcpProcess({ sessionIdPrefix: 'codex-session', configOptions: CODEX_CONFIG_OPTIONS })
    const backend = new CodexAcpBackend({ spawnImpl: fakeAcpSpawn(child) })
    await backend.health()
    const session = await backend.createSession({
      sessionKey: 'topic-switch',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    for await (const _event of backend.prompt(session.sessionId, {
      promptId: 'p-switch',
      text: 'switch model',
      model: { providerId: 'acp', modelId: 'gpt-6.3-astra' },
    }, {
      signal: new AbortController().signal,
      requestTool: async () => ({ ok: true }),
    })) {
      // consume the turn
    }
    expect(child.received.filter(item => item.method === 'session/set_config_option').at(-1)?.params).toMatchObject({
      sessionId: session.sessionId,
      configId: 'model',
      value: 'gpt-6.3-astra',
    })
    await expect(backend.getSession(session.sessionId)).resolves.toMatchObject({
      model: { providerId: 'acp', modelId: 'gpt-6.3-astra' },
    })
    await backend.close()
  })

  it('restarts the Codex bridge after config/catalog changes so she-proxy BYOK models stay selectable', async () => {
    const root = mkdtempSync(join(tmpdir(), 'she-codex-reload-'))
    const codexHome = join(root, '.codex')
    mkdirSync(codexHome, { recursive: true })
    const configPath = join(codexHome, 'config.toml')
    const catalogPath = join(codexHome, 'she-model-catalog.json')
    writeFileSync(configPath, 'model_provider = "she-proxy"\nmodel = "old-model"\n')
    writeFileSync(catalogPath, '{"models":[]}\n')

    const first = new FakeAcpProcess({ sessionIdPrefix: 'codex-old', configOptions: CODEX_CONFIG_OPTIONS })
    const second = new FakeAcpProcess({
      sessionIdPrefix: 'codex-new',
      configOptions: [{
        type: 'select',
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'gemini-4-carbon',
        options: [{ value: 'gemini-4-carbon', name: 'Gemini 4 Carbon', description: null }],
      }],
    })
    const children = [first, second]
    const backend = new CodexAcpBackend({
      spawnImpl: () => {
        const next = children.shift()
        if (next === undefined) throw new Error('unexpected extra Codex ACP spawn')
        return next as unknown as AcpProcess
      },
      env: { ...process.env, HOME: root, CODEX_HOME: codexHome, SHE_MODEL_PROXY_API_KEY: 'placeholder' },
      defaultWorkspacePath: '/workspace',
    })

    try {
      await expect(backend.listModels()).resolves.toContainEqual({
        providerId: 'acp', modelId: 'gpt-6.3-astra', name: '6.3 Astra', variants: [],
      })

      // Route reassignment rewrites config.toml and the managed catalog while
      // the Codex app-server is still running. Codex caches the catalog in
      // memory, so the bridge must restart before the next selection.
      writeFileSync(configPath, 'model_provider = "she-proxy"\nmodel = "gemini-4-carbon"\n')
      writeFileSync(catalogPath, '{"models":[{"slug":"gemini-4-carbon"}]}\n')

      const session = await backend.createSession({
        sessionKey: 'topic-reload',
        workspace: { key: 'workspace', path: '/workspace' },
        model: { providerId: 'she-proxy', modelId: 'gemini-4-carbon' },
      })
      expect(session).toMatchObject({
        sessionId: 'codex-new-1',
        model: { providerId: 'she-proxy', modelId: 'gemini-4-carbon' },
      })
      expect(first.killed).toBe(true)
      expect(second.received.find(item => item.method === 'session/set_config_option')?.params).toMatchObject({
        sessionId: 'codex-new-1',
        configId: 'model',
        value: 'gemini-4-carbon',
      })
    } finally {
      await backend.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps a real Codex shell approval in the shell branch even when the command title mentions mcp', async () => {
    const child = new FakeAcpProcess({
      sessionIdPrefix: 'codex-session',
      configOptions: CODEX_CONFIG_OPTIONS,
      withPermission: true,
      toolCallUpdate: {
        toolCallId: 'tool-1',
        title: 'npm install mcp-server',
        status: 'in_progress',
        rawInput: { command: "/bin/bash -lc 'npm install mcp-server'", cwd: '/workspace' },
      },
      permissionToolCall: {
        toolCallId: 'tool-1',
        title: 'npm install mcp-server',
        rawInput: { command: "/bin/bash -lc 'npm install mcp-server'", cwd: '/workspace' },
        kind: 'execute',
        status: 'pending',
      },
    })
    const backend = new CodexAcpBackend({ spawnImpl: fakeAcpSpawn(child) })
    await backend.health()
    const session = await backend.createSession({
      sessionKey: 'topic-codex-shell',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    let permission: AgentEvent | undefined
    for await (const event of backend.prompt(session.sessionId, { promptId: 'p-codex-shell', text: 'install' }, {
      signal: new AbortController().signal,
      requestTool: async () => ({ ok: true }),
    })) {
      if (event.kind !== 'permission-request') continue
      permission = event
      await backend.replyInteraction(session.sessionId, event.requestId, { optionId: 'allow-once' })
    }
    expect(permission).toMatchObject({
      kind: 'permission-request',
      toolName: 'npm install mcp-server',
      toolKind: 'execute',
      action: {
        kind: 'shell',
        toolName: 'npm install mcp-server',
        command: "/bin/bash -lc 'npm install mcp-server'",
      },
    })
    await backend.close()
  })

  it('maps prompt updates, permission replies and rejects invented agent presets', async () => {
    const child = new FakeAcpProcess({
      sessionIdPrefix: 'codex-session',
      configOptions: CODEX_CONFIG_OPTIONS,
      withPermission: true,
    })
    const backend = new CodexAcpBackend({ spawnImpl: fakeAcpSpawn(child) })
    await backend.health()
    await expect(backend.createSession({
      sessionKey: 'topic-preset',
      workspace: { key: 'workspace', path: '/workspace' },
      agentPreset: 'standard',
    })).rejects.toMatchObject({ code: 'invalid_request' })

    const session = await backend.createSession({
      sessionKey: 'topic-permission',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'acp', modelId: 'mock-model' },
    })
    const events: AgentEvent[] = []
    for await (const event of backend.prompt(session.sessionId, { promptId: 'p-codex', text: 'inspect' }, {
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
})
