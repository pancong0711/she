import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SandboxBrokerClient } from '@she/client'
import type { SandboxView } from '@she/protocol'
import { InMemoryAgentRegistrationRepository } from '@she/control'
import { AgentRuntimeManager, HOST_OPENCODE_AGENT_ID } from '../src/agent-runtime-manager.js'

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
      agentRuntime: { kind: 'opencode', containerPort: 4096, healthPath: '/api/info', endpoint, state: 'running' },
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

    const agents = await manager.list()
    expect(agents.map(agent => agent.id)).toEqual([HOST_OPENCODE_AGENT_ID, 'sandbox:sbx-research:opencode'])
    expect(agents[1]).toMatchObject({
      runtime: 'sandbox', sandboxName: 'sbx-research', health: 'healthy', version: '2.4.2', endpoint,
    })
    const resolved = await manager.resolve('sandbox:sbx-research:opencode')
    expect(resolved).toMatchObject({ agentId: 'sandbox:sbx-research:opencode', workspacePath: '/workspace', sandboxName: 'sbx-research' })

    const disabled = await manager.update('sandbox:sbx-research:opencode', {
      enabled: false,
      displayName: 'Research Agent',
      model: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high', effort: 'high' },
    })
    expect(disabled).toMatchObject({
      displayName: 'Research Agent',
      enabled: false,
      disabledByUser: true,
      health: 'healthy',
      model: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high', effort: 'high' },
    })
    expect(await registrations.get('sandbox:sbx-research:opencode')).toMatchObject({
      enabled: false,
      metadata: {
        userDisabled: 'true', displayNameOverride: 'Research Agent',
        modelProvider: 'opencode-go', modelId: 'deepseek-v4.1-flash', modelVariant: 'high', modelEffort: 'high',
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
      model: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high', effort: 'high' },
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

  it('discovers and resolves an OpenCode runtime-sidecar sandbox', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-opencode-sidecar-runtime-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url === '/v1/health') {
        response.end(JSON.stringify({ ok: true, value: { ok: true, adapterId: 'opencode', protocolVersion: 'she-agent-runtime.v1', version: '2.4.2', checkedAt: 1 } }))
      } else if (request.url === '/v1/capabilities') {
        response.end(JSON.stringify({ ok: true, value: { protocolVersion: 'she-agent-runtime.v1', adapterId: 'opencode', displayName: 'OpenCode', capabilities: ['session.create', 'prompt.stream', 'tools.host-mediated'] } }))
      } else if (request.url === '/v1/models') {
        response.end(JSON.stringify({ ok: true, value: [{ providerId: 'qwen', modelId: 'qwen3-coder', variants: [] }] }))
      } else {
        response.end(JSON.stringify({ ok: true, value: null }))
      }
    })
    await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
    cleanup.push(() => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no port')
    const endpoint = `http://127.0.0.1:${String(address.port)}`
    const sandbox: SandboxView = {
      name: 'sbx-opencode-sidecar',
      role: 'worker',
      agentId: 'opencode',
      status: 'running',
      image: 'she-opencode-worker:0.1.0',
      createdAt: 1,
      health: 'ok',
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4101, healthPath: '/v1/health', endpoint, state: 'running' },
    }
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      exec: async () => ({
        exitCode: 0, stdout: JSON.stringify({ password: 'sandbox-secret', version: '2.4.2' }),
        stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2,
      }),
    } as unknown as SandboxBrokerClient
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1',
      username: 'opencode',
      credentialFile,
      workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)

    const agent = (await manager.list()).find(item => item.id === 'sandbox:sbx-opencode-sidecar:opencode')
    expect(agent).toMatchObject({
      kind: 'opencode', runtime: 'sandbox', sandboxName: 'sbx-opencode-sidecar',
      health: 'healthy', version: '2.4.2', enabled: true,
    })
    const resolved = await manager.resolve('sandbox:sbx-opencode-sidecar:opencode')
    expect(resolved.agent.descriptor.adapterId).toBe('she-runtime')
    const diagnostics = await manager.diagnostics('sandbox:sbx-opencode-sidecar:opencode')
    expect(diagnostics).toMatchObject({
      credentialAvailable: true,
      models: [{ providerId: 'qwen', modelId: 'qwen3-coder' }],
      info: { adapter: 'opencode', runtime: 'she-runtime-sidecar', protocolVersion: 'she-agent-runtime.v1', version: '2.4.2' },
    })
    expect(diagnostics?.checks.map(check => [check.id, check.status])).toEqual([
      ['credential', 'ok'], ['enabled', 'ok'], ['runtime', 'ok'], ['models', 'ok'], ['team-tools', 'ok'], ['configured_model', 'warn'],
    ])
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
      agentRuntime: { kind: 'opencode', containerPort: 4096, healthPath: '/api/info', endpoint, state: 'running' },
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
      agentRuntime: { kind: 'opencode', containerPort: 4096, healthPath: '/api/info', endpoint, state: 'running' },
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

  it('discovers and resolves a dsh ACP she-agent-runtime sandbox', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dsh-runtime-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url === '/v1/health') {
        response.end(JSON.stringify({ ok: true, value: { ok: true, adapterId: 'dsh', protocolVersion: 'she-agent-runtime.v1', version: '0.2.2-rc.5', checkedAt: 1 } }))
      } else if (request.url === '/v1/capabilities') {
        response.end(JSON.stringify({ ok: true, value: { protocolVersion: 'she-agent-runtime.v1', adapterId: 'dsh', displayName: 'dsh (ACP)', capabilities: ['session.create', 'prompt.stream', 'tools.host-mediated'] } }))
      } else if (request.url === '/v1/models') {
        response.end(JSON.stringify({ ok: true, value: [{ providerId: 'deepseek-official', modelId: 'deepseek-v4-flash', variants: [] }] }))
      } else {
        response.end(JSON.stringify({ ok: true, value: null }))
      }
    })
    await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
    cleanup.push(() => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no port')
    const endpoint = `http://127.0.0.1:${String(address.port)}`
    const sandbox: SandboxView = {
      name: 'sbx-dsh',
      role: 'worker',
      agentId: 'dsh',
      status: 'running',
      image: 'she-dsh-worker:0.1.0',
      createdAt: 1,
      health: 'ok',
      agentRuntime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health', endpoint, state: 'running' },
    }
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      exec: async (_name: string, request: { command: readonly string[] }) => {
        const command = request.command.join(' ')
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
      health: 'healthy', version: '0.2.2-rc.5', enabled: true,
    })
    const resolved = await manager.resolve('sandbox:sbx-dsh:dsh')
    expect(resolved.agent.descriptor.adapterId).toBe('she-runtime')
    const diagnostics = await manager.diagnostics('sandbox:sbx-dsh:dsh')
    expect(diagnostics).toMatchObject({
      credentialAvailable: true,
      models: [{ providerId: 'deepseek-official', modelId: 'deepseek-v4-flash' }],
      info: { adapter: 'dsh', runtime: 'she-runtime-sidecar', protocolVersion: 'she-agent-runtime.v1', version: '0.2.2-rc.5' },
    })
    expect(diagnostics?.checks.map(check => [check.id, check.status])).toEqual([
      ['credential', 'ok'], ['enabled', 'ok'], ['runtime', 'ok'], ['models', 'ok'], ['team-tools', 'ok'], ['configured_model', 'warn'],
    ])
  })
})

