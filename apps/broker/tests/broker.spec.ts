import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SandboxBrokerClient } from '@she/client'
import type { SandboxExecRequest, SandboxExecResult, SandboxSpec } from '@she/protocol'
import {
  BrokerServer,
  SandboxBrokerService,
  MODEL_PROXY_SOCKET_ID_LABEL,
  modelProxyEndpoint,
  sandboxPaths,
  modelProxySocketIdentity,
  resolveBrokerConfig,
  inboxFileRequestBodyLimit,
  type DockerContainerSpec,
  type DockerInspectResult,
  type DockerProxySidecarSpec,
  type DockerRuntime,
  type ModelProxyCapabilityProvision,
  type ModelProxyCapabilityProvisionInput,
  type ModelProxyCapabilityRebindInput,
  type ModelProxyProvisioner,
} from '@she/broker'

const cleanup: (() => Promise<void>)[] = []
const TEST_AGENT_IMAGE_ID = `sha256:${'a'.repeat(64)}`
const TEST_AGENT_IMAGE_DIGEST = `she-agent-opencode@sha256:${'c'.repeat(64)}`
const TEST_ASSET_REVISION = 'e'.repeat(64)

class FakeDocker implements DockerRuntime {
  readonly calls: string[] = []
  readonly containers = new Map<string, DockerContainerSpec>()
  readonly sidecars = new Map<string, DockerProxySidecarSpec>()
  readonly networks = new Set<string>()
  readonly images = new Set<string>(['she-model-proxy-sidecar:test', 'she-opencode:test', 'she-sandbox-node:24.04'])
  readonly imageLabels = new Map<string, Readonly<Record<string, string>>>([[
    'she-opencode:test',
    {
      'she.agent.id': 'opencode',
      'she.agent.version': '2.4.2',
      'she.agent.package': '@opencode/cli',
      'she.agent.binary': 'opencode',
      'she.agent.runtime': 'opencode',
      'she.agent.model-proxy': 'managed-config',
      'she.agent.model-proxy-compatible': 'true',
      'she.agent.build-schema': '1',
      'she.agent.base-image': 'node:24-bookworm',
      'she.agent.install-prefix': '/opt/she/agents/opencode/2.4.2',
      'she.agent.asset-revision': TEST_ASSET_REVISION,
    },
  ]])
  readonly builds: string[] = []
  failNextProxy = false
  failNextRename = false
  inspectOverride?: (containerName: string) => DockerInspectResult | undefined
  execOverride?: (
    containerName: string,
    request: SandboxExecRequest,
  ) => SandboxExecResult | Promise<SandboxExecResult> | undefined
  private running = new Map<string, boolean>()

  async health(): Promise<{ ok: boolean; version?: string }> {
    return { ok: true, version: 'fake-27.0' }
  }

  async isRootless(): Promise<boolean> {
    return true
  }

  async createNetwork(networkName: string, options: { readonly internal: boolean }): Promise<void> {
    this.calls.push(`network-create:${networkName}:${options.internal ? 'internal' : 'egress'}`)
    this.networks.add(networkName)
    this.running.set(`network:${networkName}`, true)
  }

  async createContainer(spec: DockerContainerSpec): Promise<void> {
    this.calls.push(`create:${spec.containerName}`)
    this.containers.set(spec.containerName, spec)
    this.running.set(spec.containerName, true)
  }

  async createProxySidecar(spec: DockerProxySidecarSpec): Promise<void> {
    if (this.failNextProxy) {
      this.failNextProxy = false
      throw new Error('injected sidecar failure')
    }
    this.calls.push(`proxy:${spec.containerName}:${spec.networkName}`)
    this.sidecars.set(spec.containerName, spec)
    this.running.set(spec.containerName, true)
  }

  async start(containerName: string): Promise<void> {
    this.calls.push(`start:${containerName}`)
    this.running.set(containerName, true)
  }

  async stop(containerName: string): Promise<void> {
    this.calls.push(`stop:${containerName}`)
    this.running.set(containerName, false)
  }

  async restart(containerName: string): Promise<void> {
    this.calls.push(`restart:${containerName}`)
    this.running.set(containerName, true)
  }

  async removeContainer(containerName: string): Promise<void> {
    this.calls.push(`remove:${containerName}`)
    this.containers.delete(containerName)
    this.sidecars.delete(containerName)
    this.running.delete(containerName)
  }

  async renameContainer(from: string, to: string): Promise<void> {
    this.calls.push(`rename:${from}:${to}`)
    if (this.failNextRename) {
      this.failNextRename = false
      throw new Error('injected rename failure')
    }
    const spec = this.containers.get(from)
    if (spec !== undefined) {
      this.containers.delete(from)
      this.containers.set(to, { ...spec, containerName: to })
    }
    const sidecar = this.sidecars.get(from)
    if (sidecar !== undefined) {
      this.sidecars.delete(from)
      this.sidecars.set(to, { ...sidecar, containerName: to })
    }
    const running = this.running.get(from)
    if (running !== undefined) {
      this.running.delete(from)
      this.running.set(to, running)
    }
  }

  async removeNetwork(networkName: string): Promise<void> {
    this.calls.push(`network:${networkName}`)
    this.networks.delete(networkName)
  }

  async networkExists(networkName: string): Promise<boolean> {
    return this.networks.has(networkName)
  }

  async hasImage(image: string): Promise<boolean> {
    return this.images.has(image)
  }

  async logs(containerName: string, tail: number): Promise<{ readonly lines: readonly string[]; readonly truncated: boolean }> {
    this.calls.push(`logs:${containerName}:${String(tail)}`)
    return { lines: ['bootstrap failed', 'npm ERR! test failure'], truncated: false }
  }

  async inspectImage(image: string): Promise<{
    readonly imageId: string
    readonly repoDigests: readonly string[]
    readonly labels: Readonly<Record<string, string>>
    readonly sizeBytes?: number
  } | undefined> {
    this.calls.push(`image-inspect:${image}`)
    if (!this.images.has(image)) return undefined
    return {
      imageId: TEST_AGENT_IMAGE_ID,
      repoDigests: [TEST_AGENT_IMAGE_DIGEST],
      labels: this.imageLabels.get(image) ?? {},
      sizeBytes: 123_456,
    }
  }

  async checkImageBinary(image: string, binary: string): Promise<{
    readonly available: boolean
    readonly detail?: string
    readonly imageId?: string
    readonly imageDigest?: string
    readonly labels?: Readonly<Record<string, string>>
    readonly sizeBytes?: number
  }> {
    this.calls.push(`image-check:${image}:${binary}`)
    return this.images.has(image)
      ? {
          available: true,
          imageId: TEST_AGENT_IMAGE_ID,
          imageDigest: TEST_AGENT_IMAGE_DIGEST,
          labels: this.imageLabels.get(image) ?? {},
          sizeBytes: 123_456,
        }
      : { available: false, detail: 'image missing' }
  }

  async buildImage(spec: import('@she/broker').DockerImageBuildSpec): Promise<void> {
    this.calls.push(`build:${spec.tag}:${spec.buildArgs?.SHE_MODEL_PROXY_BASE_IMAGE ?? ''}`)
    this.builds.push(`${spec.tag}:${spec.buildArgs?.SHE_MODEL_PROXY_BASE_IMAGE ?? ''}`)
    this.images.add(spec.tag)
  }

  async inspect(containerName: string): Promise<DockerInspectResult> {
    const overridden = this.inspectOverride?.(containerName)
    if (overridden !== undefined) return overridden
    const spec = this.containers.get(containerName)
    const sidecar = this.sidecars.get(containerName)
    if (spec === undefined && sidecar === undefined) return { state: 'missing' }
    const publishedPorts = Object.fromEntries((spec?.publishedPorts ?? []).map(port => [`${String(port)}/tcp`, 49_152]))
    const labels = sidecar?.labels ?? spec?.labels
    return {
      state: this.running.get(containerName) === true ? 'running' : 'stopped',
      ...(sidecar?.image === undefined && spec?.image === undefined ? {} : { image: sidecar?.image ?? spec?.image }),
      ...(labels === undefined ? {} : { labels }),
      startedAt: 1_700_000_000_000,
      ...(Object.keys(publishedPorts).length === 0 ? {} : { publishedPorts }),
    }
  }

  async stats(containerName: string) {
    return {
      name: containerName,
      cpuPercent: 1.5,
      memoryBytes: 1024,
      memoryLimitBytes: 4096,
      pids: 2,
      collectedAt: 1_700_000_000_000,
    }
  }

  async pull(image: string, onEvent?: (event: import('@she/protocol').SandboxImagePullEvent) => void): Promise<{ cached: boolean }> {
    this.calls.push(`pull:${image}`)
    onEvent?.({ type: 'status', image, stage: 'pull', message: `pulling ${image}` })
    onEvent?.({ type: 'progress', image, line: 'layer-a: Pull complete' })
    onEvent?.({ type: 'done', image, cached: false })
    return { cached: false }
  }

  async exec(containerName: string, request: SandboxExecRequest): Promise<SandboxExecResult> {
    this.lastExec = request
    this.calls.push(`exec:${containerName}:${request.command.join(' ')}`)
    if (this.execOverride !== undefined) {
      const override = await this.execOverride(containerName, request)
      if (override !== undefined) return override
    }
    if (this.running.get(containerName) !== true) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'container is not running',
        truncated: false,
        timedOut: false,
        startedAt: 1_700_000_000_000,
        finishedAt: 1_700_000_000_001,
      }
    }
    if (containerName.endsWith('-model-proxy')) {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ ok: true, capability: true, hostProxy: true }),
        stderr: '',
        truncated: false,
        timedOut: false,
        startedAt: 1_700_000_000_000,
        finishedAt: 1_700_000_000_001,
      }
    }
    return {
      exitCode: 0,
      stdout: `ran:${request.command.join(' ')}`,
      stderr: '',
      truncated: false,
      timedOut: false,
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_000_001,
    }
  }
}

class FakeModelProxyProvisioner implements ModelProxyProvisioner {
  readonly issued: ModelProxyCapabilityProvisionInput[] = []
  readonly rotated: string[] = []
  readonly rebound: { readonly capabilityId: string; readonly input: ModelProxyCapabilityRebindInput }[] = []
  readonly revoked: string[] = []
  readonly inspections = new Map<string, { readonly capabilityId: string; readonly expiresAt: number }>()
  private issueCount = 0

  async issue(input: ModelProxyCapabilityProvisionInput): Promise<ModelProxyCapabilityProvision> {
    this.issued.push(input)
    this.issueCount += 1
    const capabilityId = `cap-fake-${String(this.issueCount)}`
    const token = this.issueCount === 1 ? 'she-cap-opaque-secret' : `she-cap-reissued-${String(this.issueCount)}`
    return { capabilityId, token, expiresAt: 1_700_003_600_000 }
  }

  async inspect(capabilityId: string): Promise<{ readonly capabilityId: string; readonly expiresAt: number } | undefined> {
    return this.inspections.get(capabilityId) ?? { capabilityId, expiresAt: 9_999_999_999_999 }
  }

  async rotate(capabilityId: string): Promise<ModelProxyCapabilityProvision> {
    this.rotated.push(capabilityId)
    return { capabilityId, token: 'she-cap-rotated-secret', expiresAt: 1_700_003_600_000 }
  }

  async rebind(capabilityId: string, input: ModelProxyCapabilityRebindInput): Promise<void> {
    this.rebound.push({ capabilityId, input })
  }

  async revoke(capabilityId: string): Promise<void> {
    this.revoked.push(capabilityId)
  }
}

function sandboxSpec(name: string, overrides: Partial<SandboxSpec> = {}): SandboxSpec {
  return {
    name,
    role: 'worker',
    agentId: 'opencode',
    image: 'she-opencode:test',
    networkMode: 'none',
    resources: { cpus: 1, memoryMb: 256, pids: 64 },
    allowedCallers: ['main'],
    ...overrides,
  }
}

async function harness(
  modelProxyExtra: Partial<import('@she/broker').BrokerModelProxyOptions> = {},
  overrides: { readonly dataRoot?: string; readonly maxInboxFileBytes?: number } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'she-broker-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  const docker = new FakeDocker()
  const modelProxyProvisioner = new FakeModelProxyProvisioner()
  const homeDir = join(dir, 'home')
  await mkdir(homeDir, { recursive: true })
  const service = new SandboxBrokerService({
    dataRoot: overrides.dataRoot ?? join(dir, 'sandboxes'),
    registryPath: join(dir, 'broker', 'registry.json'),
    auditPath: join(dir, 'broker', 'audit.jsonl'),
    docker,
    mainActorId: 'main:test',
    brokerVersion: '0.1.0',
    homeDir,
    ...(overrides.maxInboxFileBytes === undefined ? {} : { maxInboxFileBytes: overrides.maxInboxFileBytes }),
    modelProxy: {
      socketPath: join(dir, 'run', 'model-proxy.sock'),
      sidecarImage: 'she-model-proxy-sidecar:test',
      sidecarPort: 8080,
      ...modelProxyExtra,
    },
    modelProxyProvisioner,
    now: () => 1_700_000_000_000,
  })
  await service.init()
  return { dir, docker, service, homeDir, modelProxyProvisioner }
}


async function listenModelProxySocket(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const server = createNetServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => resolve())
  })
  cleanup.push(async () => new Promise<void>(resolve => server.close(() => resolve())))
}


