import { createServer } from 'node:http'
import { once } from 'node:events'
import { describe, expect, it } from 'vitest'
import { DshWebAgentAdapter } from '@she/agent-dsh'
import type { SandboxBrokerClient } from '@she/client'
import type { AgentInstanceView, SandboxExecRequest, SandboxExecResult, SandboxView } from '@she/protocol'
import { DshWebSandboxDriver } from '../src/agent-runtime/dsh-web-driver.js'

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

describe('dsh sandbox driver diagnostics', () => {
  it('surfaces the managed model-proxy profile patch without claiming model discovery', async () => {
    const requests: SandboxExecRequest[] = []
    const broker = {
      exec: async (_name: string, request: SandboxExecRequest) => {
        requests.push(request)
        return request.command.some(value => value.includes('--version'))
          ? execResult({ stdout: '0.2.2-rc.5\n' })
          : execResult()
      },
    } as unknown as SandboxBrokerClient
    const sandbox = {
      name: 'sbx-dsh-test',
      role: 'worker',
      agentId: 'dsh',
      status: 'running',
      networkMode: 'model-proxy',
      agentRuntime: { kind: 'dsh', mode: 'command', state: 'running' },
      modelProxy: {
        endpoint: 'http://she-sbx-dsh-test-model-proxy:8080/v1',
        sidecarName: 'she-sbx-dsh-test-model-proxy',
        state: 'running',
        agentConfig: {
          status: 'configured',
          agentKind: 'dsh',
          path: '/home/agent/.dsh/profiles/headless/cordis.patch.yml',
          detail: 'managed llm-pi-ai provider she-proxy and default model are configured',
        },
      },
    } as SandboxView
    const agent = {
      id: 'sandbox:sbx-dsh-test:dsh',
      displayName: 'dsh',
      kind: 'dsh',
      adapterId: 'dsh',
      runtime: 'sandbox',
      sandboxName: 'sbx-dsh-test',
      health: 'healthy',
      enabled: true,
      capabilities: [],
    } as AgentInstanceView

    const result = await new DshWebSandboxDriver().diagnostics({ sandbox, broker, agent })
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'profile-patch', status: 'ok' }),
      expect.objectContaining({ id: 'credential', status: 'ok' }),
      expect.objectContaining({ id: 'runtime', status: 'ok' }),
      expect.objectContaining({ id: 'team-tools', status: 'warn' }),
    ]))
    expect(result).toMatchObject({
      modelDiscovery: false,
      supportsModelOverride: false,
      info: {
        adapter: 'dsh',
        runtime: 'command',
        modelProxyMode: 'managed-profile-patch',
        profilePatchStatus: 'configured',
        profilePatchPath: '/home/agent/.dsh/profiles/headless/cordis.patch.yml',
        version: '0.2.2-rc.5',
      },
    })
    expect(requests.some(request => request.command.some(value => value.includes('--version')))).toBe(true)
  })
})

describe('dsh sandbox driver HTTP mode', () => {
  it('health-checks dsh-web-service and discovers its model catalog', async () => {
    const server = createServer((request, response) => {
      if (request.url === '/api/v1/system/status') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ ok: true, data: { name: 'dsh-web-service', status: 'running', version: '0.8.1' } }))
        return
      }
      if (request.url === '/api/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ ok: true, data: { models: [{ id: 'deepseek-test', provider: 'she-proxy' }] } }))
        return
      }
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: false, error: { message: 'not found' } }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no test address')
    try {
      const broker = {
        exec: async () => execResult(),
      } as unknown as SandboxBrokerClient
      const sandbox = {
        name: 'sbx-dsh-web-test',
        role: 'worker',
        agentId: 'dsh-web',
        status: 'running',
        networkMode: 'egress',
        agentRuntime: {
          kind: 'dsh',
          mode: 'http',
          state: 'running',
          endpoint: `http://127.0.0.1:${String(address.port)}`,
          containerPort: 4096,
          healthPath: '/api/v1/system/status',
        },
      } as SandboxView
      const agent = {
        id: 'sandbox:sbx-dsh-web-test:dsh',
        displayName: 'dsh',
        kind: 'dsh',
        adapterId: 'dsh',
        runtime: 'sandbox',
        sandboxName: 'sbx-dsh-web-test',
        health: 'healthy',
        enabled: true,
        capabilities: [],
      } as AgentInstanceView
      const driver = new DshWebSandboxDriver()
      const health = await driver.health({ sandbox, broker })
      expect(health).toMatchObject({ ok: true, version: '0.8.1' })
      const adapter = await driver.createAdapter({ sandbox, broker })
      expect(adapter).toBeInstanceOf(DshWebAgentAdapter)
      const diagnostics = await driver.diagnostics({ sandbox, broker, agent })
      expect(diagnostics).toMatchObject({
        modelDiscovery: true,
        supportsModelOverride: true,
        models: [{ providerId: 'she-proxy', modelId: 'deepseek-test' }],
        info: { adapter: 'dsh', runtime: 'http', sessionResume: true, teamTools: 'prompt-context-only' },
      })
      expect(diagnostics.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'models', status: 'ok' }),
        expect.objectContaining({ id: 'runtime', status: 'ok' }),
      ]))
    } finally {
      server.close()
      await once(server, 'close').catch(() => undefined)
    }
  })
})