describe('AgentRuntimeManager custom sandbox-native classification', () => {
  it('classifies a Qoder sandbox as custom and surfaces the secret boundary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-qoder-runtime-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url === '/v1/health' || request.url === '/health') {
        response.end(JSON.stringify({ ok: true, value: { ok: true, adapterId: 'qoder', version: '0.1.0', protocolVersion: 'she-agent-runtime.v1', checkedAt: 1 } }))
      } else if (request.url === '/v1/models') {
        response.end(JSON.stringify({ ok: true, value: [] }))
      } else {
        response.end(JSON.stringify({ ok: true, value: null }))
      }
    })
    await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
    cleanup.push(() => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no port')
    const endpoint = `http://127.0.0.1:${String(address.port)}`
    const sandbox: SandboxView = {
      name: 'sbx-qoder',
      role: 'worker',
      agentId: 'qoder',
      status: 'running',
      image: 'she-qoder-worker:0.1.0',
      createdAt: 1,
      health: 'ok',
      agentRuntime: { kind: 'qoder', mode: 'http', containerPort: 4100, healthPath: '/health', endpoint, state: 'running' },
    }
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      exec: async () => ({ exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }),
    } as unknown as SandboxBrokerClient
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1',
      username: 'opencode',
      credentialFile,
      workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)

    const qoder = (await manager.list()).find(agent => agent.id === 'sandbox:sbx-qoder:qoder')
    expect(qoder).toMatchObject({
      kind: 'qoder',
      runtime: 'sandbox',
      sandboxName: 'sbx-qoder',
      health: 'healthy',
      version: '0.1.0',
      classification: {
        runtimeClass: 'custom',
        authMode: 'sandbox-native-account',
        credentialBoundary: 'long-lived-secret-in-sandbox',
        requiresUserLogin: true,
      },
    })
    const diagnostics = await manager.diagnostics('sandbox:sbx-qoder:qoder')
    expect(diagnostics?.info).toMatchObject({ adapter: 'qoder', runtime: 'she-runtime-sidecar', authBoundary: 'sandbox-native-account', protocolVersion: 'she-agent-runtime.v1' })
    expect(diagnostics?.checks.find(check => check.id === 'trust')).toMatchObject({ status: 'warn' })
  })
})


