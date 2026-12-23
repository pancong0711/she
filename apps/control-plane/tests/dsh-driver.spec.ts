import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { SandboxBrokerClient } from '@she/client'
import type { AgentInstanceView, SandboxExecRequest, SandboxExecResult, SandboxView } from '@she/protocol'
import { DshCommandSandboxDriver } from '../src/agent-runtime/dsh-command-driver.js'
import { DshSandboxDriver } from '../src/agent-runtime/dsh-driver.js'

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

describe('dsh sandbox command driver diagnostics', () => {
  it('surfaces the managed model-proxy profile patch without claiming model discovery', async () => {
    const requests: SandboxExecRequest[] = []
    const broker = {
      exec: async (_name: string, request: SandboxExecRequest) => {
        requests.push(request)
        return request.command.some(value => value.includes('--version'))
          ? execResult({ stdout: '0.3.0-rc.2\n' })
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

    const result = await new DshCommandSandboxDriver().diagnostics({ sandbox, broker, agent })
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
        version: '0.3.0-rc.2',
      },
    })
    expect(requests.some(request => request.command.some(value => value.includes('--version')))).toBe(true)
  })
})

describe('dsh sandbox command driver shared folders', () => {
  it('passes read-write shared mount paths to dsh while keeping ro mounts out of the writable roots', async () => {
    const requests: SandboxExecRequest[] = []
    const broker = {
      exec: async (_name: string, request: SandboxExecRequest) => {
        requests.push(request)
        if (request.command.some(value => value.includes('cat >'))) return execResult()
        if (request.command[2] === 'rm -f "$1"') return execResult()
        return execResult({ stdout: 'ok' })
      },
    } as unknown as SandboxBrokerClient
    const sandbox = {
      name: 'sbx-dsh-shared',
      role: 'worker',
      agentId: 'dsh',
      status: 'running',
      networkMode: 'none',
      agentRuntime: { kind: 'dsh', mode: 'command', state: 'running' },
      sharedMounts: [
        { resourceId: 'own', mountPath: '/shared/own-rw', readOnly: false },
        { resourceId: 'peer', mountPath: '/shared/peer-ro', readOnly: true },
      ],
    } as SandboxView
    const adapter = await new DshCommandSandboxDriver().createAdapter({ sandbox, broker })
    const session = await adapter.createSession({
      adapterId: 'dsh',
      sessionKey: 'shared-test',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    for await (const _event of adapter.prompt({ promptId: 'p1', sessionId: session.sessionId, text: 'write file' })) {
      // drain
    }
    const headless = requests.find(request => request.command.some(value => value.includes('--profile headless')))
    expect(headless?.command).toEqual(expect.arrayContaining([
      '--add-dir', '/outbox',
      '--add-dir', '/shared/own-rw',
    ]))
    expect(headless?.command).not.toContain('/shared/peer-ro')
  })
})

describe('dsh ACP sidecar driver diagnostics', () => {
  it('advertises whether the sidecar supports per-session standard/minimal presets', async () => {
    let includePresetCapability = true
    const server = createServer((request, response) => {
      const path = request.url ?? '/'
      const value = path === '/v1/health'
        ? { ok: true, adapterId: 'dsh', protocolVersion: 'she-agent-runtime.v1', version: '0.3.0-rc.2', checkedAt: 1 }
        : path === '/v1/capabilities'
          ? {
              protocolVersion: 'she-agent-runtime.v1',
              adapterId: 'dsh',
              displayName: 'dsh',
              capabilities: [
                'session.create', 'session.resume', 'prompt.stream',
                'tools.host-mediated', 'prompt.concurrent',
                ...(includePresetCapability ? ['session.agent-preset'] : []),
              ],
            }
          : path === '/v1/models' ? [] : undefined
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, value }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('test server has no port')
      const sandbox = {
        name: 'sbx-dsh-sidecar',
        role: 'secretary',
        agentId: 'dsh-acp',
        status: 'running',
        createdAt: 1,
        health: 'ok',
        networkMode: 'none',
        agentRuntime: {
          kind: 'dsh',
          mode: 'http',
          containerPort: 4103,
          healthPath: '/v1/health',
          endpoint: `http://127.0.0.1:${String(address.port)}`,
          state: 'running',
        },
      } as SandboxView
      const broker = {
        exec: async () => execResult(),
      } as unknown as SandboxBrokerClient
      const agent = {
        id: 'sandbox:sbx-dsh-sidecar:dsh',
        displayName: 'dsh ACP',
        kind: 'dsh',
        adapterId: 'dsh',
        runtime: 'sandbox',
        sandboxName: 'sbx-dsh-sidecar',
        health: 'healthy',
        enabled: true,
        capabilities: ['agent.prompt', 'agent.session.resume'],
      } as AgentInstanceView
      const driver = new DshSandboxDriver()

      const capable = await driver.diagnostics({ sandbox, broker, agent })
      expect(capable.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'agent-preset', status: 'ok' }),
      ]))
      expect(capable.info).toMatchObject({ agentPresets: 'standard,minimal' })

      includePresetCapability = false
      const legacy = await driver.diagnostics({ sandbox, broker, agent })
      expect(legacy.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'agent-preset', status: 'warn' }),
      ]))
      expect(legacy.info).toMatchObject({ agentPresets: 'unavailable' })
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
