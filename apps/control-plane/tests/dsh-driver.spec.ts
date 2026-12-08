import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import type { SandboxBrokerClient } from '@she/client'
import type { AgentInstanceView, SandboxExecRequest, SandboxExecResult, SandboxView } from '@she/protocol'
import { DshSandboxDriver } from '../src/agent-runtime/dsh-driver.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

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

async function startSidecarStub(): Promise<string> {
  const server = createServer((request, response) => {
    const text = (payload: unknown): void => {
      const body = JSON.stringify(payload)
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
      response.end(body)
    }
    if (request.url === '/v1/health') {
      return text({ ok: true, value: { ok: true, adapterId: 'dsh', protocolVersion: 'she-agent-runtime.v1', version: '0.2.2-rc.5', checkedAt: 1 } })
    }
    if (request.url === '/v1/capabilities') {
      return text({ ok: true, value: { protocolVersion: 'she-agent-runtime.v1', adapterId: 'dsh', displayName: 'dsh (ACP)', capabilities: ['session.create', 'prompt.stream', 'tools.host-mediated', 'models.prompt-override'] } })
    }
    if (request.url === '/v1/models') {
      return text({ ok: true, value: [{ providerId: 'deepseek-official', modelId: 'deepseek-v4-flash', variants: [] }] })
    }
    response.writeHead(404, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'not found' } }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup.push(async () => {
    server.closeAllConnections()
    server.close()
    await once(server, 'close').catch(() => undefined)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no stub address')
  return `http://127.0.0.1:${address.port}`
}

describe('dsh ACP sandbox driver', () => {
  it('surfaces the ACP sidecar, managed model-proxy patch and models', async () => {
    const endpoint = await startSidecarStub()
    const requests: SandboxExecRequest[] = []
    const broker = {
      exec: async (_name: string, request: SandboxExecRequest) => {
        requests.push(request)
        return execResult()
      },
    } as unknown as SandboxBrokerClient
    const sandbox = {
      name: 'sbx-dsh-test',
      role: 'worker',
      agentId: 'dsh',
      status: 'running',
      networkMode: 'model-proxy',
      agentRuntime: { kind: 'dsh', mode: 'http', endpoint, state: 'running' },
      modelProxy: {
        endpoint: 'http://she-sbx-dsh-test-model-proxy:8080/v1',
        sidecarName: 'she-sbx-dsh-test-model-proxy',
        state: 'running',
        agentConfig: {
          status: 'configured',
          agentKind: 'dsh',
          path: '/home/agent/.dsh/profiles/acp/cordis.patch.yml',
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

    const result = await new DshSandboxDriver().diagnostics({ sandbox, broker, agent })
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'profile-patch', status: 'ok' }),
      expect.objectContaining({ id: 'credential', status: 'ok' }),
      expect.objectContaining({ id: 'runtime', status: 'ok' }),
      expect.objectContaining({ id: 'models', status: 'ok' }),
      expect.objectContaining({ id: 'team-tools', status: 'ok' }),
    ]))
    expect(result).toMatchObject({
      modelDiscovery: true,
      supportsModelOverride: true,
      models: [{ providerId: 'deepseek-official', modelId: 'deepseek-v4-flash', variants: [] }],
      info: {
        adapter: 'dsh',
        runtime: 'she-runtime-sidecar',
        protocolVersion: 'she-agent-runtime.v1',
        profilePatchStatus: 'configured',
        profilePatchPath: '/home/agent/.dsh/profiles/acp/cordis.patch.yml',
        version: '0.2.2-rc.5',
      },
    })
    expect(requests.some(request => request.command.some(value => value.includes('profiles/acp')))).toBe(true)
  })

  it('reports unavailable when the sidecar endpoint is not running', async () => {
    const broker = { exec: async () => execResult({ exitCode: 1 }) } as unknown as SandboxBrokerClient
    const sandbox = {
      name: 'sbx-dsh-offline',
      status: 'running',
      networkMode: 'egress',
      agentRuntime: { kind: 'dsh', mode: 'http', endpoint: 'http://127.0.0.1:1', state: 'running' },
    } as SandboxView
    const agent = {
      id: 'sandbox:sbx-dsh-offline:dsh', displayName: 'dsh', kind: 'dsh', adapterId: 'dsh',
      runtime: 'sandbox', sandboxName: 'sbx-dsh-offline', health: 'unhealthy', enabled: false, capabilities: [],
    } as AgentInstanceView
    const result = await new DshSandboxDriver().diagnostics({ sandbox, broker, agent })
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'credential', status: 'warn' }),
      expect.objectContaining({ id: 'runtime', status: 'fail' }),
    ]))
  })
})