describe('AgentRuntimeManager Qwen Code 0 sidecar', () => {
  it('discovers and resolves a qwen-code-0 she-agent-runtime sandbox', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-qwen0-runtime-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const credentialFile = join(dir, 'service.json')
    await writeFile(credentialFile, JSON.stringify({ password: 'host-secret' }), { mode: 0o600 })
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url === '/v1/health') {
        response.end(JSON.stringify({ ok: true, value: { ok: true, adapterId: 'qwen-code-0', protocolVersion: 'she-agent-runtime.v1', version: '0.29.5', checkedAt: 1 } }))
      } else if (request.url === '/v1/capabilities') {
        response.end(JSON.stringify({ ok: true, value: { protocolVersion: 'she-agent-runtime.v1', adapterId: 'qwen-code-0', displayName: 'Qwen Code 0', capabilities: ['session.create', 'prompt.stream', 'tools.host-mediated'] } }))
      } else if (request.url === '/v1/models') {
        response.end(JSON.stringify({ ok: true, value: [{ providerId: 'qwen', modelId: 'qwen3-coder', variants: [] }] }))
      } else {
        response.end(JSON.stringify({ ok: true, value: null }))
      }
    })
    await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
    cleanup.push(() => new Promise<void>(resolvePromise => server.close(() => resolvePromise())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no port')
    const endpoint = `http://127.0.0.1:${String(address.port)}`
    const sandbox: SandboxView = {
      name: 'sbx-qwen0',
      role: 'worker',
      agentId: 'qwen0',
      status: 'running',
      image: 'she-qwen-code0-worker:0.1.0',
      createdAt: 1,
      health: 'ok',
      agentRuntime: { kind: 'qwen-code-0', mode: 'http', containerPort: 4102, healthPath: '/v1/health', endpoint, state: 'running' },
    }
    const broker = {
      list: async () => [sandbox],
      inspect: async () => sandbox,
      exec: async () => ({ exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }),
    } as unknown as SandboxBrokerClient
    const manager = new AgentRuntimeManager({
      endpoint: 'http://127.0.0.1:1',
      username: 'opencode',
      credentialFile,
      workspacePath: dir,
    }, broker, new InMemoryAgentRegistrationRepository(), () => 1_700_000_000_000)

    const qwen = (await manager.list()).find(agent => agent.id === 'sandbox:sbx-qwen0:qwen-code-0')
    expect(qwen).toMatchObject({
      kind: 'qwen-code-0',
      runtime: 'sandbox',
      sandboxName: 'sbx-qwen0',
      health: 'healthy',
      version: '0.29.5',
      enabled: true,
    })
    const resolved = await manager.resolve('sandbox:sbx-qwen0:qwen-code-0')
    expect(resolved.agent.descriptor.adapterId).toBe('she-runtime')
    const diagnostics = await manager.diagnostics('sandbox:sbx-qwen0:qwen-code-0')
    expect(diagnostics).toMatchObject({
      credentialAvailable: true,
      models: [{ providerId: 'qwen', modelId: 'qwen3-coder' }],
      info: { adapter: 'qwen-code-0', runtime: 'she-runtime-sidecar', protocolVersion: 'she-agent-runtime.v1' },
    })
  })
})
