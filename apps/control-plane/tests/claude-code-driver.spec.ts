import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { SandboxBrokerClient } from '@she/client'
import type { AgentInstanceView, SandboxExecRequest, SandboxExecResult, SandboxView } from '@she/protocol'
import { ClaudeCodeSandboxDriver } from '../src/agent-runtime/claude-code-driver.js'

async function startFakeSidecar(): Promise<{ readonly endpoint: string; readonly close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    const path = request.url ?? '/'
    const value = path === '/v1/health'
      ? { ok: true, adapterId: 'claude-code', protocolVersion: 'she-agent-runtime.v1', version: '0.118.1', checkedAt: 1 }
      : path === '/v1/capabilities'
        ? { protocolVersion: 'she-agent-runtime.v1', adapterId: 'claude-code', displayName: 'Claude Code (ACP)', capabilities: ['session.create', 'session.resume', 'session.dispose', 'prompt.stream', 'prompt.cancel', 'prompt.concurrent', 'interaction.permission', 'models.list', 'models.prompt-override', 'tools.host-mediated'] }
        : path === '/v1/models' ? [{ providerId: 'acp', modelId: 'default', name: 'Default (recommended)', variants: [] }] : undefined
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, value }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fake sidecar has no port')
  return { endpoint: `http://127.0.0.1:${String(address.port)}`, close: async () => await new Promise<void>(resolve => server.close(() => resolve())) }
}

const execResult: SandboxExecResult = { exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }
const broker = { exec: async (_name: string, _request: SandboxExecRequest) => execResult } as unknown as SandboxBrokerClient

function sandbox(endpoint: string): SandboxView {
  return {
    name: 'sbx-claude',
    role: 'worker',
    agentId: 'claude-code-acp',
    status: 'running',
    createdAt: 1,
    health: 'ok',
    networkMode: 'model-proxy',
    agentRuntime: { kind: 'claude-code', mode: 'http', containerPort: 4106, healthPath: '/v1/health', endpoint, state: 'running' },
    modelProxy: {
      endpoint: 'http://proxy/v1', sidecarName: 'sidecar', state: 'running',
      agentConfig: { status: 'configured', agentKind: 'claude-code', path: '/home/agent/.claude/settings.json' },
    },
  } as unknown as SandboxView
}

const agent = {
  id: 'sandbox:sbx-claude:claude-code', displayName: 'claude', kind: 'claude-code', adapterId: 'claude-code',
  runtime: 'sandbox', sandboxName: 'sbx-claude', health: 'healthy', enabled: true, capabilities: ['agent.prompt'],
} as AgentInstanceView

describe('Claude Code ACP sidecar driver', () => {
  it('classifies model-proxy as host-managed and egress as sandbox-native', () => {
    const driver = new ClaudeCodeSandboxDriver()
    const modelProxy = sandbox('http://127.0.0.1:1')
    expect(driver.credentialRef('sbx-claude')).toBe('sandbox-home:sbx-claude:/home/agent/.claude')
    expect(driver.classify({ sandbox: modelProxy, broker })).toMatchObject({ runtimeClass: 'managed', authMode: 'host-model-proxy', credentialBoundary: 'host-only' })
    expect(driver.classify({ sandbox: { ...modelProxy, networkMode: 'egress' }, broker })).toMatchObject({ runtimeClass: 'custom', authMode: 'sandbox-native-account' })
  })

  it('reports health, model catalog, Team MCP and official configOptions diagnostics', async () => {
    const fake = await startFakeSidecar()
    try {
      const driver = new ClaudeCodeSandboxDriver()
      const result = await driver.diagnostics({ sandbox: sandbox(fake.endpoint), broker, agent })
      expect(result.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'credential', status: 'ok' }),
        expect.objectContaining({ id: 'model-proxy', status: 'ok' }),
        expect.objectContaining({ id: 'runtime', status: 'ok' }),
        expect.objectContaining({ id: 'team-tools', status: 'ok' }),
        expect.objectContaining({ id: 'prompt-concurrency', status: 'ok' }),
        expect.objectContaining({ id: 'agent-preset', status: 'ok' }),
      ]))
      expect(result).toMatchObject({
        modelDiscovery: true,
        supportsModelOverride: true,
        info: {
          adapter: 'claude-code',
          runtime: 'she-runtime-sidecar',
          agentPresets: 'official-acp-config-options',
          workerSubagentPolicy: 'standard',
        },
      })
    } finally {
      await fake.close()
    }
  })
})
