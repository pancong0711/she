import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { SandboxBrokerClient } from '@she/client'
import type { AgentInstanceView, SandboxExecRequest, SandboxExecResult, SandboxView } from '@she/protocol'
import { KimiSandboxDriver } from '../src/agent-runtime/kimi-driver.js'
import { McodeSandboxDriver } from '../src/agent-runtime/mcode-driver.js'

function execResult(overrides: Partial<SandboxExecResult> = {}): SandboxExecResult {
  return {
    exitCode: 0,
    stdout: '',
    stderr: '',
    truncated: false,
    timedOut: false,
    startedAt: 1,
    finishedAt: 2,
    ...overrides,
  }
}

async function startFakeSidecar(adapterId: string, models: readonly Record<string, unknown>[]): Promise<{ readonly endpoint: string; readonly close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    const path = request.url ?? '/'
    const value = path === '/v1/health'
      ? { ok: true, adapterId, protocolVersion: 'she-agent-runtime.v1', version: 'test', checkedAt: 1 }
      : path === '/v1/capabilities'
        ? {
            protocolVersion: 'she-agent-runtime.v1',
            adapterId,
            displayName: adapterId,
            capabilities: [
              'session.create', 'session.resume', 'session.dispose', 'prompt.stream', 'prompt.cancel',
              'prompt.concurrent', 'interaction.permission', 'models.list', 'models.prompt-override', 'tools.host-mediated',
            ],
          }
        : path === '/v1/models' ? models : undefined
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, value }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fake sidecar has no port')
  return {
    endpoint: `http://127.0.0.1:${String(address.port)}`,
    close: async () => await new Promise<void>(resolve => server.close(() => resolve())),
  }
}

function sandboxFor(kind: 'kimi' | 'mcode', endpoint: string): SandboxView {
  return {
    name: `sbx-${kind}`,
    role: 'worker',
    agentId: kind === 'kimi' ? 'kimi-acp-no-subagent' : 'mcode-acp',
    status: 'running',
    createdAt: 1,
    health: 'ok',
    networkMode: 'model-proxy',
    agentRuntime: {
      kind,
      mode: 'http',
      containerPort: kind === 'kimi' ? 4104 : 4105,
      healthPath: '/v1/health',
      endpoint,
      state: 'running',
    },
    modelProxy: {
      endpoint: 'http://proxy/v1',
      sidecarName: 'sidecar',
      state: 'running',
      agentConfig: {
        status: 'configured',
        agentKind: kind,
        path: kind === 'kimi' ? '/home/agent/.kimi-code/config.toml' : '/home/agent/.minimax/config.yaml',
      },
    },
  } as unknown as SandboxView
}

function agentFor(kind: 'kimi' | 'mcode'): AgentInstanceView {
  return {
    id: `sandbox:sbx-${kind}:${kind}`,
    displayName: kind,
    kind,
    adapterId: kind,
    runtime: 'sandbox',
    sandboxName: `sbx-${kind}`,
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt', 'agent.session.resume'],
  } as AgentInstanceView
}

const broker = {
  exec: async (_name: string, _request: SandboxExecRequest) => execResult(),
} as unknown as SandboxBrokerClient

describe('Kimi / MCode sidecar drivers', () => {
  it('classifies model-proxy Kimi as host-managed and egress Kimi as sandbox-native', async () => {
    const driver = new KimiSandboxDriver()
    const sandbox = sandboxFor('kimi', 'http://127.0.0.1:1')
    expect(driver.credentialRef('sbx-kimi')).toBe('sandbox-home:sbx-kimi:/home/agent/.kimi-code')
    expect(driver.classify({ sandbox, broker })).toMatchObject({
      runtimeClass: 'managed', authMode: 'host-model-proxy', credentialBoundary: 'host-only',
    })
    expect(driver.classify({ sandbox: { ...sandbox, networkMode: 'egress' }, broker })).toMatchObject({
      runtimeClass: 'custom', authMode: 'sandbox-native-account',
    })
  })

  it('reports Kimi ACP health, models, Team MCP and official tools policy', async () => {
    const fake = await startFakeSidecar('kimi', [{ providerId: 'she-proxy', modelId: 'mock-model', name: 'mock-model', variants: [] }])
    try {
      const driver = new KimiSandboxDriver()
      const result = await driver.diagnostics({ sandbox: sandboxFor('kimi', fake.endpoint), broker, agent: agentFor('kimi') })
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
          adapter: 'kimi',
          runtime: 'she-runtime-sidecar',
          agentPresets: 'official-acp-modes',
          workerSubagentPolicy: 'disabled (official [tools])',
        },
      })
    } finally {
      await fake.close()
    }
  })

  it('reports MCode ACP health/models and the verified standard/no-subagent worker policies', async () => {
    const fake = await startFakeSidecar('mcode', [{ providerId: 'custom_provider:she-model-proxy', modelId: 'mock-model', name: 'mock-model', variants: [] }])
    try {
      const driver = new McodeSandboxDriver()
      expect(driver.credentialRef('sbx-mcode')).toBe('sandbox-home:sbx-mcode:/home/agent/.minimax')
      const result = await driver.diagnostics({ sandbox: sandboxFor('mcode', fake.endpoint), broker, agent: agentFor('mcode') })
      expect(result.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'runtime', status: 'ok' }),
        expect.objectContaining({ id: 'team-tools', status: 'ok' }),
        expect.objectContaining({ id: 'prompt-concurrency', status: 'ok' }),
        expect.objectContaining({ id: 'agent-preset', status: 'ok' }),
      ]))
      expect(result).toMatchObject({
        modelDiscovery: true,
        supportsModelOverride: true,
        info: {
          adapter: 'mcode',
          runtime: 'she-runtime-sidecar',
          agentPresets: 'official-acp-modes',
          workerSubagentPolicy: 'standard',
        },
      })
      const noSubagent = await driver.diagnostics({
        sandbox: { ...sandboxFor('mcode', fake.endpoint), agentId: 'mcode-acp-no-subagent' },
        broker,
        agent: agentFor('mcode'),
      })
      expect(noSubagent.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'agent-preset', status: 'ok' }),
      ]))
      expect(noSubagent).toMatchObject({
        info: {
          adapter: 'mcode',
          agentPresets: 'official-acp-modes',
          workerSubagentPolicy: 'disabled (agents.default.features.delegation)',
        },
      })
    } finally {
      await fake.close()
    }
  })
})
