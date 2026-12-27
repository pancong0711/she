import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@she/protocol'
import { FakeAcpProcess, fakeAcpSpawn } from '@she/agent-runtime/testing'
import { ClaudeCodeAcpBackend } from '../src/index.js'

const CLAUDE_CONFIG_OPTIONS = [
  {
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: 'glm-5.4',
    options: [
      { value: 'default', name: 'Default (recommended)', description: 'glm-5.4' },
      { value: 'glm-5.4', name: 'glm-5.4', description: '' },
      { value: 'deepseek-v3', name: 'deepseek-v3', description: '' },
      { value: 'claude-opus-4-5', name: 'claude-opus-4-5', description: '' },
    ],
  },
  {
    type: 'select',
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    currentValue: 'auto',
    options: [{ value: 'auto', name: 'Auto' }],
  },
]

describe('Claude Code ACP bare model ids', () => {
  it('preserves slash-containing model ids while hiding the synthetic default row', async () => {
    const configOptions = [{
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: 'MiniMax/minimax-m4',
      options: [
        { value: 'default', name: 'Default (recommended)' },
        { value: 'MiniMax/minimax-m4', name: 'MiniMax M4' },
      ],
    }]
    const child = new FakeAcpProcess({ sessionIdPrefix: 'claude-slash', configOptions })
    const backend = new ClaudeCodeAcpBackend({ spawnImpl: fakeAcpSpawn(child) })

    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'acp', modelId: 'MiniMax/minimax-m4', name: 'MiniMax M4', variants: [] },
    ])
    await backend.close()
  })
})

