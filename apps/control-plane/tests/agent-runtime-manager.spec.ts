import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SandboxBrokerClient } from '@she/client'
import type { SandboxView } from '@she/protocol'
import { InMemoryAgentRegistrationRepository } from '@she/control'
import { AgentRuntimeManager, HOST_OPENCODE_AGENT_ID, modelReadinessFromDiagnostics } from '../src/agent-runtime-manager.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

describe('AgentRuntimeManager', () => {
  it('lists host and sandbox OpenCode instances with stable distinct ids', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-agent-runtime-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url === '/api/model') {
        response.end(JSON.stringify({ data: [{ providerID: 'opencode-go', modelID: 'deepseek-v4.1-flash', name: 'DeepSeek', variants: [{ id: 'high' }] }] }))
      } else {
        response.end(JSON.stringify({ version: '2.4.2' }))
      }
    })
    await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
    cleanup.push(() => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no port')
    const endpoint = `http://127.0.0.1:${String(address.port)}`
    const sandbox: SandboxView = {
      name: 'sbx-research',
      role: 'worker',
      agentId: 'opencode',
      status: 'running',
      image: 'she-sandbox-node:24.04',
      createdAt: 1,
      health: 'ok',
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info', teamToolsPolicy: 'worker', endpoint, state: 'running' },
    }
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      exec: async () => ({
        exitCode: 0, stdout: JSON.stringify({ password: 'sandbox-secret', version: '2.4.2' }),
        stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2,
      }),
    } as unknown as SandboxBrokerClient
    const registrations = new InMemoryAgentRegistrationRepository()
    const manager = new AgentRuntimeManager({
      endpoint,
      username: 'opencode',
      credentialFile,
      workspacePath: dir,
    }, broker, registrations, () => 1_700_000_000_000)
    manager.setTeamToolHandler(async () => ({ ok: true }))

    const agents = await manager.list()
    expect(agents.map(agent => agent.id)).toEqual(['sandbox:sbx-research:opencode', HOST_OPENCODE_AGENT_ID])
    expect(agents[0]).toMatchObject({
      runtime: 'sandbox', sandboxName: 'sbx-research', health: 'healthy', version: '2.4.2', endpoint,
      capabilityProfile: {
        teamToolsPolicy: 'worker', teamTools: 'readonly', canCoordinate: false, canBeEntry: true,
      },
    })
    const resolved = await manager.resolve('sandbox:sbx-research:opencode')
    expect(resolved).toMatchObject({ agentId: 'sandbox:sbx-research:opencode', workspacePath: '/workspace', sandboxName: 'sbx-research' })

    const disabled = await manager.update('sandbox:sbx-research:opencode', {
      enabled: false,
      displayName: 'Research Agent',
      model: { routeId: 'route-a', providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high', effort: 'high' },
    })
    expect(disabled).toMatchObject({
      displayName: 'Research Agent',
      enabled: false,
      disabledByUser: true,
      health: 'healthy',
      model: { routeId: 'route-a', providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high', effort: 'high' },
    })
    expect(await registrations.get('sandbox:sbx-research:opencode')).toMatchObject({
      enabled: false,
      metadata: {
        userDisabled: 'true', displayNameOverride: 'Research Agent',
        modelRouteId: 'route-a', modelProvider: 'opencode-go', modelId: 'deepseek-v4.1-flash', modelVariant: 'high', modelEffort: 'high',
      },
    })
    const relisted = await manager.list()
    expect(relisted.find(agent => agent.id === 'sandbox:sbx-research:opencode')).toMatchObject({
      displayName: 'Research Agent', enabled: false,
    })
    const refreshed = await manager.refreshHealth('sandbox:sbx-research:opencode')
    expect(refreshed).toMatchObject({ health: 'healthy', enabled: false })
    const configuredRuntime = await manager.resolve('sandbox:sbx-research:opencode')
    expect(configuredRuntime).toMatchObject({
      sandboxName: 'sbx-research',
      model: { routeId: 'route-a', providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high', effort: 'high' },
    })
    expect(configuredRuntime.ignoreDefaultModel).toBeUndefined()

    const diagnostics = await manager.diagnostics('sandbox:sbx-research:opencode')
    expect(diagnostics).toMatchObject({
      credentialAvailable: true,
      agent: { id: 'sandbox:sbx-research:opencode', runtime: 'sandbox' },
      models: [{ providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', name: 'DeepSeek', variants: ['high'] }],
    })
    expect(diagnostics?.checks.map(check => [check.id, check.status])).toEqual([
      ['credential', 'ok'], ['enabled', 'warn'], ['endpoint', 'ok'], ['models', 'ok'], ['configured_model', 'ok'],
    ])
    expect(diagnostics?.checks.find(check => check.id === 'enabled')).toMatchObject({
      label: 'agent is disabled by user',
    })
    expect(diagnostics?.agent.model).toMatchObject({ providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high' })
    expect(await manager.modelReadiness('sandbox:sbx-research:opencode')).toEqual({ ready: true })
  })

  it('reports explicit model-readiness failures without blocking native fallback runtimes', () => {
    const base = {
      agent: {
        id: 'sandbox:sbx-model:qwen-code-0', displayName: 'Model Probe', kind: 'qwen-code-0', adapterId: 'qwen-code-0',
        runtime: 'sandbox' as const, health: 'healthy' as const, enabled: true, capabilities: ['agent.prompt'],
      },
      credentialAvailable: true,
      models: [],
      checkedAt: 1,
    }
    expect(modelReadinessFromDiagnostics({
      ...base,
      checks: [
        { id: 'runtime', status: 'ok', label: 'sidecar reachable' },
        { id: 'models', status: 'warn', label: 'Qwen model discovery returned no models' },
        { id: 'configured_model', status: 'warn', label: 'no per-agent model override is configured' },
      ],
    })).toMatchObject({ ready: false, reason: 'no_models' })
    expect(modelReadinessFromDiagnostics({
      ...base,
      models: [{ providerId: 'she-proxy', modelId: 'qwen-max' }],
      checks: [
        { id: 'models', status: 'ok', label: '1 Qwen models are available' },
        { id: 'configured_model', status: 'warn', label: 'configured model is not listed: she-proxy/old-model' },
      ],
    })).toMatchObject({ ready: false, reason: 'configured_model_unavailable' })
    expect(modelReadinessFromDiagnostics({
      ...base,
      checks: [
        { id: 'models', status: 'warn', label: 'model discovery is not available for this runtime' },
        { id: 'configured_model', status: 'warn', label: 'no per-agent model override is configured' },
      ],
    })).toEqual({ ready: true })
  })
  it('uses the sidecar Unix-socket tunnel for model-proxy OpenCode health and diagnostics', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-agent-unix-runtime-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const agentSocketPath = join(dir, 'agent.sock')
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url === '/api/model') {
        response.end(JSON.stringify({ data: [{ providerID: 'opencode-go', modelID: 'deepseek-v4.1-flash', name: 'DeepSeek' }] }))
      } else {
        response.end(JSON.stringify({ version: '2.4.3' }))
      }
    })
    await new Promise<void>((resolvePromise, rejectPromise) => {
      server.once('error', rejectPromise)
      server.listen(agentSocketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const sandbox: SandboxView = {
      name: 'sbx-unix-agent',
      role: 'worker',
      agentId: 'opencode',
      status: 'running',
      image: 'she-agent-opencode:2.4.3',
      networkMode: 'model-proxy',
      createdAt: 1,
      health: 'ok',
      modelProxy: {
        endpoint: 'http://she-sbx-unix-agent-model-proxy:8080/v1',
        sidecarName: 'she-sbx-unix-agent-model-proxy',
        state: 'running',
      },
      agentRuntime: {
        kind: 'opencode',
        mode: 'http',
        containerPort: 4096,
        healthPath: '/api/info',
        transport: 'unix',
        endpoint: `unix://${agentSocketPath}`,
        socketPath: agentSocketPath,
        state: 'running',
      },
    }
    let proxyHealthChecks = 0
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      modelProxyHealth: async () => {
        proxyHealthChecks += 1
        return { ok: true, sidecarName: 'she-sbx-unix-agent-model-proxy', checkedAt: Date.now() }
      },
      exec: async () => ({
        exitCode: 0, stdout: JSON.stringify({ password: 'sandbox-secret', version: '2.4.3' }),
        stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2,
      }),
    } as unknown as SandboxBrokerClient
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1',
      username: 'opencode',
      credentialFile,
      workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)
    const agent = (await manager.list()).find(item => item.id === 'sandbox:sbx-unix-agent:opencode')
    expect(agent).toMatchObject({
      health: 'healthy', version: '2.4.3', enabled: true,
      endpoint: `unix://${agentSocketPath}`,
    })
    const diagnostics = await manager.diagnostics('sandbox:sbx-unix-agent:opencode')
    expect(diagnostics).toMatchObject({
      credentialAvailable: true,
      models: [{ providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' }],
    })
    expect(diagnostics?.checks.map(check => [check.id, check.status])).toEqual([
      ['credential', 'ok'], ['enabled', 'ok'], ['endpoint', 'ok'], ['models', 'ok'], ['configured_model', 'warn'],
    ])
    const resolved = await manager.resolve('sandbox:sbx-unix-agent:opencode')
    expect(proxyHealthChecks).toBe(1)
    const health = await resolved.agent.health()
    expect(health).toMatchObject({ ok: true, version: '2.4.3' })

    sandbox.status = 'stopped'
    if (sandbox.agentRuntime !== undefined) sandbox.agentRuntime = { ...sandbox.agentRuntime, state: 'stopped' }
    const stopped = await manager.refreshHealth('sandbox:sbx-unix-agent:opencode')
    expect(stopped).toMatchObject({ enabled: false, health: 'unhealthy' })
    expect(stopped?.disabledByUser).toBeUndefined()
    const stoppedDiagnostics = await manager.diagnostics('sandbox:sbx-unix-agent:opencode')
    expect(stoppedDiagnostics?.checks.find(check => check.id === 'enabled')).toMatchObject({
      label: 'agent is not routable because health is unhealthy',
    })
  })

  it('deletes stale sandbox agent registrations after sandbox removal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-agent-runtime-stale-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ version: '2.4.2' }))
    })
    await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
    cleanup.push(() => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no port')
    const endpoint = `http://127.0.0.1:${String(address.port)}`
    let sandboxes: readonly SandboxView[] = [{
      name: 'sbx-deleted', role: 'worker', agentId: 'opencode', status: 'running',
      image: 'she-sandbox-node:24.04', createdAt: 1, health: 'ok',
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info', teamToolsPolicy: 'worker', endpoint, state: 'running' },
    }]
    let brokerUnavailable = false
    const broker = {
      list: async () => {
        if (brokerUnavailable) throw new Error('broker offline')
        return sandboxes
      },
      inspect: async () => sandboxes[0],
      exec: async () => ({
        exitCode: 0, stdout: JSON.stringify({ password: 'sandbox-secret', version: '2.4.2' }),
        stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2,
      }),
    } as unknown as SandboxBrokerClient
    const registrations = new InMemoryAgentRegistrationRepository()
    const manager = new AgentRuntimeManager({
      endpoint, username: 'opencode', credentialFile, workspacePath: dir,
    }, broker, registrations, () => 1_700_000_000_000)

    expect((await manager.list()).some(agent => agent.id === 'sandbox:sbx-deleted:opencode')).toBe(true)
    expect(await registrations.get('sandbox:sbx-deleted:opencode')).toBeDefined()

    sandboxes = []
    expect((await manager.list()).some(agent => agent.id === 'sandbox:sbx-deleted:opencode')).toBe(false)
    expect(await registrations.get('sandbox:sbx-deleted:opencode')).toBeUndefined()

    sandboxes = [{
      name: 'sbx-offline', role: 'worker', agentId: 'opencode', status: 'running',
      image: 'she-sandbox-node:24.04', createdAt: 1, health: 'ok',
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info', teamToolsPolicy: 'worker', endpoint, state: 'running' },
    }]
    expect((await manager.list()).some(agent => agent.id === 'sandbox:sbx-offline:opencode')).toBe(true)
    brokerUnavailable = true
    const offline = await manager.list()
    expect(offline.find(agent => agent.id === 'sandbox:sbx-offline:opencode')).toMatchObject({ enabled: false })
    expect(await registrations.get('sandbox:sbx-offline:opencode')).toBeDefined()
  })

  it('registers a Qwen Code sandbox as a command runtime', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-qwen-runtime-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const sandbox: SandboxView = {
      name: 'sbx-qwen',
      role: 'worker',
      agentId: 'qwen',
      status: 'running',
      image: 'node:24-bookworm',
      createdAt: 1,
      health: 'ok',
      agentRuntime: { kind: 'qwen-code', mode: 'command', state: 'running' },
    }
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      exec: async (_name: string, request: { command: readonly string[] }) => {
        const command = request.command.join(' ')
        if (command.includes('--version')) {
          return { exitCode: 0, stdout: '0.29.1\n', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }
        }
        if (command.includes('test -d /home/agent/.qwen')) {
          return { exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }
        }
        return { exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }
      },
    } as unknown as SandboxBrokerClient
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1',
      username: 'opencode',
      credentialFile,
      workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)

    const qwen = (await manager.list()).find(agent => agent.id === 'sandbox:sbx-qwen:qwen-code')
    expect(qwen).toMatchObject({
      kind: 'qwen-code', runtime: 'sandbox', sandboxName: 'sbx-qwen',
      health: 'healthy', version: '0.29.1', enabled: true,
    })
    const resolved = await manager.resolve('sandbox:sbx-qwen:qwen-code')
    expect(resolved.agent.descriptor.adapterId).toBe('qwen-code')
    expect(resolved).toMatchObject({ workspacePath: '/workspace', sandboxName: 'sbx-qwen' })
    const diagnostics = await manager.diagnostics('sandbox:sbx-qwen:qwen-code')
    expect(diagnostics).toMatchObject({
      credentialAvailable: true,
      models: [],
      info: { adapter: 'qwen-code', version: '0.29.1', runtime: 'command' },
    })
    expect(diagnostics?.checks.map(check => [check.id, check.status])).toEqual([
      ['credential', 'ok'], ['enabled', 'ok'], ['runtime', 'ok'], ['models', 'warn'], ['configured_model', 'warn'],
    ])
  })

  it('registers a dsh headless command runtime', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dsh-runtime-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const sandbox: SandboxView = {
      name: 'sbx-dsh',
      role: 'worker',
      agentId: 'dsh',
      status: 'running',
      image: 'node:24-bookworm',
      createdAt: 1,
      health: 'ok',
      agentRuntime: { kind: 'dsh', mode: 'command', state: 'running' },
    }
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      exec: async (_name: string, request: { command: readonly string[] }) => {
        const command = request.command.join(' ')
        if (command.includes('--version')) {
          return { exitCode: 0, stdout: '0.3.0-rc.2\n', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }
        }
        if (command.includes('/home/agent/.dsh')) {
          return { exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }
        }
        return { exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }
      },
    } as unknown as SandboxBrokerClient
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1',
      username: 'opencode',
      credentialFile,
      workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)

    const dsh = (await manager.list()).find(agent => agent.id === 'sandbox:sbx-dsh:dsh')
    expect(dsh).toMatchObject({
      kind: 'dsh', runtime: 'sandbox', sandboxName: 'sbx-dsh',
      health: 'healthy', version: '0.3.0-rc.2', enabled: true,
    })
    const resolved = await manager.resolve('sandbox:sbx-dsh:dsh')
    expect(resolved.agent.descriptor.adapterId).toBe('dsh')
    const diagnostics = await manager.diagnostics('sandbox:sbx-dsh:dsh')
    expect(diagnostics).toMatchObject({
      credentialAvailable: true,
      models: [],
      info: { adapter: 'dsh', runtime: 'command', sessionResume: false, teamTools: 'prompt-context-only', version: '0.3.0-rc.2' },
    })
    expect(diagnostics?.checks.map(check => [check.id, check.status])).toEqual([
      ['credential', 'ok'], ['enabled', 'ok'], ['runtime', 'ok'], ['team-tools', 'warn'], ['models', 'warn'], ['configured_model', 'warn'],
    ])
  })

  it('persists a dsh ACP agentPreset and passes it to runtime session resolution', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dsh-acp-preset-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const agentId = 'sandbox:sbx-dsh-acp:dsh'
    const sandbox: SandboxView = {
      name: 'sbx-dsh-acp',
      role: 'worker',
      agentId: 'dsh-acp',
      status: 'running',
      image: 'she-dsh-acp-worker:0.1.0',
      createdAt: 1,
      health: 'ok',
      networkMode: 'none',
      agentRuntime: {
        kind: 'dsh',
        mode: 'http',
        containerPort: 4103,
        healthPath: '/v1/health',
        teamToolsPolicy: 'none',
        endpoint: 'http://127.0.0.1:1',
        state: 'running',
      },
    }
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      exec: async () => ({ exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }),
    } as unknown as SandboxBrokerClient
    const registrations = new InMemoryAgentRegistrationRepository()
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1',
      username: 'opencode',
      credentialFile,
      workspacePath: dir,
    }, broker, registrations, () => 1_700_000_000_000)

    const listed = (await manager.list()).find(agent => agent.id === agentId)
    expect(listed?.capabilities).toContain('agent.session.resume')

    const updated = await manager.update(agentId, { agentPreset: 'minimal' })
    expect(updated).toMatchObject({ id: agentId, agentPreset: 'minimal' })
    const resolved = await manager.resolve(agentId)
    expect(resolved).toMatchObject({ agentId, sandboxName: 'sbx-dsh-acp', agentPreset: 'minimal' })

    await expect(manager.update(agentId, { agentPreset: 'turbo' })).rejects.toThrow('standard or minimal')
    const cleared = await manager.update(agentId, { agentPreset: null })
    expect(cleared?.agentPreset).toBeUndefined()
  })

  it('resolves one sandbox agent without listing every sandbox on the connector hot path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-agent-single-get-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ version: '2.4.2' }))
    })
    await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
    cleanup.push(() => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no port')
    const endpoint = `http://127.0.0.1:${String(address.port)}`
    const sandbox: SandboxView = {
      name: 'sbx-target', role: 'secretary', agentId: 'opencode', status: 'running',
      image: 'she-sandbox-node:24.04', createdAt: 1, health: 'ok',
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info', teamToolsPolicy: 'worker', endpoint, state: 'running' },
    }
    let listCalls = 0
    let inspectCalls = 0
    const broker = {
      list: async () => { listCalls += 1; throw new Error('full broker list must not run for one-agent lookup') },
      inspect: async (name: string) => { inspectCalls += 1; return name === sandbox.name ? sandbox : undefined },
      exec: async () => ({
        exitCode: 0, stdout: JSON.stringify({ password: 'sandbox-secret', version: '2.4.2' }),
        stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2,
      }),
    } as unknown as SandboxBrokerClient
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1', username: 'opencode', credentialFile, workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)

    await expect(manager.get('sandbox:sbx-target:opencode')).resolves.toMatchObject({
      id: 'sandbox:sbx-target:opencode', health: 'healthy', enabled: true,
    })
    expect(inspectCalls).toBe(1)
    expect(listCalls).toBe(0)
  })


  it('persists owner-managed Agent aliases in registration metadata and rejects collisions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-agent-alias-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const sandboxes: SandboxView[] = [
      {
        name: 'sbx-alpha', role: 'worker', agentId: 'opencode', status: 'stopped',
        image: 'she-sandbox-node:24.04', createdAt: 1, health: 'unknown',
        agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info', endpoint: 'http://127.0.0.1:1', state: 'stopped' },
      },
      {
        name: 'sbx-beta', role: 'worker', agentId: 'opencode', status: 'stopped',
        image: 'she-sandbox-node:24.04', createdAt: 1, health: 'unknown',
        agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info', endpoint: 'http://127.0.0.1:1', state: 'stopped' },
      },
    ]
    const broker = {
      list: async () => sandboxes,
      inspect: async (name: string) => sandboxes.find(item => item.name === name),
    } as unknown as SandboxBrokerClient
    const registrations = new InMemoryAgentRegistrationRepository()
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1', username: 'opencode', credentialFile, workspacePath: dir,
    }, broker, registrations, () => 1_700_000_000_000)

    const saved = await manager.setAgentAlias('sandbox:sbx-alpha:opencode', 'alpha')
    expect(saved).toMatchObject({ agentId: 'sandbox:sbx-alpha:opencode', alias: 'alpha' })
    expect(await manager.agentAlias('sandbox:sbx-alpha:opencode')).toBe('alpha')
    expect(await registrations.get('sandbox:sbx-alpha:opencode')).toMatchObject({
      metadata: { agentAlias: 'alpha' },
    })
    expect((await manager.list()).find(item => item.id === 'sandbox:sbx-alpha:opencode')).toMatchObject({
      alias: 'alpha',
    })
    expect((await manager.listAgentAliases()).find(item => item.agentId === 'sandbox:sbx-alpha:opencode')).toMatchObject({
      alias: 'alpha',
    })

    await expect(manager.setAgentAlias('sandbox:sbx-beta:opencode', 'alpha')).rejects.toThrow('already used')
    const cleared = await manager.setAgentAlias('sandbox:sbx-alpha:opencode', null)
    expect(cleared.alias).toBeUndefined()
    expect((await manager.agentAliasMap()).size).toBe(0)
    expect((await manager.list()).find(item => item.id === 'sandbox:sbx-alpha:opencode')?.alias).toBeUndefined()
  })

  it('normalizes sandbox-discovered models onto she-proxy route provider keys', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-agent-proxy-provider-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url === '/api/model') {
        response.end(JSON.stringify({
          data: [
            { providerID: 'openai', modelID: 'gpt-5.2', name: 'GPT 5.2' },
            { providerID: 'deepseek', modelID: 'deepseek-chat', name: 'DeepSeek Chat' },
            { providerID: 'minimax', modelID: 'MiniMax-M4', name: 'Built-in M4' },
          ],
        }))
      } else {
        response.end(JSON.stringify({ version: '2.4.3' }))
      }
    })
    await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
    cleanup.push(() => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no port')
    const endpoint = `http://127.0.0.1:${String(address.port)}`
    const baseSandbox = {
      role: 'worker' as const,
      agentId: 'opencode',
      status: 'running' as const,
      image: 'she-sandbox-node:24.04',
      createdAt: 1,
      health: 'ok' as const,
      networkMode: 'model-proxy' as const,
      modelProxy: {
        endpoint: 'http://model-proxy:8080/v1',
        sidecarName: 'she-sbx-model-proxy',
        state: 'running' as const,
      },
      agentRuntime: { kind: 'opencode' as const, mode: 'http' as const, containerPort: 4096, healthPath: '/api/info', endpoint, state: 'running' as const },
    }
    const sandboxes: SandboxView[] = [
      {
        ...baseSandbox,
        name: 'sbx-single-route',
        modelProxy: {
          ...baseSandbox.modelProxy,
          routes: [
            { id: 'openai-main', provider: 'openai', credentialId: 'openai-main', endpoint: 'http://model-proxy:8080/__she/routes/openai-main/v1', allowedModels: ['gpt-5.2', 'deepseek-chat'] },
          ],
        },
      },
      {
        ...baseSandbox,
        name: 'sbx-multi-route',
        modelProxy: {
          ...baseSandbox.modelProxy,
          routes: [
            { id: 'openai-main', provider: 'openai', credentialId: 'openai-main', endpoint: 'http://model-proxy:8080/__she/routes/openai-main/v1', allowedModels: ['gpt-5.2'] },
            { id: 'deepseek-main', provider: 'deepseek', credentialId: 'deepseek-main', endpoint: 'http://model-proxy:8080/__she/routes/deepseek-main/v1', allowedModels: ['deepseek-chat'] },
          ],
        },
      },
    ]
    const broker = {
      list: async () => sandboxes,
      inspect: async (name: string) => sandboxes.find(item => item.name === name),
      exec: async () => ({
        exitCode: 0, stdout: JSON.stringify({ password: 'sandbox-secret', version: '2.4.3' }),
        stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2,
      }),
    } as unknown as SandboxBrokerClient
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1', username: 'opencode', credentialFile, workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)

    const single = await manager.diagnostics('sandbox:sbx-single-route:opencode')
    expect(single?.models).toHaveLength(2)
    expect(single?.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ providerId: 'she-proxy', routeId: 'openai-main', modelId: 'gpt-5.2', name: 'GPT 5.2' }),
      expect.objectContaining({ providerId: 'she-proxy', routeId: 'openai-main', modelId: 'deepseek-chat', name: 'DeepSeek Chat' }),
    ]))
    expect(single?.models.some(model => model.modelId === 'MiniMax-M4')).toBe(false)
    expect(single?.info).toMatchObject({ modelCatalog: 'managed-routes', hiddenSandboxModels: 1 })
    expect(single?.checks.find(check => check.id === 'models')).toMatchObject({
      status: 'ok',
      label: '2 SHE-managed model(s) are available',
      detail: expect.stringContaining('1 sandbox-native/default model(s) hidden'),
    })

    const multi = await manager.diagnostics('sandbox:sbx-multi-route:opencode')
    expect(multi?.models).toHaveLength(2)
    expect(multi?.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ providerId: 'she-proxy-openai-main', routeId: 'openai-main', modelId: 'gpt-5.2' }),
      expect.objectContaining({ providerId: 'she-proxy-deepseek-main', routeId: 'deepseek-main', modelId: 'deepseek-chat' }),
    ]))
    expect(multi?.models.some(model => model.modelId === 'MiniMax-M4')).toBe(false)
  })

  it('hides built-in MCode-style models and exposes only the managed route catalog', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-agent-managed-mcode-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url === '/api/model') {
        response.end(JSON.stringify({
          data: [
            { providerID: 'custom_provider:she-model-proxy', modelID: 'MiniMax/MiniMax-M4', name: 'Managed M4', variants: [{ id: 'high' }] },
            { providerID: 'minimax', modelID: 'MiniMax-M4', name: 'Built-in M4' },
            { providerID: 'minimax', modelID: 'MiniMax-M3', name: 'Built-in M3' },
          ],
        }))
      } else {
        response.end(JSON.stringify({ version: '2.4.3' }))
      }
    })
    await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
    cleanup.push(() => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no port')
    const sandbox: SandboxView = {
      name: 'sbx-managed-routes',
      role: 'worker',
      agentId: 'opencode',
      status: 'running',
      image: 'she-sandbox-node:24.04',
      createdAt: 1,
      health: 'ok',
      networkMode: 'model-proxy',
      modelProxy: {
        endpoint: 'http://model-proxy:8080/v1',
        sidecarName: 'she-sbx-mcode-model-proxy',
        state: 'running',
        routes: [{
          id: 'aliyun-main',
          provider: 'qianwenaiapi',
          credentialId: 'aliyun-main',
          endpoint: 'http://model-proxy:8080/__she/routes/aliyun-main/compatible-mode/v1',
          allowedModels: ['MiniMax/MiniMax-M4'],
        }],
      },
      agentRuntime: {
        kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info',
        endpoint: `http://127.0.0.1:${String(address.port)}`, state: 'running',
      },
    }
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      exec: async () => ({
        exitCode: 0, stdout: JSON.stringify({ password: 'sandbox-secret', version: '2.4.3' }),
        stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2,
      }),
    } as unknown as SandboxBrokerClient
    // Reuse the OpenCode driver's model discovery path; the agent kind is only
    // used for registry identity here. This exercises the same control-plane
    // normalization every ACP harness funnels through.
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1', username: 'opencode', credentialFile, workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)
    const diagnostics = await manager.diagnostics('sandbox:sbx-managed-routes:opencode')
    expect(diagnostics?.models).toEqual([
      expect.objectContaining({
        providerId: 'she-proxy',
        routeId: 'aliyun-main',
        modelId: 'MiniMax/MiniMax-M4',
        name: 'Managed M4',
        variants: ['high'],
      }),
    ])
    expect(diagnostics?.info).toMatchObject({ modelCatalog: 'managed-routes', hiddenSandboxModels: 2 })
    expect(diagnostics?.checks.find(check => check.id === 'models')).toMatchObject({
      status: 'ok',
      label: '1 SHE-managed model(s) are available',
      detail: expect.stringContaining('2 sandbox-native/default model(s) hidden'),
    })
  })

  it('derives worker-scoped Team tools for legacy worker sandboxes without an explicit policy', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-agent-legacy-worker-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const sandbox: SandboxView = {
      name: 'sbx-legacy-worker',
      role: 'worker',
      agentRole: 'worker',
      agentId: 'opencode',
      status: 'running',
      image: 'she-sandbox-node:24.04',
      createdAt: 1,
      health: 'ok',
      // Legacy spec: no teamToolsPolicy.
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info', state: 'running' },
    }
    const broker = { list: async () => [sandbox], inspect: async () => sandbox } as unknown as SandboxBrokerClient
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1', username: 'opencode', credentialFile, workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)
    manager.setTeamToolHandler(async () => ({ ok: true }))
    expect(await manager.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'sandbox:sbx-legacy-worker:opencode',
        capabilityProfile: expect.objectContaining({
          teamToolsPolicy: 'worker', teamTools: 'readonly', canCoordinate: false,
        }),
      }),
    ]))
  })
})
