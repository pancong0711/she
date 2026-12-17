import { describe, expect, it } from 'vitest'
import { FakeAcpProcess, fakeAcpSpawn } from '@she/agent-runtime/testing'
import { ClaudeCodeAcpBackend } from '../src/index.js'

const CLAUDE_CONFIG_OPTIONS = [
  {
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: 'default',
    options: [
      { value: 'default', name: 'Default (recommended)', description: 'glm-5.4[1m]' },
      { value: 'opus', name: 'glm-5.4 (opus)', description: 'Custom Opus model' },
      { value: 'sonnet', name: 'glm-5.4 (sonnet)', description: 'Custom Sonnet model' },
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

describe('Claude Code ACP runtime backend', () => {
  it('uses the pinned Claude adapter contract: configOptions model, session/resume, session/close and _meta pass-through', async () => {
    const child = new FakeAcpProcess({ sessionIdPrefix: 'claude-session', configOptions: CLAUDE_CONFIG_OPTIONS })
    const backend = new ClaudeCodeAcpBackend({
      spawnImpl: fakeAcpSpawn(child),
      defaultWorkspacePath: '/workspace',
      acpSessionMeta: { claudeCode: { options: { disallowedTools: ['Agent'] } } },
    })
    await expect(backend.health()).resolves.toMatchObject({ ok: true, adapterId: 'claude-code' })
    await expect(backend.listModels()).resolves.toEqual([
      { providerId: 'acp', modelId: 'default', name: 'Default (recommended)', variants: [] },
      { providerId: 'acp', modelId: 'opus', name: 'glm-5.4 (opus)', variants: [] },
      { providerId: 'acp', modelId: 'sonnet', name: 'glm-5.4 (sonnet)', variants: [] },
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
      model: { providerId: 'acp', modelId: 'opus' },
    })
    expect(session).toMatchObject({ sessionId: 'claude-session-2', model: { providerId: 'acp', modelId: 'opus' } })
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
      value: 'opus',
    })

    await backend.disposeSession('claude-session-2')
    expect(child.received.filter(item => item.method === 'session/close').at(-1)?.params).toMatchObject({ sessionId: 'claude-session-2' })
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
})