describe('Claude Code ACP runtime backend', () => {
  it('lists concrete availableModels while hiding ACP default, then selects a route model on create', async () => {
    const child = new FakeAcpProcess({ sessionIdPrefix: 'claude-session', configOptions: CLAUDE_CONFIG_OPTIONS })
    const backend = new ClaudeCodeAcpBackend({
      spawnImpl: fakeAcpSpawn(child),
      defaultWorkspacePath: '/workspace',
      acpSessionMeta: { claudeCode: { options: { disallowedTools: ['Agent'] } } },
    })
    await expect(backend.health()).resolves.toMatchObject({ ok: true, adapterId: 'claude-code' })
    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'acp', modelId: 'glm-5.4', name: 'glm-5.4', variants: [] },
      { providerId: 'acp', modelId: 'deepseek-v3', name: 'deepseek-v3', variants: [] },
      { providerId: 'acp', modelId: 'claude-opus-4-5', name: 'claude-opus-4-5', variants: [] },
    ])
    const helperNew = child.received.find(item => item.method === 'session/new')
    expect(helperNew?.params).toMatchObject({
      mcpServers: [],
      _meta: { claudeCode: { options: { disallowedTools: ['Agent'] } } },
    })
    expect(child.received.some(item => item.method === 'session/close')).toBe(true)

    backend.setTeamMcpServerUrl('http://127.0.0.1:2345/mcp')
    const session = await backend.createSession({
      sessionKey: 'topic-claude',
      workspace: { key: 'workspace', path: '/workspace' },
      model: { providerId: 'acp', modelId: 'deepseek-v3' },
    })
    expect(session).toMatchObject({ sessionId: 'claude-session-2', model: { providerId: 'acp', modelId: 'deepseek-v3' } })
    const createRequest = child.received.filter(item => item.method === 'session/new').at(-1)
    expect(createRequest?.params).toMatchObject({
      cwd: '/workspace',
      mcpServers: [{
        name: 'she_team',
        type: 'http',
        url: 'http://127.0.0.1:2345/mcp',
        headers: [{ name: 'Authorization', value: expect.stringMatching(/^Bearer /) }],
      }],
      _meta: { claudeCode: { options: { disallowedTools: ['Agent'] } } },
    })
    expect(child.received.find(item => item.method === 'session/set_config_option')?.params).toMatchObject({
      sessionId: 'claude-session-2',
      configId: 'model',
      value: 'deepseek-v3',
    })

    await backend.disposeSession('claude-session-2')
    expect(child.received.filter(item => item.method === 'session/close').at(-1)?.params).toMatchObject({ sessionId: 'claude-session-2' })
    await backend.close()
  })

  it('switches models through SHE prompt override using session/set_config_option', async () => {
    const child = new FakeAcpProcess({ sessionIdPrefix: 'claude-session', configOptions: CLAUDE_CONFIG_OPTIONS })
    const backend = new ClaudeCodeAcpBackend({ spawnImpl: fakeAcpSpawn(child) })
    await backend.health()
    const session = await backend.createSession({
      sessionKey: 'topic-switch',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    for await (const _event of backend.prompt(session.sessionId, {
      promptId: 'prompt-switch',
      text: 'switch model',
      model: { providerId: 'acp', modelId: 'glm-5.4' },
    }, {
      signal: new AbortController().signal,
      requestTool: async () => ({ ok: true }),
    })) {
      // consume the turn
    }
    const lastSet = child.received.filter(item => item.method === 'session/set_config_option').at(-1)
    expect(lastSet?.params).toMatchObject({
      sessionId: session.sessionId,
      configId: 'model',
      value: 'glm-5.4',
    })
    await expect(backend.getSession(session.sessionId)).resolves.toMatchObject({
      model: { providerId: 'acp', modelId: 'glm-5.4' },
    })
    await backend.close()
  })

  it('resumes with session/resume and forwards the session meta again', async () => {
    const child = new FakeAcpProcess({ sessionIdPrefix: 'claude-session', configOptions: CLAUDE_CONFIG_OPTIONS })
    const backend = new ClaudeCodeAcpBackend({
      spawnImpl: fakeAcpSpawn(child),
      acpSessionMeta: { claudeCode: { options: { disallowedTools: ['Agent'] } } },
    })
    backend.setTeamMcpServerUrl('http://127.0.0.1:2345/mcp')
    const resumed = await backend.resumeSession('claude-session-stored')
    expect(resumed.sessionId).toBe('claude-session-stored')
    expect(child.received.find(item => item.method === 'session/resume')?.params).toMatchObject({
      sessionId: 'claude-session-stored',
      cwd: '/workspace',
      mcpServers: [{ name: 'she_team', type: 'http', url: 'http://127.0.0.1:2345/mcp' }],
      _meta: { claudeCode: { options: { disallowedTools: ['Agent'] } } },
    })
    await backend.close()
  })

  it('maps ACP session/request_permission to a structured permission-request event', async () => {
    const child = new FakeAcpProcess({
      sessionIdPrefix: 'claude-session',
      withPermission: true,
      permissionToolCall: {
        toolCallId: 'tool-1',
        name: 'Bash',
        title: 'git push origin main',
        kind: 'execute',
        rawInput: { command: 'git push origin main' },
      },
      permissionOptions: [
        { optionId: 'reject', name: 'No', kind: 'reject_once' },
        { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
        { optionId: 'allow-with-updates', name: 'Yes, and allow for this session', kind: 'allow_always' },
      ],
    })
    const backend = new ClaudeCodeAcpBackend({ spawnImpl: fakeAcpSpawn(child) })
    await backend.health()
    const session = await backend.createSession({
      sessionKey: 'topic-permission',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    const events: AgentEvent[] = []
    for await (const event of backend.prompt(session.sessionId, {
      promptId: 'p-permission',
      text: 'push the branch',
    }, {
      signal: new AbortController().signal,
      requestTool: async () => ({ ok: true }),
    })) {
      events.push(event)
      if (event.kind === 'permission-request') {
        expect(event).toMatchObject({
          kind: 'permission-request',
          requestId: '77',
          toolName: 'Bash',
          toolKind: 'execute',
          action: {
            kind: 'shell',
            toolName: 'Bash',
            command: 'git push origin main',
            detail: 'git push origin main',
          },
          options: [
            { optionId: 'reject', effect: 'reject', scope: 'once', label: 'No' },
            { optionId: 'allow-once', effect: 'approve', scope: 'once', label: 'Yes' },
            { optionId: 'allow-with-updates', effect: 'approve', scope: 'session', label: 'Yes, and allow for this session' },
          ],
        })
        await backend.replyInteraction(session.sessionId, event.requestId, { optionId: 'allow-once' })
      }
    }
    expect(events.some(event => event.kind === 'permission-request')).toBe(true)
    expect(events.some(event => event.kind === 'interaction-request')).toBe(false)
    expect(child.received.find(item => item.id === 77 && item.result !== undefined)).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow-once' } },
    })
    await backend.close()
  })
})
