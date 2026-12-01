import { describe, expect, it } from 'vitest'
import type { SandboxBrokerClient } from '@she/client'
import type { AgentInstanceView, SandboxExecRequest, SandboxExecResult, SandboxView } from '@she/protocol'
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

    const result = await new DshSandboxDriver().diagnostics({ sandbox, broker, agent })
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'profile-patch', status: 'ok' }),
      expect.objectContaining({ id: 'credential', status: 'ok' }),
      expect.objectContaining({ id: 'runtime', status: 'ok' }),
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