async function rawBrokerGet(
  socketPath: string,
  path: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<{ readonly status: number; readonly headers: IncomingHttpHeaders; readonly text: string }> {
  const response = await new Promise<IncomingMessage>((resolvePromise, rejectPromise) => {
    const req = httpRequest({
      socketPath,
      path,
      method: 'GET',
      headers: { accept: 'application/json', ...headers },
    }, resolvePromise)
    req.on('error', rejectPromise)
    req.end()
  })
  const chunks: Buffer[] = []
  for await (const chunk of response) chunks.push(Buffer.from(chunk))
  return {
    status: response.statusCode ?? 0,
    headers: response.headers,
    text: Buffer.concat(chunks).toString('utf8'),
  }
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('sandbox broker configuration', () => {
  it('uses SHE_HOME for broker data/config/state paths', () => {
    const config = resolveBrokerConfig({ SHE_HOME: '/srv/she', SHE_RUNTIME_DIR: '/run/she' })
    expect(config.socketPath).toBe('/run/she/broker.sock')
    expect(config.dataRoot).toBe('/srv/she/sandboxes')
    expect(config.sharedRoot).toBe('/srv/she/shared')
    expect(config.registryPath).toBe('/srv/she/state/broker/registry.json')
    expect(config.auditPath).toBe('/srv/she/state/broker/audit.jsonl')
    expect(config.tokenFile).toBe('/srv/she/config/broker-token')
    expect(config.modelProxySocketPath).toBe('/run/she/model-proxy.sock')
    expect(config.modelProxySidecarImage).toBe('she-model-proxy-sidecar:0.3.0')
    expect(config.modelProxySidecarBaseImage).toBe('she-sandbox-node:24.04')
    expect(config.modelProxyAgentSocketRoot).toBe('/run/she/agent-sockets')
    expect(config.controlSocketPath).toBe('/run/she/control.sock')
    expect(config.controlTokenFile).toBe('/srv/she/config/token')
    expect(config.maxInboxFileBytes).toBe(10 * 1024 * 1024)
    expect(resolveBrokerConfig({ SHE_HOME: '/srv/she', SHE_ATTACHMENT_MAX_BYTES: '20971520' }).maxInboxFileBytes)
      .toBe(20 * 1024 * 1024)
    expect(resolveBrokerConfig({ SHE_HOME: '/srv/she', SHE_ATTACHMENT_MAX_BYTES: '0' }).maxInboxFileBytes)
      .toBe(10 * 1024 * 1024)

    const longHome = resolveBrokerConfig({ SHE_HOME: `/srv/${'x'.repeat(180)}` })
    expect(Buffer.byteLength(longHome.socketPath, 'utf8')).toBeLessThanOrEqual(100)
    expect(Buffer.byteLength(longHome.modelProxySocketPath, 'utf8')).toBeLessThanOrEqual(100)
    expect(Buffer.byteLength(longHome.modelProxyAgentSocketRoot, 'utf8')).toBeLessThanOrEqual(75)
    expect(longHome.socketPath).not.toContain('x'.repeat(20))
  })
})

describe('model proxy endpoint paths', () => {
  it('keeps provider base paths on the sidecar endpoint', () => {
    expect(modelProxyEndpoint('sbx-test', 8080, 'https://api.openai.com')).toBe('http://she-sbx-test-model-proxy:8080/v1')
    expect(modelProxyEndpoint('sbx-test', 8080, 'https://api.openai.com/v1')).toBe('http://she-sbx-test-model-proxy:8080/v1')
    expect(modelProxyEndpoint('sbx-test', 8080, 'https://dashscope.aliyuncs.com/compatible-mode/v1'))
      .toBe('http://she-sbx-test-model-proxy:8080/compatible-mode/v1')
    expect(modelProxyEndpoint('sbx-test', 8080, 'https://open.bigmodel.cn/api/paas/v4'))
      .toBe('http://she-sbx-test-model-proxy:8080/api/paas/v4')
  })
})

describe('sandbox broker service', () => {
  it('creates, lists, controls and persists fixed-path sandboxes', async () => {
    const { dir, docker, service } = await harness()
    const created = await service.create(sandboxSpec('sbx-0001'))
    expect(created).toMatchObject({ name: 'sbx-0001', role: 'worker', status: 'running' })
    expect((await service.list())).toHaveLength(1)

    const root = join(dir, 'sandboxes', 'sbx-0001')
    expect(await readFile(join(root, 'sandbox.json'), 'utf8')).toContain('sbx-0001')
    expect(await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')).toContain('sandbox.created')
    expect(docker.containers.get('she-sbx-0001')?.workspacePath).toBe(join(root, 'scratch'))

    expect((await service.start('sbx-0001')).status).toBe('running')
    expect((await service.stop('sbx-0001')).status).toBe('stopped')
    expect((await service.restart('sbx-0001')).status).toBe('running')
    expect((await service.stats('sbx-0001'))?.cpuPercent).toBe(1.5)

    const reopened = new SandboxBrokerService({
      dataRoot: join(dir, 'sandboxes'),
      registryPath: join(dir, 'broker', 'registry.json'),
      auditPath: join(dir, 'broker', 'audit.jsonl'),
      docker,
      mainActorId: 'main:test',
      now: () => 1_700_000_000_000,
    })
    await reopened.init()
    expect(await reopened.list()).toHaveLength(1)
    await reopened.destroy('sbx-0001', { preserveData: true })
    expect(await reopened.list()).toHaveLength(0)
    expect(docker.calls).toContain('remove:she-sbx-0001')
  })

  it('runs an egress-proxy sandbox on an external network with host credential injection', async () => {
    const { dir, docker, service } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))

    const created = await service.create(sandboxSpec('sbx-egress-proxy', {
      networkMode: 'egress-proxy',
      modelProxy: {
        provider: 'github',
        credentialId: 'github-main',
        upstreamBaseUrl: 'https://api.github.com',
        allowedPathPrefixes: ['/api/'],
        autoConfigureAgent: false,
      },
    }))
    expect(created).toMatchObject({
      name: 'sbx-egress-proxy',
      networkMode: 'egress-proxy',
      modelProxy: { state: 'running' },
    })
    expect(docker.calls).toContain('network-create:she-sbx-egress-proxy:egress')
    expect(docker.calls).toContain('proxy:she-sbx-egress-proxy-model-proxy:she-sbx-egress-proxy')
    expect(docker.containers.get('she-sbx-egress-proxy')).toMatchObject({
      networkMode: 'egress-proxy',
      networkName: 'she-sbx-egress-proxy',
    })
    expect(docker.containers.get('she-sbx-egress-proxy')?.environment?.SHE_MODEL_PROXY_BASE_URL)
      .toContain('she-sbx-egress-proxy-model-proxy:8080')
    await service.destroy('sbx-egress-proxy', { preserveData: true })
    expect(docker.calls).toContain('remove:she-sbx-egress-proxy-model-proxy')
  })

  it('runs a model-proxy sandbox on an internal network with a fail-closed sidecar', async () => {
    const { dir, docker, service } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))

    const created = await service.create(sandboxSpec('sbx-proxy', { networkMode: 'model-proxy' }))
    expect(created).toMatchObject({
      name: 'sbx-proxy',
      health: 'ok',
      modelProxy: {
        endpoint: 'http://she-sbx-proxy-model-proxy:8080/v1',
        sidecarName: 'she-sbx-proxy-model-proxy',
        state: 'running',
      },
    })
    expect(docker.calls).toContain('network-create:she-sbx-proxy:internal')
    expect(docker.calls).toContain('proxy:she-sbx-proxy-model-proxy:she-sbx-proxy')
    expect(docker.containers.get('she-sbx-proxy')?.networkName).toBe('she-sbx-proxy')
    expect(docker.sidecars.get('she-sbx-proxy-model-proxy')).toMatchObject({
      image: 'she-model-proxy-sidecar:test', socketPath, networkName: 'she-sbx-proxy',
    })

    await service.stop('sbx-proxy')
    expect(docker.calls).toContain('stop:she-sbx-proxy-model-proxy')
    await service.start('sbx-proxy')
    expect(docker.calls.indexOf('start:she-sbx-proxy-model-proxy')).toBeLessThan(docker.calls.indexOf('start:she-sbx-proxy'))
    await service.destroy('sbx-proxy', { preserveData: true })
    expect(docker.calls).toContain('remove:she-sbx-proxy-model-proxy')
  })

  it('uses a short deterministic Agent tunnel socket when the sandbox data root is too long', async () => {
    const longDataRoot = join('/tmp', 'x'.repeat(160), `she-broker-${randomUUID().slice(0, 8)}`, 'sandboxes')
    const shortSocketRoot = join('/tmp', `she-agent-sockets-${randomUUID().slice(0, 8)}`)
    cleanup.push(async () => rm(shortSocketRoot, { recursive: true, force: true }))
    const { dir, docker, service } = await harness({
      agentSocketRoot: shortSocketRoot,
    }, { dataRoot: longDataRoot })
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))

    const created = await service.create(sandboxSpec('sbx-long-root', {
      networkMode: 'model-proxy',
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096 },
    }))
    const tunnel = created.agentRuntime?.socketPath
    expect(tunnel).toBeDefined()
    expect(tunnel).not.toContain(longDataRoot)
    expect(tunnel).toContain(`${shortSocketRoot}/`)
    expect(tunnel).toMatch(/\/agent\.sock$/)
    expect(Buffer.byteLength(tunnel!, 'utf8')).toBeLessThanOrEqual(100)
    expect(docker.sidecars.get('she-sbx-long-root-model-proxy')?.agentSocketFile).toBe(tunnel)
    const first = tunnel
    await service.destroy('sbx-long-root', { preserveData: false })
    expect(first).toBeDefined()
  })

  it('passes real upstream URLs to MCode compat hints when writing config.yaml', async () => {
    const { dir, service } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))
    const created = await service.create(sandboxSpec('sbx-mcode-compat', {
      agentId: 'mcode-acp',
      image: 'she-mcode-acp:test',
      networkMode: 'model-proxy',
      agentRuntime: { kind: 'mcode', mode: 'http', containerPort: 4105 },
      modelProxy: {
        provider: 'qianwen',
        credentialId: 'aliyun-main',
        upstreamBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        allowedModels: ['MiniMax/MiniMax-M4'],
      },
    }))
    expect(created.modelProxy).toMatchObject({
      agentConfig: { status: 'configured', agentKind: 'mcode' },
    })
    const config = await readFile(
      join(dir, 'sandboxes', 'sbx-mcode-compat', 'home', '.minimax', 'config.yaml'),
      'utf8',
    )
    expect(config).toContain('MiniMax/MiniMax-M4')
    expect(config).toContain('supportsStore: false')
    expect(config).toContain('supportsStrictMode: false')
    expect(config).toContain('maxTokensField: max_tokens')
  })

  it('auto-provisions a capability, injects the token only into the sidecar, and revokes on destroy', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))

    const created = await service.create(sandboxSpec('sbx-auto-proxy', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
        upstreamHeaders: { 'x-opencode-session': 'session-123' },
        maxRequests: 20,
        maxTotalTokens: 2_000,
        maxEstimatedCostUsd: 0.25,
      },
    }))
    expect(created.modelProxy).toMatchObject({
      capabilityId: 'cap-fake-1', provider: 'openai', credentialId: 'openai-main',
      agentConfig: { status: 'configured', agentKind: 'opencode' },
    })
    await expect(service.diagnostics('sbx-auto-proxy')).resolves.toMatchObject({ name: 'sbx-auto-proxy', ok: true })
    await docker.removeContainer('she-sbx-auto-proxy-model-proxy')
    const broken = await service.diagnostics('sbx-auto-proxy')
    expect(broken.ok).toBe(false)
    expect(broken.checks.find(check => check.id === 'sidecar')).toMatchObject({ status: 'fail', repairable: true })
    const repaired = await service.repair('sbx-auto-proxy')
    expect(repaired.actions).toContain('recreated missing sidecar')
    expect(repaired.after.ok).toBe(true)
    expect(modelProxyProvisioner.issued).toEqual([{
      sandboxName: 'sbx-auto-proxy',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com',
      allowedModels: ['gpt-test'],
      upstreamHeaders: { 'x-opencode-session': 'session-123' },
      maxRequests: 20,
      maxTotalTokens: 2_000,
      maxEstimatedCostUsd: 0.25,
      ttlMs: 2_592_000_000,
    }])
    const sidecar = docker.sidecars.get('she-sbx-auto-proxy-model-proxy')
    expect(sidecar?.capabilityRoutesFile).toBe(join(dir, 'sandboxes', 'sbx-auto-proxy', 'model-proxy', 'routes.json'))
    const tokenFile = join(dir, 'sandboxes', 'sbx-auto-proxy', 'model-proxy', 'token')
    expect(await readFile(tokenFile, 'utf8')).toBe('she-cap-opaque-secret\n')
    expect(JSON.parse(await readFile(sidecar!.capabilityRoutesFile!, 'utf8'))).toEqual({
      schema: 1,
      routes: { default: 'she-cap-opaque-secret' },
    })
    expect(docker.containers.get('she-sbx-auto-proxy')?.environment).toMatchObject({
      SHE_MODEL_PROXY_BASE_URL: 'http://she-sbx-auto-proxy-model-proxy:8080/__she/routes/default/v1',
      SHE_MODEL_PROXY_API_KEY: 'she-sidecar-managed',
      OPENAI_BASE_URL: 'http://she-sbx-auto-proxy-model-proxy:8080/__she/routes/default/v1',
      OPENAI_API_KEY: 'she-sidecar-managed',
      DEEPSEEK_BASE_URL: 'http://she-sbx-auto-proxy-model-proxy:8080/__she/routes/default/v1',
      DEEPSEEK_API_KEY: 'she-sidecar-managed',
      SHE_MODEL_PROXY_PROVIDER: 'openai',
      SHE_MODEL_PROXY_CREDENTIAL_ID: 'openai-main',
    })
    const bindingPath = join(dir, 'sandboxes', 'sbx-auto-proxy', 'home', '.config', 'she', 'model-proxy.json')
    const bindingText = await readFile(bindingPath, 'utf8')
    expect(JSON.parse(bindingText)).toMatchObject({
      endpoint: 'http://she-sbx-auto-proxy-model-proxy:8080/__she/routes/default/v1',
      apiKey: 'she-sidecar-managed',
      capabilityId: 'cap-fake-1',
      provider: 'openai',
      credentialId: 'openai-main',
    })
    expect(bindingText).not.toContain('she-cap-opaque-secret')
    const openCodeConfigPath = join(dir, 'sandboxes', 'sbx-auto-proxy', 'home', '.config', 'opencode', 'opencode.jsonc')
    const openCodeConfig = await readFile(openCodeConfigPath, 'utf8')
    expect(openCodeConfig).toContain('http://she-sbx-auto-proxy-model-proxy:8080/__she/routes/default/v1')
    expect(openCodeConfig).toContain('SHE_MODEL_PROXY_API_KEY')
    expect(openCodeConfig).not.toContain('she-cap-opaque-secret')
    const registryText = await readFile(join(dir, 'broker', 'registry.json'), 'utf8')
    expect(registryText).not.toContain('she-cap-opaque-secret')
    expect(registryText).toContain('cap-fake-1')

    await service.rotateModelProxy('sbx-auto-proxy')
    expect(modelProxyProvisioner.rotated).toEqual(['cap-fake-1'])
    expect(await readFile(tokenFile!, 'utf8')).toBe('she-cap-rotated-secret\n')

    const assigned = await service.assignModelProxyCredential('sbx-auto-proxy', {
      provider: 'openrouter',
      credentialId: 'openrouter-team',
    })
    expect(assigned.modelProxy).toMatchObject({
      capabilityId: 'cap-fake-1',
      provider: 'openrouter',
      credentialId: 'openrouter-team',
    })
    expect(modelProxyProvisioner.rebound).toEqual([{
      capabilityId: 'cap-fake-1',
      input: {
        provider: 'openrouter',
        credentialId: 'openrouter-team',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
        upstreamHeaders: { 'x-opencode-session': 'session-123' },
        maxRequests: 20,
        maxTotalTokens: 2_000,
        maxEstimatedCostUsd: 0.25,
      },
    }])
    expect(await readFile(tokenFile!, 'utf8')).toBe('she-cap-rotated-secret\n')

    expect(JSON.parse(await readFile(bindingPath, 'utf8'))).toMatchObject({
      capabilityId: 'cap-fake-1',
      provider: 'openrouter',
      credentialId: 'openrouter-team',
    })
    expect(await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')).toContain('sandbox.model_proxy_credential_assigned')
    await expect(service.modelProxyAudit('sbx-auto-proxy')).resolves.toMatchObject([
      { type: 'sandbox.created', capabilityId: 'cap-fake-1' },
      { type: 'sandbox.model_proxy_sidecar_recreated' },
      { type: 'sandbox.model_proxy_rotated', capabilityId: 'cap-fake-1' },
      { type: 'sandbox.model_proxy_credential_assigned', provider: 'openrouter', credentialId: 'openrouter-team' },
    ])
    await expect(service.modelProxyAuditAll(20)).resolves.toMatchObject([
      { sandboxName: 'sbx-auto-proxy', type: 'sandbox.created', capabilityId: 'cap-fake-1' },
      { sandboxName: 'sbx-auto-proxy', type: 'sandbox.model_proxy_sidecar_recreated' },
      { sandboxName: 'sbx-auto-proxy', type: 'sandbox.model_proxy_rotated' },
      { sandboxName: 'sbx-auto-proxy', type: 'sandbox.model_proxy_credential_assigned', credentialId: 'openrouter-team' },
    ])
    await expect(service.modelProxyHealth('sbx-auto-proxy')).resolves.toMatchObject({
      ok: true, sidecarName: 'she-sbx-auto-proxy-model-proxy',
    })

    await rm(tokenFile!)
    await service.stop('sbx-auto-proxy')
    await expect(service.start('sbx-auto-proxy')).resolves.toMatchObject({ name: 'sbx-auto-proxy', status: 'running' })
    expect(modelProxyProvisioner.rotated).toEqual(['cap-fake-1', 'cap-fake-1'])
    expect(await readFile(tokenFile!, 'utf8')).toBe('she-cap-rotated-secret\n')
    await expect(service.modelProxyAudit('sbx-auto-proxy')).resolves.toMatchObject([
      { type: 'sandbox.created' },
      { type: 'sandbox.model_proxy_sidecar_recreated' },
      { type: 'sandbox.model_proxy_rotated' },
      { type: 'sandbox.model_proxy_credential_assigned' },
      { type: 'sandbox.model_proxy_token_repaired' },
    ])

    const detached = await service.detachModelProxyCredential('sbx-auto-proxy')
    expect(detached.modelProxy).toMatchObject({ detached: true, state: 'stopped' })
    await expect(readFile(tokenFile!, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    const reattached = await service.assignModelProxyCredential('sbx-auto-proxy', {
      provider: 'openai',
      credentialId: 'openai-main',
    })
    expect(reattached.modelProxy).toMatchObject({
      capabilityId: 'cap-fake-2',
      provider: 'openai',
      credentialId: 'openai-main',
      state: 'running',
    })
    expect(await readFile(tokenFile!, 'utf8')).toBe('she-cap-reissued-2\n')
    await expect(service.modelProxyAudit('sbx-auto-proxy')).resolves.toMatchObject([
      { type: 'sandbox.created' },
      { type: 'sandbox.model_proxy_sidecar_recreated' },
      { type: 'sandbox.model_proxy_rotated' },
      { type: 'sandbox.model_proxy_credential_assigned' },
      { type: 'sandbox.model_proxy_token_repaired' },
      { type: 'sandbox.model_proxy_detached' },
      { type: 'sandbox.model_proxy_credential_assigned' },
    ])

    // maxRequests=0 clears an existing quota in place and the normalized spec
    // no longer persists the stale cap.
    await service.assignModelProxyCredential('sbx-auto-proxy', {
      provider: 'openrouter',
      credentialId: 'openrouter-team',
      maxRequests: 0,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
    })
    expect(modelProxyProvisioner.rebound.at(-1)).toEqual({
      capabilityId: 'cap-fake-2',
      input: {
        provider: 'openrouter',
        credentialId: 'openrouter-team',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
        upstreamHeaders: { 'x-opencode-session': 'session-123' },
      },
    })
    const clearedRecord = service.registryView.sandboxes.find(item => item.name === 'sbx-auto-proxy')
    expect(clearedRecord?.spec.modelProxy?.maxRequests).toBeUndefined()
    expect(clearedRecord?.spec.modelProxy?.maxTotalTokens).toBeUndefined()
    expect(clearedRecord?.spec.modelProxy?.maxEstimatedCostUsd).toBeUndefined()

    await service.destroy('sbx-auto-proxy', { preserveData: true })
    expect(modelProxyProvisioner.revoked).toEqual(['cap-fake-1', 'cap-fake-2'])
    await expect(readFile(tokenFile!, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rebinds the first route to edited provider-route fields and clears stale headers/models', async () => {
    const { dir, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))

    await service.create(sandboxSpec('sbx-route-rebind', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
        upstreamHeaders: { 'x-opencode-session': 'stale-session' },
      },
    }))
    await service.assignModelProxyCredential('sbx-route-rebind', {
      provider: 'deepseek',
      credentialId: 'deepseek-main',
      upstreamBaseUrl: 'https://api.deepseek.com/v1',
      allowedModels: null,
      upstreamHeaders: null,
    })
    expect(modelProxyProvisioner.rebound.at(-1)).toEqual({
      capabilityId: 'cap-fake-1',
      input: {
        provider: 'deepseek',
        credentialId: 'deepseek-main',
        upstreamBaseUrl: 'https://api.deepseek.com/v1',
      },
    })
    const record = service.registryView.sandboxes.find(item => item.name === 'sbx-route-rebind')
    expect(record?.spec.modelProxy?.upstreamHeaders).toBeUndefined()
    expect(record?.spec.modelProxy?.allowedModels).toBeUndefined()
    expect(record?.spec.modelProxy?.routes?.[0]?.upstreamHeaders).toBeUndefined()
    expect(record?.spec.modelProxy?.routes?.[0]?.allowedModels).toBeUndefined()
  })

  it('updates route model metadata during credential assignment and preserves the rest of the route', async () => {
    const { dir, service } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await listenModelProxySocket(socketPath)

    await service.create(sandboxSpec('sbx-route-metadata', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        allowedModels: ['gpt-test'],
        routes: [{
          id: 'primary',
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
          allowedModels: ['gpt-test'],
          apiProtocols: ['openai-chat'],
          models: [{ id: 'gpt-test', name: 'Old Name' }],
        }],
      },
    }))

    await service.assignModelProxyCredential('sbx-route-metadata', {
      provider: 'aliyun',
      credentialId: 'aliyun-main',
      upstreamBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      allowedModels: ['qwen4-max', 'MiniMax/minimax-m4'],
      models: [
        { id: 'qwen4-max', name: 'Qwen4 Max' },
        { id: 'MiniMax/minimax-m4', efforts: ['low', 'high'] },
      ],
      apiProtocols: ['openai-chat'],
    })

    const updated = service.registryView.sandboxes.find(item => item.name === 'sbx-route-metadata')
    expect(updated?.spec.modelProxy?.routes?.[0]).toMatchObject({
      id: 'primary',
      provider: 'aliyun',
      credentialId: 'aliyun-main',
      upstreamBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      allowedModels: ['qwen4-max', 'MiniMax/minimax-m4'],
      apiProtocols: ['openai-chat'],
      models: [
        { id: 'qwen4-max', name: 'Qwen4 Max' },
        { id: 'MiniMax/minimax-m4', efforts: ['low', 'high'] },
      ],
    })

    await service.assignModelProxyCredential('sbx-route-metadata', {
      provider: 'aliyun',
      credentialId: 'aliyun-main',
      models: null,
    })
    const cleared = service.registryView.sandboxes.find(item => item.name === 'sbx-route-metadata')
    expect(cleared?.spec.modelProxy?.routes?.[0]?.models).toBeUndefined()
    expect(cleared?.spec.modelProxy?.routes?.[0]?.allowedModels).toEqual(['qwen4-max', 'MiniMax/minimax-m4'])
  })

  it('detects and recreates a sidecar left on an older image after Core upgrade', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))

    await service.create(sandboxSpec('sbx-stale-sidecar', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
      },
    }))
    const sidecarName = 'she-sbx-stale-sidecar-model-proxy'
    const current = docker.sidecars.get(sidecarName)
    expect(current).toBeDefined()
    docker.sidecars.set(sidecarName, { ...current!, image: 'she-model-proxy-sidecar:0.2.0' })

    const diagnostics = await service.diagnostics('sbx-stale-sidecar')
    expect(diagnostics.checks.find(check => check.id === 'sidecar')).toMatchObject({
      status: 'fail',
      detail: expect.stringContaining('does not match she-model-proxy-sidecar:test'),
      repairable: true,
    })
    const repaired = await service.repair('sbx-stale-sidecar')
    expect(repaired.actions).toContain('recreated sidecar with current image')
    expect(docker.sidecars.get(sidecarName)?.image).toBe('she-model-proxy-sidecar:test')
    expect(modelProxyProvisioner.issued).toHaveLength(1)
    await expect(service.modelProxyAudit('sbx-stale-sidecar')).resolves.toMatchObject([
      { type: 'sandbox.created' },
      { type: 'sandbox.model_proxy_sidecar_recreated' },
    ])
  })

  it('recreates a sidecar when a core restart replaces the host model-proxy socket inode', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const firstServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      firstServer.once('error', rejectPromise)
      firstServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => firstServer.close(() => resolvePromise())))

    await service.create(sandboxSpec('sbx-restarted-core', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
      },
    }))
    const sidecarName = 'she-sbx-restarted-core-model-proxy'
    const previousSocketId = await modelProxySocketIdentity(socketPath)
    expect(previousSocketId).toBeDefined()
    expect(docker.sidecars.get(sidecarName)?.labels?.[MODEL_PROXY_SOCKET_ID_LABEL]).toBe(previousSocketId)

    await new Promise<void>((resolvePromise, rejectPromise) => firstServer.close(error => error === undefined ? resolvePromise() : rejectPromise(error)))
    await rm(socketPath, { force: true })
    const secondServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      secondServer.once('error', rejectPromise)
      secondServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => secondServer.close(() => resolvePromise())))

    const currentSocketId = await modelProxySocketIdentity(socketPath)
    expect(currentSocketId).toBeDefined()
    expect(currentSocketId).not.toBe(previousSocketId)
    const diagnostics = await service.diagnostics('sbx-restarted-core')
    expect(diagnostics.checks.find(check => check.id === 'sidecar')).toMatchObject({
      status: 'fail',
      detail: 'sidecar is bound to a previous host model-proxy socket; repair recreates it',
    })

    const reconciled = await service.reconcileModelProxySidecars('test-core-restart')
    expect(reconciled).toEqual([{
      name: 'sbx-restarted-core',
      action: 'recreated sidecar for current host model-proxy socket',
    }])
    expect(docker.sidecars.get(sidecarName)?.labels?.[MODEL_PROXY_SOCKET_ID_LABEL]).toBe(currentSocketId)
    expect(modelProxyProvisioner.issued).toHaveLength(1)
    await expect(service.modelProxyAudit('sbx-restarted-core')).resolves.toMatchObject([
      { type: 'sandbox.created' },
      { type: 'sandbox.model_proxy_sidecar_recreated' },
    ])
  })

  it('reissues and atomically replaces an expired model-proxy capability during health checks', async () => {
    const { dir, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))

    const created = await service.create(sandboxSpec('sbx-expired-proxy', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
      },
    }))
    expect(created.modelProxy).toMatchObject({ capabilityId: 'cap-fake-1' })
    const tokenPath = join(dir, 'sandboxes', 'sbx-expired-proxy', 'model-proxy', 'token')
    expect(await readFile(tokenPath, 'utf8')).toBe('she-cap-opaque-secret\n')

    modelProxyProvisioner.inspections.set('cap-fake-1', { capabilityId: 'cap-fake-1', expiresAt: 1 })
    const health = await service.modelProxyHealth('sbx-expired-proxy')
    expect(health.ok).toBe(true)
    expect(modelProxyProvisioner.issued).toHaveLength(2)
    expect(modelProxyProvisioner.revoked).toContain('cap-fake-1')
    expect(await readFile(tokenPath, 'utf8')).toBe('she-cap-reissued-2\n')
    const inspected = await service.inspect('sbx-expired-proxy')
    expect(inspected?.modelProxy).toMatchObject({
      capabilityId: 'cap-fake-2',
      expiresAt: 1_700_003_600_000,
      state: 'running',
    })
    const audit = await service.modelProxyAudit('sbx-expired-proxy', 20)
    expect(audit).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'sandbox.model_proxy_capability_reissued', capabilityId: 'cap-fake-2' }),
    ]))
  })

  it('converts a stopped egress sandbox to model-proxy while preserving its persistent home', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))

    await service.create(sandboxSpec('sbx-convert', {
      networkMode: 'egress',
      command: ['sleep', 'infinity'],
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096 },
    }))
    const homeFile = join(dir, 'sandboxes', 'sbx-convert', 'home', 'agent-installed.txt')
    await writeFile(homeFile, 'preserved\n', { mode: 0o600 })
    await service.stop('sbx-convert')

    const converted = await service.convertToModelProxy('sbx-convert', {
      expectedBinary: 'opencode',
      modelProxy: {
        provider: 'deepseek',
        credentialId: 'deepseek-main',
        upstreamBaseUrl: 'https://api.deepseek.com/v1',
        allowedModels: ['deepseek-chat'],
        maxTotalTokens: 5_000,
        maxEstimatedCostUsd: 1.25,
      },
    })
    expect(converted).toMatchObject({
      name: 'sbx-convert',
      networkMode: 'model-proxy',
      status: 'stopped',
      modelProxy: {
        capabilityId: 'cap-fake-1',
        provider: 'deepseek',
        credentialId: 'deepseek-main',
        state: 'stopped',
        agentConfig: { status: 'configured', agentKind: 'opencode' },
      },
    })
    const container = docker.containers.get('she-sbx-convert')
    expect(container).toMatchObject({
      networkMode: 'model-proxy',
      networkName: 'she-sbx-convert',
      homePath: join(dir, 'sandboxes', 'sbx-convert', 'home'),
      environment: {
        SHE_MODEL_PROXY_BASE_URL: 'http://she-sbx-convert-model-proxy:8080/__she/routes/default/v1',
        SHE_MODEL_PROXY_PROVIDER: 'deepseek',
        SHE_MODEL_PROXY_CREDENTIAL_ID: 'deepseek-main',
      },
    })
    expect(container?.publishedPorts).toEqual([4096])
    expect(docker.sidecars.get('she-sbx-convert-model-proxy')).toMatchObject({
      networkName: 'she-sbx-convert',
      capabilityRoutesFile: join(dir, 'sandboxes', 'sbx-convert', 'model-proxy', 'routes.json'),
    })
    expect(await readFile(homeFile, 'utf8')).toBe('preserved\n')
    expect(await readFile(join(dir, 'sandboxes', 'sbx-convert', 'model-proxy', 'token'), 'utf8')).toBe('she-cap-opaque-secret\n')
    expect(JSON.parse(await readFile(join(dir, 'sandboxes', 'sbx-convert', 'sandbox.json'), 'utf8'))).toMatchObject({
      spec: { networkMode: 'model-proxy', modelProxy: { credentialId: 'deepseek-main' } },
    })
    expect(modelProxyProvisioner.issued).toEqual([{
      sandboxName: 'sbx-convert',
      provider: 'deepseek',
      credentialId: 'deepseek-main',
      upstreamBaseUrl: 'https://api.deepseek.com/v1',
      allowedModels: ['deepseek-chat'],
      maxTotalTokens: 5_000,
      maxEstimatedCostUsd: 1.25,
      ttlMs: 2_592_000_000,
    }])
    const registryText = await readFile(join(dir, 'broker', 'registry.json'), 'utf8')
    expect(registryText).toContain('model-proxy')
    expect(registryText).not.toContain('she-cap-opaque-secret')
    await expect(service.modelProxyAudit('sbx-convert')).resolves.toMatchObject([
      { type: 'sandbox.created' },
      { type: 'sandbox.model_proxy_converted', capabilityId: 'cap-fake-1', provider: 'deepseek' },
    ])
  })

  it('rejects converting a running sandbox and rolls back a failed replacement', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))

    await service.create(sandboxSpec('sbx-convert-fail', { networkMode: 'egress' }))
    await expect(service.convertToModelProxy('sbx-convert-fail', {
      modelProxy: { provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: 'https://api.openai.com/v1' },
    })).rejects.toMatchObject({ code: 'conflict' })

    await service.stop('sbx-convert-fail')
    docker.failNextProxy = true
    await expect(service.convertToModelProxy('sbx-convert-fail', {
      modelProxy: { provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: 'https://api.openai.com/v1' },
    })).rejects.toThrow('injected sidecar failure')
    const restored = await service.inspect('sbx-convert-fail')
    expect(restored).toMatchObject({ networkMode: 'egress', status: 'stopped' })
    expect(docker.containers.get('she-sbx-convert-fail')).toMatchObject({ networkMode: 'egress' })
    await expect(readFile(join(dir, 'sandboxes', 'sbx-convert-fail', 'model-proxy', 'token'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(modelProxyProvisioner.revoked).toContain('cap-fake-1')
    expect(JSON.parse(await readFile(join(dir, 'sandboxes', 'sbx-convert-fail', 'sandbox.json'), 'utf8'))).toMatchObject({
      spec: { networkMode: 'egress' },
    })
    expect(await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')).toContain('sandbox.model_proxy_convert_failed')
  })

  it('recreates a stopped container from a new image while preserving persistent data', async () => {
    const { dir, docker, service } = await harness()
    await service.create(sandboxSpec('sbx-recreate', { networkMode: 'egress', command: ['sleep', 'infinity'] }))
    const homeFile = join(dir, 'sandboxes', 'sbx-recreate', 'home', 'settings.txt')
    await writeFile(homeFile, 'keep-me\n', { mode: 0o600 })
    await service.stop('sbx-recreate')

    const recreated = await service.recreate('sbx-recreate', {
      image: 'she-opencode:new',
      expectedBinary: 'opencode',
    })
    expect(recreated).toMatchObject({
      name: 'sbx-recreate',
      image: 'she-opencode:new',
      networkMode: 'egress',
      status: 'stopped',
    })
    expect(docker.containers.get('she-sbx-recreate')).toMatchObject({
      image: 'she-opencode:new',
      homePath: join(dir, 'sandboxes', 'sbx-recreate', 'home'),
    })
    expect(await readFile(homeFile, 'utf8')).toBe('keep-me\n')
    expect(JSON.parse(await readFile(join(dir, 'sandboxes', 'sbx-recreate', 'sandbox.json'), 'utf8'))).toMatchObject({
      spec: { image: 'she-opencode:new' },
    })
    expect(docker.calls.some(call => call.startsWith('rename:she-sbx-recreate:she-sbx-recreate-old-'))).toBe(true)
    expect(docker.calls.some(call => call.startsWith('rename:she-sbx-recreate-recreate-'))).toBe(true)
    expect(await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')).toContain('sandbox.container_recreated')
  })

  it('recreates directly when the recorded old container is already missing', async () => {
    const { docker, service } = await harness()
    await service.create(sandboxSpec('sbx-recreate-missing', { networkMode: 'egress' }))
    await service.stop('sbx-recreate-missing')
    await docker.removeContainer('she-sbx-recreate-missing')
    docker.calls.length = 0

    const recreated = await service.recreate('sbx-recreate-missing', {
      image: 'she-opencode:new',
      expectedBinary: 'opencode',
    })
    expect(recreated).toMatchObject({
      name: 'sbx-recreate-missing',
      image: 'she-opencode:new',
      status: 'stopped',
    })
    expect(docker.calls.some(call => call.startsWith('rename:she-sbx-recreate-missing:she-sbx-recreate-missing-old-'))).toBe(false)
    expect(docker.containers.get('she-sbx-recreate-missing')).toMatchObject({ image: 'she-opencode:new' })
  })

  it('aborts recreate without renaming when the old-container inspect is unknown', async () => {
    const { dir, docker, service } = await harness()
    await service.create(sandboxSpec('sbx-recreate-unknown', {
      networkMode: 'egress',
      command: ['sleep', 'infinity'],
    }))
    await service.stop('sbx-recreate-unknown')
    docker.calls.length = 0
    let targetInspects = 0
    docker.inspectOverride = containerName => {
      if (containerName !== 'she-sbx-recreate-unknown') return undefined
      targetInspects += 1
      return targetInspects === 2
        ? { state: 'unknown', detail: 'injected inspect uncertainty' }
        : undefined
    }

    await expect(service.recreate('sbx-recreate-unknown', { image: 'she-opencode:new' }))
      .rejects.toMatchObject({
        code: 'unavailable',
        message: expect.stringContaining('cannot inspect sandbox container before recreate swap'),
      })
    expect(docker.calls.some(call => call.startsWith('rename:she-sbx-recreate-unknown:she-sbx-recreate-unknown-old-'))).toBe(false)
    expect(docker.containers.get('she-sbx-recreate-unknown')).toMatchObject({ image: 'she-opencode:test' })
    expect(docker.calls.some(call => call.startsWith('remove:she-sbx-recreate-unknown-recreate-'))).toBe(true)
    expect(await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')).toContain('sandbox.container_recreate_failed')
  })

  it('applies resources, shared mounts and runtime policy to a running sandbox and starts it again', async () => {
    const { dir, docker, service } = await harness()
    await service.createSharedResource({ id: 'shr-apply', name: 'Apply shared' })
    await service.create(sandboxSpec('sbx-apply', {
      networkMode: 'egress',
      agentRuntime: {
        kind: 'opencode',
        mode: 'http',
        containerPort: 4096,
        teamToolsPolicy: 'worker',
      },
    }))
    const homeFile = join(dir, 'sandboxes', 'sbx-apply', 'home', 'keep.txt')
    await writeFile(homeFile, 'preserved\n', { mode: 0o600 })

    const result = await service.applySettings('sbx-apply', {
      settings: {
        resources: { cpus: 2, memoryMb: 512, pids: 128 },
        sharedMounts: [{ resourceId: 'shr-apply', readOnly: false }],
        agentRuntime: { teamToolsPolicy: 'coordinator' },
      },
    })
    expect(result).toMatchObject({
      status: 'applied',
      recreated: ['main-container'],
      sharedMounts: {
        before: [],
        after: [{ resourceId: 'shr-apply', readOnly: false }],
      },
      sessionsInvalidated: true,
      rollbackPerformed: false,
    })
    expect(result.appliedChanges).toEqual(expect.arrayContaining([
      'resources',
      'sharedMounts',
      'agentRuntime.teamToolsPolicy',
    ]))
    expect(result.sandbox).toMatchObject({
      status: 'running',
      sharedMounts: [{ resourceId: 'shr-apply', readOnly: false }],
      agentRuntime: { teamToolsPolicy: 'coordinator' },
    })
    expect(docker.containers.get('she-sbx-apply')?.resources).toEqual({ cpus: 2, memoryMb: 512, pids: 128 })
    expect(await readFile(homeFile, 'utf8')).toBe('preserved\n')
    expect(await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')).toContain('sandbox.settings_applied')
  })

  it('force-recreates a stopped sandbox even when no spec field changed', async () => {
    const { docker, service } = await harness()
    await service.create(sandboxSpec('sbx-force-recreate', { networkMode: 'none' }))
    await service.stop('sbx-force-recreate')
    const result = await service.applySettings('sbx-force-recreate', {
      settings: {},
      forceRecreate: true,
      startAfterApply: false,
    })
    expect(result).toMatchObject({
      status: 'applied',
      appliedChanges: ['forceRecreate'],
      recreated: ['main-container'],
      sessionsInvalidated: false,
      rollbackPerformed: false,
    })
    expect(result.sandbox.status).toBe('stopped')
    expect(docker.calls.some(call => call.startsWith('create:she-sbx-force-recreate-recreate-'))).toBe(true)
    expect(docker.containers.has('she-sbx-force-recreate')).toBe(true)
  })

  it('recreates a missing container during apply-settings even when settings are unchanged', async () => {
    const { docker, service } = await harness()
    await service.create(sandboxSpec('sbx-missing-apply', { networkMode: 'none' }))
    await docker.removeContainer('she-sbx-missing-apply')
    const result = await service.applySettings('sbx-missing-apply', {
      settings: {},
      startAfterApply: true,
    })
    expect(result).toMatchObject({
      status: 'applied',
      appliedChanges: ['missingContainer'],
      recreated: ['main-container'],
      rollbackPerformed: false,
    })
    expect(result.sandbox.status).toBe('running')
    expect(docker.containers.has('she-sbx-missing-apply')).toBe(true)
  })

  it('restores the running sandbox when apply-settings preflight fails', async () => {
    const { dir, docker, service } = await harness()
    await service.create(sandboxSpec('sbx-apply-fail', { networkMode: 'egress' }))
    docker.execOverride = (_containerName, request) => {
      if (request.command.some(part => part.includes('command -v'))) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: 'missing binary',
          truncated: false,
          timedOut: false,
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_000_001,
        }
      }
      return undefined
    }

    await expect(service.applySettings('sbx-apply-fail', {
      settings: { resources: { cpus: 2 }, expectedBinary: 'missing-agent-binary' },
    })).rejects.toThrow('cannot find Agent binary')
    const restored = await service.inspect('sbx-apply-fail')
    expect(restored).toMatchObject({ status: 'running', image: 'she-opencode:test' })
    expect(docker.containers.get('she-sbx-apply-fail')?.resources).toMatchObject({ cpus: 1, memoryMb: 256, pids: 64 })
    expect(await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')).toContain('sandbox.settings_apply_failed')
  })

  it('rejects network-family settings through apply-settings without touching the container', async () => {
    const { service, docker } = await harness()
    await service.create(sandboxSpec('sbx-apply-network'))
    await expect(service.applySettings('sbx-apply-network', {
      settings: { networkMode: 'model-proxy' } as never,
    })).rejects.toMatchObject({ code: 'invalid_request' })
    expect((await service.inspect('sbx-apply-network'))?.status).toBe('running')
    expect(docker.calls.some(call => call.includes('rename:'))).toBe(false)
  })


  it('rejects modelProxy updates on non-proxy sandboxes without touching the container', async () => {
    const { service, docker } = await harness()
    await service.create(sandboxSpec('sbx-model-proxy-invalid', { networkMode: 'egress' }))
    await expect(service.applySettings('sbx-model-proxy-invalid', {
      settings: {
        modelProxy: {
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
        },
      },
    })).rejects.toMatchObject({ code: 'invalid_request' })
    expect((await service.inspect('sbx-model-proxy-invalid'))?.status).toBe('running')
    expect(docker.calls.some(call => call.includes('rename:'))).toBe(false)
  })

  it('applies same-family model-proxy route updates and revokes old capabilities only after success', async () => {
    const { dir, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await listenModelProxySocket(socketPath)
    await service.create(sandboxSpec('sbx-update-proxy', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
      },
    }))
    const homeRoot = join(dir, 'sandboxes', 'sbx-update-proxy', 'home')
    const routesPath = join(dir, 'sandboxes', 'sbx-update-proxy', 'model-proxy', 'routes.json')
    const tokenPath = join(dir, 'sandboxes', 'sbx-update-proxy', 'model-proxy', 'token')
    const bindingPath = join(homeRoot, '.config', 'she', 'model-proxy.json')
    const openCodePath = join(homeRoot, '.config', 'opencode', 'opencode.jsonc')
    expect(await readFile(tokenPath, 'utf8')).toBe('she-cap-opaque-secret\n')

    const result = await service.applySettings('sbx-update-proxy', {
      settings: {
        modelProxy: {
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
          allowedModels: ['gpt-test'],
          routes: [
            {
              id: 'primary',
              provider: 'openai',
              credentialId: 'openai-main',
              upstreamBaseUrl: 'https://api.openai.com/v1',
              allowedModels: ['gpt-test'],
            },
            {
              id: 'backup',
              provider: 'openrouter',
              credentialId: 'openrouter-team',
              upstreamBaseUrl: 'https://openrouter.ai/api/v1',
              allowedModels: ['gpt-backup'],
            },
          ],
        },
      },
    })
    expect(result).toMatchObject({
      status: 'applied',
      recreated: ['main-container'],
      sessionsInvalidated: true,
      proxy: {
        modeBefore: 'model-proxy',
        modeAfter: 'model-proxy',
        changed: true,
        routeCountBefore: 1,
        routeCountAfter: 2,
        capabilityReissued: true,
        sidecarRecreated: false,
        agentConfigStatus: 'merged',
      },
    })
    expect(result.appliedChanges).toContain('modelProxy')
    expect(modelProxyProvisioner.issued).toHaveLength(3)
    expect(modelProxyProvisioner.issued.slice(1).map(item => item.provider)).toEqual(['openai', 'openrouter'])
    expect(modelProxyProvisioner.revoked).toContain('cap-fake-1')
    expect(modelProxyProvisioner.revoked).not.toContain('cap-fake-2')
    expect(modelProxyProvisioner.revoked).not.toContain('cap-fake-3')

    expect(await readFile(tokenPath, 'utf8')).toBe('she-cap-reissued-2\n')
    expect(JSON.parse(await readFile(routesPath, 'utf8'))).toEqual({
      schema: 1,
      routes: {
        primary: 'she-cap-reissued-2',
        backup: 'she-cap-reissued-3',
      },
    })
    const updated = await service.inspect('sbx-update-proxy')
    expect(updated.modelProxy).toMatchObject({
      capabilityId: 'cap-fake-2',
      provider: 'openai',
      credentialId: 'openai-main',
      state: 'running',
    })
    expect(updated.modelProxy?.routes?.map(route => ({
      id: route.id,
      provider: route.provider,
      credentialId: route.credentialId,
      capabilityId: route.capabilityId,
    }))).toEqual([
      { id: 'primary', provider: 'openai', credentialId: 'openai-main', capabilityId: 'cap-fake-2' },
      { id: 'backup', provider: 'openrouter', credentialId: 'openrouter-team', capabilityId: 'cap-fake-3' },
    ])
    expect(JSON.parse(await readFile(bindingPath, 'utf8'))).toMatchObject({
      provider: 'openai',
      credentialId: 'openai-main',
      capabilityId: 'cap-fake-2',
      routes: [
        { id: 'primary', capabilityId: 'cap-fake-2' },
        { id: 'backup', capabilityId: 'cap-fake-3' },
      ],
    })
    const openCode = await readFile(openCodePath, 'utf8')
    expect(openCode).toContain('she-sbx-update-proxy-model-proxy:8080/__she/routes/primary/v1')
    expect(openCode).toContain('she-sbx-update-proxy-model-proxy:8080/__she/routes/backup/api/v1')
    expect(openCode).not.toContain('she-cap-reissued')
    const audit = await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')
    expect(audit).toContain('sandbox.model_proxy_config_updated')
    expect(audit).toContain('sandbox.settings_applied')
  })

  it('invalidates sessions for provider/model-set changes but not quota-only model-proxy updates', async () => {
    const { dir, service } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await listenModelProxySocket(socketPath)
    const proxySpec = {
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com',
      allowedModels: ['gpt-test'],
    }
    await service.create(sandboxSpec('sbx-proxy-session-invalidation', {
      networkMode: 'model-proxy',
      modelProxy: proxySpec,
    }))

    const quotaOnly = await service.applySettings('sbx-proxy-session-invalidation', {
      settings: { modelProxy: { ...proxySpec, maxRequests: 42 } },
    })
    expect(quotaOnly.appliedChanges).toContain('modelProxy')
    expect(quotaOnly.sessionsInvalidated).toBe(false)

    const modelSetChange = await service.applySettings('sbx-proxy-session-invalidation', {
      settings: { modelProxy: { ...proxySpec, maxRequests: 42, allowedModels: ['gpt-test', 'gpt-next'] } },
    })
    expect(modelSetChange.appliedChanges).toContain('modelProxy')
    expect(modelSetChange.sessionsInvalidated).toBe(true)
  })

  it('invalidates sessions when a single model-proxy route becomes multiple routes', async () => {
    const { dir, service } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await listenModelProxySocket(socketPath)
    await service.create(sandboxSpec('sbx-proxy-route-add', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
      },
    }))
    const result = await service.applySettings('sbx-proxy-route-add', {
      settings: {
        modelProxy: {
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com',
          routes: [
            {
              id: 'openai-main',
              provider: 'openai',
              credentialId: 'openai-main',
              upstreamBaseUrl: 'https://api.openai.com',
              allowedModels: ['gpt-test'],
            },
            {
              id: 'deepseek-main',
              provider: 'deepseek',
              credentialId: 'deepseek-main',
              upstreamBaseUrl: 'https://api.deepseek.com',
              allowedModels: ['deepseek-chat'],
            },
          ],
        },
      },
    })
    expect(result.appliedChanges).toContain('modelProxy')
    expect(result.sessionsInvalidated).toBe(true)
  })

  it('restarts a running dsh sandbox when Model Access changes its managed provider config', async () => {
    const { dir, docker, service } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await listenModelProxySocket(socketPath)
    await service.create(sandboxSpec('sbx-dsh-assign-restart', {
      agentId: 'dsh-acp',
      networkMode: 'model-proxy',
      agentRuntime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health' },
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        allowedModels: ['gpt-test'],
      },
    }))
    docker.calls.length = 0

    await service.assignModelProxyCredential('sbx-dsh-assign-restart', {
      provider: 'openai',
      credentialId: 'openai-main',
      allowedModels: ['gpt-test', 'gpt-next'],
    })
    expect(docker.calls).toContain('restart:she-sbx-dsh-assign-restart')
    const dshPatch = await readFile(
      join(dir, 'sandboxes', 'sbx-dsh-assign-restart', 'home', '.dsh', 'profiles', 'acp', 'cordis.patch.yml'),
      'utf8',
    )
    expect(dshPatch).toContain('gpt-next')

    docker.calls.length = 0
    await service.assignModelProxyCredential('sbx-dsh-assign-restart', {
      provider: 'openai',
      credentialId: 'openai-main',
      maxRequests: 17,
    })
    expect(docker.calls).not.toContain('restart:she-sbx-dsh-assign-restart')
  })

  it('drops a stale dsh defaultModelId during Model Access route reassignment', async () => {
    const { dir, service } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await listenModelProxySocket(socketPath)
    await service.create(sandboxSpec('sbx-dsh-stale-default', {
      agentId: 'dsh-acp',
      networkMode: 'model-proxy',
      agentRuntime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health' },
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        defaultRouteId: 'main',
        defaultModelId: 'gpt-a',
        routes: [{
          id: 'main',
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
          allowedModels: ['gpt-a', 'gpt-b'],
        }],
      },
    }))
    await service.assignModelProxyCredential('sbx-dsh-stale-default', {
      provider: 'openai',
      credentialId: 'openai-main',
      allowedModels: ['gpt-b'],
    })
    const updated = service.registryView.sandboxes.find(item => item.name === 'sbx-dsh-stale-default')
    expect(updated?.spec.modelProxy?.defaultModelId).toBeUndefined()
    expect(updated?.spec.modelProxy?.routes?.[0]?.allowedModels).toEqual(['gpt-b'])
    const dshPatch = await readFile(
      join(dir, 'sandboxes', 'sbx-dsh-stale-default', 'home', '.dsh', 'profiles', 'acp', 'cordis.patch.yml'),
      'utf8',
    )
    expect(dshPatch).toContain('model: gpt-b')
  })

  it('reconciles model-proxy sidecar image drift during apply-settings', async () => {
    const { dir, docker, service } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await listenModelProxySocket(socketPath)
    await service.create(sandboxSpec('sbx-drift-proxy', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
      },
    }))
    const sidecarName = 'she-sbx-drift-proxy-model-proxy'
    const current = docker.sidecars.get(sidecarName)!
    docker.sidecars.set(sidecarName, { ...current, image: 'she-model-proxy-sidecar:0.2.0' })

    const result = await service.applySettings('sbx-drift-proxy', { settings: {} })
    expect(result).toMatchObject({
      status: 'applied',
      appliedChanges: ['modelProxySidecarImage'],
      recreated: ['main-container', 'model-proxy-sidecar'],
      proxy: {
        changed: false,
        routeCountBefore: 1,
        routeCountAfter: 1,
        capabilityReissued: false,
        sidecarRecreated: true,
      },
    })
    expect(docker.sidecars.get(sidecarName)?.image).toBe('she-model-proxy-sidecar:test')
    expect((await service.inspect('sbx-drift-proxy')).status).toBe('running')
  })

  it('restores old model-proxy routes, tokens and agent config when apply-settings fails', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await listenModelProxySocket(socketPath)
    await service.create(sandboxSpec('sbx-rollback-proxy', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        allowedModels: ['gpt-test'],
      },
    }))
    const root = join(dir, 'sandboxes', 'sbx-rollback-proxy')
    const tokenPath = join(root, 'model-proxy', 'token')
    const routesPath = join(root, 'model-proxy', 'routes.json')
    const bindingPath = join(root, 'home', '.config', 'she', 'model-proxy.json')
    const openCodePath = join(root, 'home', '.config', 'opencode', 'opencode.jsonc')
    const oldToken = await readFile(tokenPath, 'utf8')
    const oldRoutes = await readFile(routesPath, 'utf8')
    const oldBinding = await readFile(bindingPath, 'utf8')
    const oldOpenCode = await readFile(openCodePath, 'utf8')
    docker.execOverride = (_containerName, request) => {
      if (request.command.some(part => part.includes('command -v'))) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: 'missing binary',
          truncated: false,
          timedOut: false,
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_000_001,
        }
      }
      return undefined
    }

    await expect(service.applySettings('sbx-rollback-proxy', {
      settings: {
        expectedBinary: 'missing-agent-binary',
        modelProxy: {
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
          allowedModels: ['gpt-test'],
          routes: [
            {
              id: 'primary',
              provider: 'openai',
              credentialId: 'openai-main',
              upstreamBaseUrl: 'https://api.openai.com/v1',
              allowedModels: ['gpt-test'],
            },
            {
              id: 'backup',
              provider: 'openrouter',
              credentialId: 'openrouter-team',
              upstreamBaseUrl: 'https://openrouter.ai/api/v1',
              allowedModels: ['gpt-backup'],
            },
          ],
        },
      },
    })).rejects.toThrow('cannot find Agent binary')

    expect(modelProxyProvisioner.revoked).toEqual(['cap-fake-2', 'cap-fake-3'])
    expect(modelProxyProvisioner.revoked).not.toContain('cap-fake-1')
    expect(await readFile(tokenPath, 'utf8')).toBe(oldToken)
    expect(await readFile(routesPath, 'utf8')).toBe(oldRoutes)
    expect(await readFile(bindingPath, 'utf8')).toBe(oldBinding)
    expect(await readFile(openCodePath, 'utf8')).toBe(oldOpenCode)
    const restored = await service.inspect('sbx-rollback-proxy')
    expect(restored.status).toBe('running')
    expect(restored.modelProxy).toMatchObject({
      capabilityId: 'cap-fake-1',
      provider: 'openai',
      credentialId: 'openai-main',
      state: 'running',
    })
    expect(restored.modelProxy?.routes).toHaveLength(1)
  })

  it('recreates a model-proxy sandbox without changing its capability or sidecar token', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))
    await service.create(sandboxSpec('sbx-recreate-proxy', {
      networkMode: 'model-proxy',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        allowedModels: ['gpt-test'],
      },
    }))
    const tokenPath = join(dir, 'sandboxes', 'sbx-recreate-proxy', 'model-proxy', 'token')
    const tokenBefore = await readFile(tokenPath, 'utf8')
    await service.stop('sbx-recreate-proxy')

    const recreated = await service.recreate('sbx-recreate-proxy', { expectedBinary: 'opencode' })
    expect(recreated).toMatchObject({
      name: 'sbx-recreate-proxy',
      networkMode: 'model-proxy',
      status: 'stopped',
      modelProxy: { capabilityId: 'cap-fake-1', state: 'stopped' },
    })
    expect(await readFile(tokenPath, 'utf8')).toBe(tokenBefore)
    expect(modelProxyProvisioner.rotated).toEqual([])
    expect(modelProxyProvisioner.revoked).toEqual([])
    expect(docker.sidecars.get('she-sbx-recreate-proxy-model-proxy')).toMatchObject({
      networkName: 'she-sbx-recreate-proxy',
      capabilityRoutesFile: join(dir, 'sandboxes', 'sbx-recreate-proxy', 'model-proxy', 'routes.json'),
    })
  })

  it('rejects recreating a running sandbox and rolls back a failed rename', async () => {
    const { dir, docker, service } = await harness()
    await service.create(sandboxSpec('sbx-recreate-fail', { networkMode: 'egress', command: ['sleep', 'infinity'] }))
    await expect(service.recreate('sbx-recreate-fail')).rejects.toMatchObject({ code: 'conflict' })
    await service.stop('sbx-recreate-fail')
    const homeFile = join(dir, 'sandboxes', 'sbx-recreate-fail', 'home', 'settings.txt')
    await writeFile(homeFile, 'still-here\n', { mode: 0o600 })
    docker.failNextRename = true
    await expect(service.recreate('sbx-recreate-fail', { image: 'she-opencode:new' }))
      .rejects.toThrow('injected rename failure')
    const view = await service.inspect('sbx-recreate-fail')
    expect(view).toMatchObject({ image: 'she-opencode:test', status: 'stopped' })
    expect(docker.containers.get('she-sbx-recreate-fail')).toMatchObject({ image: 'she-opencode:test' })
    expect(await readFile(homeFile, 'utf8')).toBe('still-here\n')
    expect(JSON.parse(await readFile(join(dir, 'sandboxes', 'sbx-recreate-fail', 'sandbox.json'), 'utf8'))).toMatchObject({
      spec: { image: 'she-opencode:test' },
    })
    expect(await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')).toContain('sandbox.container_recreate_failed')
  })

  it('returns bounded container logs for explicit diagnostics', async () => {
    const { service, docker } = await harness()
    await service.create(sandboxSpec('sbx-log-test'))
    await expect(service.logs('sbx-log-test', 20)).resolves.toMatchObject({
      name: 'sbx-log-test',
      lines: ['bootstrap failed', 'npm ERR! test failure'],
      truncated: false,
    })
    expect(docker.calls).toContain('logs:she-sbx-log-test:20')
    await expect(service.logs('missing', 20)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('diagnoses DSH writable roots and probes rw/ro shared mounts', async () => {
    const { docker, service } = await harness()
    await service.createSharedResource({ id: 'shared-diag-rw' })
    await service.createSharedResource({ id: 'shared-diag-ro' })
    await service.create(sandboxSpec('sbx-dsh-diag', {
      agentId: 'dsh-acp',
      networkMode: 'egress',
      agentRuntime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health', teamToolsPolicy: 'worker' },
      sharedMounts: [
        { resourceId: 'shared-diag-rw', readOnly: false },
        { resourceId: 'shared-diag-ro', readOnly: true },
      ],
    }))

    const broken = await service.diagnostics('sbx-dsh-diag')
    expect(broken.checks.find(check => check.id === 'dsh-writable-roots')).toMatchObject({ status: 'fail' })
    expect(broken.checks.find(check => check.id === 'shared-write-probe')).toMatchObject({ status: 'ok' })

    docker.execOverride = (_containerName, request) => {
      const command = request.command.join(' ')
      if (command.includes('acp-outbox.cordis.patch.yml') && command.includes('cat "$p"')) {
        return {
          exitCode: 0,
          stdout: '/opt/she/dsh-acp/acp-outbox.cordis.patch.yml\n'
            + '- id: sandbox-policy\n'
            + '  config:\n'
            + '    mode: workspace-write\n'
            + '    additionalWritableRoots:\n'
            + '      - /outbox\n'
            + '      - /shared\n',
          stderr: '',
          truncated: false,
          timedOut: false,
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_000_001,
        }
      }
      return undefined
    }
    const healthy = await service.diagnostics('sbx-dsh-diag')
    const dshRoots = healthy.checks.find(check => check.id === 'dsh-writable-roots')
    expect(dshRoots).toMatchObject({ status: 'ok' })
    expect(dshRoots?.detail).toContain('/shared')
    expect(dshRoots?.detail).toContain('/outbox')
    expect(healthy.checks.find(check => check.id === 'shared-write-probe')).toMatchObject({
      status: 'ok',
      detail: 'rw writable: 1; ro write-blocked: 1',
    })
    expect(docker.calls.some(call => call.includes('shared-diag-rw/.she-write-probe'))).toBe(true)
    expect(docker.calls.some(call => call.includes('shared-diag-ro/.she-write-probe'))).toBe(true)
  })

  it('detects worker image asset revision drift and shared mount probe failures', async () => {
    const { docker, service } = await harness()
    await service.createSharedResource({ id: 'shared-probe-rw' })
    await service.create(sandboxSpec('sbx-asset-probe', {
      agentImage: {
        expectedImageId: TEST_AGENT_IMAGE_ID,
        expectedAgentId: 'opencode',
        expectedVersion: '2.4.2',
        expectedAssetRevision: TEST_ASSET_REVISION,
        requireMetadata: true,
      },
      sharedMounts: [{ resourceId: 'shared-probe-rw', readOnly: false }],
    }))
    const healthy = await service.diagnostics('sbx-asset-probe')
    expect(healthy.checks.find(check => check.id === 'image-asset-revision')).toMatchObject({ status: 'ok' })
    expect(healthy.checks.find(check => check.id === 'shared-write-probe')).toMatchObject({ status: 'ok' })

    const labels = docker.imageLabels.get('she-opencode:test') ?? {}
    docker.imageLabels.set('she-opencode:test', {
      ...labels,
      'she.agent.asset-revision': 'f'.repeat(64),
    })
    docker.execOverride = (_containerName, request) => {
      if (!request.command.join(' ').includes('.she-write-probe')) return undefined
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'permission denied',
        truncated: false,
        timedOut: false,
        startedAt: 1_700_000_000_000,
        finishedAt: 1_700_000_000_001,
      }
    }
    const broken = await service.diagnostics('sbx-asset-probe')
    expect(broken.checks.find(check => check.id === 'image-asset-revision')).toMatchObject({
      status: 'fail',
      detail: expect.stringContaining('does not match expected'),
    })
    expect(broken.checks.find(check => check.id === 'shared-write-probe')).toMatchObject({
      status: 'fail',
      detail: expect.stringContaining('rw mount shared-probe-rw is not writable'),
    })
  })

  it('checks an image for an agent binary without starting the agent network', async () => {
    const { service, docker } = await harness()
    await expect(service.checkAgentImage({ image: 'she-opencode:test', binary: 'opencode' })).resolves.toMatchObject({
      image: 'she-opencode:test',
      binary: 'opencode',
      available: true,
      metadata: {
        imageId: TEST_AGENT_IMAGE_ID,
        agentId: 'opencode',
        agentVersion: '2.4.2',
        modelProxyMode: 'managed-config',
        modelProxyCompatible: true,
        buildSchema: 1,
        assetRevision: TEST_ASSET_REVISION,
      },
    })
    await expect(service.checkAgentImage({ image: 'missing:test', binary: 'opencode' })).resolves.toMatchObject({
      available: false,
    })
    await expect(service.checkAgentImage({ image: 'she-opencode:test', binary: 'bad binary' }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    expect(docker.calls).toContain('image-check:she-opencode:test:opencode')
  })

  it('inspects a local image identity and SHE labels without running a probe container', async () => {
    const { docker, service } = await harness()
    await expect(service.inspectImage({ image: 'she-opencode:test' })).resolves.toMatchObject({
      image: 'she-opencode:test',
      available: true,
      metadata: {
        imageId: TEST_AGENT_IMAGE_ID,
        imageDigest: TEST_AGENT_IMAGE_DIGEST,
        agentId: 'opencode',
        agentVersion: '2.4.2',
        binary: 'opencode',
        runtimeKind: 'opencode',
        modelProxyMode: 'managed-config',
        modelProxyCompatible: true,
        buildSchema: 1,
        assetRevision: TEST_ASSET_REVISION,
      },
    })
    await expect(service.inspectImage({ image: 'missing:test' })).resolves.toMatchObject({
      image: 'missing:test',
      available: false,
    })
    await expect(service.inspectImage({ image: 'bad image' })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(docker.calls.some(call => call.startsWith('image-check:'))).toBe(false)
  })

  it('exposes local image inspection over the broker HTTP API', async () => {
    const { dir, service } = await harness()
    const socketPath = join(dir, 'broker-inspect.sock')
    const server = new BrokerServer({ socketPath, service, brokerVersion: '0.1.0' })
    await server.start()
    cleanup.push(async () => server.close())
    const client = new SandboxBrokerClient({ socketPath })
    await expect(client.inspectImage({ image: 'she-opencode:test' })).resolves.toMatchObject({
      available: true,
      metadata: { imageId: TEST_AGENT_IMAGE_ID, assetRevision: TEST_ASSET_REVISION },
    })
  })

  it('validates pinned Agent image identity, recipe id and version without exposing secrets', async () => {
    const { service } = await harness()
    const pin = {
      expectedImageId: TEST_AGENT_IMAGE_ID,
      expectedImageDigest: TEST_AGENT_IMAGE_DIGEST,
      expectedAgentId: 'opencode',
      expectedVersion: '2.4.2',
      expectedAssetRevision: TEST_ASSET_REVISION,
      requireMetadata: true,
    }
    await expect(service.checkAgentImage({ image: 'she-opencode:test', binary: 'opencode', ...pin })).resolves.toMatchObject({
      available: true,
      compatible: true,
      issues: [],
    })
    const mismatch = await service.checkAgentImage({
      image: 'she-opencode:test',
      binary: 'opencode',
      ...pin,
      expectedAgentId: 'qwen',
      expectedVersion: '9.9.9',
      expectedAssetRevision: 'f'.repeat(64),
      expectedImageId: `sha256:${'b'.repeat(64)}`,
      expectedImageDigest: `sha256:${'d'.repeat(64)}`,
    })
    expect(mismatch.compatible).toBe(false)
    expect(mismatch.issues.join('\n')).toContain('Agent recipe mismatch')
    expect(mismatch.issues.join('\n')).toContain('Agent version mismatch')
    expect(mismatch.issues.join('\n')).toContain('asset revision mismatch')
    expect(mismatch.issues.join('\n')).toContain('image ID mismatch')
    expect(mismatch.issues.join('\n')).toContain('image digest mismatch')
    await expect(service.checkAgentImage({
      image: 'she-opencode:test',
      binary: 'opencode',
      expectedImageId: 'not-a-digest',
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.checkAgentImage({
      image: 'she-opencode:test',
      binary: 'opencode',
      expectedAssetRevision: 'not-a-revision',
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('binds a pinned Agent image identity to a sandbox and rejects mismatches before creation', async () => {
    const { docker, service } = await harness()
    const created = await service.create(sandboxSpec('sbx-pinned-image', {
      agentImage: {
        expectedImageId: TEST_AGENT_IMAGE_ID,
        expectedImageDigest: TEST_AGENT_IMAGE_DIGEST,
        expectedAgentId: 'opencode',
        expectedVersion: '2.4.2',
        requireMetadata: true,
      },
    }))
    expect(created).toMatchObject({
      image: 'she-opencode:test',
      imageDigest: TEST_AGENT_IMAGE_DIGEST,
      agentImage: {
        imageId: TEST_AGENT_IMAGE_ID,
        agentId: 'opencode',
        agentVersion: '2.4.2',
        binary: 'opencode',
        pinned: true,
      },
    })
    await expect(service.create(sandboxSpec('sbx-pinned-bad', {
      agentImage: { expectedAgentId: 'qwen', requireMetadata: true },
    }))).rejects.toMatchObject({ code: 'invalid_request' })
    expect(docker.calls).toContain('image-inspect:she-opencode:test')
  })

  it('builds a missing sidecar image from a local base image instead of pulling the local tag', async () => {
    const bridgePath = join(await mkdtemp(join(tmpdir(), 'she-sidecar-bridge-')), 'model-proxy-bridge.mjs')
    await writeFile(bridgePath, '// bridge test\n', { mode: 0o600 })
    cleanup.push(async () => rm(dirname(bridgePath), { recursive: true, force: true }))
    const { dir, docker, service } = await harness({
      sidecarBaseImage: 'she-sandbox-node:24.04',
      bridgePath,
    })
    docker.images.delete('she-model-proxy-sidecar:test')
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))
    const created = await service.create(sandboxSpec('sbx-build-sidecar', {
      networkMode: 'model-proxy',
      modelProxy: { provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: 'https://api.openai.com' },
    }))
    expect(created.modelProxy).toMatchObject({ capabilityId: 'cap-fake-1', state: 'running' })
    expect(docker.builds).toEqual(['she-model-proxy-sidecar:test:she-sandbox-node:24.04'])
    expect(docker.calls.some(call => call === 'pull:she-model-proxy-sidecar:test')).toBe(false)
  })

  it('fails closed when automatic provisioning is not configured', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-broker-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))
    const service = new SandboxBrokerService({
      dataRoot: join(dir, 'sandboxes'),
      registryPath: join(dir, 'broker', 'registry.json'),
      auditPath: join(dir, 'broker', 'audit.jsonl'),
      docker: new FakeDocker(),
      mainActorId: 'main:test',
      modelProxy: { socketPath, sidecarImage: 'she-model-proxy-sidecar:test' },
      now: () => 1_700_000_000_000,
    })
    await service.init()
    await expect(service.create(sandboxSpec('sbx-no-provisioner', {
      networkMode: 'model-proxy',
      modelProxy: { provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: 'https://api.openai.com' },
    }))).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('fails closed when model-proxy mode has no available host socket', async () => {
    const { service } = await harness()
    await expect(service.create(sandboxSpec('sbx-proxy-missing', { networkMode: 'model-proxy' })))
      .rejects.toMatchObject({ code: 'unavailable' })
  })

  it('publishes a declared agent runtime on loopback and rejects it without networking', async () => {
    const { docker, service } = await harness()
    const created = await service.create(sandboxSpec('sbx-agent', {
      networkMode: 'egress',
      agentRuntime: { kind: 'opencode', containerPort: 4096, healthPath: '/api/info', teamToolsPolicy: 'worker' },
    }))
    expect(created.agentRuntime).toMatchObject({
      kind: 'opencode', containerPort: 4096, healthPath: '/api/info', teamToolsPolicy: 'worker',
      endpoint: 'http://127.0.0.1:49152', state: 'running',
    })
    expect(docker.containers.get('she-sbx-agent')?.publishedPorts).toEqual([4096])
    const defaulted = await service.create(sandboxSpec('sbx-agent-default', {
      networkMode: 'egress',
      agentRuntime: { kind: 'opencode', containerPort: 4096, healthPath: '/api/info' },
    }))
    expect(defaulted.agentRuntime?.teamToolsPolicy).toBe('worker')
    await expect(service.create(sandboxSpec('sbx-offline', {
      agentRuntime: { kind: 'opencode', containerPort: 4096 },
    }))).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('serves broker lists with ETag/If-None-Match revalidation', async () => {
    const { dir, service } = await harness()
    await service.create(sandboxSpec('sbx-etag'))
    const socketPath = join(dir, 'broker-etag.sock')
    const server = new BrokerServer({ socketPath, service, brokerVersion: '0.1.0' })
    await server.start()
    cleanup.push(async () => server.close())

    const first = await rawBrokerGet(socketPath, '/v1/sandboxes')
    expect(first.status).toBe(200)
    const etag = first.headers.etag
    expect(typeof etag).toBe('string')
    expect(first.headers['cache-control']).toBe('private, no-cache')
    expect(JSON.parse(first.text)).toMatchObject({ ok: true, value: [{ name: 'sbx-etag' }] })

    const revalidated = await rawBrokerGet(socketPath, '/v1/sandboxes', {
      'if-none-match': etag as string,
    })
    expect(revalidated.status).toBe(304)
    expect(revalidated.text).toBe('')
    expect(revalidated.headers.etag).toBe(etag)

    await service.create(sandboxSpec('sbx-etag-2'))
    const changed = await rawBrokerGet(socketPath, '/v1/sandboxes', {
      'if-none-match': etag as string,
    })
    expect(changed.status).toBe(200)
    expect(changed.headers.etag).not.toBe(etag)
    expect(JSON.parse(changed.text)).toMatchObject({
      ok: true,
      value: [{ name: 'sbx-etag' }, { name: 'sbx-etag-2' }],
    })
  })

  it('routes allowed messages through inbox/outbox and rejects escapes', async () => {
    const { dir, service } = await harness()
    await service.create(sandboxSpec('sbx-0001', { allowedTargets: ['sbx-0002'] }))
    await service.create(sandboxSpec('sbx-0002', { allowedCallers: ['sbx-0001'] }))

    const first = await service.sendMessage({
      messageId: 'msg-main-1',
      from: 'main:test',
      to: 'sbx-0001',
      rootTaskId: 'task-root',
      text: 'hello worker',
    })
    expect(first.artifacts[0]).toMatchObject({ fileName: 'message.txt', bytes: 12 })
    expect(await readFile(join(dir, 'sandboxes', 'sbx-0001', 'inbox', 'msg-main-1', 'manifest.json'), 'utf8'))
      .toContain('"from": "main:test"')
    expect(await readFile(join(dir, 'sandboxes', 'sbx-0001', 'inbox', 'msg-main-1', 'input', 'message.txt'), 'utf8'))
      .toBe('hello worker')

    await writeFile(join(dir, 'sandboxes', 'sbx-0001', 'outbox', 'result.txt'), 'worker result', 'utf8')
    const second = await service.sendMessage({
      messageId: 'msg-worker-1',
      from: 'sbx-0001',
      to: 'sbx-0002',
      rootTaskId: 'task-root',
      parentTaskId: 'task-1',
      artifacts: [{ fromSandbox: 'sbx-0001', fromOutbox: 'result.txt', as: 'results/result.txt' }],
    })
    expect(second.artifacts[0]?.sha256).toHaveLength(64)
    expect(await readFile(join(dir, 'sandboxes', 'sbx-0002', 'inbox', 'msg-worker-1', 'input', 'results', 'result.txt'), 'utf8'))
      .toBe('worker result')

    await expect(service.sendMessage({
      messageId: 'msg-escape',
      from: 'sbx-0001',
      to: 'sbx-0002',
      rootTaskId: 'task-root',
      artifacts: [{ fromSandbox: 'sbx-0001', fromOutbox: 'result.txt', as: '../escape.txt' }],
    })).rejects.toMatchObject({ code: 'path_escape' })

    await writeFile(join(dir, 'outside.txt'), 'outside', 'utf8')
    await symlink(join(dir, 'outside.txt'), join(dir, 'sandboxes', 'sbx-0001', 'outbox', 'link.txt'))
    await expect(service.sendMessage({
      messageId: 'msg-symlink',
      from: 'sbx-0001',
      to: 'sbx-0002',
      rootTaskId: 'task-root',
      artifacts: [{ fromSandbox: 'sbx-0001', fromOutbox: 'link.txt', as: 'link.txt' }],
    })).rejects.toMatchObject({ code: 'path_escape' })

    await expect(service.sendMessage({
      messageId: 'msg-forbidden',
      from: 'sbx-0002',
      to: 'sbx-0001',
      rootTaskId: 'task-root',
      text: 'nope',
    })).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('copies files from one sandbox outbox into another sandbox inbox through a trusted transfer', async () => {
    const { dir, service } = await harness()
    await service.create(sandboxSpec('sbx-0001'))
    await service.create(sandboxSpec('sbx-0002'))
    const bytes = Buffer.from('team handoff bytes', 'utf8')
    await writeFile(join(dir, 'sandboxes', 'sbx-0001', 'outbox', 'report.bin'), bytes)

    const receipt = await service.transferOutboxFile('sbx-0002', {
      fromSandbox: 'sbx-0001',
      fromOutbox: 'report.bin',
      toInbox: 'team-files/transfer-1/report.bin',
      expectedSha256: createHash('sha256').update(bytes).digest('hex'),
    })
    expect(receipt).toMatchObject({
      fromSandbox: 'sbx-0001',
      fromOutbox: 'report.bin',
      toInbox: 'team-files/transfer-1/report.bin',
      containerPath: '/inbox/team-files/transfer-1/report.bin',
      hostRelativePath: 'team-files/transfer-1/report.bin',
      fileName: 'report.bin',
      bytes: bytes.byteLength,
    })
    expect(await readFile(join(dir, 'sandboxes', 'sbx-0002', 'inbox', 'team-files', 'transfer-1', 'report.bin'))).toEqual(bytes)

    await expect(service.transferOutboxFile('sbx-0002', {
      fromSandbox: 'sbx-0001',
      fromOutbox: 'report.bin',
      toInbox: 'team-files/transfer-2/report.bin',
      expectedSha256: '0'.repeat(64),
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.transferOutboxFile('sbx-0002', {
      fromSandbox: 'sbx-0001',
      fromOutbox: '../escape.txt',
      toInbox: 'team-files/transfer-3/escape.txt',
    })).rejects.toMatchObject({ code: 'path_escape' })
    await expect(service.transferOutboxFile('sbx-0002', {
      fromSandbox: 'sbx-0001',
      fromOutbox: 'report.bin',
      toInbox: '../escape.txt',
    })).rejects.toMatchObject({ code: 'path_escape' })

    await writeFile(join(dir, 'outside-outbox.txt'), 'outside', 'utf8')
    await symlink(join(dir, 'outside-outbox.txt'), join(dir, 'sandboxes', 'sbx-0001', 'outbox', 'link.txt'))
    await expect(service.transferOutboxFile('sbx-0002', {
      fromSandbox: 'sbx-0001',
      fromOutbox: 'link.txt',
      toInbox: 'team-files/transfer-4/link.txt',
    })).rejects.toMatchObject({ code: 'path_escape' })
  })

  it('exports validated outbox files for host artifact registration', async () => {
    const { dir, service } = await harness({}, { maxInboxFileBytes: 64 })
    await service.create(sandboxSpec('sbx-export'))
    const bytes = Buffer.from('user-facing artifact bytes', 'utf8')
    await mkdir(join(dir, 'sandboxes', 'sbx-export', 'outbox', 'nested'), { recursive: true })
    await writeFile(join(dir, 'sandboxes', 'sbx-export', 'outbox', 'nested', 'report.bin'), bytes)

    const receipt = await service.exportOutboxFile('sbx-export', {
      fromOutbox: 'nested/report.bin',
      expectedSha256: createHash('sha256').update(bytes).digest('hex'),
    })
    expect(receipt).toMatchObject({
      fromSandbox: 'sbx-export',
      fromOutbox: 'nested/report.bin',
      fileName: 'report.bin',
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
    expect(Buffer.from(receipt.dataBase64, 'base64')).toEqual(bytes)

    await expect(service.exportOutboxFile('sbx-export', {
      fromOutbox: '../escape.bin',
    })).rejects.toMatchObject({ code: 'path_escape' })
    await expect(service.exportOutboxFile('sbx-export', {
      fromOutbox: 'nested/report.bin',
      expectedSha256: '0'.repeat(64),
    })).rejects.toMatchObject({ code: 'invalid_request' })

    await writeFile(join(dir, 'outside-export.bin'), 'outside', 'utf8')
    await symlink(join(dir, 'outside-export.bin'), join(dir, 'sandboxes', 'sbx-export', 'outbox', 'link.bin'))
    await expect(service.exportOutboxFile('sbx-export', {
      fromOutbox: 'link.bin',
    })).rejects.toMatchObject({ code: 'path_escape' })

    await writeFile(join(dir, 'sandboxes', 'sbx-export', 'outbox', 'too-large.bin'), Buffer.alloc(65))
    await expect(service.exportOutboxFile('sbx-export', {
      fromOutbox: 'too-large.bin',
    })).rejects.toMatchObject({ code: 'too_large' })
    const audit = await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')
    expect(audit).toContain('sandbox.outbox_file_exported')
  })

  it('exposes outbox transfers through the broker Unix-socket client', async () => {
    const { dir, service } = await harness()
    await service.create(sandboxSpec('sbx-source'))
    await service.create(sandboxSpec('sbx-target'))
    await writeFile(join(dir, 'sandboxes', 'sbx-source', 'outbox', 'bundle.tgz'), Buffer.from([0, 1, 2, 255]))
    const socketPath = join(dir, 'outbox-transfer.sock')
    const server = new BrokerServer({ socketPath, service, brokerVersion: '0.1.0' })
    await server.start()
    cleanup.push(async () => server.close())
    const client = new SandboxBrokerClient({ socketPath })
    const receipt = await client.transferOutboxFile('sbx-target', {
      fromSandbox: 'sbx-source',
      fromOutbox: 'bundle.tgz',
      toInbox: 'team-files/transfer-1/bundle.tgz',
    })
    expect(receipt.containerPath).toBe('/inbox/team-files/transfer-1/bundle.tgz')
    expect(receipt.bytes).toBe(4)
    expect(await readFile(join(dir, 'sandboxes', 'sbx-target', 'inbox', 'team-files', 'transfer-1', 'bundle.tgz')))
      .toEqual(Buffer.from([0, 1, 2, 255]))
    const exported = await client.exportOutboxFile('sbx-source', { fromOutbox: 'bundle.tgz' })
    expect(exported.fileName).toBe('bundle.tgz')
    expect(exported.bytes).toBe(4)
    expect(Buffer.from(exported.dataBase64, 'base64')).toEqual(Buffer.from([0, 1, 2, 255]))
  })

  it('sizes the inbox-files JSON body budget for base64 expansion', () => {
    expect(inboxFileRequestBodyLimit(10 * 1024 * 1024)).toBe(20 * 1024 * 1024)
    expect(inboxFileRequestBodyLimit(64 * 1024 * 1024)).toBeGreaterThan(Math.ceil((64 * 1024 * 1024) / 3) * 4)
  })

  it('rejects staged inbox files above the configured byte limit', async () => {
    const { service } = await harness({}, { maxInboxFileBytes: 4 })
    await service.create(sandboxSpec('sbx-inbox-limit'))
    await expect(service.stageInboxFile('sbx-inbox-limit', {
      taskId: 'task-limit',
      attachmentId: 'att-00000000-0000-0000-0000-000000000001',
      fileName: 'oversized.zip',
      bytesBase64: Buffer.from('12345').toString('base64'),
    })).rejects.toMatchObject({ code: 'too_large' })
  })

  it('uses the per-route inbox-files body budget for base64 requests', async () => {
    const { dir, service } = await harness({}, { maxInboxFileBytes: 64 })
    await service.create(sandboxSpec('sbx-inbox-body'))
    const socketPath = join(dir, 'inbox-body.sock')
    const server = new BrokerServer({
      socketPath,
      service,
      brokerVersion: '0.1.0',
      maxBodyBytes: 128,
      maxInboxBodyBytes: inboxFileRequestBodyLimit(64),
    })
    await server.start()
    cleanup.push(async () => server.close())
    const client = new SandboxBrokerClient({ socketPath })
    const bytes = Buffer.alloc(64, 0x61)
    const receipt = await client.stageInboxFile('sbx-inbox-body', {
      taskId: 'task-inbox-body',
      attachmentId: 'att-00000000-0000-0000-0000-000000000002',
      fileName: 'project.zip',
      bytesBase64: bytes.toString('base64'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
    expect(receipt.bytes).toBe(64)
  })

  it('stages control-plane inbound files into a sandbox read-only inbox tree', async () => {
    const { dir, service } = await harness()
    await service.create(sandboxSpec('sbx-0001'))
    const bytes = Buffer.from('attachment bytes', 'utf8')
    const receipt = await service.stageInboxFile('sbx-0001', {
      taskId: 'task-0001',
      attachmentId: 'att-00000000-0000-0000-0000-000000000001',
      fileName: '报告.pdf',
      mediaType: 'application/pdf',
      bytesBase64: bytes.toString('base64'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
    expect(receipt.containerPath).toMatch(/^\/inbox\/attachments\/task-0001\/[0-9a-f]{8}-报告\.pdf$/)
    expect(receipt.hostRelativePath).toBe(receipt.containerPath.slice('/inbox/'.length))
    expect(receipt.bytes).toBe(bytes.byteLength)
    expect(await readFile(join(dir, 'sandboxes', 'sbx-0001', 'inbox', receipt.hostRelativePath), 'utf8'))
      .toBe('attachment bytes')
    await expect(service.stageInboxFile('sbx-0001', {
      taskId: '../escape',
      attachmentId: 'att-00000000-0000-0000-0000-000000000001',
      fileName: 'x.txt',
      bytesBase64: bytes.toString('base64'),
    })).rejects.toMatchObject({ code: 'path_escape' })
    await expect(service.stageInboxFile('sbx-0001', {
      taskId: 'task-0001',
      attachmentId: 'att-00000000-0000-0000-0000-000000000001',
      fileName: 'x.txt',
      bytesBase64: bytes.toString('base64'),
      sha256: '0'.repeat(64),
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('supports validated workspace, legacy and credential host mounts', async () => {
    const { dir, docker, service, homeDir } = await harness()
    const workspace = join(dir, 'host-workspace')
    const legacy = join(dir, 'legacy')
    const credentials = join(homeDir, '.config', 'she-test')
    await mkdir(workspace, { recursive: true })
    await mkdir(legacy, { recursive: true })
    await mkdir(credentials, { recursive: true })
    await writeFile(join(workspace, 'README.md'), 'workspace', 'utf8')

    const createdView = await service.create(sandboxSpec('sbx-host-mount', {
      command: ['sleep', 'infinity'],
      labels: { 'she.workspace.authorization': 'ws-test', 'she.workspace.label': 'Test' },
      workspaceGrant: { id: 'ws-test', label: 'Test' },
      hostMounts: [
        { source: workspace, target: { kind: 'workspace' }, readOnly: false },
        { source: legacy, target: { kind: 'legacy' }, readOnly: true },
        { source: credentials, target: { kind: 'home', path: '.config/she-test' }, readOnly: true },
      ],
    }))
    expect(createdView.workspaceMount).toEqual({
      source: workspace,
      readOnly: false,
      authorizationId: 'ws-test',
      label: 'Test',
    })
    const container = docker.containers.get('she-sbx-host-mount')
    expect(container?.workspacePath).toBe(await realpath(workspace))
    expect(container?.command).toEqual(['sleep', 'infinity'])
    expect(container?.extraMounts).toEqual([
      { source: await realpath(legacy), destination: '/legacy', readOnly: true },
      { source: await realpath(credentials), destination: '/home/agent/.config/she-test', readOnly: true },
    ])
  })

  it('executes one-shot commands inside a running sandbox and records audit metadata', async () => {
    const { dir, docker, service } = await harness()
    await service.create(sandboxSpec('sbx-exec'))
    const result = await service.exec('sbx-exec', {
      command: ['sh', '-lc', 'echo hello'],
      cwd: '/workspace',
      timeoutMs: 5_000,
    })
    expect(result).toMatchObject({ exitCode: 0, stdout: 'ran:sh -lc echo hello' })
    expect(docker.calls).toContain('exec:she-sbx-exec:sh -lc echo hello')
    const withStdin = await service.exec('sbx-exec', {
      command: ['sh', '-lc', 'cat'],
      cwd: '/workspace',
      timeoutMs: 5_000,
      stdin: 'hello stdin',
    })
    expect(withStdin.exitCode).toBe(0)
    expect(docker.lastExec?.stdin).toBe('hello stdin')
    await expect(service.exec('sbx-exec', {
      command: ['true'], stdin: 'x'.repeat(1024 * 1024 + 1),
    })).rejects.toMatchObject({ code: 'invalid_request' })
    const audit = await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')
    expect(audit).toContain('sandbox.exec')
    expect(audit).toContain('"exitCode":0')

    await expect(service.exec('sbx-exec', { command: [] })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.exec('sbx-exec', { command: ['true'], cwd: '/etc' })).rejects.toMatchObject({ code: 'invalid_request' })
    await service.stop('sbx-exec')
    await expect(service.exec('sbx-exec', { command: ['true'] })).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('scrubs only fixed worker data scopes and restarts a running sandbox', async () => {
    const { dir, docker, service } = await harness()
    await service.create(sandboxSpec('sbx-scrub'))
    const paths = sandboxPaths(join(dir, 'sandboxes'), 'sbx-scrub')
    await mkdir(paths.scratch, { recursive: true })
    await mkdir(paths.cache, { recursive: true })
    await mkdir(paths.outbox, { recursive: true })
    await writeFile(join(paths.scratch, 'task.txt'), 'private task data')
    await writeFile(join(paths.cache, 'cache.txt'), 'private cache')
    await writeFile(join(paths.outbox, 'result.txt'), 'private result')

    const result = await service.scrubData('sbx-scrub', {
      scopes: ['scratch', 'cache', 'outbox'],
      restart: true,
    })
    expect(result).toMatchObject({ sandboxName: 'sbx-scrub', restarted: true, scopes: ['scratch', 'cache', 'outbox'] })
    expect(await readdir(paths.scratch)).toEqual([])
    expect(await readdir(paths.cache)).toEqual([])
    expect(await readdir(paths.outbox)).toEqual([])
    expect(docker.calls).toContain('stop:she-sbx-scrub')
    expect(docker.calls).toContain('start:she-sbx-scrub')
    const audit = await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')
    expect(audit).toContain('sandbox.data_scrubbed')

    await expect(service.scrubData('sbx-scrub', { scopes: ['home'] })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.scrubData('sbx-scrub', { scopes: ['/etc' as never] })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('rejects root and writable credential host mounts', async () => {
    const { service, homeDir } = await harness()
    await expect(service.create(sandboxSpec('sbx-root-mount', {
      hostMounts: [{ source: '/', target: { kind: 'workspace' } }],
    }))).rejects.toMatchObject({ code: 'forbidden' })

    const credentials = join(homeDir, '.config', 'she-test')
    await mkdir(credentials, { recursive: true })
    await expect(service.create(sandboxSpec('sbx-writable-credentials', {
      hostMounts: [{ source: credentials, target: { kind: 'home', path: '.config/she-test' }, readOnly: false }],
    }))).rejects.toMatchObject({ code: 'invalid_request' })

    const ssh = join(homeDir, '.ssh')
    await mkdir(ssh, { recursive: true })
    await expect(service.create(sandboxSpec('sbx-ssh-mount', {
      hostMounts: [{ source: ssh, target: { kind: 'home', path: '.ssh' } }],
    }))).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('rejects protected host-mount ancestors, descendants and symlink aliases', async () => {
    const { dir, service, homeDir } = await harness()
    const config = join(homeDir, '.config')
    const configShe = join(config, 'she')
    const local = join(homeDir, '.local')
    const ssh = join(homeDir, '.ssh')
    const sshChild = join(ssh, 'nested')
    const configAlias = join(dir, 'config-alias')
    const allowedLeaf = join(homeDir, '.config2')
    await Promise.all([
      mkdir(configShe, { recursive: true }),
      mkdir(local, { recursive: true }),
      mkdir(sshChild, { recursive: true }),
      mkdir(allowedLeaf, { recursive: true }),
    ])
    await symlink(config, configAlias)

    const attempts: Array<{ name: string; source: string; target: SandboxSpec['hostMounts'] extends readonly (infer T)[] | undefined ? T extends { target: infer U } ? U : never : never }> = [
      { name: 'sbx-config-workspace', source: config, target: { kind: 'workspace' } },
      { name: 'sbx-local-legacy', source: local, target: { kind: 'legacy' } },
      { name: 'sbx-config-home', source: config, target: { kind: 'home', path: '.config' } },
      { name: 'sbx-ssh-descendant', source: sshChild, target: { kind: 'home', path: '.ssh-nested' } },
      { name: 'sbx-config-alias', source: configAlias, target: { kind: 'workspace' } },
      { name: 'sbx-var-ancestor', source: '/var', target: { kind: 'workspace' } },
    ]
    for (const attempt of attempts) {
      await expect(service.create(sandboxSpec(attempt.name, {
        hostMounts: [{ source: attempt.source, target: attempt.target, readOnly: true }],
      }))).rejects.toMatchObject({ code: 'forbidden' })
    }

    const created = await service.create(sandboxSpec('sbx-config2-allowed', {
      hostMounts: [{ source: allowedLeaf, target: { kind: 'home', path: '.config2' } }],
    }))
    expect(created.name).toBe('sbx-config2-allowed')
  })

  it('serves the broker over a Unix socket via SandboxBrokerClient', async () => {
    const { dir, service, docker } = await harness()
    const socketPath = join(dir, 'broker.sock')
    const server = new BrokerServer({ socketPath, service, token: 'broker-token', brokerVersion: '0.1.0' })
    await server.start()
    cleanup.push(async () => server.close())
    const client = new SandboxBrokerClient({ socketPath, token: 'broker-token' })
    expect(await client.health()).toMatchObject({ provider: 'she-broker', status: 'ok' })
    const created = await client.create(sandboxSpec('sbx-0001'))
    expect(created.name).toBe('sbx-0001')
    const listed = await client.list()
    expect(listed).toHaveLength(1)
    const message = await client.sendMessage({
      messageId: 'msg-socket',
      from: 'main:test',
      to: 'sbx-0001',
      rootTaskId: 'task-socket',
      text: 'ping',
    })
    expect(message.accepted).toBe(true)
    const events: string[] = []
    await client.pullImage('node:24-bookworm', event => events.push(event.type))
    expect(docker.calls).toContain('pull:node:24-bookworm')
    expect(events).toContain('progress')
    expect(events.at(-1)).toBe('done')
    const execResult = await client.exec('sbx-0001', { command: ['sh', '-lc', 'echo via-socket'], cwd: '/workspace' })
    expect(execResult.exitCode).toBe(0)
    await expect(client.logs('sbx-0001', 20)).resolves.toMatchObject({
      name: 'sbx-0001', lines: ['bootstrap failed', 'npm ERR! test failure'],
    })
    await expect(client.stop('sbx-0001')).resolves.toMatchObject({ status: 'stopped' })
    await expect(client.start('sbx-0001')).resolves.toMatchObject({ status: 'running' })
    await expect(client.restart('sbx-0001')).resolves.toMatchObject({ status: 'running' })
    const applied = await client.applySettings('sbx-0001', {
      settings: { resources: { cpus: 2, memoryMb: 512, pids: 128 } },
    })
    expect(applied).toMatchObject({
      status: 'applied',
      appliedChanges: ['resources'],
      recreated: ['main-container'],
    })
    expect(docker.containers.get('she-sbx-0001')?.resources).toEqual({ cpus: 2, memoryMb: 512, pids: 128 })

    await client.createSharedResource({ id: 'shared-socket-policy' })
    await client.create(sandboxSpec('sbx-0002', {
      sharedMounts: [{ resourceId: 'shared-socket-policy', readOnly: true }],
    }))
    await expect(client.inspectSharedResourceDeletion('shared-socket-policy')).resolves.toMatchObject({
      deletable: false,
      blockers: [{ sandboxName: 'sbx-0002', requiresStop: true }],
    })
    await expect(client.stop('sbx-0002')).resolves.toMatchObject({ status: 'stopped' })
    await expect(client.detachSharedMountsPolicyOnly('sbx-0002', {
      resourceIds: ['shared-socket-policy'],
      reason: 'socket_policy_detach',
    })).resolves.toMatchObject({ pendingRecreate: true, status: 'pending' })
    await expect(client.deleteSharedResource('shared-socket-policy')).resolves.toBeUndefined()
    await expect(client.start('sbx-0002')).rejects.toMatchObject({ code: 'conflict' })
    await client.destroy('sbx-0001', { preserveData: true })
    await expect(client.inspect('sbx-0001')).resolves.toBeUndefined()
  })
  it('serves model-proxy rotate and health over the broker socket', async () => {
    const { dir, service, modelProxyProvisioner } = await harness()
    const modelSocketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(modelSocketPath), { recursive: true })
    const modelSocketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      modelSocketServer.once('error', rejectPromise)
      modelSocketServer.listen(modelSocketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => modelSocketServer.close(() => resolvePromise())))
    const brokerSocketPath = join(dir, 'broker.sock')
    const server = new BrokerServer({ socketPath: brokerSocketPath, service, token: 'broker-token', brokerVersion: '0.1.0' })
    await server.start()
    cleanup.push(async () => server.close())
    const client = new SandboxBrokerClient({ socketPath: brokerSocketPath, token: 'broker-token' })
    await client.create(sandboxSpec('sbx-broker-proxy', {
      networkMode: 'model-proxy',
      modelProxy: { provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: 'https://api.openai.com' },
    }))
    await expect(client.rotateModelProxy('sbx-broker-proxy')).resolves.toMatchObject({
      modelProxy: { capabilityId: 'cap-fake-1' },
    })
    expect(modelProxyProvisioner.rotated).toEqual(['cap-fake-1'])
    await expect(client.modelProxyHealth('sbx-broker-proxy')).resolves.toMatchObject({
      ok: true, sidecarName: 'she-sbx-broker-proxy-model-proxy',
    })
    await expect(client.modelProxyAudit('sbx-broker-proxy', 10)).resolves.toMatchObject([
      { sandboxName: 'sbx-broker-proxy', type: 'sandbox.created', capabilityId: 'cap-fake-1' },
      { sandboxName: 'sbx-broker-proxy', type: 'sandbox.model_proxy_rotated', capabilityId: 'cap-fake-1' },
    ])
    await expect(client.modelProxyAuditAll(10)).resolves.toMatchObject([
      { sandboxName: 'sbx-broker-proxy', type: 'sandbox.created', capabilityId: 'cap-fake-1' },
      { sandboxName: 'sbx-broker-proxy', type: 'sandbox.model_proxy_rotated', capabilityId: 'cap-fake-1' },
    ])
    await expect(client.detachModelProxyCredential('sbx-broker-proxy')).resolves.toMatchObject({
      modelProxy: { detached: true },
    })
    await expect(client.assignModelProxyCredential('sbx-broker-proxy', {
      provider: 'openai', credentialId: 'openai-main',
    })).resolves.toMatchObject({ modelProxy: { capabilityId: 'cap-fake-2' } })
    await client.destroy('sbx-broker-proxy', { preserveData: true })
  })

  it('registers command-mode agent runtimes without publishing a port', async () => {
    const { docker, service } = await harness()
    const created = await service.create(sandboxSpec('sbx-qwen', {
      agentId: 'qwen',
      networkMode: 'egress',
      agentRuntime: { kind: 'qwen-code', mode: 'command' },
    }))
    expect(created.agentRuntime).toMatchObject({ kind: 'qwen-code', mode: 'command', state: 'running' })
    expect(created.agentRuntime?.endpoint).toBeUndefined()
    expect(docker.calls.some(call => call.startsWith('exec:'))).toBe(false)
  })


  it('provisions multiple credential routes through one sidecar and writes multi-provider config', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    const socketPath = join(dir, 'run', 'model-proxy.sock')
    await mkdir(dirname(socketPath), { recursive: true })
    const socketServer = createNetServer()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      socketServer.once('error', rejectPromise)
      socketServer.listen(socketPath, () => resolvePromise())
    })
    cleanup.push(async () => new Promise<void>(resolvePromise => socketServer.close(() => resolvePromise())))
    const created = await service.create(sandboxSpec('sbx-multi-route', {
      networkMode: 'model-proxy',
      agentId: 'opencode',
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096 },
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com',
        routes: [
          {
            id: 'openai-main',
            provider: 'openai',
            credentialId: 'openai-main',
            upstreamBaseUrl: 'https://api.openai.com',
            allowedModels: ['gpt-5.1'],
          },
          {
            id: 'deepseek-main',
            provider: 'deepseek',
            credentialId: 'deepseek-main',
            upstreamBaseUrl: 'https://api.deepseek.com',
            allowedModels: ['deepseek-chat'],
          },
        ],
      },
    }))
    expect(created.modelProxy?.routes).toHaveLength(2)
    expect(created.modelProxy?.routes?.map(route => route.id)).toEqual(['openai-main', 'deepseek-main'])
    expect(modelProxyProvisioner.issued.map(item => item.provider)).toEqual(['openai', 'deepseek'])
    const sidecar = docker.sidecars.get('she-sbx-multi-route-model-proxy')
    expect(sidecar?.capabilityRoutesFile).toBe(join(dir, 'sandboxes', 'sbx-multi-route', 'model-proxy', 'routes.json'))
    expect(JSON.parse(await readFile(sidecar!.capabilityRoutesFile!, 'utf8'))).toEqual({
      schema: 1,
      routes: { 'openai-main': 'she-cap-opaque-secret', 'deepseek-main': 'she-cap-reissued-2' },
    })
    const openCodeConfig = await readFile(join(dir, 'sandboxes', 'sbx-multi-route', 'home', '.config', 'opencode', 'opencode.jsonc'), 'utf8')
    expect(openCodeConfig).toContain('she-proxy-openai-main')
    expect(openCodeConfig).toContain('she-proxy-deepseek-main')
    expect(openCodeConfig).toContain('/__she/routes/openai-main/v1')
    expect(openCodeConfig).toContain('/__she/routes/deepseek-main/v1')
    await service.destroy('sbx-multi-route', { preserveData: true })
    expect(modelProxyProvisioner.revoked).toEqual(['cap-fake-1', 'cap-fake-2'])
  })


  it('migrates egress -> model-proxy -> egress-proxy -> egress preserving data and cleaning managed config', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    await listenModelProxySocket(join(dir, 'run', 'model-proxy.sock'))
    await service.create(sandboxSpec('sbx-network-cycle', {
      networkMode: 'egress',
      command: ['sleep', 'infinity'],
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096 },
    }))
    const homeRoot = join(dir, 'sandboxes', 'sbx-network-cycle', 'home')
    const homeFile = join(homeRoot, 'preserved.txt')
    await writeFile(homeFile, 'keep-me\n', { mode: 0o600 })

    const toProxy = await service.migrateNetworkMode('sbx-network-cycle', {
      networkMode: 'model-proxy',
      expectedBinary: 'opencode',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        allowedModels: ['gpt-test'],
      },
    })
    expect(toProxy).toMatchObject({
      status: 'migrated',
      modeBefore: 'egress',
      modeAfter: 'model-proxy',
      recreated: ['main-container', 'model-proxy-sidecar'],
      sessionsInvalidated: true,
      rollbackPerformed: false,
      proxy: {
        modeBefore: 'egress',
        modeAfter: 'model-proxy',
        changed: true,
        routeCountBefore: 0,
        routeCountAfter: 1,
        capabilityReissued: true,
        sidecarRecreated: true,
      },
    })
    expect(toProxy.appliedChanges).toEqual(expect.arrayContaining(['networkMode', 'modelProxy']))
    expect(docker.calls).toContain('network-create:she-sbx-network-cycle:internal')
    expect(docker.containers.get('she-sbx-network-cycle')).toMatchObject({
      networkMode: 'model-proxy',
      networkName: 'she-sbx-network-cycle',
      environment: {
        SHE_MODEL_PROXY_BASE_URL: 'http://she-sbx-network-cycle-model-proxy:8080/__she/routes/default/v1',
        SHE_MODEL_PROXY_PROVIDER: 'openai',
      },
    })
    expect(docker.sidecars.get('she-sbx-network-cycle-model-proxy')).toMatchObject({
      networkName: 'she-sbx-network-cycle',
      capabilityRoutesFile: join(dir, 'sandboxes', 'sbx-network-cycle', 'model-proxy', 'routes.json'),
    })
    expect(await readFile(homeFile, 'utf8')).toBe('keep-me\n')
    expect(await readFile(join(dir, 'sandboxes', 'sbx-network-cycle', 'model-proxy', 'token'), 'utf8')).toBe('she-cap-opaque-secret\n')
    const openCodePath = join(homeRoot, '.config', 'opencode', 'opencode.jsonc')
    expect(await readFile(openCodePath, 'utf8')).toContain('she-sbx-network-cycle-model-proxy:8080/__she/routes/default/v1')
    expect(toProxy.sandbox).toMatchObject({
      status: 'running',
      networkMode: 'model-proxy',
      modelProxy: { capabilityId: 'cap-fake-1', provider: 'openai', state: 'running' },
    })

    const toEgressProxy = await service.migrateNetworkMode('sbx-network-cycle', { networkMode: 'egress-proxy' })
    expect(toEgressProxy).toMatchObject({
      status: 'migrated',
      modeBefore: 'model-proxy',
      modeAfter: 'egress-proxy',
      recreated: ['main-container', 'model-proxy-sidecar'],
      proxy: {
        modeBefore: 'model-proxy',
        modeAfter: 'egress-proxy',
        changed: true,
        routeCountBefore: 1,
        routeCountAfter: 1,
        capabilityReissued: true,
        sidecarRecreated: true,
      },
    })
    expect(docker.calls).toContain('network-create:she-sbx-network-cycle:egress')
    expect(modelProxyProvisioner.issued).toHaveLength(2)
    expect(modelProxyProvisioner.revoked).toContain('cap-fake-1')
    expect((await service.inspect('sbx-network-cycle')).modelProxy).toMatchObject({
      capabilityId: 'cap-fake-2',
      state: 'running',
    })

    const toEgress = await service.migrateNetworkMode('sbx-network-cycle', { networkMode: 'egress' })
    expect(toEgress).toMatchObject({
      status: 'migrated',
      modeBefore: 'egress-proxy',
      modeAfter: 'egress',
      recreated: ['main-container'],
      proxy: {
        modeBefore: 'egress-proxy',
        modeAfter: 'egress',
        changed: true,
        routeCountBefore: 1,
        routeCountAfter: 0,
        capabilityReissued: false,
        sidecarRecreated: false,
      },
      sandbox: { status: 'running', networkMode: 'egress' },
    })
    expect(toEgress.appliedChanges).toContain('modelProxy')
    expect(docker.sidecars.has('she-sbx-network-cycle-model-proxy')).toBe(false)
    expect(docker.networks.has('she-sbx-network-cycle')).toBe(false)
    expect(docker.containers.get('she-sbx-network-cycle')).toMatchObject({ networkMode: 'egress' })
    expect(docker.containers.get('she-sbx-network-cycle')?.networkName).toBeUndefined()
    await expect(readFile(join(dir, 'sandboxes', 'sbx-network-cycle', 'model-proxy', 'token'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(homeRoot, '.config', 'she', 'model-proxy.json'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' })
    const cleanedOpenCode = await readFile(openCodePath, 'utf8')
    expect(cleanedOpenCode).not.toContain('she-proxy')
    expect(cleanedOpenCode).not.toContain('she-sbx-network-cycle-model-proxy')
    expect(modelProxyProvisioner.revoked).toEqual(expect.arrayContaining(['cap-fake-1', 'cap-fake-2']))
    expect(await readFile(homeFile, 'utf8')).toBe('keep-me\n')
    const auditText = await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8')
    expect(auditText).toContain('sandbox.network_migrated')
    expect(auditText).not.toContain('she-cap-')
  })

  it('rolls back a failed network migration and restores the old capability, sidecar and managed config', async () => {
    const { dir, docker, service, modelProxyProvisioner } = await harness()
    await listenModelProxySocket(join(dir, 'run', 'model-proxy.sock'))
    await service.create(sandboxSpec('sbx-network-rollback', {
      networkMode: 'model-proxy',
      command: ['sleep', 'infinity'],
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096 },
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        allowedModels: ['gpt-test'],
      },
    }))
    const root = join(dir, 'sandboxes', 'sbx-network-rollback')
    const tokenPath = join(root, 'model-proxy', 'token')
    const openCodePath = join(root, 'home', '.config', 'opencode', 'opencode.jsonc')
    const oldToken = await readFile(tokenPath, 'utf8')
    const oldOpenCode = await readFile(openCodePath, 'utf8')
    const before = await service.inspect('sbx-network-rollback')
    expect(before.modelProxy?.capabilityId).toBe('cap-fake-1')

    docker.failNextProxy = true
    await expect(service.migrateNetworkMode('sbx-network-rollback', { networkMode: 'egress-proxy' }))
      .rejects.toThrow('injected sidecar failure')

    const restored = await service.inspect('sbx-network-rollback')
    expect(restored).toMatchObject({
      status: 'running',
      networkMode: 'model-proxy',
      modelProxy: { capabilityId: 'cap-fake-1', state: 'running' },
    })
    expect(docker.networks.has('she-sbx-network-rollback')).toBe(true)
    expect(docker.sidecars.get('she-sbx-network-rollback-model-proxy')).toMatchObject({
      networkName: 'she-sbx-network-rollback',
      capabilityRoutesFile: join(root, 'model-proxy', 'routes.json'),
    })
    expect(await readFile(tokenPath, 'utf8')).toBe(oldToken)
    expect(await readFile(openCodePath, 'utf8')).toBe(oldOpenCode)
    expect(modelProxyProvisioner.issued).toHaveLength(2)
    expect(modelProxyProvisioner.revoked).toContain('cap-fake-2')
    expect(modelProxyProvisioner.revoked).not.toContain('cap-fake-1')
    expect(await readFile(join(dir, 'broker', 'audit.jsonl'), 'utf8'))
      .toEqual(expect.stringContaining('sandbox.network_migration_failed'))
    expect(JSON.parse(await readFile(join(root, 'sandbox.json'), 'utf8'))).toMatchObject({
      spec: { networkMode: 'model-proxy' },
    })
  })

  it('validates network-family migration targets and incompatible sandbox state', async () => {
    const { dir, service } = await harness()
    await service.create(sandboxSpec('sbx-network-validate', { networkMode: 'egress' }))
    await expect(service.migrateNetworkMode('sbx-network-validate', { networkMode: 'egress' }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.migrateNetworkMode('sbx-network-validate', {
      networkMode: 'none',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
      },
    })).rejects.toMatchObject({ code: 'invalid_request' })
    expect((await service.inspect('sbx-network-validate'))?.status).toBe('running')

    await service.create(sandboxSpec('sbx-network-runtime-none', {
      networkMode: 'egress',
      agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096 },
    }))
    await expect(service.migrateNetworkMode('sbx-network-runtime-none', { networkMode: 'none' }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    expect((await service.inspect('sbx-network-runtime-none'))?.status).toBe('running')

    await service.create(sandboxSpec('sbx-network-no-runtime', { networkMode: 'egress' }))
    const none = await service.migrateNetworkMode('sbx-network-no-runtime', { networkMode: 'none' })
    expect(none).toMatchObject({
      status: 'migrated',
      modeBefore: 'egress',
      modeAfter: 'none',
      sandbox: { networkMode: 'none', status: 'running' },
    })
    expect(none.proxy).toBeUndefined()

    await listenModelProxySocket(join(dir, 'run', 'model-proxy.sock'))
    await expect(service.migrateNetworkMode('sbx-network-no-runtime', { networkMode: 'model-proxy' }))
      .rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('serves network migration over the broker socket client API', async () => {
    const { dir, service, docker } = await harness()
    await service.create(sandboxSpec('sbx-network-http', { networkMode: 'egress' }))
    const socketPath = join(dir, 'broker.sock')
    const server = new BrokerServer({ socketPath, service, token: 'broker-token', brokerVersion: '0.1.0' })
    await server.start()
    cleanup.push(async () => server.close())
    const client = new SandboxBrokerClient({ socketPath, token: 'broker-token' })
    const result = await client.migrateNetworkMode('sbx-network-http', { networkMode: 'none' })
    expect(result).toMatchObject({
      status: 'migrated',
      modeBefore: 'egress',
      modeAfter: 'none',
      appliedChanges: ['networkMode'],
    })
    expect(docker.containers.get('she-sbx-network-http')).toMatchObject({ networkMode: 'none' })
  })

})

describe('broker-managed shared resources', () => {
  it('mounts a shared resource read-write to its owner and read-only to readers while enforcing one writer', async () => {
    const { dir, docker, service } = await harness()
    const resource = await service.createSharedResource({
      id: 'team-shared',
      name: 'Team Shared',
      ownerAgentId: 'worker-a',
    })
    expect(resource).toMatchObject({
      id: 'team-shared',
      name: 'Team Shared',
      ownerAgentId: 'worker-a',
      mountPath: '/shared/team-shared',
      mounts: [],
    })

    const owner = await service.create(sandboxSpec('sbx-owner-a', {
      agentId: 'worker-a',
      sharedMounts: [{ resourceId: 'team-shared', readOnly: false }],
    }))
    expect(owner.sharedMounts).toEqual([
      { resourceId: 'team-shared', mountPath: '/shared/team-shared', readOnly: false },
    ])
    const sharedDir = await realpath(join(dir, 'shared', 'team-shared'))
    expect(docker.containers.get('she-sbx-owner-a')?.extraMounts).toContainEqual({
      source: sharedDir,
      destination: '/shared/team-shared',
      readOnly: false,
    })

    const reader = await service.create(sandboxSpec('sbx-reader-b', {
      agentId: 'worker-b',
      sharedMounts: [{ resourceId: 'team-shared', readOnly: true }],
    }))
    expect(reader.sharedMounts).toEqual([
      { resourceId: 'team-shared', mountPath: '/shared/team-shared', readOnly: true },
    ])
    expect(docker.containers.get('she-sbx-reader-b')?.extraMounts).toContainEqual({
      source: sharedDir,
      destination: '/shared/team-shared',
      readOnly: true,
    })

    await expect(service.create(sandboxSpec('sbx-writer-c', {
      agentId: 'worker-c',
      sharedMounts: [{ resourceId: 'team-shared', readOnly: false }],
    }))).rejects.toMatchObject({ code: 'forbidden' })

    const inspect = await service.inspectSharedResource('team-shared')
    expect(inspect?.mounts).toEqual([
      { sandboxName: 'sbx-owner-a', agentId: 'worker-a', readOnly: false },
      { sandboxName: 'sbx-reader-b', agentId: 'worker-b', readOnly: true },
    ])
  })

  it('matches canonical control-plane Agent ids for shared resource ownership and mount views', async () => {
    const { service } = await harness()
    const canonicalAgentId = 'sandbox:sbx-owner-agent:opencode'
    await service.createSharedResource({
      id: 'agent-personal-shared',
      name: 'Agent shared folder',
      ownerAgentId: canonicalAgentId,
    })

    const owner = await service.create(sandboxSpec('sbx-owner-agent', {
      agentId: 'opencode',
      networkMode: 'egress',
      agentRuntime: { kind: 'opencode', containerPort: 4096 },
      sharedMounts: [{ resourceId: 'agent-personal-shared', readOnly: false }],
    }))
    expect(owner.sharedMounts).toEqual([
      { resourceId: 'agent-personal-shared', mountPath: '/shared/agent-personal-shared', readOnly: false },
    ])
    const inspect = await service.inspectSharedResource('agent-personal-shared')
    expect(inspect?.ownerAgentId).toBe(canonicalAgentId)
    expect(inspect?.mounts).toEqual([
      { sandboxName: 'sbx-owner-agent', agentId: canonicalAgentId, readOnly: false },
    ])
  })

  it('rejects shared mounts for unknown resources and duplicate bindings', async () => {
    const { service } = await harness()
    await expect(service.create(sandboxSpec('sbx-missing-shared', {
      sharedMounts: [{ resourceId: 'does-not-exist' }],
    }))).rejects.toMatchObject({ code: 'not_found' })

    await service.createSharedResource({ id: 'shared-one' })
    await expect(service.create(sandboxSpec('sbx-duplicate-shared', {
      sharedMounts: [{ resourceId: 'shared-one' }, { resourceId: 'shared-one', readOnly: false }],
    }))).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('recreates a stopped sandbox with changed shared mounts and detaches with an empty list', async () => {
    const { docker, service } = await harness()
    await service.createSharedResource({ id: 'shared-rebind' })
    await service.create(sandboxSpec('sbx-rebind', { agentId: 'worker-rebind' }))
    await service.stop('sbx-rebind')

    const mounted = await service.recreate('sbx-rebind', {
      sharedMounts: [{ resourceId: 'shared-rebind', readOnly: true }],
    })
    expect(mounted.sharedMounts).toEqual([
      { resourceId: 'shared-rebind', mountPath: '/shared/shared-rebind', readOnly: true },
    ])
    expect(docker.containers.get('she-sbx-rebind')?.extraMounts).toEqual([
      expect.objectContaining({ destination: '/shared/shared-rebind', readOnly: true }),
    ])

    const detached = await service.recreate('sbx-rebind', { sharedMounts: [] })
    expect(detached.sharedMounts).toBeUndefined()
    expect(docker.containers.get('she-sbx-rebind')?.extraMounts ?? []).toEqual([])
  })

  it('prunes expired unmounted shared resources and skips mounted ones', async () => {
    const { service } = await harness()
    await service.createSharedResource({ id: 'shared-ttl', expiresAt: 1_700_000_000_100 })
    await service.create(sandboxSpec('sbx-ttl', {
      sharedMounts: [{ resourceId: 'shared-ttl', readOnly: true }],
    }))
    const mounted = await service.pruneExpiredSharedResources(1_700_000_000_100)
    expect(mounted).toEqual({
      pruned: [],
      skipped: [{ id: 'shared-ttl', reason: 'mounted by sbx-ttl' }],
    })
    expect((await service.inspectSharedResource('shared-ttl'))?.expiresAt).toBe(1_700_000_000_100)

    await service.stop('sbx-ttl')
    await service.recreate('sbx-ttl', { sharedMounts: [] })
    const pruned = await service.pruneExpiredSharedResources(1_700_000_000_100)
    expect(pruned).toEqual({ pruned: ['shared-ttl'], skipped: [] })
    expect(await service.inspectSharedResource('shared-ttl')).toBeUndefined()
  })

  it('publishes one outbox file into a shared resource for multi-reader handoff', async () => {
    const { dir, service } = await harness()
    await service.createSharedResource({ id: 'shared-publish' })
    await service.create(sandboxSpec('sbx-publish-src', {
      sharedMounts: [{ resourceId: 'shared-publish', readOnly: false }],
    }))
    const outboxDir = join(dir, 'sandboxes', 'sbx-publish-src', 'outbox')
    await mkdir(outboxDir, { recursive: true })
    const bytes = Buffer.from('prepared report\n', 'utf8')
    await writeFile(join(outboxDir, 'report.md'), bytes)
    const digest = createHash('sha256').update(bytes).digest('hex')
    const receipt = await service.publishOutboxFileToSharedResource('sbx-publish-src', {
      resourceId: 'shared-publish',
      fromOutbox: 'report.md',
      toResourcePath: 'published/team-files/t1/report.md',
      expectedSha256: digest,
    })
    expect(receipt).toEqual({
      resourceId: 'shared-publish',
      fromOutbox: 'report.md',
      resourcePath: 'published/team-files/t1/report.md',
      containerPath: '/shared/shared-publish/published/team-files/t1/report.md',
      bytes: bytes.byteLength,
      sha256: digest,
    })
    expect(await readFile(join(dir, 'shared', 'shared-publish', 'published', 'team-files', 't1', 'report.md'), 'utf8'))
      .toBe('prepared report\n')
    await expect(service.publishOutboxFileToSharedResource('sbx-publish-src', {
      resourceId: 'shared-publish',
      fromOutbox: 'report.md',
      toResourcePath: '../escape.md',
    })).rejects.toMatchObject({ code: 'path_escape' })

    await service.create(sandboxSpec('sbx-publish-reader', {
      agentId: 'reader-agent',
      sharedMounts: [{ resourceId: 'shared-publish', readOnly: true }],
    }))
    const readerOutbox = join(dir, 'sandboxes', 'sbx-publish-reader', 'outbox')
    await mkdir(readerOutbox, { recursive: true })
    await writeFile(join(readerOutbox, 'inject.md'), 'nope', 'utf8')
    await expect(service.publishOutboxFileToSharedResource('sbx-publish-reader', {
      resourceId: 'shared-publish',
      fromOutbox: 'inject.md',
      toResourcePath: 'published/inject.md',
    })).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('writes files into a shared resource and rejects symlink escapes', async () => {
    const { dir, service } = await harness()
    await service.createSharedResource({ id: 'shared-upload' })
    const bytes = Buffer.from('hello shared\n', 'utf8')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const receipt = await service.writeSharedResourceFile('shared-upload', {
      relativePath: 'downloads/spec.txt',
      bytesBase64: bytes.toString('base64'),
      sha256: digest,
    })
    expect(receipt).toEqual({
      resourceId: 'shared-upload',
      relativePath: 'downloads/spec.txt',
      bytes: bytes.byteLength,
      sha256: digest,
    })
    expect(await readFile(join(dir, 'shared', 'shared-upload', 'downloads', 'spec.txt'), 'utf8'))
      .toBe('hello shared\n')

    const outside = join(dir, 'outside')
    await mkdir(outside, { recursive: true })
    await symlink(outside, join(dir, 'shared', 'shared-upload', 'escape'))
    await expect(service.writeSharedResourceFile('shared-upload', {
      relativePath: 'escape/spec.txt',
      bytesBase64: bytes.toString('base64'),
    })).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('refuses deletion with structured blockers and purges the directory after detach', async () => {
    const { dir, service } = await harness()
    await service.createSharedResource({ id: 'shared-cleanup' })
    await service.create(sandboxSpec('sbx-cleanup-user', {
      sharedMounts: [{ resourceId: 'shared-cleanup', readOnly: true }],
    }))
    await expect(service.deleteSharedResource('shared-cleanup', { purge: true }))
      .rejects.toMatchObject({
        code: 'conflict',
        details: {
          resourceId: 'shared-cleanup',
          blockers: [{
            sandboxName: 'sbx-cleanup-user',
            agentId: 'opencode',
            sandboxStatus: 'running',
            requiresStop: true,
            canPolicyDetach: false,
            suggestedAction: 'stop_then_detach',
          }],
        },
      })

    await service.stop('sbx-cleanup-user')
    expect(await service.inspectSharedResourceDeletion('shared-cleanup')).toMatchObject({
      resourceId: 'shared-cleanup',
      deletable: false,
      blockers: [{
        sandboxName: 'sbx-cleanup-user',
        sandboxStatus: 'stopped',
        requiresStop: false,
        canPolicyDetach: true,
        suggestedAction: 'policy_detach',
      }],
    })
    await service.recreate('sbx-cleanup-user', { sharedMounts: [] })
    await service.deleteSharedResource('shared-cleanup', { purge: true })
    await expect(service.inspectSharedResource('shared-cleanup')).resolves.toBeUndefined()
    await expect(readFile(join(dir, 'shared', 'shared-cleanup', 'probe.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports canonical runtime Agent IDs in shared-resource deletion blockers', async () => {
    const { service } = await harness()
    await service.createSharedResource({ id: 'shared-canonical' })
    await service.create(sandboxSpec('sbx-canonical', {
      agentId: 'codex-acp',
      networkMode: 'egress',
      agentRuntime: { kind: 'codex', mode: 'command' },
      command: ['sleep', 'infinity'],
      sharedMounts: [{ resourceId: 'shared-canonical', readOnly: true }],
    }))

    await expect(service.inspectSharedResourceDeletion('shared-canonical')).resolves.toMatchObject({
      resourceId: 'shared-canonical',
      deletable: false,
      blockers: [{
        sandboxName: 'sbx-canonical',
        agentId: 'sandbox:sbx-canonical:codex',
        readOnly: true,
        sandboxStatus: 'running',
        suggestedAction: 'stop_then_detach',
      }],
    })
  })

  it('surfaces lastError only for real container failures, not clean stopped status', async () => {
    const { docker, service } = await harness()
    await service.create(sandboxSpec('sbx-last-error', {
      networkMode: 'egress',
      command: ['sleep', 'infinity'],
    }))
    const container = 'she-sbx-last-error'

    docker.inspectOverride = name => name === container
      ? { state: 'stopped', detail: 'exited', exitCode: 0 }
      : undefined
    let view = await service.inspect('sbx-last-error')
    expect(view?.status).toBe('stopped')
    expect(view?.lastError).toBeUndefined()

    docker.inspectOverride = name => name === container
      ? { state: 'stopped', detail: 'exited', exitCode: 137, oomKilled: true }
      : undefined
    view = await service.inspect('sbx-last-error')
    expect(view?.lastError).toBe('container exited with code 137 (OOM killed)')

    docker.inspectOverride = name => name === container
      ? { state: 'unknown', detail: 'docker inspect response did not include container state' }
      : undefined
    view = await service.inspect('sbx-last-error')
    expect(view).toMatchObject({
      status: 'failed',
      health: 'unknown',
      lastError: 'docker inspect response did not include container state',
    })
  })

  it('policy-only detaches mounts from a stopped sandbox, blocks start, and clears pendingRecreate on recreate', async () => {
    const { docker, service } = await harness()
    await service.createSharedResource({ id: 'shared-policy' })
    await service.create(sandboxSpec('sbx-policy-detach', {
      sharedMounts: [{ resourceId: 'shared-policy', readOnly: true }],
    }))

    await expect(service.detachSharedMountsPolicyOnly('sbx-policy-detach', {
      resourceIds: ['shared-policy'],
    })).rejects.toMatchObject({ code: 'conflict' })

    await service.stop('sbx-policy-detach')
    const detached = await service.detachSharedMountsPolicyOnly('sbx-policy-detach', {
      resourceIds: ['shared-policy'],
      reason: 'shared_resource_release',
    })
    expect(detached).toMatchObject({
      name: 'sbx-policy-detach',
      status: 'pending',
      pendingRecreate: true,
      pendingRecreateReason: 'shared_resource_release',
    })
    expect(detached.sharedMounts).toBeUndefined()
    expect(docker.containers.has('she-sbx-policy-detach')).toBe(false)
    await expect(service.inspectSharedResource('shared-policy')).resolves.toMatchObject({ mounts: [] })
    await expect(service.start('sbx-policy-detach')).rejects.toMatchObject({
      code: 'conflict',
      details: { pendingRecreate: true, code: 'pending_recreate' },
    })
    await expect(service.restart('sbx-policy-detach')).rejects.toMatchObject({
      code: 'conflict',
      details: { pendingRecreate: true },
    })

    // A pending-recreate sandbox can be recreated, which clears the marker and
    // restores a runnable container without resurrecting the detached mount.
    const recreated = await service.recreate('sbx-policy-detach', { sharedMounts: [] })
    expect(recreated.pendingRecreate).toBeUndefined()
    expect(recreated.sharedMounts).toBeUndefined()
    expect(recreated.status).toBe('stopped')
    await expect(service.start('sbx-policy-detach')).resolves.toMatchObject({ status: 'running' })
  })
})

